import { db, nanoid } from 'hydrooj';
import { settledSessionStatus } from './job-state';
import { generationCooldownCutoff, generationLockId } from './rate-limit';
import { buildReportUpsertUpdate } from './report';
import { SUMMARY_KINDS } from './summary-kinds';
import { holdAttendancePublication } from './attendance-state';
import type {
  AiSettings,
  ReportBatch,
  ReportJob,
  ReportProfile,
  ReportRender,
  PeriodicSummaryRender,
  StudentAnalysis,
  StudentAnalysisSnapshot,
  TeacherObservation,
  TeachingSession,
} from './types';

const sessionColl = db.collection('class_summary.session');
const snapshotColl = db.collection('class_summary.snapshot');
const observationColl = db.collection('class_summary.observation');
const profileColl = db.collection('class_summary.profile');
const reportColl = db.collection('class_summary.report');
const reportHistoryColl = db.collection('class_summary.reportHistory');
const aiSettingsColl = db.collection('class_summary.aiSettings');
const batchColl = db.collection('class_summary.batch');
const jobColl = db.collection('class_summary.job');
const generationLockColl = db.collection('class_summary.generationLock');
const periodicSummaryColl = db.collection('class_summary.periodicSummary');

function documentFromFindOneAndUpdate(value: any) {
  return value?.value === undefined ? value : value.value;
}

export class ClassSummaryModel {
  static newId(prefix: string) {
    return `${prefix}_${nanoid()}`;
  }

  static async ensureIndexes() {
    await Promise.all([
      db.ensureIndexes(
        sessionColl,
        { key: { domainId: 1, startAt: -1 }, name: 'domainStart' },
        { key: { domainId: 1, teacherUid: 1, startAt: -1 }, name: 'teacherStart' },
      ),
      db.ensureIndexes(
        snapshotColl,
        { key: { domainId: 1, sessionId: 1, uid: 1 }, unique: true, name: 'sessionStudent' },
      ),
      db.ensureIndexes(
        observationColl,
        { key: { domainId: 1, sessionId: 1, uid: 1 }, unique: true, name: 'sessionStudentObservation' },
      ),
      db.ensureIndexes(
        profileColl,
        { key: { domainId: 1, profileId: 1, version: 1 }, unique: true, name: 'profileVersion' },
        { key: { domainId: 1, scope: 1, ownerUid: 1, createdAt: -1 }, name: 'availableProfiles' },
      ),
      db.ensureIndexes(
        reportColl,
        { key: { domainId: 1, sessionId: 1, uid: 1, profileId: 1, profileVersion: 1 }, unique: true, name: 'studentProfileReport' },
        { key: { domainId: 1, sessionId: 1, createdAt: -1 }, name: 'sessionReports' },
      ),
      db.ensureIndexes(
        reportHistoryColl,
        { key: { domainId: 1, sourceJobId: 1 }, unique: true, name: 'sourceJob' },
        { key: { domainId: 1, sessionId: 1, uid: 1, createdAt: -1 }, name: 'studentHistory' },
      ),
      db.ensureIndexes(aiSettingsColl, { key: { domainId: 1 }, unique: true, name: 'domainSettings' }),
      db.ensureIndexes(batchColl, { key: { domainId: 1, sessionId: 1, createdAt: -1 }, name: 'sessionBatches' }),
      db.ensureIndexes(
        jobColl,
        { key: { batchId: 1, uid: 1 }, unique: true, name: 'batchStudent' },
        { key: { status: 1, createdAt: 1 }, name: 'queue' },
      ),
      db.ensureIndexes(
        generationLockColl,
        { key: { lastGeneratedAt: 1 }, expireAfterSeconds: 7 * 24 * 60 * 60, name: 'generationLockExpiry' },
      ),
      db.ensureIndexes(
        periodicSummaryColl,
        { key: { domainId: 1, teacherUid: 1, createdAt: -1 }, name: 'teacherHistory' },
        { key: { domainId: 1, uid: 1, periodStart: -1 }, name: 'studentPeriods' },
      ),
    ]);
  }

  static async createSession(session: TeachingSession, analyses: StudentAnalysis[]) {
    await sessionColl.insertOne(session);
    if (analyses.length) {
      const generatedAt = new Date();
      await snapshotColl.insertMany(analyses.map((analysis) => ({
        ...analysis,
        _id: ClassSummaryModel.newId('snapshot'),
        domainId: session.domainId,
        sessionId: session._id,
        generatedAt,
        generatorVersion: 1,
      } satisfies StudentAnalysisSnapshot)));
    }
    return session;
  }

