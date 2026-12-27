import { Handler, PERM, ForbiddenError, NotFoundError, ValidationError } from 'hydrooj';
import { trustedDomainId } from './domain';
import { HydroClassSummaryApi } from './hydro-api';
import { StatisticsModel, canReadSummaryClassroom, canManageSummaryClassroom } from './statistics-model';
import { statisticsRange, statisticsGranularity, statisticsUids, statisticsSummary, portraitTags } from './statistics';
import { safePublicError } from './errors';
import { statisticsDisplay } from './statistics-display';
import { statisticsWindow, statisticsWindows, statisticsResolution } from './statistics-windows';
import { classroomStatistics, classroomCsv } from './statistics-classroom';
import { teachingStatistics } from './statistics-teaching';
import type { PluginConfig } from './types';

const arg = (h: Handler, name: string, fallback: any = '') => h.args?.[name] ?? h.request?.body?.[name] ?? h.request?.query?.[name] ?? fallback;
const isAdmin = (h: Handler) => Boolean(h.user.hasPerm?.(PERM.PERM_EDIT_DOMAIN));
const canTeach = (h: Handler) => isAdmin(h) || Boolean(h.user.hasPerm?.(PERM.PERM_CREATE_HOMEWORK));
const uidOf = (h: Handler) => {
  const uid = Number(h.user?._id);
  if (!Number.isSafeInteger(uid) || uid <= 1) throw new ForbiddenError('请登录后查看做题统计');
  return uid;
};
const nameOf = (user: any, uid: number) => String(user?.displayName || user?.uname || `学员 ${uid}`);
const curriculumUrl = (h: Handler, item: any) => item?.source === 'points'
  ? h.url('class_summary_classroom_curriculum', { id: item.id.slice('points:'.length) }) : '';

export async function resolveStatisticsScope(h: Handler, defaults: { scope?: string; classId?: string } = {}) {
  const domainId = trustedDomainId(h);
  const self = uidOf(h);
  const scope = String(arg(h, 'scope', defaults.scope || 'student'));
  if (scope === 'domain') {
    if (!isAdmin(h)) throw new ForbiddenError('仅域管理员可查看全域统计');
    return { kind: 'domain' as const, name: '全域学员', uids: undefined, classroom: null, uid: 0 };
  }
  if (scope === 'class') {
    const item = await StatisticsModel.getClass(domainId, String(arg(h, 'classId', defaults.classId || '')));
    if (!item) throw new NotFoundError('班级不存在');
    if (!canReadSummaryClassroom(item, self, isAdmin(h))) throw new ForbiddenError('无权查看此班级统计');
    return { kind: 'class' as const, name: item.name, uids: item.uids, classroom: item, uid: 0 };
  }
  if (scope !== 'student') throw new ValidationError('统计对象无效');
  let uid: number;
  try {
    const uids = statisticsUids(arg(h, 'uid', self) || self);
    if (uids.length !== 1) throw new Error();
    uid = uids[0];
  } catch { throw new ValidationError('学员 UID 无效'); }
  if (!uid) throw new ValidationError('请选择学员');
  const contextId = String(arg(h, 'classId'));
  const context = contextId ? await StatisticsModel.getClass(domainId, contextId) : null;
  if (contextId && (!context || !canReadSummaryClassroom(context, self, isAdmin(h)) || !context.uids.includes(uid))) throw new ForbiddenError('无权查看此班级学员');
  if (uid !== self && !isAdmin(h) && !context) {
    const classes = await StatisticsModel.listClasses(domainId, self, false);
    if (!classes.some(item => canReadSummaryClassroom(item, self, false) && item.uids.includes(uid))) {
      throw new ForbiddenError('仅能查看本人或任课班级学员的统计');
    }
  }
  return { kind: 'student' as const, name: '', uids: [uid], classroom: context, uid };
}

