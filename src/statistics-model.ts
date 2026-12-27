import { db, RecordModel, STATUS, nanoid } from 'hydrooj';
import { normalizeObjectId } from './hydro-api';
import { buildStatistics, statisticsUids } from './statistics';
import type { StatisticsGroup, StatisticsRange, StatisticsGranularity } from './statistics';

export interface SummaryClassroom {
  id: string;
  domainId: string;
  name: string;
  uids: number[];
  teacherUids: number[];
  createdBy: number;
  source: 'summary' | 'points';
  updatedAt?: Date;
  pointsSourceId?: string;
}
const ownClasses = db.collection('class_summary.classroom');
const pointsClasses = db.collection('points.classroom');
const portraits = db.collection('class_summary.practicePortrait');
const classReports = db.collection('class_summary.classReport');

function classroom(doc: any, source: SummaryClassroom['source']): SummaryClassroom {
  return { id: `${source}:${doc._id}`, domainId: String(doc.domainId), name: String(doc.name),
    uids: statisticsUids(doc.uids || []), teacherUids: statisticsUids(doc.teacherUids || []),
    createdBy: Number(doc.createdBy), source, updatedAt: doc.updatedAt, pointsSourceId: doc.pointsSourceId };
}

export function canManageSummaryClassroom(item: SummaryClassroom, uid: number, admin: boolean) {
  return admin || (item.source === 'summary' && item.createdBy === uid);
}
export function canReadSummaryClassroom(item: SummaryClassroom, uid: number, admin: boolean) {
  return admin || item.createdBy === uid || item.teacherUids.includes(uid);
}

/** Read-only adapter: does not import the points plugin or modify its data. */
export class StatisticsModel {
  static async ensureIndexes() {
    await db.ensureIndexes(ownClasses, { key: { domainId: 1, updatedAt: -1 }, name: 'domainUpdated' });
    await db.ensureIndexes(ownClasses, { key: { domainId: 1, pointsSourceId: 1 }, name: 'pointsSource', unique: true,
      partialFilterExpression: { pointsSourceId: { $type: 'string' } } });
    await db.ensureIndexes(portraits, { key: { domainId: 1, uid: 1 }, name: 'domainUser', unique: true });
    await db.ensureIndexes(classReports, { key: { domainId: 1, classId: 1, createdAt: -1 }, name: 'domainClass' });
  }

  static async listClasses(domainId: string, uid: number, admin: boolean): Promise<SummaryClassroom[]> {
    const query = { domainId, ...(admin ? {} : { $or: [{ createdBy: uid }, { teacherUids: uid }] }) };
    const [own, points] = await Promise.all([
      ownClasses.find(query).sort({ name: 1, _id: 1 }).toArray(),
      pointsClasses.find(query).sort({ name: 1, _id: 1 }).toArray(),
    ]);
    return [...own.map((doc: any) => classroom(doc, 'summary')), ...points.map((doc: any) => classroom(doc, 'points'))];
  }

  static async getClass(domainId: string, id: string): Promise<SummaryClassroom | null> {
    const match = /^(summary|points):(.{1,120})$/.exec(id);
    if (!match) return null;
    const source = match[1] as SummaryClassroom['source'];
    const doc = await (source === 'points' ? pointsClasses : ownClasses).findOne({ domainId, _id: match[2] });
    return doc ? classroom(doc, source) : null;
  }

  static async saveClass(domainId: string, existing: SummaryClassroom | null, name: string, uids: number[], uid: number) {
    if (!name.trim() || name.length > 120) throw new Error('班级名称须为 1～120 字');
    if (existing?.source === 'points') throw new Error('积分班级请在积分插件中修改');
    const id = existing?.id.slice('summary:'.length) || `classroom_${nanoid()}`;
    const now = new Date();
    await ownClasses.updateOne({ domainId, _id: id }, {
      $set: { name: name.trim(), uids: statisticsUids(uids), updatedAt: now },
      $setOnInsert: { domainId, createdBy: uid, teacherUids: [], createdAt: now },
    }, { upsert: !existing });
    return `summary:${id}`;
  }

  static async pullPointsClass(item: SummaryClassroom, actorUid: number) {
    if (item.source !== 'points') throw new Error('请选择积分班级');
    const pointsSourceId = item.id.slice('points:'.length);
    const now = new Date();
    await ownClasses.updateOne({ domainId: item.domainId, pointsSourceId }, {
      $set: { name: item.name, uids: item.uids, teacherUids: item.teacherUids, updatedAt: now, syncedBy: actorUid, syncedAt: now },
      $setOnInsert: { _id: `points_${pointsSourceId}`, domainId: item.domainId, pointsSourceId, createdBy: item.createdBy, createdAt: now },
    }, { upsert: true });
  }

  static async getPortrait(domainId: string, uid: number) {
    const doc = await portraits.findOne({ domainId, uid });
    return { tags: (doc?.tags || []) as string[], note: String(doc?.note || ''),
      updatedAt: doc?.updatedAt || null, updatedBy: doc?.updatedBy || null, source: 'manual' as const };
  }
  static async savePortrait(domainId: string, uid: number, tags: string[], note: string, actorUid: number) {
    await portraits.updateOne({ domainId, uid }, { $set: { tags, note, updatedAt: new Date(), updatedBy: actorUid },
      $setOnInsert: { domainId, uid } }, { upsert: true });
  }
  static async publishClassReport(domainId: string, classId: string, payload: any, actorUid: number) {
    const doc = { _id: `classReport_${nanoid()}`, domainId, classId, schemaVersion: 1,
      payload, createdAt: new Date(), createdBy: actorUid };
    await classReports.insertOne(doc);
    return doc._id;
  }
  static async listClassReports(domainId: string, classId: string) {
    return classReports.find({ domainId, classId }).sort({ createdAt: -1 }).limit(20).toArray();
  }

  static async statistics(domainId: string, range: StatisticsRange, granularity: StatisticsGranularity, uids: number[] | undefined, includeStudentSeries = false) {
    const pipeline = statisticsPipeline(domainId, range, uids, STATUS.STATUS_ACCEPTED);
    const groups: StatisticsGroup[] = await RecordModel.coll.aggregate(pipeline, { allowDiskUse: true, maxTimeMS: 60000 }).toArray();
    return buildStatistics(groups, range, granularity, uids, includeStudentSeries);
  }
}

export function statisticsPipeline(domainId: string, range: StatisticsRange, uids: number[] | undefined, acceptedStatus: number) {
  if (!domainId.trim()) throw new Error('缺少可信的域上下文');
  const fromTime = (at: Date) => normalizeObjectId(`${Math.floor(at.getTime() / 1000).toString(16).padStart(8, '0')}0000000000000000`);
  const internal = ['000000000000000000000000', '000000000000000000000001'];
  return [
    { $match: { domainId,
      _id: { $gte: fromTime(range.startAt), $lt: fromTime(range.endAtExclusive) },
      uid: uids === undefined ? { $gt: 1 } : { $in: uids }, pid: { $gt: 0 },
      contest: { $nin: [...internal, ...internal.map(normalizeObjectId)] },
    } },
    { $group: { _id: {
      date: { $dateToString: { format: '%Y-%m-%d', date: { $toDate: '$_id' }, timezone: range.timezone } }, uid: '$uid', pid: '$pid',
      lang: '$lang',
    }, submissions: { $sum: 1 }, acceptedSubmissions: { $sum: { $cond: [{ $eq: ['$status', acceptedStatus] }, 1, 0] } } } },
  ];
}
