import {
  ContestModel,
  TrainingModel,
  ProblemModel,
  RecordModel,
  STATUS,
  STATUS_TEXTS,
  Types,
  UserModel,
} from 'hydrooj';
import * as HydroRuntime from 'hydrooj';
import { submissionTimestamp } from './analysis';
import { normalizeCodeSampleSettings, selectCodeSamples } from './code-sampling';
import type { CodeSampleSettings, ContestContext, ProblemKnowledgeEvidence, SourceCodeSample } from './types';
import type { RecommendationCandidate } from './recommendations';

function compactId(value: any) {
  if (value === undefined || value === null) return '';
  if (typeof value?.toHexString === 'function') return value.toHexString();
  return String(value);
}

function normalizeObjectId(value: any) {
  if (value?.toHexString) return value;
  const text = String(value || '').trim();
  if (!/^[a-f\d]{24}$/i.test(text)) return value;
  const ObjectIdCtor = (HydroRuntime as any).ObjectId || (HydroRuntime as any).ObjectID;
  try {
    if (ObjectIdCtor) return new ObjectIdCtor(text);
    const objectIdType = Types.ObjectId;
    if (Array.isArray(objectIdType) && typeof objectIdType[0] === 'function') return objectIdType[0](text);
    if (typeof objectIdType === 'function') return objectIdType(text);
  } catch { /* fall through */ }
  throw new Error('当前 Hydro 运行时无法创建 ObjectId');
}

function objectIdFromTime(date: Date) {
  const seconds = Math.max(0, Math.floor(date.getTime() / 1000));
  return normalizeObjectId(`${seconds.toString(16).padStart(8, '0')}0000000000000000`);
}

async function cursorToArray(cursor: any, limit?: number, sort: Record<string, 1 | -1> = { _id: 1 }) {
  if (!cursor) return [];
  let next = cursor;
  if (typeof next.sort === 'function') next = next.sort(sort);
  if (limit && typeof next.limit === 'function') next = next.limit(limit);
  return typeof next.toArray === 'function' ? next.toArray() : [];
}

function isInternalRecord(record: any) {
  const contestId = compactId(record?.contest);
  return contestId === '000000000000000000000000' || contestId === '000000000000000000000001';
}

