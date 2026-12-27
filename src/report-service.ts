import { managedComplete } from './managed-ai';
import { AiGovernance } from './ai-governance';
import { TeachingModel } from './teaching-model';
import { buildKnowledgeContext, sessionSyllabusIds } from './knowledge';
import { normalizeAssessment, normalizeEvidenceRatings, normalizeWeaknessAssessment } from './feedback-assessment';
import { normalizeCodeSampleSettings, selectRecentCodeEvidence } from './code-sampling';
import { reportWasProducedByJob } from './job-id';
import { inputKnowledgeReport, withKnowledgeStars } from './report-knowledge';
import { ClassSummaryModel } from './model';
import { ExternalModel, externalSessionUsers } from './external-service';
import {
  buildDeterministicReport,
  buildReportPrompt,
  composeReportProfile,
  normalizeAiAdvice,
  normalizeAiCodeHabit,
  normalizeAiKnowledgeAssessment,
  parseAiReportSupplement,
} from './report';
import type {
  CodeSampleSettings,
  PluginConfig,
  ProblemKnowledgeEvidence,
  ReportJob,
  ReportRender,
  ReportRenderInput,
  SourceCodeSample,
} from './types';

function userDisplayName(user: any, uid: number) {
  return String(user?.displayName || user?.uname || `学员 ${uid}`);
}

function safeError(error: unknown) {
  return String((error as any)?.message || error || '未知错误')
    .replace(/sk-[A-Za-z0-9_-]+/g, '[redacted]')
    .replace(/\s+/g, ' ')
    .slice(0, 300);
}

export class ReportGenerationService {
  constructor(
    private readonly config: PluginConfig,
    private readonly userLoader: (domainId: string, uids: number[]) => Promise<Record<string, any>>,
    private readonly codeLoader: (
      domainId: string,
      uid: number,
      recordIds: string[],
      settings: CodeSampleSettings,
    ) => Promise<SourceCodeSample[]> = async () => [],
    private readonly problemLoader: (domainId: string, pids: number[]) => Promise<ProblemKnowledgeEvidence[]> = async () => [],
    private readonly recentCodeLoader: (
      domainId: string,
      uid: number,
      beforeAt: Date,
      excludeRecordIds: string[],
      settings: CodeSampleSettings,
    ) => Promise<SourceCodeSample[]> = async () => [],
    private readonly portraitLoader: (domainId: string, uid: number) => Promise<NonNullable<ReportRenderInput['practicePortrait']>> = async () => ({ tags: [], note: '' }),
  ) {}

