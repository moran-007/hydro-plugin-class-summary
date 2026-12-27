import { createHash } from 'node:crypto';
import { db, MessageModel, STATUS } from 'hydrooj';
import { buildStudentAnalyses } from './analysis';
import { DEFAULT_SOURCE_FILTERS } from './config';
import { HydroClassSummaryApi } from './hydro-api';
import { ClassSummaryModel } from './model';
import { attendancePublicationId } from './attendance-state';
import { CurriculumModel, preservePublishedCurriculum, publishedCurriculum } from './curriculum';
import { validatedSyllabusIds } from './generation-reference';
import { withKnowledgeStars } from './report-knowledge';
import type { ReportJobRunner } from './report-service';
import type { PluginConfig, ReportJob, ReportRender, StudentAnalysis, TeachingSession } from './types';

const preferences = db.collection('class_summary.attendancePreference');
const tasks = db.collection('class_summary.attendanceTask');
const publications = db.collection('class_summary.publication');
const deliveries = db.collection('class_summary.messageDelivery');
// The adapter is deliberately read-only. Points only links to the summary entry point.
const lessons = db.collection('points.classCheckin');
const ledger = db.collection('points.ledger');
const jobs = db.collection('class_summary.job');
const reportHistory = db.collection('class_summary.reportHistory');
const unwrap = (value: any) => value?.value === undefined ? value : value.value;
const idFor = (...parts: unknown[]) => createHash('sha256').update(JSON.stringify(parts)).digest('hex');
const root = (domainId: string) => `/d/${encodeURIComponent(domainId)}/class-summary`;
export const reviewUrl = (domainId: string, publicationId?: string) => `${root(domainId)}/attendance${publicationId ? `?publicationId=${encodeURIComponent(publicationId)}` : ''}`;

export function reviewHours(value: unknown): number {
  const hours = Number(value);
  if (!Number.isInteger(hours) || hours < 12 || hours > 72) throw new Error('教师审核时间须为 12～72 小时的整数');
  return hours;
}

export function lessonRange(lesson: any, now = new Date()) {
  if (!lesson.lessonStartAt || !lesson.lessonEndAt) throw new Error('请先在积分课堂设置完整的上课开始和结束时间');
  const startAt = new Date(lesson.lessonStartAt), endAt = new Date(lesson.lessonEndAt);
  if (!Number.isFinite(startAt.getTime()) || !Number.isFinite(endAt.getTime()) || endAt <= startAt) throw new Error('上课时间无效');
  if (endAt > now || (lesson.status !== 'closed' && new Date(lesson.endAt) > now)) throw new Error('下课且签到结束后才能生成完整课后总结');
  return { startAt, endAt };
}

export function reviewState(mode: ReportRender['mode'], generatedAt: Date, hours: number) {
  return mode === 'ai'
    ? { status: 'review', deadlineAt: new Date(generatedAt.getTime() + reviewHours(hours) * 3600000) }
    : { status: 'needs_action', deadlineAt: null };
}

export function emptyAttendanceAnalysis(uid: number): StudentAnalysis {
  return { uid, facts: { attempted: 0, solved: 0, submissions: 0, firstTryAccepted: 0, wa: 0, ce: 0, tle: 0,
    acRate: 0, firstTryRate: 0, averageAttempts: 0, submissionSpanMinutes: 0, activeTimeMinutes: 0 },
  activities: [], problemTraces: [], timeline: [] };
}

export class AttendanceWorkflow {
  private busy = false;
  constructor(private config: PluginConfig, private runner: ReportJobRunner) {}

  static async ensureIndexes() {
    await Promise.all([
      db.ensureIndexes(preferences, { key: { domainId: 1, teacherUid: 1 }, unique: true, name: 'teacher' }),
      db.ensureIndexes(tasks, { key: { status: 1, retryAt: 1 }, name: 'due' }),
      db.ensureIndexes(publications, { key: { status: 1, deadlineAt: 1 }, name: 'reviewDeadline' },
        { key: { domainId: 1, teacherUids: 1, updatedAt: -1 }, name: 'teacherReview' }),
      db.ensureIndexes(deliveries, { key: { sentAt: 1, leaseUntil: 1 }, name: 'pendingMessages' }),
      db.ensureIndexes(reportHistory, { key: { attendanceDeliverySynced: 1, 'attendanceDelivery.revisionAt': 1 }, name: 'attendanceDelivery',
        partialFilterExpression: { attendanceDelivery: { $exists: true } } }),
    ]);
  }

