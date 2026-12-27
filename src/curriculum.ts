import { createHash, randomUUID } from 'node:crypto';
import { db } from 'hydrooj';
import { TeachingModel } from './teaching-model';
import { KNOWLEDGE_LEVELS, parseKnowledgeMarks, sessionSyllabusIds, syllabusReferenceKey } from './knowledge';
import type { KnowledgeMark, ReportRender, SyllabusTopic, TeachingSession } from './types';

const courses = db.collection('class_summary.classroomCourse');
const assessments = db.collection('class_summary.courseAssessment');
const classrooms = db.collection('points.classroom');
const lessons = db.collection('points.classCheckin');
const sessions = db.collection('class_summary.session');
const publications = db.collection('class_summary.publication');
const key = (...parts: unknown[]) => createHash('sha256').update(JSON.stringify(parts)).digest('hex');
const name = (value: unknown) => String(value || '').trim().replace(/\s+/gu, ' ');
const clock = (value: unknown) => new Date(value as any).getTime() || 0;

export interface ClassroomCourse {
  generationProfileId?: string;
  revision: string; syllabusIds: string[]; manualTopics: string[]; hiddenTopics: string[]; autoIncludePublished: boolean;
}
export interface CurriculumPublication {
  sourceJobId: string; publishedAt: Date; title: string; startAt: Date; endAt: Date;
  selectedTopics: string[]; syllabusIds: string[]; teacherMarks: KnowledgeMark[]; report: ReportRender;
}
export function publishedCurriculum(report: ReportRender, session: TeachingSession, marks: KnowledgeMark[], at: Date): CurriculumPublication {
  return { sourceJobId: report.sourceJobId, publishedAt: at, title: session.title, startAt: session.startAt,
    endAt: session.endAt, selectedTopics: report.generationReference?.knowledgeTopics ?? session.knowledgeTopics ?? [],
    syllabusIds: report.generationReference?.syllabusIds ?? sessionSyllabusIds(session),
    teacherMarks: parseKnowledgeMarks(report.teacherKnowledge ?? marks), report };
}
// Freeze pre-upgrade publications before their mutable report is replaced by a new draft.
// The version guard cannot overwrite a concurrently published replacement.
export async function preservePublishedCurriculum(session: TeachingSession, uid: number) {
  const previous = await publications.findOne({ domainId: session.domainId, sessionId: session._id, uid,
    status: 'published', curriculumPublication: { $exists: false }, report: { $exists: true } });
  if (!previous?.report) return;
  const snapshot = publishedCurriculum(previous.report, { ...session, knowledgeTopics: [] }, [],
    previous.publishedAt || previous.updatedAt || new Date());
  await publications.updateOne({ _id: previous._id, domainId: session.domainId, sourceJobId: previous.sourceJobId,
    status: 'published', curriculumPublication: { $exists: false } }, { $set: { curriculumPublication: snapshot } });
}
export function courseTopicNames(value: unknown): string[] {
  const values = Array.isArray(value) ? value : String(value || '').split(/\r?\n/);
  if (values.length > 100 || values.some(v => name(v).length > 60)) throw Error('最多填写 100 个知识点，每个不超过 60 字');
  return [...new Set(values.map(name).filter(Boolean))];
}
export function courseEvidence(snapshot: CurriculumPublication) {
  const result = new Map<string, KnowledgeMark & { source: 'practice' | 'report' | 'teacher'; reason?: string }>();
  for (const topic of snapshot.selectedTopics || []) if (name(topic)) result.set(name(topic), { topic: name(topic), level: 'practicing', source: 'practice' });
  const report = snapshot.report;
  const known = new Set((report.codeEvidence || []).filter(row => row.evidenceScope !== 'recent-history').map(row => row.rid));
  if (report.ratingSyllabusId && report.ratingSyllabusId === syllabusReferenceKey(snapshot.syllabusIds || [])) {
    for (const row of report.knowledgeRatings || []) {
      if (!name(row.topic) || !Number.isInteger(row.score) || row.score < 1 || row.score > 5 || !row.rids?.length || !row.rids.every(rid => known.has(rid))) continue;
      result.set(name(row.topic), { topic: name(row.topic), level: row.score >= 4 ? 'applied' : row.score <= 2 ? 'needs_practice' : 'practicing',
        score: row.score, source: 'report', reason: String(row.reason || '').slice(0, 500) });
    }
  }
  for (const mark of snapshot.teacherMarks || []) if (name(mark.topic)) result.set(name(mark.topic), { ...mark, topic: name(mark.topic), source: 'teacher' });
  return [...result.values()];
}

