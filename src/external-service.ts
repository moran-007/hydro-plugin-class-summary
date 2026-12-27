import { db, STATUS, STATUS_TEXTS } from 'hydrooj';
import { normalizeCodeSampleSettings } from './code-sampling';
import { DEFAULT_SOURCE_FILTERS } from './config';
import { decryptApiKey, encryptApiKey } from './credentials';
import { safePublicError } from './errors';
import { collectExternalData, discoverExternalStudents, ExternalHydroClient } from './external-source';
import type { ExternalConnection, ExternalRequest, ExternalStudentDiscovery } from './external-source';
import { ClassSummaryModel } from './model';
import { TeachingModel } from './teaching-model';
import type { CodeSampleSettings, CourseSyllabus, PluginConfig, SourceCodeSample, TeachingSession } from './types';
export { externalOriginalUidForDisplay, externalSessionUsers } from './external-source';

const settingsColl = db.collection('class_summary.externalSettings');
const importsColl = db.collection('class_summary.externalImport');
const evidenceColl = db.collection('class_summary.externalEvidence');

export interface ExternalSettings extends ExternalConnection {
  domainId: string; ownerUid: number; updatedAt: Date;
}
export interface ExternalImport {
  _id: string; domainId: string; ownerUid: number; state: 'waiting' | 'processing' | 'completed' | 'failed';
  kind?: 'discovery' | 'import';
  message: string; query: ExternalRequest; createdAt: Date; updatedAt: Date;
  connection?: ExternalConnection; activeKey?: string; sampleSettings: CodeSampleSettings;
  syllabusIds?: string[]; syllabusTitles?: string[];
  syllabusId?: string; syllabusTitle?: string;
  discovery?: ExternalStudentDiscovery; discoveryId?: string;
  sessionId?: string; recordCount?: number; candidateCount?: number; studentCount?: number;
}

export function encryptExternalPassword(password: string, secret: string) {
  if (!password || password.length > 1000) throw new Error('外站密码不能为空且不得超过 1000 字符');
  return encryptApiKey(Buffer.from(password, 'utf8').toString('base64'), secret);
}
export function decryptExternalPassword(value: string, secret: string) {
  return Buffer.from(decryptApiKey(value, secret), 'base64').toString('utf8');
}