  async generate(job: ReportJob) {
    const storedSession = await ClassSummaryModel.getSession(job.domainId, job.sessionId);
    const session = storedSession && { ...storedSession,
      ...(job.syllabusIds ? { syllabusIds: job.syllabusIds, syllabusId: job.syllabusIds[0] || '' } : {}),
      ...(job.knowledgeTopics ? { knowledgeTopics: job.knowledgeTopics } : {}) };
    if (!session) throw new Error('课堂 Session 不存在');
    const [snapshot, profile, observation, users, aiSettings, existingReport] = await Promise.all([
      ClassSummaryModel.getSnapshot(job.domainId, job.sessionId, job.uid),
      ClassSummaryModel.getProfile(job.domainId, job.profileId, job.profileVersion),
      ClassSummaryModel.getObservation(job.domainId, job.sessionId, job.uid),
      externalSessionUsers(session, [job.uid]) || this.userLoader(job.domainId, [job.uid]),
      AiGovernance.effective(job.domainId).then(result => result.settings),
      ClassSummaryModel.getReport(job.domainId, job.sessionId, job.uid, job.profileId, job.profileVersion),
    ]);
    if (reportWasProducedByJob(existingReport, job._id)) return existingReport;
    if (!session) throw new Error('课堂 Session 不存在');
    if (!snapshot) throw new Error('学员分析快照不存在');
    if (!profile) throw new Error('报告模板版本不存在');
    const codeSampleSettings = normalizeCodeSampleSettings(session.externalSource?.codeSampleSettings || aiSettings || {});
    const aiEnabled = job.generationMode!=='local'&&Boolean(aiSettings?.enabled && aiSettings.provider !== 'disabled');
    let evidenceWarning = '';
    let codeSamples: SourceCodeSample[] = [];
    let historicalCodeSamples: SourceCodeSample[] = [];
    const appendEvidenceWarning = (message: string) => {
      evidenceWarning = [evidenceWarning, message].filter(Boolean).join('；');
    };
    if (aiEnabled || session.externalSource) {
      try {
        if (session.externalSource) {
          const storedSamples = await ExternalModel.codes(job.domainId, job.sessionId, job.uid);
          codeSamples = storedSamples.filter(sample => sample.evidenceScope !== 'recent-history');
          historicalCodeSamples = session.externalSource.recentEvidenceIncluded && job.includeRecentEvidence
            ? selectRecentCodeEvidence(codeSamples, storedSamples.filter(sample => sample.evidenceScope === 'recent-history'),
              codeSampleSettings, session.startAt, 1) : [];
        } else {
          codeSamples = await this.codeLoader(job.domainId, job.uid,
            snapshot.timeline.map((entry) => entry.rid).filter(Boolean), codeSampleSettings);
        }
      } catch (error) {
        evidenceWarning = `源代码读取失败：${safeError(error)}`;
      }
      if (!session.externalSource && aiEnabled && job.includeRecentEvidence && codeSamples.length < codeSampleSettings.minCodeSamples) {
        const missing = Math.min(codeSampleSettings.minCodeSamples - codeSamples.length, codeSampleSettings.maxCodeSamples - codeSamples.length);
        if (missing > 0) {
          try {
            const fetched = await this.recentCodeLoader(job.domainId, job.uid, session.startAt,
              snapshot.timeline.map((entry) => entry.rid).filter(Boolean), {
                ...codeSampleSettings, minCodeSamples: missing, maxCodeSamples: Math.min(20, Math.max(codeSampleSettings.maxCodeSamples, missing * 3)),
              });
            historicalCodeSamples = selectRecentCodeEvidence(codeSamples, fetched, codeSampleSettings, session.startAt, 1);
          } catch (error) {
            appendEvidenceWarning(`近期历史代码读取失败：${safeError(error)}`);
          }
        }
      }
      if (snapshot.timeline.length && !codeSamples.length) {
        appendEvidenceWarning('本堂存在提交记录，但对应记录没有可读取的源代码；不会据此生成本堂代码结论');
      }
      if (historicalCodeSamples.length) {
        appendEvidenceWarning(`经教师手动确认，已补充 ${historicalCodeSamples.length} 份课堂开始前 30 天内的近期代码，仅作代码习惯佐证，不计入本堂统计、知识点评分或能力图`);
      }
      const totalCodeEvidence = codeSamples.length + historicalCodeSamples.length;
      if (totalCodeEvidence < codeSampleSettings.minCodeSamples) {
        appendEvidenceWarning(`可读取代码共 ${totalCodeEvidence} 份，低于 ${codeSampleSettings.minCodeSamples} 份软目标；仍允许生成，并限制结论强度`);
      }
      if (job.includeRecentEvidence && !historicalCodeSamples.length && codeSamples.length < codeSampleSettings.minCodeSamples) {
        appendEvidenceWarning('已勾选近期回溯，但没有找到可补充的不同代码');
      }
    }
    let problemEvidence: ProblemKnowledgeEvidence[] = [];
    if (aiEnabled || session.externalSource || sessionSyllabusIds(session).length) {
      try {
        const pids = snapshot.problemTraces.map((trace) => trace.pid);
        problemEvidence = session.externalSource
          ? session.externalSource.problems.filter((problem) => pids.includes(problem.pid))
          : await this.problemLoader(job.domainId, pids);
      } catch (error) {
        evidenceWarning = [evidenceWarning, `题目信息读取失败：${safeError(error)}`].filter(Boolean).join('；');
      }
    }
    if (historicalCodeSamples.length) {
      try {
        const historicalPids = [...new Set(historicalCodeSamples.map(sample => sample.pid))];
        const historicalProblems = session.externalSource
          ? session.externalSource.problems.filter(problem => historicalPids.includes(problem.pid))
          : await this.problemLoader(job.domainId, historicalPids);
        const byPid = new Map(historicalProblems.map(problem => [problem.pid, problem]));
        historicalCodeSamples = historicalCodeSamples.map(sample => ({ ...sample,
          problemTitle: byPid.get(sample.pid)?.title, problemUrl: byPid.get(sample.pid)?.sourceUrl }));
      } catch (error) { appendEvidenceWarning(`近期代码题目信息读取失败：${safeError(error)}`); }
    }
    const institutionProfile = profile.baseProfileId
      ? await ClassSummaryModel.getProfile(job.domainId, profile.baseProfileId, profile.baseProfileVersion)
      : null;
    const effectiveProfile = composeReportProfile(institutionProfile, profile);
    const syllabusIds=sessionSyllabusIds(session);
    const syllabuses = typeof (TeachingModel as any).getMany==='function'
      ? await TeachingModel.getMany(job.domainId, syllabusIds)
      : (await Promise.all(syllabusIds.map(id=>TeachingModel.get(job.domainId,id)))).filter(Boolean) as any;
    let practicePortrait: ReportRenderInput['practicePortrait'];
    if (aiEnabled && !session.externalSource) {
      try { practicePortrait = await this.portraitLoader(job.domainId, job.uid); }
      catch { appendEvidenceWarning('个人做题标签暂不可读，本次依据课堂记录生成'); }
    }
    const input: ReportRenderInput = {
      practicePortrait,
      session,
      student: { uid: job.uid, name: userDisplayName(users[job.uid] || users[String(job.uid)], job.uid) },
      analysis: snapshot,
      observation: observation || undefined,
      codeSamples,
      historicalCodeSamples,
      codeSampleSettings,
      problemEvidence,
      knowledgeContext: buildKnowledgeContext(session.knowledgeTopics || [], syllabuses, problemEvidence, observation?.knowledge, Boolean(session.externalSource)),
      profile: effectiveProfile,
      institutionProfile: institutionProfile || undefined,
      temporaryInstructions: session.temporaryInstructions,
    };
    const localContent = buildDeterministicReport(input);
    let content = localContent;
    let mode: ReportRender['mode'] = 'local';
    let model = '';
    let usage: ReportRender['usage'];
    let aiError = '';
    let analyzedCodeHabit = '';
    let analyzedKnowledgeAssessment = '';
    let analyzedAdvice = ''; let aiRoute = ''; let estimatedCostCny: number | undefined;
    let aiAssessment: ReportRender['aiAssessment'];
    let weaknessAssessment: ReportRender['weaknessAssessment'];
    let knowledgeRatings: ReportRender['knowledgeRatings'] = [], abilityRatings: ReportRender['abilityRatings'] = [];

    if (aiEnabled && aiSettings) {
      try {
        const hasKnowledgeEvidence = Boolean(problemEvidence.length || codeSamples.length || observation?.note?.trim() || observation?.knowledge?.length);
        const completion = await managedComplete({
          domainId: job.domainId, requestId: job._id, purpose: '课堂总结', settings: aiSettings, config: this.config,
          prompt: buildReportPrompt(input), validate: text => {
            const s = parseAiReportSupplement(text);
            if (!normalizeAiAdvice(s.advice) && !normalizeAiCodeHabit(s.codeHabit, codeSamples.length + historicalCodeSamples.length > 0)
              && !normalizeAiKnowledgeAssessment(s.knowledgeAssessment, hasKnowledgeEvidence)
              && !normalizeWeaknessAssessment(s.weaknessAssessment, input)) throw new Error('AI 返回内容未通过事实校验');
          },
        });
        const supplement = parseAiReportSupplement(completion.content);
        aiAssessment = normalizeAssessment(supplement.assessment,input);
        weaknessAssessment = normalizeWeaknessAssessment(supplement.weaknessAssessment,input);
        knowledgeRatings = normalizeEvidenceRatings(supplement.knowledgeRatings,input,'knowledge');
        abilityRatings = normalizeEvidenceRatings(supplement.abilityRatings,input,'ability');
        const advice = normalizeAiAdvice(supplement.advice);
        const normalizedCodeHabit = normalizeAiCodeHabit(supplement.codeHabit, codeSamples.length + historicalCodeSamples.length > 0);
        const codeHabit = !codeSamples.length && historicalCodeSamples.length && normalizedCodeHabit
          ? `近期代码观察（不作为本堂表现）：${normalizedCodeHabit}` : normalizedCodeHabit;
        const knowledgeAssessment = normalizeAiKnowledgeAssessment(
          supplement.knowledgeAssessment,
          hasKnowledgeEvidence,
        );
        const rejectedFields = [
          supplement.knowledgeAssessment && !knowledgeAssessment ? '知识点判断' : '',
          supplement.codeHabit && !codeHabit ? '代码习惯' : '',
          supplement.advice && !advice ? '后续建议' : '',
        ].filter(Boolean);
        if (!advice && !codeHabit && !knowledgeAssessment) {
          throw new Error('AI 返回内容未通过事实校验，已改用程序事实模板');
        }
        if (rejectedFields.length) {
          evidenceWarning = [
            evidenceWarning,
            `AI 的${rejectedFields.join('、')}字段未通过事实校验，已对这些字段使用程序内容`,
          ].filter(Boolean).join('；');
        }
        content = buildDeterministicReport(input, advice, codeHabit, knowledgeAssessment, weaknessAssessment?.text || '');
        analyzedCodeHabit = codeHabit;
        analyzedKnowledgeAssessment = knowledgeAssessment;
        analyzedAdvice = advice; aiRoute = completion.route; estimatedCostCny = completion.estimatedCostCny;
        mode = 'ai';
        model = completion.model;
        usage = {
          promptTokens: completion.promptTokens,
          completionTokens: completion.completionTokens,
          totalTokens: completion.totalTokens,
        };
      } catch (error) {
        mode = 'local-fallback';
        aiAssessment=undefined;weaknessAssessment=undefined;knowledgeRatings=[];abilityRatings=[];
        aiError = safeError(error);
      }
    }

    const knowledgeReport = inputKnowledgeReport(input, knowledgeRatings);
    content = withKnowledgeStars({ ...knowledgeReport, content }, input.knowledgeContext);
    const now = new Date();
    return ClassSummaryModel.saveReport({
      _id: ClassSummaryModel.newId('report'),
      domainId: job.domainId,
      sessionId: job.sessionId,
      uid: job.uid,
      profileId: job.profileId,
      profileVersion: job.profileVersion,
      sourceJobId: job._id,
      ...(session.attendance && !session.externalSource ? { attendanceDelivery: { revisionAt: job.createdAt } } : {}),
      content,
      generationReference: { syllabusIds: sessionSyllabusIds(session), knowledgeTopics: session.knowledgeTopics || [] },
      teacherKnowledge: knowledgeReport.teacherKnowledge,
      mode,
      model: model || undefined,
      usage,
      aiError: aiError || undefined,
      evidenceWarning: evidenceWarning || undefined,
      codeHabit: analyzedCodeHabit || undefined,
      knowledgeAssessment: analyzedKnowledgeAssessment || undefined,
      aiAssessment, weaknessAssessment, knowledgeRatings, abilityRatings, ratingSyllabusId: input.knowledgeContext?.syllabusId,
      advice: analyzedAdvice || undefined, aiRoute: aiRoute || undefined, estimatedCostCny,
      codeEvidence: [...codeSamples, ...historicalCodeSamples].map(({ code: _code, ...evidence }) => evidence),
      knowledgeEvidence: problemEvidence.map(({ statementExcerpt: _statementExcerpt, ...evidence }) => evidence),
      createdAt: now,
      updatedAt: now,
    });
  }
}

