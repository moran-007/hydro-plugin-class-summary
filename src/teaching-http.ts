import { Handler, PERM, PRIV, DomainModel, NotFoundError, ForbiddenError, ValidationError } from 'hydrooj';
import moment from 'moment-timezone';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { ClassSummaryModel } from './model';
import { TeachingModel } from './teaching-model';
import { HydroClassSummaryApi } from './hydro-api';
import { externalSessionUsers } from './external-service';
import { trustedDomainId } from './domain';
import { canAccessTeacherResource } from './access';
import { buildKnowledgeContext, parseKnowledgeMarks, parseSyllabusTopics, sessionSyllabusIds, topicNames } from './knowledge';
import { formatSyllabusMarkdown, parseSyllabusMarkdown, SYLLABUS_EXAMPLES } from './syllabus-format';
import { CARD_METRICS, CARD_SECTIONS, cardContent, renderFeedbackSvg } from './feedback-card';
import { linkifyProblemTitles, resolveProblemUrl } from './problem-links';
import { SUMMARY_KINDS, summaryKind } from './summary-kinds';
import { recommendationQueryTags, selectRecommendedProblems, type RecommendedProblem } from './recommendations';
import type { PluginConfig, ReportRenderInput } from './types';
import { sessionGenerationReference, validatedSyllabusIds } from './generation-reference';
const arg = (h: Handler, name: string, fallback: any = '') => h.args?.[name] ?? h.request?.body?.[name] ?? h.request?.query?.[name] ?? fallback;
const list = (h: Handler, name: string) => { const v = arg(h, name, []); return Array.isArray(v) ? v : [v]; };