  static preference(domainId: string, teacherUid: number) { return preferences.findOne({ domainId, teacherUid }); }
  static async savePreference(domainId: string, teacherUid: number, enabled: boolean, hours: number) {
    const previous = await this.preference(domainId, teacherUid);
    await preferences.updateOne({ domainId, teacherUid }, { $set: { enabled, reviewHours: reviewHours(hours),
      enabledAt: enabled && !previous?.enabled ? new Date() : previous?.enabledAt || new Date(), updatedAt: new Date() },
    $setOnInsert: { domainId, teacherUid } }, { upsert: true });
  }
  static lesson(domainId: string, id: string) { return lessons.findOne({ domainId, _id: id }); }
  static canUseLesson(lesson: any, uid: number, admin: boolean) {
    return admin || Number(lesson.createdBy) === uid || (lesson.teacherUids || []).includes(uid);
  }
  static list(domainId: string, teacherUid: number, admin: boolean) {
    return publications.find({ domainId, ...(admin ? {} : { teacherUids: teacherUid }) }).sort({ updatedAt: -1 }).limit(100).toArray();
  }
  static taskList(domainId: string, teacherUid: number, admin: boolean) {
    return tasks.find({ domainId, ...(admin ? {} : { teacherUid }), status: 'retry' }).sort({ updatedAt: -1 }).limit(20).toArray();
  }
  static publication(domainId: string, id: string) { return publications.findOne({ domainId, _id: id }); }

  async request(domainId: string, checkinId: string, teacherUid: number, hours: number, forceRetry = false,
    selection?: { syllabusIds: string[]; profileId?: string }) {
    const lesson = await AttendanceWorkflow.lesson(domainId, checkinId);
    if (!lesson || !AttendanceWorkflow.canUseLesson(lesson, teacherUid, false)) throw new Error('无权使用此课堂签到');
    lessonRange(lesson);
    if(selection) {
      await validatedSyllabusIds(domainId,selection.syllabusIds);
      if(selection.profileId) {
        const profile=await ClassSummaryModel.getProfile(domainId,selection.profileId);
        if(!profile || profile.scope==='teacher' && profile.ownerUid!==teacherUid)throw Error('无权使用该总结模板');
      }
    }
    const sessionId = `attendance_${idFor(domainId, checkinId).slice(0, 40)}`;
    await tasks.updateOne({ _id: sessionId }, { $setOnInsert: { domainId, checkinId, teacherUid,
      reviewHours: reviewHours(hours), ...(selection?{generationSelection:selection}:{}), status: 'waiting', retryAt: new Date(0), createdAt: new Date() } }, { upsert: true });
    if (forceRetry) await tasks.updateOne({ _id: sessionId, status: 'retry', leaseUntil: { $exists: false } }, { $set: { retryAt: new Date() } });
    await this.runTask(sessionId);
    return ClassSummaryModel.getSession(domainId, sessionId);
  }