export function buildCurriculum(course: ClassroomCourse, syllabusTopics: SyllabusTopic[], published: Array<{ uid: number; sessionId: string; snapshot: CurriculumPublication }>, manual: any[], uids: number[]) {
  const topics = new Map<string, { name: string; detail: string; origins: Set<string>; lessons: Set<string> }>();
  const add = (topic: string, origin: string, detail = '', sessionId = '') => {
    const label = name(topic); if (!label) return;
    if (!topics.has(label)) topics.set(label, { name: label, detail, origins: new Set(), lessons: new Set() });
    const row = topics.get(label)!; row.origins.add(origin); if (sessionId) row.lessons.add(sessionId); if (!row.detail) row.detail = detail;
  };
  for (const topic of course.manualTopics) add(topic, '管理员大纲');
  for (const topic of syllabusTopics) add(topic.name, '关联大纲', topic.detail);
  const byStudent = new Map<number, Map<string, any>>(uids.map(uid => [uid, new Map()]));
  const apply = (uid: number, mark: any, at: Date, sessionId = '') => {
    const rows = byStudent.get(uid); if (!rows) return;
    const topic = name(mark.topic), old = rows.get(topic);
    // An unscored practice record is not a new assessment and does not erase an earlier assessed result.
    if (old && mark.source === 'practice' && old.source !== 'practice') return;
    if (old && !(old.source === 'practice' && mark.source !== 'practice') && clock(old.at) > clock(at)) return;
    rows.set(topic, { ...mark, topic, at, sessionId });
  };
  for (const publication of [...published].sort((a, b) => clock(a.snapshot.endAt) - clock(b.snapshot.endAt))) {
    for (const mark of courseEvidence(publication.snapshot)) {
      if (course.autoIncludePublished) add(mark.topic, '已发布总结', '', publication.sessionId);
      else if (topics.has(mark.topic)) topics.get(mark.topic)!.lessons.add(publication.sessionId);
      apply(publication.uid, mark, publication.snapshot.endAt, publication.sessionId);
    }
  }
  for (const row of manual) apply(row.uid, { topic: row.topic, level: row.level, score: row.score, note: row.note, source: 'manual', revision: row.revision }, row.updatedAt);
  const hidden = new Set(course.hiddenTopics.map(name));
  const visible = [...topics.values()].filter(row => !hidden.has(row.name)).map(row => ({ ...row, origins: [...row.origins], lessonCount: row.lessons.size, lessons: undefined }));
  const students = uids.map(uid => {
    const states = visible.map(topic => {
      const evidence = byStudent.get(uid)?.get(topic.name);
      return { ...topic, level: evidence?.level || 'not_observed', ...evidence,
        levelLabel: KNOWLEDGE_LEVELS.find(level => level.value === (evidence?.level || 'not_observed'))?.label || '尚未观察' };
    });
    return { uid, states, applied: states.filter(row => row.level === 'applied').length,
      needsPractice: states.filter(row => row.level === 'needs_practice').length,
      practicing: states.filter(row => row.level === 'practicing').length, unknown: states.filter(row => row.level === 'not_observed').length };
  });
  return { topics: visible, students };
}

async function saveRevision(coll: any, id: string, values: any, revision: unknown) {
  const current = await coll.findOne({ _id: id });
  if (typeof revision !== 'string' || revision !== String(current?.revision || 'unconfigured')) throw Error('页面数据已变化，请刷新后重试');
  const next = { ...values, revision: randomUUID(), updatedAt: new Date() };
  if (current) {
    const row = await coll.findOneAndUpdate({ _id: id, revision: current.revision }, { $set: next }, { returnDocument: 'after' });
    if (!(row?.value === undefined ? row : row.value)) throw Error('页面数据已变化，请刷新后重试');
  } else {
    try { await coll.insertOne({ _id: id, ...next }); }
    catch (error: any) { if (error?.code === 11000) throw Error('页面数据已变化，请刷新后重试'); throw error; }
  }
}