export function applyTeachingHandlers(ctx: any, config: PluginConfig) {
  async function owned(h: Handler) {
    const domainId = trustedDomainId(h); const session = await ClassSummaryModel.getSession(domainId, String(arg(h, 'id')));
    if (!session) throw new NotFoundError('课堂不存在');
    if (!canAccessTeacherResource(Number(h.user._id), Boolean(h.user.hasPerm?.(PERM.PERM_EDIT_DOMAIN)), session.teacherUid, session.attendance?.teacherUids)) throw new ForbiddenError('无权访问此课堂');
    return session;
  }
  class SyllabusHandler extends Handler {
    async get() {
      const domainId = trustedDomainId(this); const id = String(arg(this, 'syllabusId'));
      const all = await TeachingModel.list(domainId); const selected = id ? await TeachingModel.get(domainId, id) : null;
      if (id && !selected) throw new NotFoundError('课程大纲不存在');
      const canAssign=Boolean(this.user.hasPriv?.(PRIV.PRIV_EDIT_SYSTEM));
      const domainRows=canAssign?await DomainModel.getMulti({}).project({_id:1,name:1}).limit(1000).toArray():[];
      this.response.template = 'class_summary_syllabus.html';
      this.response.body = { syllabuses: all.map(item=>({...item,owned:item.domainId===domainId})), selected,
        rows: selected?.topics.length ? selected.topics : [{ name: '', detail: '', keywords: [], problemIds: [] }],
        markdown: selected?.markdown || (selected ? formatSyllabusMarkdown(selected.title,selected.topics) : ''), examples: SYLLABUS_EXAMPLES,
        importerUrl: this.url('class_summary_asset', { file: 'syllabus-import.mjs' }), templateUrl: this.url('class_summary_asset', { file: 'syllabus-template.xlsx' }),
        saveUrl: this.url('class_summary_syllabus'), aiUrl: this.url('class_summary_ai_settings'), canAssign,
        canEdit: Boolean(this.user.hasPerm?.(PERM.PERM_EDIT_DOMAIN)) && (!selected || selected.domainId===domainId || canAssign),
        ownerDomainId:selected?.domainId||domainId,
        domains:domainRows.map((row:any)=>({id:String(row._id),name:String(row.name||row._id),checked:(selected?.assignedDomainIds||[]).includes(String(row._id)),owner:String(row._id)===String(selected?.domainId||domainId)})) };
    }
    async post() {
      if (!this.user.hasPerm?.(PERM.PERM_EDIT_DOMAIN)) throw new ForbiddenError('仅域管理员可以编辑大纲');
      const domainId = trustedDomainId(this); const requested = String(arg(this, 'syllabusId'));
      const existing=requested?await TeachingModel.get(domainId, requested):null;
      if (requested && !existing) throw new NotFoundError('课程大纲不存在');
      const canAssign=Boolean(this.user.hasPriv?.(PRIV.PRIV_EDIT_SYSTEM));
      if(existing&&existing.domainId!==domainId&&!canAssign)throw new ForbiddenError('共享到本域的大纲为只读，请由大纲所属域或超级管理员编辑');
      let title = String(arg(this, 'title')).trim().slice(0, 100);
      const id = requested || ClassSummaryModel.newId('syllabus');
      try {
        let topics;
        if(arg(this, 'inputMode') === 'markdown') { const parsed=parseSyllabusMarkdown(String(arg(this,'markdown'))); title=parsed.title;topics=parsed.topics; }
        else topics=parseSyllabusTopics(list(this,'topicName'),list(this,'topicDetail'),list(this,'topicKeywords'),list(this,'topicPids'));
        if(!title)throw new Error('请填写课程大纲名称');
        let assignedDomainIds=existing?.assignedDomainIds||[];
        if(canAssign){
          const requestedDomains=[...new Set(list(this,'assignedDomainIds').map(String).filter(Boolean))].slice(0,1000);
          const valid=requestedDomains.length?await DomainModel.getMulti({_id:{$in:requestedDomains}}).project({_id:1}).limit(1000).toArray():[];
          const validIds=new Set(valid.map((row:any)=>String(row._id)));
          assignedDomainIds=requestedDomains.filter(value=>validIds.has(value)&&value!==(existing?.domainId||domainId));
        }
        await TeachingModel.save({ _id: id, domainId:existing?.domainId||domainId, title, topics,
          assignedDomainIds, markdown: formatSyllabusMarkdown(title,topics), updatedAt: new Date(), updatedBy: Number(this.user._id) });
      } catch(error: any) { throw new ValidationError(String(error.message || '大纲格式无效')); }
      this.response.redirect = this.url('class_summary_syllabus') + '?syllabusId=' + encodeURIComponent(id);
    }
  }
  class SessionKnowledgeHandler extends Handler {
    async post() {
      const session = await owned(this);
      let syllabusIds: string[];
      try { syllabusIds=await validatedSyllabusIds(session.domainId,list(this,'syllabusIds')); }
      catch(error) { throw new ValidationError((error as Error).message); }
      await ClassSummaryModel.updateSession(session.domainId, session._id, { syllabusIds,
        syllabusSelectionConfigured:true,
        syllabusId:syllabusIds[0]||'', knowledgeTopics: topicNames(list(this, 'knowledgeTopics')) });
      this.response.redirect = this.url('class_summary_session_detail', { id: session._id });
    }
  }
  class FeedbackHandler extends Handler {
    async post() { await this.get(); }
    async get() {
      const session = await owned(this); const uid = Number(arg(this, 'uid'));
      if (!session.selectedUids.includes(uid)) throw new NotFoundError('学员不属于此课堂');
      const [analysis, observation, reports, users] = await Promise.all([
        ClassSummaryModel.getSnapshot(session.domainId, session._id, uid),
        ClassSummaryModel.getObservation(session.domainId, session._id, uid),
        ClassSummaryModel.listReports(session.domainId, session._id, uid),
        externalSessionUsers(session, [uid]) || HydroClassSummaryApi.user.getList(session.domainId, [uid]),
      ]);
      if (!analysis) throw new NotFoundError('课堂快照不存在');
      const [pageSettings,reference]=await Promise.all([TeachingModel.pageSettings(session.domainId),sessionGenerationReference(session)]);
      const syllabuses=reference.syllabuses;
      const configured = String(arg(this, 'configured')) === '1';
      const requestedReportId=String(arg(this,'reportId'));
      const selectedReport = requestedReportId ? reports.find(r => r._id === requestedReportId) : configured ? undefined : reports[0];
      if(requestedReportId && !selectedReport)throw new NotFoundError('所选报告不属于该学员课堂');
      const user = users[uid]; const displayName = String(arg(this, 'displayName') || user?.displayName || user?.uname || `学员 ${uid}`).trim().slice(0, 40);
      const pids = analysis.problemTraces.map(t => t.pid);
      const rawProblemEvidence = session.externalSource ? session.externalSource.problems.filter(p => pids.includes(p.pid))
        : await HydroClassSummaryApi.problem.knowledgeEvidence(session.domainId, pids);
      const problemEvidence = rawProblemEvidence.map(problem => ({
        ...problem,
        sourceUrl: problem.sourceUrl || (session.externalSource
          ? new URL(`p/${problem.pid}`, session.externalSource.baseUrl).toString()
          : this.url('problem_detail', { pid: problem.pid })),
      }));
      const reportCodeEvidence = (selectedReport?.codeEvidence || []).map(evidence => ({
        ...evidence,
        problemUrl: resolveProblemUrl(evidence.problemUrl, session.externalSource
          ? new URL(`p/${evidence.pid}`, session.externalSource.baseUrl).toString()
          : this.url('problem_detail', { pid: evidence.pid })),
      }));
      const input: ReportRenderInput = { session, student: { uid, name: displayName }, analysis, observation: observation || undefined,
        knowledgeContext:buildKnowledgeContext(session.knowledgeTopics||[],syllabuses,problemEvidence,observation?.knowledge,Boolean(session.externalSource)),
        problemEvidence, codeSamples: reportCodeEvidence.filter(e => e.evidenceScope !== 'recent-history').map(e => ({ ...e, code: '' })),
        historicalCodeSamples: reportCodeEvidence.filter(e => e.evidenceScope === 'recent-history').map(e => ({ ...e, code: '' })),
        profile: { name: '本地反馈卡', audience: 'parent', sections: [], tone: [], minLength: 0, maxLength: 0, avoidTerms: [], instructions: '', version: 1 } };
      const recommendationInput = { knowledgeContext: input.knowledgeContext!,
        reportRatings: selectedReport?.knowledgeRatings, reportSyllabusId: selectedReport?.ratingSyllabusId,
        attemptedPids: pids, currentProblemEvidence: problemEvidence };
      const queryTags = recommendationQueryTags(recommendationInput);
      let recommended: Array<RecommendedProblem & { url: string }> = [];
      let recommendationNotice = session.externalSource ? '外部测试课堂不使用本站题库推荐，避免跨站题目混淆。'
        : !queryTags.length ? '请先确认本堂知识点；仅有整份大纲不会产生推荐。' : '';
      if (!session.externalSource && queryTags.length) {
        try {
          const pool = await HydroClassSummaryApi.problem.recommendationCandidates(session.domainId, queryTags, uid);
          recommended = selectRecommendedProblems({ ...recommendationInput, solvedPids: pool.solvedPids }, pool.candidates)
            .map(problem => ({ ...problem, url: this.url('problem_detail', { pid: problem.pid }) }));
          if (!recommended.length) recommendationNotice = '暂无符合本堂知识点、标准标签和明确难度的公开未做题目。';
        } catch {
          recommendationNotice = '题库查询暂不可用，本次反馈卡仍可预览和导出。';
        }
      }
      const chosenPids = configured ? new Set(list(this, 'recommendedPids').map(Number)) : new Set(recommended.map(problem => problem.pid));
      const chosenRecommendations = recommended.filter(problem => chosenPids.has(problem.pid));
      const hasTeacher = Boolean(observation && [observation.note,observation.focus,observation.independence,observation.debugging,observation.participation].some(Boolean));
      const sections = configured ? list(this, 'sections').map(String) : CARD_SECTIONS.map(section => section.id);
      const metrics = configured ? list(this, 'metrics').map(String) : ['attempted','solved','submissions'];
      const showTeacher=!configured||String(arg(this,'showTeacher'))==='1',showTime=!configured||String(arg(this,'showTime'))==='1',showLogo=!configured||String(arg(this,'showLogo'))==='1';
      const currentTeacher=String((this.user as any).uname||(this.user as any).displayName||session.teacherName||'').trim().slice(0,80);
      const teacherDisplayName=String(arg(this,'teacherDisplayName',currentTeacher)).trim().slice(0,80)||currentTeacher;
      const campus=String(arg(this,'campus',pageSettings.defaultCampus));
      if(campus&&!pageSettings.campuses.includes(campus))throw new ValidationError('请选择已配置的校区');
      const firstTime=moment(session.startAt).tz(config.timezone),lastTime=moment(session.endAt).tz(config.timezone);
      const time=firstTime.format('YYYY-MM-DD HH:mm')+' ～ '+lastTime.format(firstTime.isSame(lastTime,'day')?'HH:mm':'YYYY-MM-DD HH:mm');
      const subtitle = [[showTeacher&&teacherDisplayName?'老师：'+teacherDisplayName:'',campus?'校区：'+campus:''].filter(Boolean).join(' · '),showTime?time:''].filter(Boolean).join('\n');
      const card = cardContent(input, displayName, subtitle, selectedReport, chosenRecommendations);
      const cardTitle=String(arg(this,'cardTitle',pageSettings.cardTitle||SUMMARY_KINDS[summaryKind(session.summaryKind)].cardTitle)).trim().slice(0,40);
      card.title=cardTitle||SUMMARY_KINDS[summaryKind(session.summaryKind)].cardTitle;
      card.logoData=showLogo?pageSettings.logoData:'';
      card.slogans=pageSettings.cardSlogans;
      const customize=String(arg(this,'customize'))==='1';
      if(customize){
        for(const section of card.sections){const value=arg(this,'text_'+section.id,section.text);section.text=String(value).slice(0,3000);}
        card.note='当堂学习记录与课堂表现参考';
      }
      const compact=String(arg(this,'layout','compact'))!=='detailed';
      const ratings = ['none', 'stars', 'score'].includes(String(arg(this, 'ratings'))) ? String(arg(this, 'ratings')) as 'none' | 'stars' | 'score' : 'stars';
      const radar = Boolean(syllabuses.length) && String(arg(this, 'radar')) === '1';
      const abilityRadar=String(arg(this,'abilityRadar'))==='1';
      const radarTopics = configured ? list(this, 'radarTopics').map(String) : card.knowledge.filter(k => k.score).slice(0,6).map(k => k.topic);
      this.response.template = 'class_summary_feedback.html';
      this.response.body = { displayName,cardTitle:card.title, ratings, radar, abilityRadar,showTeacher,showTime,showLogo,teacherDisplayName,campus,pageSettings,hasSyllabus:Boolean(syllabuses.length),hasTeacher,customize, compact, cardSections:card.sections, hasSelectedReport:Boolean(selectedReport), radarOptions: card.knowledge.filter(k => k.score).map(k => ({ ...k, checked: radarTopics.includes(k.topic) })), svg: renderFeedbackSvg(card, sections, metrics, { ratings, radar, abilityRadar, radarTopics, compact }),
        recommendations: recommended.map(problem => ({ ...problem, checked: chosenPids.has(problem.pid), scoreLabel: problem.score === undefined ? '未评分，基础巩固' : `${problem.score}/5 · ${problem.scoreSource === 'teacher' ? '教师评分' : '已保存总结评分'}` })), recommendationNotice,
        ratingEvidence:[...card.knowledge.map(k=>({topic:k.topic,score:k.score,reason:k.note||k.reason,rids:k.rids,source:k.source==='teacher'?'教师标记':'AI 依据样本判断'})),...(card.abilities||[]).map(k=>({...k,source:'AI 依据样本判断'}))]
          .map(row=>({...row,reasonSegments:linkifyProblemTitles(row.reason,[...card.problems,...(card.referenceProblems||[])])})),
        sections: CARD_SECTIONS.map(s => ({ ...s,label:card.sections.find(c=>c.id===s.id)?.title||s.label, checked: sections.includes(s.id) })), metrics: CARD_METRICS.map(s => ({ ...s, checked: metrics.includes(s.id) })),
        reports: reports.map(r => ({ id: r._id, selected: selectedReport?._id === r._id, label: `模板 v${r.profileVersion} · ${moment(r.createdAt).tz(config.timezone).format('MM-DD HH:mm')} · ${r.mode === 'ai' ? '已保存 AI 分析' : '本地总结'}` })),
        feedbackUrl: this.url('class_summary_feedback', { id: session._id, uid }), studentUrl: this.url('class_summary_student_detail', { id: session._id, uid }) };
    }
  }
  class AssetHandler extends Handler {
    async get() {
      const file=String(arg(this,'file'));
      if(!['syllabus-import.mjs','syllabus-template.xlsx'].includes(file))throw new NotFoundError('文件不存在');
      this.response.type=file.endsWith('.xlsx')?'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet':'text/javascript; charset=utf-8';
      if(file.endsWith('.xlsx'))this.response.disposition='attachment; filename="syllabus-template.xlsx"';
      this.response.body=await readFile(path.join(__dirname,'..','assets',file));
    }
  }
  class KnowledgeMarksHandler extends Handler {
    async post() {
      const session = await owned(this); const uid = Number(arg(this, 'uid'));
      if (!session.selectedUids.includes(uid)) throw new NotFoundError('学员不属于此课堂');
      const levels = list(this, 'knowledgeLevel'); const notes = list(this, 'knowledgeNote'); const scores = list(this, 'knowledgeScore');
      const knowledge = parseKnowledgeMarks(list(this, 'knowledgeTopic').map((topic, i) => ({ topic, level: levels[i], note: notes[i], score: scores[i] })));
      await ClassSummaryModel.saveObservation(session.domainId, session._id, uid, { knowledge }, Number(this.user._id));
      this.response.redirect = this.url('class_summary_student_detail', { id: session._id, uid }) + '#knowledge-marks';
    }
  }
  ctx.Route('class_summary_syllabus', '/class-summary/settings/syllabus', SyllabusHandler, PERM.PERM_CREATE_HOMEWORK);
  ctx.Route('class_summary_asset', '/class-summary/assets/:file', AssetHandler, PERM.PERM_CREATE_HOMEWORK);
  ctx.Route('class_summary_session_knowledge', '/class-summary/session/:id/knowledge', SessionKnowledgeHandler, PERM.PERM_CREATE_HOMEWORK);
  ctx.Route('class_summary_feedback', '/class-summary/session/:id/student/:uid/feedback', FeedbackHandler, PERM.PERM_CREATE_HOMEWORK);
  ctx.Route('class_summary_knowledge_marks', '/class-summary/session/:id/student/:uid/knowledge', KnowledgeMarksHandler, PERM.PERM_CREATE_HOMEWORK);
}