export const ExternalModel = {
  async ensureIndexes() {
    await Promise.all([
      db.ensureIndexes(settingsColl, { key: { domainId: 1, ownerUid: 1 }, unique: true, name: 'externalOwner' }),
      db.ensureIndexes(importsColl,
        { key: { activeKey: 1 }, unique: true, sparse: true, name: 'oneActiveImport' },
        { key: { domainId: 1, ownerUid: 1, createdAt: -1 }, name: 'externalHistory' }),
      db.ensureIndexes(evidenceColl, { key: { domainId: 1, sessionId: 1, uid: 1 }, unique: true, name: 'externalStudent' }),
    ]);
  },
  getSettings(domainId: string, ownerUid: number): Promise<ExternalSettings | null> { return settingsColl.findOne({ domainId, ownerUid }); },
  saveSettings(settings: ExternalSettings) {
    return settingsColl.updateOne({ domainId: settings.domainId, ownerUid: settings.ownerUid }, { $set: settings }, { upsert: true });
  },
  forgetSettings(domainId: string, ownerUid: number) { return settingsColl.deleteOne({ domainId, ownerUid }); },
  getImport(domainId: string, id: string): Promise<ExternalImport | null> { return importsColl.findOne({ domainId, _id: id }); },
  listImports(domainId: string, ownerUid: number): Promise<ExternalImport[]> {
    return importsColl.find({ domainId, ownerUid }).project({ connection: 0, discovery: 0 }).sort({ createdAt: -1 }).limit(20).toArray();
  },
  async enqueueDiscovery(domainId: string, ownerUid: number, connection: ExternalConnection, query: ExternalRequest,
    sampleSettings: CodeSampleSettings, syllabuses: Array<Pick<CourseSyllabus, '_id' | 'title'>> = []) {
    const now = new Date();
    const job: ExternalImport = {
      _id: ClassSummaryModel.newId('external_names'), domainId, ownerUid, kind: 'discovery', connection, query, sampleSettings,
      syllabusIds:syllabuses.map(item=>item._id),syllabusTitles:syllabuses.map(item=>item.title),
      syllabusId: syllabuses[0]?._id, syllabusTitle: syllabuses[0]?.title,
      state: 'waiting', activeKey: `${domainId}:${ownerUid}`, message: '等待读取学员名单；不会读取源码或调用 AI', createdAt: now, updatedAt: now,
    };
    try { await importsColl.insertOne(job); } catch (error: any) {
      if (error?.code === 11000) throw new Error('已有外部读取任务在执行，请先查看当前任务');
      throw error;
    }
    return job;
  },
  async enqueue(domainId: string, ownerUid: number, connection: ExternalConnection, query: ExternalRequest,
    sampleSettings: CodeSampleSettings, syllabuses: Array<Pick<CourseSyllabus, '_id' | 'title'>> = [], discoveryId?: string) {
    if (!query.uids.length) throw new Error('请先读取名单并至少选择一名学员');
    const now = new Date();
    const job: ExternalImport = {
      _id: ClassSummaryModel.newId('external'), domainId, ownerUid, kind: 'import', connection, query, sampleSettings, discoveryId,
      syllabusIds:syllabuses.map(item=>item._id),syllabusTitles:syllabuses.map(item=>item.title),
      syllabusId: syllabuses[0]?._id, syllabusTitle: syllabuses[0]?.title,
      state: 'waiting', activeKey: `${domainId}:${ownerUid}`, message: '等待后台只读采集，不调用 AI', createdAt: now, updatedAt: now,
    };
    try { await importsColl.insertOne(job); } catch (error: any) {
      if (error?.code === 11000) throw new Error('已有外部读取任务在执行，请先查看当前任务');
      throw error;
    }
    return job;
  },
  async codes(domainId: string, sessionId: string, uid: number): Promise<SourceCodeSample[]> {
    const document = await evidenceColl.findOne({ domainId, sessionId, uid });
    if (!document) throw new Error('外部代码快照不存在，不会改用本站同号记录');
    return document.codes || [];
  },
};