export const CurriculumModel = {
  classroom: (domainId: string, id: string) => classrooms.findOne({ domainId, _id: id }),
  async ensureIndexes() {
    await db.ensureIndexes(courses, { key: { domainId: 1, classroomId: 1 }, unique: true, name: 'classroomCourse' });
    await db.ensureIndexes(assessments, { key: { domainId: 1, classroomId: 1, uid: 1, topic: 1 }, unique: true, name: 'studentTopic' });
    await db.ensureIndexes(sessions, { key: { domainId: 1, classroomId: 1 }, name: 'classroomCurriculum' });
    await db.ensureIndexes(publications, { key: { domainId: 1, sessionId: 1 }, name: 'coursePublications' });
  },
  async settings(domainId: string, classroomId: string): Promise<ClassroomCourse> {
    const row = await courses.findOne({ _id: key(domainId, classroomId), domainId, classroomId });
    return { revision: row?.revision || 'unconfigured', syllabusIds: row?.syllabusIds || [], manualTopics: row?.manualTopics || [],
      generationProfileId: row?.generationProfileId || '',
      hiddenTopics: row?.hiddenTopics || [], autoIncludePublished: row?.autoIncludePublished !== false };
  },
  async saveSettings(domainId: string, classroomId: string, actorUid: number, input: any) {
    if (!await this.classroom(domainId, classroomId)) throw Error('班级不存在');
    const selected: unknown[] = Array.isArray(input.syllabusIds) ? input.syllabusIds : input.syllabusIds ? [input.syllabusIds] : [];
    const syllabusIds = [...new Set<string>(selected.map(String).filter(Boolean))];
    if (syllabusIds.length > 20 || (await TeachingModel.getMany(domainId, syllabusIds)).length !== syllabusIds.length) throw Error('选择中包含当前域不可用的大纲，最多关联 20 组');
    await saveRevision(courses, key(domainId, classroomId), { domainId, classroomId, updatedBy: actorUid, syllabusIds,
      ...(input.generationProfileId !== undefined ? { generationProfileId: String(input.generationProfileId) } : {}),
      manualTopics: courseTopicNames(input.manualTopics), hiddenTopics: courseTopicNames(input.hiddenTopics), autoIncludePublished: input.autoIncludePublished === true }, input.revision);
  },
  async load(domainId: string, classroom: any) {
    if (!classroom || classroom.domainId !== domainId) throw Error('班级不属于当前域');
    const settings = await this.settings(domainId, String(classroom._id));
    const checkins = await lessons.find({ domainId, classroomId: classroom._id }).project({ _id: 1 }).toArray();
    const sessionRows = await sessions.find({ domainId, externalSource: { $exists: false }, $or: [
      { classroomId: classroom._id }, { 'attendance.checkinId': { $in: checkins.map((row: any) => String(row._id)) } },
    ] }).toArray();
    const byId = new Map(sessionRows.map((row: any) => [String(row._id), row]));
    const rows = sessionRows.length ? await publications.find({ domainId, sessionId: { $in: [...byId.keys()] },
      $or: [{ status: 'published' }, { curriculumPublication: { $exists: true } }] }).toArray() : [];
    const published = rows.flatMap((row: any) => {
      const session: any = byId.get(String(row.sessionId));
      const snapshot = row.curriculumPublication || (row.status === 'published' && row.report ? {
        sourceJobId: row.sourceJobId, report: row.report, publishedAt: row.publishedAt, title: session.title,
        startAt: session.startAt, endAt: session.endAt, syllabusIds: sessionSyllabusIds(session), selectedTopics: [], teacherMarks: [],
      } : null);
      if (!snapshot || snapshot.report.domainId !== domainId || snapshot.report.sessionId !== row.sessionId || snapshot.report.uid !== row.uid) return [];
      return [{ uid: row.uid, sessionId: row.sessionId, publicationId: row._id, snapshot }];
    });
    const [syllabuses, manual] = await Promise.all([TeachingModel.getMany(domainId, settings.syllabusIds), assessments.find({ domainId, classroomId: classroom._id }).toArray()]);
    return { settings, published, manual, ...buildCurriculum(settings, syllabuses.flatMap(row => row.topics), published, manual, classroom.uids || []) };
  },
  async assess(domainId: string, classroom: any, actorUid: number, input: any) {
    const uid = Number(input.uid), topic = name(input.topic);
    if (!Number.isSafeInteger(uid) || !(classroom.uids || []).includes(uid)) throw Error('学员不属于本班级');
    const view = await this.load(domainId, classroom);
    if (!view.topics.some(row => row.name === topic)) throw Error('知识点不在当前课程大纲中');
    const id = key(domainId, classroom._id, uid, topic);
    if (input.action === 'clearAssessment') {
      const current = await assessments.findOne({ _id: id });
      if (!current || current.revision !== input.revision) throw Error('评价已变化，请刷新后重试');
      const result = await assessments.deleteOne({ _id: id, revision: current.revision });
      if (result.deletedCount !== 1) throw Error('评价已变化，请刷新后重试');
      return;
    }
    if (!KNOWLEDGE_LEVELS.some(row => row.value === input.level)) throw Error('请选择有效的掌握情况');
    const score = String(input.score || '').trim();
    if (score && !/^[1-5]$/.test(score)) throw Error('评分须为 1～5 的整数，或留空');
    if (String(input.note || '').length > 500) throw Error('评价备注最多 500 字');
    await saveRevision(assessments, id, { domainId, classroomId: classroom._id, uid, topic, level: input.level,
      score: input.level !== 'not_observed' && score ? Number(score) : null, note: String(input.note || '').trim(), updatedBy: actorUid }, input.revision);
  },
};