  // The source identity is deterministic, so interrupted imports can safely finish snapshots before making the session visible.
  static async saveAttendanceSession(session: TeachingSession, analyses: StudentAnalysis[]) {
    for (const analysis of analyses) {
      await snapshotColl.updateOne({ domainId: session.domainId, sessionId: session._id, uid: analysis.uid }, {
        $setOnInsert: { ...analysis, _id: ClassSummaryModel.newId('snapshot'), domainId: session.domainId,
          sessionId: session._id, generatedAt: new Date(), generatorVersion: 1 },
      }, { upsert: true });
    }
    await sessionColl.updateOne({ _id: session._id, domainId: session.domainId }, { $setOnInsert: session }, { upsert: true });
  }

  static getSession(domainId: string, id: string): Promise<TeachingSession | null> {
    return sessionColl.findOne({ domainId, _id: id });
  }

  static listSessions(domainId: string, limit = 50, teacherUid?: number): Promise<TeachingSession[]> {
    return sessionColl.find({ domainId, ...(teacherUid ? { teacherUid } : {}) }).sort({ startAt: -1 }).limit(limit).toArray();
  }

  static listSessionsInRange(domainId: string, startAt: Date, endAt: Date, teacherUid?: number): Promise<TeachingSession[]> {
    return sessionColl.find({
      domainId,
      externalSource: { $exists: false },
      startAt: { $gte: startAt, $lte: endAt },
      ...(teacherUid ? { teacherUid } : {}),
    }).sort({ startAt: 1 }).limit(2000).toArray();
  }

  static async updateSession(domainId: string, id: string, patch: Partial<TeachingSession>) {
    return sessionColl.findOneAndUpdate(
      { domainId, _id: id },
      { $set: { ...patch, updatedAt: new Date() } },
      { returnDocument: 'after' },
    );
  }

  static listSnapshots(domainId: string, sessionId: string): Promise<StudentAnalysisSnapshot[]> {
    return snapshotColl.find({ domainId, sessionId }).sort({ uid: 1 }).toArray();
  }

  static listSnapshotsForSessions(domainId: string, sessionIds: string[]): Promise<StudentAnalysisSnapshot[]> {
    if (!sessionIds.length) return Promise.resolve([]);
    return snapshotColl.find({ domainId, sessionId: { $in: sessionIds } }).sort({ generatedAt: 1 }).toArray();
  }

  static getSnapshot(domainId: string, sessionId: string, uid: number): Promise<StudentAnalysisSnapshot | null> {
    return snapshotColl.findOne({ domainId, sessionId, uid });
  }

  static async saveObservation(domainId: string, sessionId: string, uid: number, observation: TeacherObservation, updatedBy: number) {
    const updatedAt = new Date();
    await observationColl.updateOne(
      { domainId, sessionId, uid },
      { $set: { ...observation, updatedAt, updatedBy }, $setOnInsert: { createdAt: updatedAt } },
      { upsert: true },
    );
    return observationColl.findOne({ domainId, sessionId, uid });
  }

  static getObservation(domainId: string, sessionId: string, uid: number) {
    return observationColl.findOne({ domainId, sessionId, uid });
  }

  static async listObservations(domainId: string, sessionId: string) {
    const rows = await observationColl.find({ domainId, sessionId }).toArray();
    return Object.fromEntries(rows.map((row: any) => [Number(row.uid), row]));
  }

  static listObservationsForSessions(domainId: string, sessionIds: string[]): Promise<any[]> {
    if (!sessionIds.length) return Promise.resolve([]);
    return observationColl.find({ domainId, sessionId: { $in: sessionIds } }).sort({ updatedAt: 1 }).toArray();
  }

  static async ensureDefaultProfile(domainId: string, createdBy: number) {
    for(const kind of ['homework','contest','training'] as const){const preset=SUMMARY_KINDS[kind];await profileColl.updateOne({domainId,profileId:preset.profileId,version:1},{$setOnInsert:{profileId:preset.profileId,domainId,name:preset.label+' · 标准反馈',scope:'institution',audience:'parent',sections:['overall','completion','knowledge','weakness','advice'],tone:['professional','natural'],minLength:150,maxLength:400,avoidTerms:[],instructions:preset.instructions,version:1,createdAt:new Date(),createdBy}},{upsert:true});}
    const existing = await this.getProfile(domainId, 'institution-parent-default');
    if (existing) return existing as ReportProfile;
    const profile: ReportProfile = {
      profileId: 'institution-parent-default',
      domainId,
      name: '标准家长课后反馈',
      scope: 'institution',
      audience: 'parent',
      sections: ['overall', 'completion', 'knowledge', 'weakness', 'observation', 'advice'],
      tone: ['professional', 'natural', 'encouraging'],
      minLength: 150,
      maxLength: 300,
      avoidTerms: ['AI分析认为', '过度表扬'],
      instructions: '先写优点，再写具体不足，最后给出可执行建议；不要堆砌评测术语。',
      version: 1,
      createdAt: new Date(),
      createdBy,
    };
    await profileColl.updateOne(
      { domainId, profileId: profile.profileId, version: 1 },
      { $setOnInsert: profile },
      { upsert: true },
    );
    return profile;
  }