export function applyStatisticsHandlers(ctx: any, config: PluginConfig) {
  async function load(h: Handler, html = false, resolvedScope?: Awaited<ReturnType<typeof resolveStatisticsScope>>, learning = false) {
    const domainId = trustedDomainId(h);
    const scope = resolvedScope || await resolveStatisticsScope(h);
    let range, granularity;
    const hasExplicitRange = ['period', 'date', 'startDate', 'endDate'].some(key => Boolean(arg(h, key)));
    const recentWindow = html ? String(arg(h, 'recentWindow') || (!hasExplicitRange ? 'recent30' : '')) : '';
    try {
      range = statisticsRange(recentWindow ? statisticsWindow(recentWindow, config.timezone)
        : Object.fromEntries(['period', 'date', 'startDate', 'endDate'].map(key => [key, arg(h, key)])), config.timezone);
      granularity = html ? statisticsResolution(range, String(arg(h, 'granularity')), recentWindow)
        : statisticsGranularity(arg(h, 'granularity') || 'week');
    } catch (error) { throw new ValidationError(safePublicError(error, '统计参数无效')); }
    let data;
    try { data = html && (scope.kind === 'class' || learning && scope.kind === 'student') ? await StatisticsModel.statistics(domainId, range, granularity, scope.uids, true)
      : await StatisticsModel.statistics(domainId, range, granularity, scope.uids); }
    catch { throw new ValidationError('统计暂未完成，请缩短时间范围后重试；没有返回不完整的统计结果'); }
    const pageValue = Number(arg(h, 'problemPage', 1));
    if (!Number.isSafeInteger(pageValue) || pageValue < 1) throw new ValidationError('题目页码无效');
    const pageSize = 50;
    const problemPage = Math.min(pageValue, Math.max(1, Math.ceil(data.problems.length / pageSize)));
    const problemRows = data.problems.slice((problemPage - 1) * pageSize, problemPage * pageSize);
    const [users, docs] = await Promise.all([
      HydroClassSummaryApi.user.getList(domainId, [...data.students.map(item => item.uid), ...(scope.uid ? [scope.uid] : [])]),
      HydroClassSummaryApi.problem.statisticsMetadata(domainId, data.problems.map(item => item.pid)),
    ]);
    const canSeeHidden = Boolean(h.user.hasPerm?.(PERM.PERM_VIEW_PROBLEM_HIDDEN));
    const topics = new Map<string, { topic: string; attempted: number; solved: number; submissions: number }>();
    for (const item of data.problems) {
      if (docs[item.pid]?.hidden && !canSeeHidden) continue;
      for (const topic of docs[item.pid]?.tags || []) {
        const counter = topics.get(topic) || { topic, attempted: 0, solved: 0, submissions: 0 };
        counter.attempted++; counter.solved += item.solved ? 1 : 0; counter.submissions += item.submissions;
        topics.set(topic, counter);
      }
    }
    const manual = scope.uid ? await StatisticsModel.getPortrait(domainId, scope.uid) : null;
    const name = scope.kind === 'student' ? nameOf(users[scope.uid], scope.uid) : scope.name;
    const query: Record<string, string | number> = { scope: scope.kind, uid: scope.uid || '', classId: scope.classroom?.id || '',
      period: range.period, date: String(arg(h, 'date') || range.startDate), startDate: range.startDate, endDate: range.endDate, granularity };
    const base = h.url('class_summary_statistics');
    const pageUrl = (page: number) => `${base}?${new URLSearchParams({ ...Object.fromEntries(Object.entries(query).map(([k, v]) => [k, String(v)])), problemPage: String(page) })}`;
    let students = data.students.map(item => ({ ...item, name: nameOf(users[item.uid], item.uid),
      url: `${base}?${new URLSearchParams({ ...Object.fromEntries(Object.entries(query).map(([k, v]) => [k, String(v)])), scope: 'student', uid: String(item.uid) })}` }));
    let teaching;
    if (learning && scope.kind !== 'domain') {
      try {
        teaching = await teachingStatistics({ domainId, viewerUid: uidOf(h), teacher: canTeach(h) || Boolean(scope.classroom), canOpenSessions: canTeach(h), admin: isAdmin(h),
          canSeeHidden, kind: scope.kind, name, uid: scope.uid, uids: scope.uids || [], range, granularity, data, students, docs,
          options: Object.fromEntries(['taskPids', 'syllabusId', 'compare', 'shareIdentified', 'rankTopic'].map(key => [key, arg(h, key)])),
          problemUrl: pid => h.url('problem_detail', { pid }), sessionUrl: (id, uid) => h.url('class_summary_student_detail', { id, uid }) });
      } catch (error) { throw new ValidationError(safePublicError(error, '学习分析暂不可用，请稍后重试或缩小范围')); }
      Object.assign(query, teaching.query);
      students = students.map(student => ({ ...student,
        url: `${base}?${new URLSearchParams({ ...Object.fromEntries(Object.entries(query).map(([k, v]) => [k, String(v)])), scope: 'student', uid: String(student.uid) })}` }));
    }
    let classroomView;
    if (html && scope.kind === 'class') {
      try { classroomView = classroomStatistics(students, data.studentSeries, data.series, range, granularity,
        Object.fromEntries(['studentQ', 'studentSort', 'studentFilter', 'studentPage'].map(key => [key, arg(h, key)]))); }
      catch (error) { throw new ValidationError(safePublicError(error, '学员筛选无效')); }
      if (teaching) {
        const evidence = new Map(teaching.learning.rows.map(row => [row.uid, row]));
        for (const row of classroomView.allRows) {
          const item = evidence.get(row.uid);
          if (item) row.feedback = `${row.name}，${item.feedback}\n复习安排：\n${item.review.map(step =>
            `${step.title}：${step.text}${step.problems.length ? ` 参考题目：${step.problems.map(problem => problem.title).join('、')}` : ''}`).join('\n')}`;
        }
      }
    }
    const classQuery = { ...Object.fromEntries(Object.entries(query).map(([key, value]) => [key, String(value)])),
      studentQ: classroomView?.query || '', studentSort: classroomView?.sort || 'submissions', studentFilter: classroomView?.filter || 'all' };
    const studentPageUrl = (page: number) => `${base}?${new URLSearchParams({ ...classQuery, studentPage: String(page) })}`;
    if (classroomView) Object.assign(classroomView, {
      previous: classroomView.page > 1 ? studentPageUrl(classroomView.page - 1) : '',
      next: classroomView.page * classroomView.pageSize < classroomView.total ? studentPageUrl(classroomView.page + 1) : '',
      exportUrl: `${h.url('class_summary_statistics_export')}?${new URLSearchParams(classQuery)}`,
    });
    return {
      schemaVersion: 1, generatedAt: new Date().toISOString(), domainId, timezone: config.timezone,
      scope: { kind: scope.kind, name, uid: scope.uid || null, classId: scope.classroom?.id || null,
        rosterAsOf: scope.classroom ? 'current' : null }, range, granularity,
      totals: data.totals, days: data.days, series: data.series, students,
      portrait: { ...data.portrait, topics: [...topics.values()].sort((a, b) => b.attempted - a.attempted || a.topic.localeCompare(b.topic)).slice(0, 12), manual },
      problems: problemRows.map(item => ({ ...item,
        title: docs[item.pid] && (!docs[item.pid].hidden || canSeeHidden) ? docs[item.pid].title : '题目暂不可见',
        url: docs[item.pid] && (!docs[item.pid].hidden || canSeeHidden) ? h.url('problem_detail', { pid: item.pid }) : '' })),
      problemPagination: { page: problemPage, pageSize, total: data.problems.length,
        previous: problemPage > 1 ? pageUrl(problemPage - 1) : '', next: problemPage * pageSize < data.problems.length ? pageUrl(problemPage + 1) : '' },
      summary: statisticsSummary(name, range, data.totals, scope.kind !== 'student'),
      metricDefinitions: {
        submissions: '按提交记录 ID 计数，重评不增加提交次数；包含待评测记录',
        acceptedSubmissions: '当前评测状态为 Accepted 的提交次数',
        attempted: '周期内有提交的不同题目数，同题跨活动去重',
        solved: '周期内至少一次 Accepted 的不同题目数，不代表首次在本周期通过',
        attemptedPairs: '按学员 UID + 题目去重后的做题题次', solvedPairs: '按学员 UID + 题目去重后的通过题次',
      },
      view: { weeks: data.weeks, monthLabels: data.monthLabels, chart: data.chart, query, recentWindow, windows: statisticsWindows, classroom: classroomView,
        learningExport: teaching?.learning.rows,
        learning: teaching ? { ...teaching.learning,
          topicRanking: teaching.learning.topicRanking && classroomView ? {
            topic: teaching.learning.topicRanking.topic,
            total: teaching.learning.topicRanking.rows.filter(row => classroomView.allRows.some((student: { uid: number }) => student.uid === row.uid)).length,
            rows: teaching.learning.topicRanking.rows.filter(row => classroomView.allRows.some((student: { uid: number }) => student.uid === row.uid)).slice(0, 50)
              .map(row => ({ ...row, name: students.find(student => student.uid === row.uid)!.name,
                url: students.find(student => student.uid === row.uid)!.url })),
          } : null,
          rows: (classroomView?.rows || students).map(student => ({
          ...teaching!.learning.rows.find(row => row.uid === student.uid)!, name: student.name, url: student.url, stats: student,
        })) } : undefined, share: teaching?.share,
        contextClass: scope.kind === 'student' && scope.classroom ? { name: scope.classroom.name,
          url: `${base}?${new URLSearchParams({ ...Object.fromEntries(Object.entries(query).map(([key, value]) => [key, String(value)])), scope: 'class', uid: '' })}` } : null,
        jsonUrl: `${h.url('class_summary_statistics_api')}?${new URLSearchParams(Object.fromEntries(Object.entries(query).map(([k, v]) => [k, String(v)])))}` },
    };
  }
  class StatisticsHandler extends Handler {
    async get() {
      const classrooms = await StatisticsModel.listClasses(trustedDomainId(this), uidOf(this), isAdmin(this));
      const scope = await resolveStatisticsScope(this, classrooms.length ? { scope: 'class', classId: classrooms[0].id } : {});
      const result = await load(this, true, scope, true);
      this.response.template = 'class_summary_statistics.html';
      this.response.body = { ...result, display: statisticsDisplay(result.days, result.series, result.range, new Date(), result.granularity), classrooms, isAdmin: isAdmin(this), canTeach: canTeach(this) || classrooms.length > 0,
        queryUrl: this.url('class_summary_statistics'), classesUrl: this.url('class_summary_statistics_classes'),
        portraitUrl: this.url('class_summary_practice_portrait'), published: String(arg(this, 'published')) === '1',
        sessionsUrl: this.url('class_summary_sessions'), canSummarize: canTeach(this),
        curriculumUrl: curriculumUrl(this, scope.classroom),
        today: result.range.startDate, summaryTitle: `${result.scope.name} · ${result.range.period === 'year' ? '年度' : '阶段'}总结` };
    }
    async post() {
      if (arg(this, 'statisticsAction') !== 'publish') throw new ValidationError('操作无效');
      const result = await load(this);
      if (result.scope.kind !== 'class' || !result.scope.classId) throw new ValidationError('请选择班级后发布');
      const { view, ...payload } = result;
      await StatisticsModel.publishClassReport(result.domainId, result.scope.classId, payload, uidOf(this));
      this.response.redirect = `${this.url('class_summary_statistics')}?${new URLSearchParams(Object.fromEntries(Object.entries(view.query).map(([k, v]) => [k, String(v)])))}&published=1`;
    }
  }
  class StatisticsExportHandler extends Handler {
    async get() {
      const scope = await resolveStatisticsScope(this);
      if (scope.kind !== 'class') throw new ValidationError('请选择班级后导出');
      const result = await load(this, true, scope, true);
      this.response.type = 'text/csv; charset=utf-8';
      this.response.headers = { 'Content-Disposition': 'attachment; filename="class-practice.csv"' };
      this.response.body = classroomCsv(result.view.classroom!.allRows, result.view.learningExport);
    }
  }
  class LearningDataHandler extends Handler {
    async get() {
      const self = uidOf(this);
      const result = await load(this, true, { kind: 'student', name: '', uid: self, uids: [self], classroom: null });
      this.response.template = 'class_summary_learning_data.html';
      this.response.body = { ...result, display: statisticsDisplay(result.days, result.series, result.range, new Date(), result.granularity),
        queryUrl: this.url('class_summary_learning_data') };
    }
  }
  class StatisticsApiHandler extends Handler {
    async get() {
      const { view, ...body } = await load(this);
      this.response.type = 'application/json';
      this.response.body = body;
    }
  }
  class ClassroomsApiHandler extends Handler {
    async get() {
      const domainId = trustedDomainId(this);
      this.response.type = 'application/json';
      this.response.body = { schemaVersion: 1, domainId,
        classrooms: await StatisticsModel.listClasses(domainId, uidOf(this), isAdmin(this)) };
    }
  }
  class ClassReportsApiHandler extends Handler {
    async get() {
      const scope = await resolveStatisticsScope(this);
      if (scope.kind !== 'class' || !scope.classroom) throw new ValidationError('请使用 scope=class 并提供 classId');
      const domainId = trustedDomainId(this);
      this.response.type = 'application/json';
      this.response.body = { schemaVersion: 1, domainId, classId: scope.classroom.id,
        reports: await StatisticsModel.listClassReports(domainId, scope.classroom.id) };
    }
    async post() {
      const { view, ...payload } = await load(this);
      if (payload.scope.kind !== 'class' || !payload.scope.classId) throw new ValidationError('请选择班级后发布');
      const reportId = await StatisticsModel.publishClassReport(payload.domainId, payload.scope.classId, payload, uidOf(this));
      this.response.type = 'application/json';
      this.response.body = { schemaVersion: 1, domainId: payload.domainId, classId: payload.scope.classId, reportId };
    }
  }
  class PortraitHandler extends Handler {
    async post() {
      const scope = await resolveStatisticsScope(this);
      if (scope.kind !== 'student') throw new ValidationError('个人标签须选择单个学员');
      try {
        const note = String(arg(this, 'note')).trim();
        if (note.length > 1000) throw new Error('标签补充描述最多 1000 字');
        await StatisticsModel.savePortrait(trustedDomainId(this), scope.uid, portraitTags(arg(this, 'tags')), note, uidOf(this));
      } catch (error) { throw new ValidationError(safePublicError(error, '个人标签保存失败')); }
      const query: Record<string, string> = { scope: 'student', uid: String(scope.uid), classId: scope.classroom?.id || '' };
      for (const key of ['period', 'date', 'startDate', 'endDate', 'granularity', 'taskPids', 'syllabusId', 'compare', 'rankTopic']) {
        const value = String(arg(this, key));
        if (value && value.length <= 4000) query[key] = value;
      }
      this.response.redirect = `${this.url('class_summary_statistics')}?${new URLSearchParams(query)}`;
    }
  }
  class ClassSyncHandler extends Handler {
    async post() {
      const scope = await resolveStatisticsScope(this);
      if (scope.kind !== 'class' || !scope.classroom || scope.classroom.source !== 'points') throw new ValidationError('请选择积分插件班级');
      await StatisticsModel.pullPointsClass(scope.classroom, uidOf(this));
      if (String(arg(this, 'format')) === 'json') {
        this.response.type = 'application/json';
        this.response.body = { schemaVersion: 1, domainId: trustedDomainId(this), sourceClassId: scope.classroom.id,
          classId: `summary:points_${scope.classroom.id.slice('points:'.length)}` };
      } else this.response.redirect = this.url('class_summary_statistics_classes');
    }
  }
  class ClassroomsHandler extends Handler {
    async get() {
      const rows = await StatisticsModel.listClasses(trustedDomainId(this), uidOf(this), isAdmin(this));
      if (!canTeach(this) && !rows.length) throw new ForbiddenError('仅教师可管理独立班级');
      this.response.template = 'class_summary_statistics_classes.html';
      this.response.body = { classrooms: rows.map(item => ({ ...item, uidsText: item.uids.join(', '),
        canEdit: item.source === 'summary' && canManageSummaryClassroom(item, uidOf(this), isAdmin(this)), curriculumUrl: curriculumUrl(this, item),
        statsUrl: `${this.url('class_summary_statistics')}?scope=class&classId=${encodeURIComponent(item.id)}` })),
        canCreate: canTeach(this), saveUrl: this.url('class_summary_statistics_classes'), syncUrl: this.url('class_summary_statistics_sync'),
        statisticsUrl: this.url('class_summary_statistics') };
    }
    async post() {
      if (!canTeach(this)) throw new ForbiddenError('仅教师可管理独立班级');
      const domainId = trustedDomainId(this); const self = uidOf(this);
      const id = String(arg(this, 'classId'));
      const existing = id ? await StatisticsModel.getClass(domainId, id) : null;
      if (id && !existing) throw new NotFoundError('班级不存在');
      if (existing && (existing.source !== 'summary' || !canManageSummaryClassroom(existing, self, isAdmin(this)))) throw new ForbiddenError('无权修改此班级');
      try {
        const uids = statisticsUids(arg(this, 'uids'));
        const users = await HydroClassSummaryApi.user.getList(domainId, uids);
        if (uids.some(uid => !users[uid])) throw new Error('部分学员不存在或无法在当前域读取，请核对 UID');
        await StatisticsModel.saveClass(domainId, existing, String(arg(this, 'name')).trim(), uids, self);
      } catch (error) { throw new ValidationError(safePublicError(error, '班级保存失败')); }
      this.response.redirect = this.url('class_summary_statistics_classes');
    }
  }
  ctx.Route('class_summary_statistics', '/class-summary/statistics', StatisticsHandler, PERM.PERM_VIEW);
  ctx.Route('class_summary_statistics_export', '/class-summary/statistics/export', StatisticsExportHandler, PERM.PERM_VIEW);
  ctx.Route('class_summary_learning_data', '/class-summary/learning-data', LearningDataHandler, PERM.PERM_VIEW);
  ctx.Route('class_summary_statistics_api', '/class-summary/api/v1/statistics', StatisticsApiHandler, PERM.PERM_VIEW);
  ctx.Route('class_summary_statistics_classrooms_api', '/class-summary/api/v1/classrooms', ClassroomsApiHandler, PERM.PERM_VIEW);
  ctx.Route('class_summary_statistics_classes', '/class-summary/statistics/classes', ClassroomsHandler, PERM.PERM_VIEW);
  ctx.Route('class_summary_statistics_sync', '/class-summary/api/v1/classrooms/sync', ClassSyncHandler, PERM.PERM_VIEW);
  ctx.Route('class_summary_statistics_reports_api', '/class-summary/api/v1/classroom-reports', ClassReportsApiHandler, PERM.PERM_VIEW);
  ctx.Route('class_summary_practice_portrait', '/class-summary/portrait', PortraitHandler, PERM.PERM_VIEW);
}