  private async runTask(id: string) {
    const now = new Date();
    const task = unwrap(await tasks.findOneAndUpdate({ _id: id, status: { $ne: 'queued' }, retryAt: { $lte: now },
      $or: [{ leaseUntil: { $exists: false } }, { leaseUntil: { $lte: now } }] },
    { $set: { leaseUntil: new Date(now.getTime() + 10 * 60000), updatedAt: now } }, { returnDocument: 'after' }));
    if (!task) return;
    try {
      const lesson = await AttendanceWorkflow.lesson(task.domainId, task.checkinId);
      if (!lesson || !AttendanceWorkflow.canUseLesson(lesson, task.teacherUid, false)) throw new Error('课堂已移除或任课教师已变更');
      const range = lessonRange(lesson);
      if (range.endAt.getTime() - range.startAt.getTime() > this.config.maxSessionHours * 3600000) throw new Error('上课时长超出总结插件限制');
      let session = await ClassSummaryModel.getSession(task.domainId, id);
      if (!session) {
        const rows = await ledger.find({ domainId: task.domainId, source: 'class_checkin', relatedId: task.checkinId }).project({ uid: 1 }).toArray();
        const uids = [...new Set<number>(rows.map((r: any) => Number(r.uid)).filter((uid: number) => Number.isSafeInteger(uid) && uid > 1))];
        if (!uids.length) throw new Error('没有已签到学员，暂未生成总结');
        const queried = await HydroClassSummaryApi.record.listInRange(task.domainId, range.startAt, range.endAt, this.config.maxRecordsPerSession);
        if (queried.truncated) throw new Error('课堂提交超过读取上限，请调整总结插件设置后重试');
        const records = queried.records.filter((r: any) => uids.includes(Number(r.uid)));
        const contests = await HydroClassSummaryApi.contest.contextsForRecords(task.domainId, records, range.startAt, range.endAt);
        const analyses = buildStudentAnalyses(records, { ...range, acceptedStatus: STATUS.STATUS_ACCEPTED,
          acceptedScoreThreshold: this.config.acceptedScoreThreshold, activeGapMinutes: this.config.activeGapMinutes,
          statusKinds: { wa: [STATUS.STATUS_WRONG_ANSWER], ce: [STATUS.STATUS_COMPILE_ERROR], tle: [STATUS.STATUS_TIME_LIMIT_EXCEEDED] },
          contests, sourceFilters: DEFAULT_SOURCE_FILTERS, trainingProblemIds: new Set(), examContestIds: new Set() });
        const users = await HydroClassSummaryApi.user.getList(task.domainId, [task.teacherUid]);
        const course = lesson.classroomId ? await CurriculumModel.settings(task.domainId, String(lesson.classroomId)) : null;
        const syllabusIds=await validatedSyllabusIds(task.domainId,task.generationSelection?.syllabusIds ?? course?.syllabusIds ?? []);
        session = { _id: id, domainId: task.domainId, title: lesson.title, className: lesson.title,
          ...(lesson.classroomId ? { classroomId: String(lesson.classroomId) } : {}),
          syllabusIds,syllabusId:syllabusIds[0]||'',syllabusSelectionConfigured:true,
          generationProfileId:task.generationSelection?.profileId || course?.generationProfileId || '',
          teacherUid: task.teacherUid, teacherName: users[task.teacherUid]?.displayName || users[task.teacherUid]?.uname || `教师 ${task.teacherUid}`,
          ...range, sourceFilters: DEFAULT_SOURCE_FILTERS, trainingProblemIds: [], examContestIds: [], candidateUids: uids, selectedUids: uids,
          temporaryInstructions: '仅依据真实课堂记录；没有提交的已签到学员只能说明未记录到提交，不得推断缺勤或学习表现。',
          status: 'analyzed', createdAt: now, updatedAt: now, attendance: { checkinId: task.checkinId, reviewHours: task.reviewHours,
            teacherUids: [...new Set<number>([task.teacherUid, ...(lesson.teacherUids || [])])] } };
        await ClassSummaryModel.saveAttendanceSession(session, uids.map(uid => analyses.find(a => a.uid === uid) || emptyAttendanceAnalysis(uid)));
      }
      // Retry in a new batch while retaining deterministic per-student job IDs.
      // A crash halfway through staging can then enqueue missing students without calling AI twice for the rest.
      const batchId = ClassSummaryModel.newId('attendance_batch');
      const profile = session.generationProfileId ? await ClassSummaryModel.getProfile(task.domainId,session.generationProfileId)
        : await ClassSummaryModel.ensureDefaultProfile(task.domainId, task.teacherUid);
      if(!profile || profile.scope==='teacher' && profile.ownerUid!==task.teacherUid)throw Error('班级默认总结模板不可用，请重新选择模板');
      const batch = { _id: batchId, domainId: task.domainId, sessionId: id, profileId: profile.profileId, profileVersion: profile.version,
        teacherUid: task.teacherUid, generationMode: 'ai' as const, total: 0, waiting: 0, processing: 0, completed: 0,
        failed: 0, duplicateSkipped: 0, cooldownSkipped: 0, status: 'waiting' as const, createdAt: now, updatedAt: now };
      const createdBatch = await ClassSummaryModel.createBatch(batch, session.selectedUids.map(uid => ({ _id: `${id}_${uid}`, batchId,
        domainId: task.domainId, sessionId: id, teacherUid: task.teacherUid, uid, profileId: profile.profileId,
        syllabusIds:session.syllabusIds||[],knowledgeTopics:session.knowledgeTopics||[],
        profileVersion: profile.version, generationMode: 'ai' as const, status: 'waiting' as const, createdAt: now, updatedAt: now })));
      if (createdBatch.total) await ClassSummaryModel.updateSession(task.domainId, id, { status: 'generating' });
      await tasks.updateOne({ _id: id }, { $set: { status: 'queued', updatedAt: new Date() }, $unset: { leaseUntil: '', error: '' } });
      this.runner.notify();
    } catch (error) {
      await this.queueMessage(`task-error:${id}:${(error as Error).message}`, [task.teacherUid],
        `课堂 ${task.checkinId} 的课后总结暂未生成：${String((error as Error).message).slice(0, 300)}\n请检查课堂或 AI 总结设置。${reviewUrl(task.domainId)}`);
      await tasks.updateOne({ _id: id }, { $set: { status: 'retry', error: String((error as Error).message).slice(0, 300),
        retryAt: new Date(Date.now() + 10 * 60000), updatedAt: new Date() }, $unset: { leaseUntil: '' } });
    }
  }