  static async listProfiles(domainId: string, uid: number): Promise<ReportProfile[]> {
    const rows = await profileColl.find({
      domainId,
      $or: [{ scope: 'institution' }, { scope: 'teacher', ownerUid: uid }],
    }).sort({ profileId: 1, version: -1 }).toArray();
    const latest = new Map<string, ReportProfile>();
    for (const row of rows as ReportProfile[]) if (!latest.has(row.profileId)) latest.set(row.profileId, row);
    return [...latest.values()].sort((left, right) => left.name.localeCompare(right.name, 'zh-CN'));
  }

  static async getProfile(domainId: string, profileId: string, version?: number): Promise<ReportProfile | null> {
    const query = { domainId, profileId, ...(version ? { version } : {}) };
    return profileColl.find(query).sort({ version: -1 }).limit(1).next();
  }

  static async addProfileVersion(profile: Omit<ReportProfile, 'version' | 'createdAt'>) {
    const latest = await ClassSummaryModel.getProfile(profile.domainId, profile.profileId);
    const next: ReportProfile = {
      ...profile,
      version: Number(latest?.version || 0) + 1,
      createdAt: new Date(),
    };
    await profileColl.insertOne(next);
    return next;
  }

  static getAiSettings(domainId: string): Promise<AiSettings | null> {
    return aiSettingsColl.findOne({ domainId });
  }

  static async saveAiSettings(settings: AiSettings) {
    await aiSettingsColl.updateOne(
      { domainId: settings.domainId },
      { $set: settings },
      { upsert: true },
    );
    return settings;
  }

  static async saveReport(report: ReportRender) {
    const currentKey = {
      domainId: report.domainId,
      sessionId: report.sessionId,
      uid: report.uid,
      profileId: report.profileId,
      profileVersion: report.profileVersion,
    };
    const existing = await reportColl.findOne(currentKey) as ReportRender | null;
    if (existing && existing.sourceJobId !== report.sourceJobId) {
      const historical = {
        ...existing,
        sourceJobId: existing.sourceJobId || `legacy:${existing._id}`,
      };
      await reportHistoryColl.updateOne(
        { domainId: historical.domainId, sourceJobId: historical.sourceJobId },
        { $setOnInsert: historical },
        { upsert: true },
      );
    }
    await reportColl.updateOne(
      currentKey,
      buildReportUpsertUpdate(report),
      { upsert: true },
    );
    await reportHistoryColl.updateOne(
      { domainId: report.domainId, sourceJobId: report.sourceJobId },
      { $setOnInsert: report },
      { upsert: true },
    );
    return reportColl.findOne({
      domainId: report.domainId,
      sessionId: report.sessionId,
      uid: report.uid,
      profileId: report.profileId,
      profileVersion: report.profileVersion,
    });
  }

  static listReports(domainId: string, sessionId: string, uid?: number): Promise<ReportRender[]> {
    const query = { domainId, sessionId, ...(uid ? { uid } : {}) };
    return Promise.all([
      reportHistoryColl.find(query).sort({ createdAt: -1 }).toArray(),
      reportColl.find(query).sort({ updatedAt: -1 }).toArray(),
    ]).then(([history, latest]) => {
      const seen = new Set(history.map((item: any) => String(item.sourceJobId)));
      return [...history, ...latest.filter((item: any) => !seen.has(String(item.sourceJobId)))]
        .sort((left: any, right: any) => new Date(right.createdAt).getTime() - new Date(left.createdAt).getTime()) as ReportRender[];
    });
  }

  static listCurrentReportsForSessions(domainId: string, sessionIds: string[], uid: number): Promise<ReportRender[]> {
    if (!sessionIds.length) return Promise.resolve([]);
    return reportColl.find({ domainId, sessionId: { $in: sessionIds }, uid }).sort({ updatedAt: 1 }).toArray();
  }