export class ReportJobRunner {
  private active = 0;
  private activeByTeacher = new Map<number, number>();
  private pumping = false;
  private started = false;
  private reportBackgroundError = (error: unknown) => console.error('[class-summary]', safeError(error));

  constructor(private readonly config: PluginConfig, private readonly generation: ReportGenerationService,
    private readonly onGenerated?: (report: ReportRender, job: ReportJob) => Promise<void>) {}

  async recover() {
    return ClassSummaryModel.recoverStaleJobs(new Date(Date.now() - 10 * 60 * 1000));
  }

  start(ctx: any) {
    this.started = true;
    this.reportBackgroundError = (error: unknown) => {
      const message = safeError(error);
      if (ctx?.logger?.warn) ctx.logger.warn(`[class-summary] ${message}`);
      else console.error('[class-summary]', message);
    };
    this.schedule(this.recover().finally(() => this.schedule(this.pump())));
    if (typeof ctx.effect === 'function' && typeof ctx.setInterval === 'function') {
      ctx.effect(() => ctx.setInterval(() => this.schedule(this.pump()), 1500));
    }
  }

  notify() {
    if (!this.started) return;
    this.schedule(this.pump());
  }

  private schedule(task: Promise<unknown>) {
    void task.catch((error) => this.reportBackgroundError(error));
  }