  async onGenerated(report: ReportRender, job: ReportJob) {
    const session = await ClassSummaryModel.getSession(job.domainId, job.sessionId);
    if (!session?.attendance || session.externalSource) return;
    await preservePublishedCurriculum(session, job.uid);
    const id = attendancePublicationId(job.domainId, job.sessionId, job.uid);
    const state = reviewState(report.mode, new Date(report.updatedAt), session.attendance.reviewHours);
    try {
      await publications.updateOne({ _id: id, $or: [{ revisionAt: { $lt: job.createdAt } }, { revisionAt: { $exists: false } },
        { revisionAt: job.createdAt, sourceJobId: { $lt: job._id } },
        { sourceJobId: job._id, status: 'generating' }] },
        { $set: { domainId: job.domainId, sessionId: job.sessionId, uid: job.uid, teacherUid: session.teacherUid,
          teacherUids: session.attendance.teacherUids, title: session.title, report, sourceJobId: job._id,
          revisionAt: job.createdAt, ...state, updatedAt: new Date() }, $unset: { publishedAt: '', publishedBy: '', messagesQueued: '' } }, { upsert: true });
    } catch (error: any) { if (error?.code !== 11000) throw error; }
    const current = await AttendanceWorkflow.publication(job.domainId, id);
    if (current?.sourceJobId !== job._id) {
      await reportHistory.updateOne({ domainId: job.domainId, sourceJobId: job._id }, { $set: { attendanceDeliverySynced: true } });
      return;
    }
    // Stable outbox IDs prevent repeated reminders on job recovery.
    const message = report.mode === 'ai' ? `《${session.title}》学员 ${job.uid} 的 AI 总结已生成，请在 ${session.attendance.reviewHours} 小时内审核；到期自动发布。`
      : `《${session.title}》学员 ${job.uid} 仅生成了本地总结${report.mode === 'local-fallback' ? '（AI 生成失败）' : ''}，不会自动发布。请重新生成 AI 总结或查看后手动发布。`;
    await this.queueMessage(`review:${job._id}`, session.attendance.teacherUids, `${message}\n${reviewUrl(job.domainId, id)}`);
    await reportHistory.updateOne({ domainId: job.domainId, sourceJobId: job._id }, { $set: { attendanceDeliverySynced: true } });
  }

  async publish(domainId: string, id: string, sourceJobId: string, actorUid?: number) {
    const item = await AttendanceWorkflow.publication(domainId, id);
    if (!item || item.sourceJobId !== sourceJobId) throw new Error('总结版本已变化，请刷新后审核');
    if (await jobs.findOne({ domainId, sessionId: item.sessionId, uid: item.uid, createdAt: { $gt: item.revisionAt },
      status: { $in: ['staging', 'waiting', 'processing', 'failed'] } })) throw new Error('有更新的生成任务，请先处理生成结果');
    const condition = actorUid ? { status: { $in: ['review', 'needs_action'] } }
      : { status: 'review', 'report.mode': 'ai', deadlineAt: { $lte: new Date() } };
    const envelope = { sourceJobId, uid: item.uid, teacherUids: item.teacherUids, title: item.title, report: item.report };
    const session = await ClassSummaryModel.getSession(domainId, item.sessionId);
    const observation = session ? await ClassSummaryModel.getObservation(domainId, item.sessionId, item.uid) : null;
    const publishedAt = new Date();
    const result = await publications.updateOne({ domainId, _id: id, sourceJobId, ...condition },
      { $set: { status: 'published', publishedAt, publishedBy: actorUid || 0, updatedAt: publishedAt,
        ...(session ? { curriculumPublication: publishedCurriculum(item.report, session, observation?.knowledge || [], publishedAt) } : {}) },
        $push: { pendingPublications: envelope } });
    if (!result.modifiedCount) {
      if (item.status === 'published') return;
      throw new Error('总结正在重新生成或版本已变化，请刷新后处理');
    }
    await this.queuePublished(envelope);
    await publications.updateOne({ domainId, _id: id }, { $pull: { pendingPublications: { sourceJobId } } });
  }

  private async queueMessage(key: string, recipients: number[], content: string) {
    for (const uid of new Set(recipients)) {
      if (!Number.isSafeInteger(uid) || uid <= 1) continue;
      await deliveries.updateOne({ _id: idFor(key, uid) }, { $setOnInsert: { uid, content, createdAt: new Date() } }, { upsert: true });
    }
  }
  private async queuePublished(item: any) {
    if (!item?.report) return;
    await this.queueMessage(`published:${item.sourceJobId}`, [item.uid, ...item.teacherUids],
      `《${item.title}》课后总结 · 学员 ${item.uid}\n${withKnowledgeStars(item.report)}`);
  }