  static async reportsForJobs(domainId: string, sourceJobIds: string[]): Promise<Record<string, ReportRender>> {
    if (!sourceJobIds.length) return {};
    const query = { domainId, sourceJobId: { $in: sourceJobIds } };
    const [history, latest] = await Promise.all([
      reportHistoryColl.find(query).toArray(),
      reportColl.find(query).toArray(),
    ]);
    return Object.fromEntries([...latest, ...history].map((item: any) => [String(item.sourceJobId), item]));
  }

  static getReport(domainId: string, sessionId: string, uid: number, profileId: string, profileVersion: number): Promise<ReportRender | null> {
    return reportColl.findOne({ domainId, sessionId, uid, profileId, profileVersion });
  }

  static async createBatch(
    batch: ReportBatch,
    jobs: ReportJob[],
    rateLimit: { enabled: boolean; cooldownMinutes: number; now: Date } = { enabled: false, cooldownMinutes: 0, now: new Date() },
  ) {
    const initial: ReportBatch = {
      ...batch,
      total: 0,
      waiting: 0,
      processing: 0,
      completed: 0,
      failed: 0,
      duplicateSkipped: 0,
      cooldownSkipped: 0,
      status: 'waiting',
    };
    await batchColl.insertOne(initial);
    let inserted = 0;
    let duplicateSkipped = 0;
    let cooldownSkipped = 0;
    const reservations: Array<{ id: string; previous: any }> = [];
    try {
      for (const job of jobs) {
        try {
          await jobColl.insertOne({ ...job, status: 'staging' });
        } catch (error: any) {
          if (Number(error?.code) !== 11000) throw error;
          duplicateSkipped += 1;
          continue;
        }
        if (rateLimit.enabled && rateLimit.cooldownMinutes > 0) {
          const id = generationLockId(job.domainId, job.sessionId, job.uid);
          try {
            const result = await generationLockColl.findOneAndUpdate(
              {
                _id: id,
                $or: [
                  { lastGeneratedAt: { $lte: generationCooldownCutoff(rateLimit.now, rateLimit.cooldownMinutes) } },
                  { lastGeneratedAt: { $exists: false } },
                ],
              },
              {
                $set: {
                  domainId: job.domainId,
                  sessionId: job.sessionId,
                  uid: job.uid,
                  lastGeneratedAt: rateLimit.now,
                  lastBatchId: batch._id,
                },
              },
              { upsert: true, returnDocument: 'before' },
            );
            reservations.push({ id, previous: documentFromFindOneAndUpdate(result) });
          } catch (error: any) {
            if (Number(error?.code) !== 11000) throw error;
            await jobColl.deleteOne({ _id: job._id, batchId: batch._id, status: 'staging' });
            cooldownSkipped += 1;
            continue;
          }
        }
        inserted += 1;
      }
      const status = inserted ? 'waiting' : 'completed';
      if (inserted) {
        const session = await ClassSummaryModel.getSession(batch.domainId, batch.sessionId);
        if (session?.attendance) {
          const stagedJobs = await jobColl.find({ batchId: batch._id, status: 'staging' }).toArray();
          for (const job of stagedJobs) await holdAttendancePublication(session, job);
        }
      }
      await batchColl.updateOne(
        { _id: batch._id },
        { $set: { total: inserted, waiting: inserted, duplicateSkipped, cooldownSkipped, status, updatedAt: new Date() } },
      );
      if (inserted) await jobColl.updateMany({ batchId: batch._id, status: 'staging' }, { $set: { status: 'waiting', updatedAt: new Date() } });
      return { ...initial, total: inserted, waiting: inserted, duplicateSkipped, cooldownSkipped, status } as ReportBatch;
    } catch (error) {
      await jobColl.deleteMany({ batchId: batch._id });
      await batchColl.deleteOne({ _id: batch._id });
      for (const reservation of reservations.reverse()) {
        if (reservation.previous) {
          await generationLockColl.replaceOne(
            { _id: reservation.id, lastBatchId: batch._id },
            reservation.previous,
          );
        } else {
          await generationLockColl.deleteOne({ _id: reservation.id, lastBatchId: batch._id });
        }
      }
      throw error;
    }
  }

  static getBatch(domainId: string, batchId: string): Promise<ReportBatch | null> {
    return batchColl.findOne({ domainId, _id: batchId });
  }

  static listBatches(domainId: string, limit = 100, teacherUid?: number): Promise<ReportBatch[]> {
    return batchColl.find({ domainId, ...(teacherUid ? { teacherUid } : {}) })
      .sort({ createdAt: -1 }).limit(limit).toArray();
  }

  static listSessionBatches(domainId: string, sessionId: string, limit = 10): Promise<ReportBatch[]> {
    return batchColl.find({ domainId, sessionId }).sort({ createdAt: -1 }).limit(limit).toArray();
  }