  private async pump() {
    if (this.pumping) return;
    this.pumping = true;
    try {
      while (this.active < this.config.siteAiConcurrency) {
        const blockedTeachers = [...this.activeByTeacher.entries()]
          .filter(([, count]) => count >= this.config.teacherAiConcurrency)
          .map(([uid]) => uid);
        const job = await ClassSummaryModel.claimNextJob(blockedTeachers);
        if (!job) break;
        this.active += 1;
        this.activeByTeacher.set(job.teacherUid, (this.activeByTeacher.get(job.teacherUid) || 0) + 1);
        void this.run(job);
      }
    } finally {
      this.pumping = false;
    }
  }

  private async run(job: ReportJob) {
    let error = '';
    try {
      const report = await this.generation.generate(job);
      if (report && this.onGenerated) await this.onGenerated(report, job);
    } catch (cause) {
      error = safeError(cause);
    }
    try {
      try {
        await ClassSummaryModel.finishJob(job, error || undefined);
      } catch (cause) {
        this.reportBackgroundError(cause);
      }
    } finally {
      this.active -= 1;
      const remaining = Math.max(0, (this.activeByTeacher.get(job.teacherUid) || 1) - 1);
      if (remaining) this.activeByTeacher.set(job.teacherUid, remaining);
      else this.activeByTeacher.delete(job.teacherUid);
      this.schedule(this.pump());
    }
  }
}
