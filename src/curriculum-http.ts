import { Handler, PERM, ForbiddenError, NotFoundError, ValidationError } from 'hydrooj';
import moment from 'moment-timezone';
import { trustedDomainId } from './domain';
import { canAccessTeacherResource } from './access';
import { CurriculumModel, courseEvidence } from './curriculum';
import { TeachingModel } from './teaching-model';
import { HydroClassSummaryApi } from './hydro-api';
import { KNOWLEDGE_LEVELS } from './knowledge';
import { ClassSummaryModel } from './model';
import type { PluginConfig } from './types';

const arg = (h: Handler, key: string, fallback: any = '') => h.args?.[key] ?? h.request?.body?.[key] ?? h.request?.query?.[key] ?? fallback;
const list = (h: Handler, key: string) => { const raw = arg(h, key, []); return Array.isArray(raw) ? raw : [raw]; };
function sameOrigin(h: Handler) {
  const headers = h.request.headers || {};
  if (headers['sec-fetch-site'] === 'cross-site') throw new ForbiddenError();
  if (headers.origin) {
    try { if (new URL(String(headers.origin)).host !== String(headers.host || '')) throw Error(); }
    catch { throw new ForbiddenError(); }
  }
}

export function applyCurriculumHandlers(ctx: any, config: PluginConfig) {
  class CurriculumHandler extends Handler {
    async owned() {
      const domainId = trustedDomainId(this), uid = Number(this.user?._id);
      if (!Number.isSafeInteger(uid) || uid <= 1) throw new ForbiddenError();
      const classroom = await CurriculumModel.classroom(domainId, String(arg(this, 'id')));
      if (!classroom) throw new NotFoundError('班级不存在');
      const admin = Boolean(this.user.hasPerm?.(PERM.PERM_EDIT_DOMAIN));
      if (!canAccessTeacherResource(uid, admin, Number(classroom.createdBy), classroom.teacherUids || [])) throw new ForbiddenError('仅本班任课教师或域管理员可以查看课程进度');
      return { domainId, classroom, admin, uid };
    }
    async get() {
      const { domainId, classroom, admin } = await this.owned();
      const view = await CurriculumModel.load(domainId, classroom);
      const [users, syllabuses, profiles] = await Promise.all([HydroClassSummaryApi.user.getList(domainId, classroom.uids || []), TeachingModel.list(domainId),
        admin ? ClassSummaryModel.listProfiles(domainId, Number(this.user._id)) : Promise.resolve([])]);
      const selectedUid = String(arg(this, 'uid')) ? Number(arg(this, 'uid')) : 0;
      if (selectedUid && !view.students.some(row => row.uid === selectedUid)) throw new NotFoundError('学员不属于本班级');
      if (String(arg(this, 'uid')) && !Number.isSafeInteger(selectedUid)) throw new ValidationError('学员 UID 无效');
      const baseUrl = this.url('class_summary_classroom_curriculum', { id: classroom._id });
      const studentName = (uid: number) => users[uid]?.displayName || users[uid]?.uname || `学员 ${uid}`;
      const q = String(arg(this, 'q')).trim().slice(0, 80);
      const allStudents = view.students.map(row => ({ ...row, name: studentName(row.uid), url: `${baseUrl}?uid=${row.uid}#progress` }))
        .filter(row => !q || `${row.uid} ${row.name}`.toLowerCase().includes(q.toLowerCase()));
      const pageCount = Math.max(1, Math.ceil(allStudents.length / 25)), page = Math.min(pageCount, Math.max(1, Math.floor(Number(arg(this, 'page', 1))) || 1));
      const selected = selectedUid ? view.students.find(row => row.uid === selectedUid) : null;
      const at = (value: any) => value && Number.isFinite(new Date(value).getTime()) ? moment(value).tz(config.timezone).format('YYYY-MM-DD HH:mm') : '未记录';
      const stateRows = selected?.states.map(row => {
        const saved = view.manual.find((mark: any) => mark.uid === selectedUid && mark.topic === row.name);
        return { ...row, manualRevision: saved?.revision || 'unconfigured', hasManual: Boolean(saved), atText: at(row.at),
          sourceLabel: ({ manual: '教师手动评价', teacher: '已发布总结中的教师标记', report: '已发布总结评分', practice: '课堂练习记录' } as any)[row.source] || '暂无评价' };
      });
      const groups = new Map<string, any>();
      const visibleTopics = new Set(view.topics.map(row => row.name));
      for (const publication of view.published) {
        if (selectedUid && publication.uid !== selectedUid) continue;
        const snapshot = publication.snapshot;
        if (!groups.has(publication.sessionId)) groups.set(publication.sessionId, { id: publication.sessionId, title: snapshot.title,
          endAt: snapshot.endAt, dateText: at(snapshot.endAt), topics: new Set<string>(), reports: [] });
        const group = groups.get(publication.sessionId);
        for (const mark of courseEvidence(snapshot)) if (visibleTopics.has(mark.topic)) group.topics.add(mark.topic);
        group.reports.push({ uid: publication.uid, name: studentName(publication.uid), content: snapshot.report.content, publishedAtText: at(snapshot.publishedAt) });
      }
      const lessonRows = [...groups.values()].sort((a, b) => +new Date(b.endAt) - +new Date(a.endAt)).map(row => ({ ...row, topics: [...row.topics] }));
      const lessonPages = Math.max(1, Math.ceil(lessonRows.length / 20)), lessonPage = Math.min(lessonPages, Math.max(1, Math.floor(Number(arg(this, 'lessonPage', 1))) || 1));
      const url = (values: any) => baseUrl + '?' + new URLSearchParams({ ...(selectedUid ? { uid: String(selectedUid) } : {}), ...(q ? { q } : {}), ...values });
      this.response.template = 'class_summary_curriculum.html';
      this.response.headers = { 'Cache-Control': 'private, no-store' };
      this.response.body = { classroom, settings: view.settings, topics: view.topics, selectedUid, selectedName: selectedUid ? studentName(selectedUid) : '',
        students: allStudents.slice((page - 1) * 25, page * 25), studentCount: view.students.length, q,
        studentOptions: view.students.map(row => ({ uid: row.uid, name: studentName(row.uid) })), states: stateRows || [],
        page, pageCount, studentPrevUrl: page > 1 ? url({ page: String(page - 1) }) + '#progress' : '', studentNextUrl: page < pageCount ? url({ page: String(page + 1) }) + '#progress' : '',
        lessons: lessonRows.slice((lessonPage - 1) * 20, lessonPage * 20), lessonCount: lessonRows.length, reportCount: view.published.length,
        lessonPage, lessonPages, lessonPrevUrl: lessonPage > 1 ? url({ lessonPage: String(lessonPage - 1) }) + '#published-lessons' : '', lessonNextUrl: lessonPage < lessonPages ? url({ lessonPage: String(lessonPage + 1) }) + '#published-lessons' : '',
        canConfigure: admin, levels: KNOWLEDGE_LEVELS, saveUrl: baseUrl, saved: String(arg(this, 'saved')) === '1',
        manualTopicsText: view.settings.manualTopics.join('\n'), hiddenTopicsText: view.settings.hiddenTopics.join('\n'),
        syllabuses: syllabuses.map(row => ({ ...row, selected: view.settings.syllabusIds.includes(row._id) })),
        generationProfiles: profiles.filter(row=>row.scope==='institution'),
        syllabusUrl: this.user.hasPerm?.(PERM.PERM_CREATE_HOMEWORK) ? this.url('class_summary_syllabus') : '',
        listUrl: this.user.hasPerm?.(PERM.PERM_CREATE_HOMEWORK) ? this.url('class_summary_sessions') : '',
        classroomLinkLabel: admin ? '返回班级' : '返回班级统计',
        classroomUrl: admin ? `/d/${encodeURIComponent(domainId)}/points/manage/classrooms/${encodeURIComponent(classroom._id)}`
          : `${this.url('class_summary_statistics')}?scope=class&classId=${encodeURIComponent('points:' + classroom._id)}` };
    }
    async post() {
      const { domainId, classroom, admin, uid } = await this.owned(); sameOrigin(this);
      try {
        const action = arg(this, 'clearAssessment') === '1' ? 'clearAssessment' : String(arg(this, 'action'));
        if (action === 'settings') {
          if (!admin) throw new ForbiddenError('仅域管理员可以配置课程大纲');
          const generationProfileId = arg(this, 'generationProfileId', undefined);
          if (generationProfileId) {
            const profile = await ClassSummaryModel.getProfile(domainId, String(generationProfileId));
            if (!profile || profile.scope !== 'institution') throw Error('班级默认模板须选择当前域机构模板');
          }
          await CurriculumModel.saveSettings(domainId, classroom._id, uid, { syllabusIds: list(this, 'syllabusIds'),
            generationProfileId,
            manualTopics: arg(this, 'manualTopics'), hiddenTopics: arg(this, 'hiddenTopics'), autoIncludePublished: arg(this, 'autoIncludePublished') === '1', revision: arg(this, 'revision') });
        } else if (action === 'assess' || action === 'clearAssessment') {
          await CurriculumModel.assess(domainId, classroom, uid, { action, uid: arg(this, 'uid'), topic: arg(this, 'topic'), level: arg(this, 'level'),
            score: arg(this, 'score'), note: arg(this, 'note'), revision: arg(this, 'revision') });
        } else throw Error('操作无效');
      } catch (error) { if (error instanceof ForbiddenError) throw error; throw new ValidationError(error instanceof Error ? error.message : '保存失败'); }
      const selected = Number(arg(this, 'uid'));
      this.response.redirect = this.url('class_summary_classroom_curriculum', { id: classroom._id }) + '?saved=1' + ((classroom.uids || []).includes(selected) ? `&uid=${selected}#progress` : '');
    }
  }
  ctx.Route('class_summary_classroom_curriculum', '/class-summary/classroom/:id/curriculum', CurriculumHandler, PERM.PERM_VIEW);
}