  static listJobs(batchId: string): Promise<ReportJob[]> {
    return jobColl.find({ batchId }).sort({ uid: 1 }).toArray();
  }

  static async claimNextJob(excludedTeacherUids: number[] = []): Promise<ReportJob | null> {
    const result = await jobColl.findOneAndUpdate(
      { status: 'waiting', ...(excludedTeacherUids.length ? { teacherUid: { $nin: excludedTeacherUids } } : {}) },
      { $set: { status: 'processing', startedAt: new Date(), updatedAt: new Date() } },
      { sort: { createdAt: 1 }, returnDocument: 'after' },
    );
    const job = documentFromFindOneAndUpdate(result) as ReportJob | null;
    if (job) {
      await batchColl.updateOne(
        { _id: job.batchId },
        { $set: { status: 'processing', updatedAt: new Date() }, $inc: { waiting: -1, processing: 1 } },
      );
    }
    return job;
  }

  static async finishJob(job: ReportJob, error?: string) {
    const succeeded = !error;
    const now = new Date();
    await jobColl.updateOne(
      { _id: job._id },
      { $set: { status: succeeded ? 'completed' : 'failed', error: error || '', finishedAt: now, updatedAt: now } },
    );
    await batchColl.updateOne(
      { _id: job.batchId },
      {
        $set: { updatedAt: now },
        $inc: { processing: -1, [succeeded ? 'completed' : 'failed']: 1 },
      },
    );
    const batch = await batchColl.findOne({ _id: job.batchId }) as ReportBatch | null;
    if (batch && batch.waiting === 0 && batch.processing === 0) {
      await batchColl.updateOne(
        { _id: batch._id },
        { $set: { status: batch.failed ? 'partial' : 'completed', updatedAt: new Date() } },
      );
      const [activeJob, failedJob] = await Promise.all([
        jobColl.findOne({
          domainId: batch.domainId,
          sessionId: batch.sessionId,
          status: { $in: ['staging', 'waiting', 'processing'] },
        }),
        jobColl.findOne({ domainId: batch.domainId, sessionId: batch.sessionId, status: 'failed' }),
      ]);
      await sessionColl.updateOne(
        { domainId: batch.domainId, _id: batch.sessionId },
        { $set: { status: settledSessionStatus(Boolean(activeJob), Boolean(failedJob)), updatedAt: new Date() } },
      );
    }
  }

  static async recoverStaleJobs(staleBefore: Date) {
    const staging = await jobColl.find({ status: 'staging' }).toArray();
    const stagingByBatch = new Map<string, number>();
    for (const row of staging) stagingByBatch.set(String(row.batchId), (stagingByBatch.get(String(row.batchId)) || 0) + 1);
    for (const [batchId, count] of stagingByBatch) {
      await batchColl.updateOne(
        { _id: batchId },
        { $set: { total: count, waiting: count, status: 'waiting', updatedAt: new Date() } },
      );
      await jobColl.updateMany({ batchId, status: 'staging' }, { $set: { status: 'waiting', updatedAt: new Date() } });
    }
    const rows = await jobColl.find({ status: 'processing', startedAt: { $lt: staleBefore } }).toArray();
    if (!rows.length) return staging.length;
    await jobColl.updateMany(
      { _id: { $in: rows.map((row: any) => row._id) } },
      { $set: { status: 'waiting', updatedAt: new Date() }, $unset: { startedAt: '' } },
    );
    const byBatch = new Map<string, number>();
    for (const row of rows) byBatch.set(String(row.batchId), (byBatch.get(String(row.batchId)) || 0) + 1);
    for (const [batchId, count] of byBatch) {
      await batchColl.updateOne({ _id: batchId }, { $inc: { waiting: count, processing: -count }, $set: { status: 'waiting', updatedAt: new Date() } });
    }
    return staging.length + rows.length;
  }

  static async savePeriodicSummary(summary: PeriodicSummaryRender) {
    await periodicSummaryColl.insertOne(summary);
    return summary;
  }

  static getPeriodicSummary(domainId: string, id: string): Promise<PeriodicSummaryRender | null> {
    return periodicSummaryColl.findOne({ domainId, _id: id });
  }

  static listPeriodicSummaries(domainId: string, limit = 50, teacherUid?: number): Promise<PeriodicSummaryRender[]> {
    return periodicSummaryColl.find({ domainId, ...(teacherUid ? { teacherUid } : {}) })
      .sort({ createdAt: -1 }).limit(limit).toArray();
  }
}