export class ExternalImportRunner {
  private busy = false;
  private stopped = false;
  private client?: ExternalHydroClient;
  constructor(private readonly config: PluginConfig) {}
  async start(ctx: any) {
    if (!this.config.enableExternalTesting) {
      await importsColl.updateMany({ state: { $in: ['waiting', 'processing'] } }, {
        $set: { state: 'failed', message: '管理员已关闭外部测试，读取任务停止；已有课堂保留', updatedAt: new Date() },
        $unset: { activeKey: '', connection: '' },
      });
      return;
    }
    await importsColl.updateMany({ state: 'processing' }, {
      $set: { state: 'failed', message: '服务重启导致读取中断，请重新读取；未自动调用 AI', updatedAt: new Date() },
      $unset: { activeKey: '', connection: '' },
    });
    const timer = setInterval(() => this.notify(), 2500);
    timer.unref();
    ctx.on?.('dispose', () => { this.stopped = true; clearInterval(timer); this.client?.close(); });
    this.notify();
  }
  notify() {
    if (!this.config.enableExternalTesting || this.stopped) return;
    if (process.env.NODE_APP_INSTANCE !== undefined && process.env.NODE_APP_INSTANCE !== '0') return;
    void this.pump().catch(() => console.error('[class-summary] external import worker failed'));
  }
  private async pump() {
    if (this.busy) return;
    this.busy = true;
    try {
      const result = await importsColl.findOneAndUpdate({ state: 'waiting' }, {
        $set: { state: 'processing', message: '正在连接外部网站', updatedAt: new Date() },
      }, { sort: { createdAt: 1 }, returnDocument: 'after' });
      const job = (result?.value === undefined ? result : result.value) as ExternalImport | null;
      if (job) await this.run(job);
    } finally { this.busy = false; }
  }
  private async run(job: ExternalImport) {
    let client: ExternalHydroClient | undefined;
    const update = (patch: Partial<ExternalImport>, done = false) => importsColl.updateOne({ _id: job._id, domainId: job.domainId }, {
      $set: { ...patch, updatedAt: new Date() }, ...(done ? { $unset: { activeKey: '', connection: '' } } : {}),
    });
    try {
      if (!job.connection) throw new Error('读取连接配置不存在，请重新创建任务');
      const syllabusIds=[...new Set([...(job.syllabusIds||[]),job.syllabusId||''].filter(Boolean))];
      const syllabuses=await TeachingModel.getMany(job.domainId,syllabusIds);
      if (syllabuses.length!==syllabusIds.length) throw new Error('所选本站课程大纲已删除或不属于当前域，请重新创建任务');
      client = new ExternalHydroClient(job.connection.baseUrl);
      this.client = client;
      await client.login(job.connection.username, decryptExternalPassword(job.connection.encryptedPassword, this.config.credentialEncryptionSecret));
      if (job.kind === 'discovery') {
        const discovery = await discoverExternalStudents(client, job.query, async (message) => { await update({ message }); });
        await update({ state: 'completed', discovery, recordCount: discovery.recordCount,
          candidateCount: discovery.candidates.length, studentCount: 0,
          message: `名单读取完成：时段内共有 ${discovery.candidates.length} 名学员、${discovery.recordCount} 次提交。请选择学员后再读取源码` }, true);
        return;
      }
      const collected = await collectExternalData(client, job.query, {
        acceptedStatus: STATUS.STATUS_ACCEPTED, activeGapMinutes: this.config.activeGapMinutes,
        statusKinds: { wa: [STATUS.STATUS_WRONG_ANSWER], ce: [STATUS.STATUS_COMPILE_ERROR], tle: [STATUS.STATUS_TIME_LIMIT_EXCEEDED] },
      }, job.sampleSettings, async (message) => { await update({ message }); });
      const now = new Date(); const sessionId = ClassSummaryModel.newId('external_session');
      const uids = collected.source.students.map((student) => student.uid);
      const anonymized = job.query.anonymizeStudents !== false;
      const session: TeachingSession = {
        _id: sessionId, domainId: job.domainId, teacherUid: job.ownerUid,
        title: `[外部测试] ${client.domainId} · ${collected.endAt.toISOString().slice(0, 10)}`,
        className: anonymized ? '外部只读测试（匿名）' : '外部只读测试（保留名称）', teacherName: '外部数据测试', startAt: collected.startAt, endAt: collected.endAt,
        candidateUids: uids, selectedUids: uids, sourceFilters: { ...DEFAULT_SOURCE_FILTERS }, trainingProblemIds: [], examContestIds: [],
        syllabusIds:syllabuses.map(item=>item._id),syllabusId:syllabuses[0]?._id,
        temporaryInstructions: anonymized
          ? '这是外部网站只读采集的匿名测试数据。只能使用本次快照、对应题面与代码证据；教师未填写的观察不得推断。'
          : '这是外部网站只读采集并保留外站公开显示名称的测试数据。名称不代表本站账号，也不能跨站关联身份；只能使用本次快照、对应题面与代码证据，教师未填写的观察不得推断。',
        status: 'analyzed', createdAt: now, updatedAt: now,
        externalSource: { ...collected.source, importId: job._id, importedAt: now },
      };
      // Keep source code in an isolated collection; no local Hydro records, problems or users are created.
      if (collected.samples.length) await evidenceColl.insertMany(collected.samples.map((student) => ({
        _id: ClassSummaryModel.newId('external_code'), domainId: job.domainId, sessionId, uid: student.uid,
        codes: student.codes.map((code) => ({ ...code, statusText: STATUS_TEXTS[code.status] || String(code.status) })), createdAt: now,
      })));
      await ClassSummaryModel.createSession(session, collected.analyses);
      await update({ state: 'completed', sessionId, recordCount: collected.recordCount, candidateCount: collected.candidateCount,
        studentCount: uids.length,
        message: `只读采集完成，已保存${anonymized ? '匿名' : '保留外站名称的'}独立测试课堂${syllabuses.length ? `，已关联 ${syllabuses.length} 组本站大纲` : ''}；尚未调用 AI` }, true);
    } catch (error) {
      await update({ state: 'failed', message: safePublicError(error, '外部数据读取失败，请检查配置后重试') }, true);
    } finally { client?.close(); this.client = undefined; }
  }
}
