import { db } from 'hydrooj';
import { DEFAULT_CARD_SLOGANS } from './page-settings';
import type { CourseSyllabus, FeedbackPageSettings } from './types';
const syllabusColl = db.collection('class_summary.syllabus');
const pageColl = db.collection('class_summary.pageSettings');
export const TeachingModel = {
  async pageSettings(domainId: string): Promise<FeedbackPageSettings> {
    const stored=await pageColl.findOne({_id:domainId});
    return {domainId,logoData:'',campuses:['高新','四海','曲江'],defaultCampus:'',allowNamedClassShare:false,...(stored||{}),
      cardSlogans:Array.isArray(stored?.cardSlogans)&&stored.cardSlogans.length?stored.cardSlogans:[...DEFAULT_CARD_SLOGANS]};
  },
  async savePageSettings(value:FeedbackPageSettings) {
    const {domainId,...rest}=value;await pageColl.updateOne({_id:domainId},{$set:{domainId,...rest}},{upsert:true});
  },
  ensureIndexes: () => db.ensureIndexes(syllabusColl,
    { key: { domainId: 1, updatedAt: -1 }, name: 'domainSyllabus' },
    { key: { assignedDomainIds: 1, updatedAt: -1 }, name: 'assignedSyllabus' }),
  list(domainId: string): Promise<CourseSyllabus[]> {
    return syllabusColl.find({ $or: [{ domainId }, { assignedDomainIds: domainId }] }).sort({ updatedAt: -1 }).limit(100).toArray();
  },
  get(domainId: string, id: string): Promise<CourseSyllabus | null> {
    return syllabusColl.findOne({ _id: id, $or: [{ domainId }, { assignedDomainIds: domainId }] });
  },
  getOwned(domainId: string, id: string): Promise<CourseSyllabus | null> { return syllabusColl.findOne({ domainId, _id: id }); },
  async getMany(domainId: string, ids: string[]): Promise<CourseSyllabus[]> {
    const unique=[...new Set(ids.map(String).filter(Boolean))].slice(0,20);
    if(!unique.length)return [];
    const rows=await syllabusColl.find({ _id:{$in:unique},$or:[{domainId},{assignedDomainIds:domainId}] }).toArray() as CourseSyllabus[];
    const byId=new Map(rows.map(row=>[row._id,row]));
    return unique.map(id=>byId.get(id)).filter((row):row is CourseSyllabus=>Boolean(row));
  },
  async save(value: CourseSyllabus) {
    const { _id, ...mutable } = value;
    await syllabusColl.updateOne({ domainId: value.domainId, _id }, { $set: mutable, $setOnInsert: { _id } }, { upsert: true });
  },
};