  async tick() {
    if (this.busy) return;
    this.busy = true;
    try {
      // A saved report is sufficient to resume review/reminders even if the worker exited before its callback.
      for (const report of await reportHistory.find({ attendanceDelivery: { $exists: true }, attendanceDeliverySynced: { $ne: true } }).limit(100).toArray()) {
        await this.onGenerated(report, { _id: report.sourceJobId, domainId: report.domainId, sessionId: report.sessionId,
          uid: report.uid, createdAt: new Date(report.attendanceDelivery.revisionAt) } as ReportJob);
      }
      const settings = await preferences.find({ enabled: true }).toArray();
      for (const pref of settings) {
        const due = await lessons.find({ domainId: pref.domainId, lessonEndAt: { $gte: pref.enabledAt, $lte: new Date() },
          $or: [{ createdBy: pref.teacherUid }, { teacherUids: pref.teacherUid }] }).toArray();
        for (const lesson of due) {
          const owners = settings.filter((p: any) => p.domainId === pref.domainId && new Date(p.enabledAt) <= new Date(lesson.lessonEndAt)
            && AttendanceWorkflow.canUseLesson(lesson, p.teacherUid, false));
          owners.sort((a: any, b: any) => Number(b.teacherUid === lesson.createdBy) - Number(a.teacherUid === lesson.createdBy) || a.teacherUid - b.teacherUid);
          if (owners[0]?.teacherUid !== pref.teacherUid) continue;
          try { lessonRange(lesson); } catch { continue; }
          await this.request(pref.domainId, String(lesson._id), pref.teacherUid, pref.reviewHours);
        }
      }
      for (const task of await tasks.find({ status: { $ne: 'queued' }, retryAt: { $lte: new Date() } }).limit(50).toArray()) await this.runTask(task._id);
      for (const item of await publications.find({ status: 'generating' }).limit(100).toArray()) {
        const currentJob = await jobs.findOne({ _id: item.sourceJobId, domainId: item.domainId });
        if (currentJob?.status !== 'failed' && (currentJob || new Date(item.revisionAt).getTime() > Date.now() - 10 * 60000)) continue;
        await publications.updateOne({ _id: item._id, sourceJobId: item.sourceJobId, status: 'generating' },
          { $set: { status: 'generation_failed', updatedAt: new Date() } });
        await this.queueMessage(`failed:${item.sourceJobId}`, item.teacherUids,
          `《${item.title}》学员 ${item.uid} 的总结生成失败，请重新生成。${reviewUrl(item.domainId)}`);
      }
      for (const item of await publications.find({ status: 'review', deadlineAt: { $lte: new Date() }, 'report.mode': 'ai' }).limit(100).toArray()) {
        try { await this.publish(item.domainId, item._id, item.sourceJobId); } catch (error) { console.warn('[class-summary] publication deferred:', (error as Error).message); }
      }
      // Publish and its immutable message envelope are committed in the same document.
      // A newer generation cannot erase a publication waiting for outbox persistence.
      for (const item of await publications.find({ 'pendingPublications.0': { $exists: true } }).limit(100).toArray()) {
        for (const envelope of item.pendingPublications) {
          await this.queuePublished(envelope);
          await publications.updateOne({ _id: item._id }, { $pull: { pendingPublications: { sourceJobId: envelope.sourceJobId } } });
        }
      }
      for (let count = 0; count < 100; count++) {
        const now = new Date();
        const item = unwrap(await deliveries.findOneAndUpdate({ sentAt: { $exists: false },
          $or: [{ leaseUntil: { $exists: false } }, { leaseUntil: { $lte: now } }] },
        { $set: { leaseUntil: new Date(now.getTime() + 60000) } }, { returnDocument: 'after' }));
        if (!item) break;
        try {
          await MessageModel.send(1, item.uid, item.content, MessageModel.FLAG_UNREAD || 1);
          await deliveries.updateOne({ _id: item._id }, { $set: { sentAt: new Date() }, $unset: { error: '' } });
        } catch {
          await deliveries.updateOne({ _id: item._id }, { $set: { error: '站内消息发送失败，将自动重试', leaseUntil: new Date(Date.now() + 5 * 60000) } });
        }
      }
    } finally { this.busy = false; }
  }

  start(ctx: any) {
    const tick = () => void this.tick().catch(error => console.warn('[class-summary] attendance workflow:', error));
    tick();
    ctx.effect(() => ctx.setInterval(tick, 30000));
  }
}