export const HydroClassSummaryApi = {
  status: STATUS,
  statusTexts: STATUS_TEXTS,

  record: {
    async listInRange(domainId: string, startAt: Date, endAt: Date, limit: number, activityIds: string[] = [], problemIds:number[] = []) {
      const startId = objectIdFromTime(startAt);
      const endBoundary = new Date((Math.ceil(endAt.getTime() / 1000) + 1) * 1000);
      const endId = objectIdFromTime(endBoundary);
      const query = {
        uid: { $gt: 1 },
        _id: { $gte: startId, $lt: endId },
        ...(activityIds.length?{contest:{$in:activityIds.flatMap(id=>[normalizeObjectId(id),id])}}:{}),
        ...(problemIds.length?{pid:{$in:problemIds}}:{}),
      };
      const cursor = typeof (RecordModel as any).getMulti === 'function'
        ? (RecordModel as any).getMulti(domainId, query)
        : (RecordModel as any).coll.find({ domainId, ...query });
      const rows = await cursorToArray(cursor, limit + 1);
      const records = rows
        .filter((record: any) => !isInternalRecord(record))
        .filter((record: any) => {
          const at = submissionTimestamp(record).getTime();
          return at >= startAt.getTime() && at <= endAt.getTime();
        });
      return { records: records.slice(0, limit), truncated: records.length > limit };
    },

    async codeSamples(
      domainId: string,
      uid: number,
      recordIds: string[],
      rawSettings: Partial<CodeSampleSettings> = {},
    ): Promise<SourceCodeSample[]> {
      const settings = normalizeCodeSampleSettings(rawSettings);
      const timelineIds = [...new Set(recordIds.filter((rid) => /^[a-f\d]{24}$/i.test(rid)))];
      if (!timelineIds.length) return [];
      // 查询池同时保留课堂早期和近期提交，避免只看末尾记录而误判整个课堂。
      const poolIds = [...new Set([
        ...timelineIds.slice(0, 25),
        ...timelineIds.slice(-Math.max(75, settings.maxCodeSamples * 6)),
      ])].slice(0, 150);
      const objectIds = poolIds.map(normalizeObjectId);
      const cursor = (RecordModel as any).getMulti(domainId, { _id: { $in: objectIds }, uid }, {
        projection: { _id: 1, pid: 1, lang: 1, status: 1, code: 1 },
      });
      const records = await cursorToArray(cursor);
      const byId = new Map(records.map((record: any) => [compactId(record._id), record]));
      const candidates: SourceCodeSample[] = [];
      for (const rid of poolIds) {
        const record: any = byId.get(rid);
        const source = String(record?.code || '').trim();
        if (!source) continue;
        const status = Number(record.status);
        candidates.push({
          rid,
          pid: Number(record.pid),
          lang: String(record.lang || ''),
          status,
          statusText: String((STATUS_TEXTS as any)?.[status] || status),
          submittedAt: record?._id?.getTimestamp?.() || new Date(parseInt(rid.slice(0, 8), 16) * 1000),
          code: source,
        });
      }
      const selected = selectCodeSamples(candidates, settings, Number((STATUS as any).STATUS_ACCEPTED));
      let remainingChars = 60_000;
      const perSampleLimit = Math.min(8_000, Math.max(2_000, Math.floor(60_000 / Math.max(1, selected.length))));
      return selected.flatMap((sample) => {
        if (remainingChars <= 0) return [];
        const code = sample.code.slice(0, Math.min(perSampleLimit, remainingChars));
        remainingChars -= code.length;
        return [{ ...sample, code, truncated: code.length < sample.code.length || undefined }];
      });
    },

    async recentCodeSamples(
      domainId: string,
      uid: number,
      beforeAt: Date,
      excludeRecordIds: string[],
      rawSettings: Partial<CodeSampleSettings> = {},
    ): Promise<SourceCodeSample[]> {
      const settings = normalizeCodeSampleSettings(rawSettings);
      const earliest = new Date(beforeAt.getTime() - 30 * 24 * 60 * 60 * 1000);
      const excluded = new Set(excludeRecordIds.map(String));
      const cursor = (RecordModel as any).getMulti(domainId, {
        uid,
        _id: { $gte: objectIdFromTime(earliest), $lt: objectIdFromTime(beforeAt) },
      }, { projection: { _id: 1, pid: 1, lang: 1, status: 1, code: 1, contest: 1 } });
      const rows = await cursorToArray(cursor, Math.min(400, Math.max(120, settings.maxCodeSamples * 20)), { _id: -1 });
      const candidates: SourceCodeSample[] = rows.filter((record: any) => !isInternalRecord(record) && !excluded.has(compactId(record._id)))
        .filter((record: any) => {
          const at = submissionTimestamp(record).getTime();
          return at >= earliest.getTime() && at < beforeAt.getTime();
        }).flatMap((record: any) => {
          const code = String(record.code || '').trim();
          if (!code) return [];
          const status = Number(record.status);
          return [{ rid: compactId(record._id), pid: Number(record.pid), lang: String(record.lang || ''), status,
            statusText: String((STATUS_TEXTS as any)?.[status] || status), submittedAt: submissionTimestamp(record), code,
            evidenceScope: 'recent-history' as const }];
        });
      const selected = selectCodeSamples(candidates, settings, Number((STATUS as any).STATUS_ACCEPTED));
      let remainingChars = 60_000;
      const perSampleLimit = Math.min(8_000, Math.max(2_000, Math.floor(60_000 / Math.max(1, selected.length))));
      return selected.flatMap((sample) => {
        if (remainingChars <= 0) return [];
        const code = sample.code.slice(0, Math.min(perSampleLimit, remainingChars));
        remainingChars -= code.length;
        return [{ ...sample, evidenceScope: 'recent-history' as const,
          selectionReason: `近期历史佐证：${sample.selectionReason || '按时间选取'}`,
          code, truncated: code.length < sample.code.length || undefined }];
      });
    },
  },

  contest: {
    async get(domainId: string, id: any) {
      try {
        return await (ContestModel as any).get(domainId, normalizeObjectId(id));
      } catch {
        return null;
      }
    },

    async contextsForRecords(domainId: string, records: any[], startAt: Date, endAt: Date) {
      const referenced = [...new Set(records.map((record) => compactId(record.contest)).filter(Boolean))];
      const docs: any[] = [];
      for (const id of referenced) {
        const doc = await this.get(domainId, id);
        if (doc) docs.push(doc);
      }

      const pids = [...new Set(records.map((record) => Number(record.pid)).filter(Number.isFinite))];
      if (pids.length && typeof (ContestModel as any).getMulti === 'function') {
        const earliest = new Date(startAt.getTime() - 7 * 24 * 60 * 60 * 1000);
        const related = await cursorToArray((ContestModel as any).getMulti(domainId, {
          pids: { $in: pids },
          endAt: { $gte: earliest, $lte: endAt },
        }), 200, { endAt: -1 });
        for (const doc of related) {
          const id = compactId(doc.docId || doc._id);
          if (!docs.some((item) => compactId(item.docId || item._id) === id)) docs.push(doc);
        }
      }

      const result: Record<string, ContestContext> = {};
      for (const doc of docs) {
        const id = compactId(doc.docId || doc._id);
        if (!id) continue;
        result[id] = {
          id,
          title: String(doc.title || id),
          rule: String(doc.rule || ''),
          pids: Array.isArray(doc.pids) ? doc.pids.map(Number).filter(Number.isFinite) : [],
          beginAt: doc.beginAt ? new Date(doc.beginAt) : undefined,
          endAt: doc.endAt ? new Date(doc.endAt) : undefined,
        };
      }
      return result;
    },
  },

  problem: {
    async statisticsMetadata(domainId: string, pids: number[]) {
      const result: Record<number, { title: string; hidden: boolean; tags: string[] }> = {};
      const ids = [...new Set(pids)];
      for (let i = 0; i < ids.length; i += 500) {
        const docs = await (ProblemModel as any).getMulti(domainId, { docId: { $in: ids.slice(i, i + 500) } })
          .project({ docId: 1, title: 1, hidden: 1, tag: 1 }).toArray();
        for (const doc of docs) result[Number(doc.docId)] = { title: String(doc.title || ''), hidden: Boolean(doc.hidden),
          tags: Array.isArray(doc.tag) ? [...new Set<string>(doc.tag.map(String).map((tag: string) => tag.trim()).filter(Boolean))] : [] };
      }
      return result;
    },
    async recommendationCandidates(domainId: string, tags: string[], uid: number): Promise<{ candidates: RecommendationCandidate[]; solvedPids: number[] }> {
      const unique = [...new Set(tags.map(tag => String(tag || '').trim()).filter(Boolean))].slice(0, 100);
      if (!unique.length) return { candidates: [], solvedPids: [] };
      const docs = await (ProblemModel as any).getMulti(domainId, {
        hidden: { $ne: true }, tag: { $in: unique }, difficulty: { $gte: 1, $lte: 9 },
      }, (ProblemModel as any).PROJECTION_LIST).sort({ difficulty: 1, docId: 1 }).limit(600).toArray();
      const candidates: RecommendationCandidate[] = docs.map((doc: any) => ({
        docId: Number(doc.docId), title: String(doc.title || ''),
        tags: Array.isArray(doc.tag) ? doc.tag.map(String) : [],
        difficulty: Number(doc.difficulty), hidden: Boolean(doc.hidden),
      }));
      const ids = candidates.map(doc => doc.docId).filter(id => Number.isSafeInteger(id) && id > 0);
      if (!ids.length || !Number.isSafeInteger(uid) || uid <= 1) return { candidates, solvedPids: [] };
      const statuses = await (ProblemModel as any).getMultiStatus(domainId, { uid, docId: { $in: ids }, status: STATUS.STATUS_ACCEPTED }).toArray();
      return { candidates, solvedPids: statuses.map((row: any) => Number(row.docId)).filter((id: number) => Number.isSafeInteger(id) && id > 0) };
    },
    async knowledgeEvidence(domainId: string, pids: number[]): Promise<ProblemKnowledgeEvidence[]> {
      const unique = [...new Set(pids.filter(Number.isFinite))].slice(0, 30);
      if (!unique.length) return [];
      const docs = typeof (ProblemModel as any).getList === 'function'
        ? await (ProblemModel as any).getList(domainId, unique, true, false)
        : {};
      let remainingChars = 20_000;
      return unique.flatMap((pid) => {
        const doc = docs[pid] || docs[String(pid)];
        if (!doc || remainingChars <= 0) return [];
        const rawContent = String(doc.content || '').trim();
        const statementExcerpt = rawContent.slice(0, Math.min(4_000, remainingChars));
        remainingChars -= statementExcerpt.length;
        return [{
          pid,
          title: String(doc.title || `题目 #${pid}`).slice(0, 200),
          tags: Array.isArray(doc.tag) ? doc.tag.map(String).filter(Boolean).slice(0, 20) : [],
          statementExcerpt,
        }];
      });
    },

    async getList(domainId: string, pids: number[]) {
      const unique = [...new Set(pids.filter(Number.isFinite))];
      if (!unique.length) return {};
      if (typeof (ProblemModel as any).getList === 'function') {
        try {
          return await (ProblemModel as any).getList(domainId, unique, true, false);
        } catch { /* fall through */ }
      }
      const result: Record<string, any> = {};
      for (const pid of unique) {
        try {
          const doc = await (ProblemModel as any).get(domainId, pid);
          if (doc) result[String(pid)] = doc;
        } catch { /* ignore inaccessible problem */ }
      }
      return result;
    },
  },

  user: {
    async getList(domainId: string, uids: number[]) {
      const unique = [...new Set(uids.filter((uid) => Number.isInteger(uid) && uid > 1))];
      if (!unique.length) return {};
      if (typeof (UserModel as any).getList === 'function') {
        try {
          return await (UserModel as any).getList(domainId, unique);
        } catch { /* fall through */ }
      }
      const result: Record<string, any> = {};
      for (const uid of unique) {
        try {
          const user = await (UserModel as any).getById(domainId, uid);
          if (user) result[String(uid)] = user;
        } catch { /* ignore deleted user */ }
      }
      return result;
    },
  },
};

export { compactId, normalizeObjectId };
