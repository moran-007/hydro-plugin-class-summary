import { beforeEach, describe, expect, it, vi } from 'vitest';
const state = vi.hoisted(() => ({ collections: new Map<string, any>(), sessions: new Map<string, any>(), batches: new Map<string, any>(),
  saved: [] as any[], range: vi.fn(), contexts: vi.fn(), send: vi.fn(), createBatch: vi.fn() }));

// A small Mongo contract fixture exercises conditional writes, leases and the durable outbox.
function at(doc: any, path: string) { return path.split('.').reduce((value, key) => value?.[key], doc); }
function matches(doc: any, query: any): boolean {
  return Object.entries(query).every(([key, value]: any) => {
    if (key === '$or') return value.some((q: any) => matches(doc, q));
    const actual = at(doc, key);
    if (value && typeof value === 'object' && !(value instanceof Date)) return Object.entries(value).every(([op, operand]: any) => {
      if (op === '$exists') return (actual !== undefined) === operand;
      if (op === '$lt') return actual < operand;
      if (op === '$lte') return actual <= operand;
      if (op === '$gt') return actual > operand;
      if (op === '$gte') return actual >= operand;
      if (op === '$ne') return actual !== operand;
      if (op === '$in') return operand.includes(actual);
      throw new Error(`Unsupported operator ${op}`);
    });
    return Array.isArray(actual) ? actual.includes(value) : actual instanceof Date ? +actual === +value : actual === value;
  });
}
function collection(name: string): any {
  if (state.collections.has(name)) return state.collections.get(name);
  const docs: any[] = [];
  const update = (doc: any, change: any, inserted = false) => {
    if (inserted) Object.assign(doc, structuredClone(change.$setOnInsert || {}));
    Object.assign(doc, structuredClone(change.$set || {}));
    for (const key of Object.keys(change.$unset || {})) delete doc[key];
    for (const [key, value] of Object.entries(change.$push || {})) (doc[key] ||= []).push(structuredClone(value));
    for (const [key, value] of Object.entries(change.$pull || {})) doc[key] = (doc[key] || []).filter((d: any) => !matches(d, value));
  };
  const coll = { docs,
    findOne: vi.fn(async (q: any) => structuredClone(docs.find(d => matches(d, q)) || null)),
    find: vi.fn((q: any) => {
      let result = docs.filter(d => matches(d, q));
      const cursor = { sort: () => cursor, limit: (n: number) => { result = result.slice(0, n); return cursor; },
        project: () => cursor, toArray: async () => structuredClone(result) };
      return cursor;
    }),
    updateOne: vi.fn(async (q: any, change: any, options: any = {}) => {
      const found = docs.find(d => matches(d, q));
      if (found) { update(found, change); return { modifiedCount: 1 }; }
      if (options.upsert) {
        if (q._id && docs.some(d => d._id === q._id)) throw Object.assign(new Error('duplicate'), { code: 11000 });
        const doc = Object.fromEntries(Object.entries(q).filter(([key, v]) => !key.startsWith('$') && (v === null || typeof v !== 'object')));
        update(doc, change, true); docs.push(doc); return { modifiedCount: 0, upsertedCount: 1 };
      }
      return { modifiedCount: 0 };
    }),
    findOneAndUpdate: vi.fn(async (q: any, change: any) => {
      const doc = docs.find(d => matches(d, q));
      if (!doc) return null;
      update(doc, change); return structuredClone(doc);
    }),
  };
  state.collections.set(name, coll); return coll;
}
vi.mock('hydrooj', () => ({ db: { collection: (name: string) => collection(name), ensureIndexes: vi.fn() },
  MessageModel: { send: (...args: any[]) => state.send(...args), FLAG_UNREAD: 1 },
  STATUS: { STATUS_ACCEPTED: 1, STATUS_WRONG_ANSWER: 2, STATUS_COMPILE_ERROR: 7, STATUS_TIME_LIMIT_EXCEEDED: 3 } }));
vi.mock('../src/model', () => ({ ClassSummaryModel: {
  newId: () => `batch_${state.batches.size}`,
  updateSession: vi.fn(),
  getSession: async (d: string, id: string) => state.sessions.get(`${d}:${id}`) || null,
  getObservation: async () => null,
  saveAttendanceSession: async (s: any, analyses: any) => { state.sessions.set(`${s.domainId}:${s._id}`, s); state.saved.push(analyses); },
  ensureDefaultProfile: async () => ({ profileId: 'default', version: 1 }),
  getProfile:async(_d:string,id:string)=>({profileId:id,version:5,scope:'institution'}),
  getBatch: async (_d: string, id: string) => state.batches.get(id),
  createBatch: (...args: any[]) => state.createBatch(...args),
} }));
vi.mock('../src/teaching-model',()=>({TeachingModel:{getMany:async(_d:string,ids:string[])=>ids.map(_id=>({_id,topics:[]}))}}));
vi.mock('../src/hydro-api', () => ({ HydroClassSummaryApi: {
  record: { listInRange: (...args: any[]) => state.range(...args) }, contest: { contextsForRecords: (...args: any[]) => state.contexts(...args) },
  user: { getList: async () => ({ 10: { uname: '教师' } }) },
} }));
import { AttendanceWorkflow, reviewHours, reviewState, lessonRange } from '../src/attendance-workflow';
import { attendancePublicationId, holdAttendancePublication } from '../src/attendance-state';
import { DEFAULT_PLUGIN_CONFIG } from '../src/config';
import { CurriculumModel, preservePublishedCurriculum } from '../src/curriculum';

const now = new Date('2026-10-16T06:00:00Z');
const session: any = { _id: 's1', domainId: 'school', teacherUid: 10, title: '循环课堂',
  attendance: { checkinId: 'c1', reviewHours: 12, teacherUids: [10, 11, 10] } };
const job = (name = 'job1', createdAt = now): any => ({ _id: name, domainId: 'school', sessionId: 's1', uid: 20, createdAt });
const report = (mode = 'ai', name = 'job1'): any => ({ sourceJobId: name, domainId: 'school', sessionId: 's1', uid: 20,
  mode, content: `总结 ${name}`, updatedAt: now, attendanceDelivery: { revisionAt: now } });
const pubs = () => collection('class_summary.publication');
const outbox = () => collection('class_summary.messageDelivery');
const pubId = attendancePublicationId('school', 's1', 20);
const workflow = () => new AttendanceWorkflow(DEFAULT_PLUGIN_CONFIG, { notify: vi.fn() } as any);
beforeEach(() => {
  vi.useFakeTimers(); vi.setSystemTime(now); vi.clearAllMocks();
  for (const coll of state.collections.values()) coll.docs.length = 0;
  state.sessions.clear(); state.batches.clear(); state.saved.length = 0;
  state.sessions.set('school:s1', structuredClone(session));
  state.range.mockResolvedValue({ records: [], truncated: false }); state.contexts.mockResolvedValue({});
  state.send.mockResolvedValue('message');
  state.createBatch.mockImplementation(async (batch: any) => { state.batches.set(batch._id, batch); return batch; });
});

describe('attendance review and publication', () => {
  it('publishes the generated outline and teacher marks after the lesson is edited',async()=>{
    const flow=workflow();
    const generated={...report(),generationReference:{syllabusIds:['a'],knowledgeTopics:['循环']},teacherKnowledge:[],
      ratingSyllabusId:'a',knowledgeRatings:[{topic:'循环',score:4,rids:['r1'],reason:'循环条件完整'}],codeEvidence:[{rid:'r1'}]};
    await flow.onGenerated(generated,job());
    state.sessions.set('school:s1',{...session,syllabusIds:['b'],knowledgeTopics:['数组']});
    await flow.publish('school',pubId,'job1',10);
    expect(pubs().docs[0].curriculumPublication).toMatchObject({syllabusIds:['a'],selectedTopics:['循环'],teacherMarks:[]});
    expect(outbox().docs.some(row=>row.content.includes('循环 ★★★★☆'))).toBe(true);
  });
  it('preserves a legacy already-published summary before generation removes its mutable report', async () => {
    pubs().docs.push({ _id: pubId, domainId: 'school', sessionId: 's1', uid: 20, sourceJobId: 'old-job',
      status: 'published', revisionAt: new Date(+now - 1000), publishedAt: now, report: report('ai', 'old-job') });
    await holdAttendancePublication(session, job('new-job'));
    expect(pubs().docs[0].status).toBe('generating');
    expect(pubs().docs[0].curriculumPublication.report.content).toBe('总结 old-job');
    expect(pubs().docs[0].curriculumPublication.teacherMarks).toEqual([]);
  });
  it('retains a published curriculum snapshot while a replacement summary is still being reviewed', async () => {
    const flow = workflow(); await flow.onGenerated(report(), job());
    await flow.publish('school', pubId, 'job1', 10);
    expect(pubs().docs[0].curriculumPublication).toMatchObject({ sourceJobId: 'job1', report: { content: '总结 job1' } });
    await flow.onGenerated(report('ai', 'job2'), job('job2', new Date(+now + 1000)));
    expect(pubs().docs[0].status).toBe('review');
    expect(pubs().docs[0].curriculumPublication.report.content).toBe('总结 job1');
  });
  it('preserving an old publication cannot replace a newer concurrently published snapshot', async () => {
    const old = { _id: pubId, domainId: 'school', sessionId: 's1', uid: 20, sourceJobId: 'old-job',
      status: 'published', publishedAt: now, report: report('ai', 'old-job') };
    pubs().docs.push(structuredClone(old));
    pubs().findOne.mockImplementationOnce(async () => {
      Object.assign(pubs().docs[0], { sourceJobId: 'new-job', report: report('ai', 'new-job'),
        curriculumPublication: { sourceJobId: 'new-job', report: report('ai', 'new-job') } });
      return structuredClone(old);
    });
    await preservePublishedCurriculum(session, 20);
    expect(pubs().docs[0].curriculumPublication.sourceJobId).toBe('new-job');
  });
  it('validates the full 12–72 hour range and rejects malformed values', () => {
    expect(reviewHours(12)).toBe(12); expect(reviewHours('72')).toBe(72);
    for (const value of [0, 11, 73, 24.5, '', 'abc', Infinity]) expect(() => reviewHours(value)).toThrow();
    expect(reviewState('ai', now, 12).deadlineAt).toEqual(new Date(+now + 12 * 3600000));
    expect(reviewState('local-fallback', now, 12)).toEqual({ status: 'needs_action', deadlineAt: null });
  });
  it('requires a complete lesson and waits for both the lesson and attendance window to end', () => {
    const lesson = { lessonStartAt: new Date(+now - 7200000), lessonEndAt: now, endAt: now };
    expect(lessonRange(lesson).endAt).toEqual(now);
    expect(() => lessonRange({ ...lesson, lessonEndAt: null })).toThrow();
    expect(() => lessonRange({ ...lesson, lessonEndAt: new Date(+now + 1) })).toThrow();
    expect(() => lessonRange({ ...lesson, endAt: new Date(+now + 1) })).toThrow();
    expect(lessonRange({ ...lesson, status: 'closed', endAt: new Date(+now + 1) }).endAt).toEqual(now);
  });
  it.each(['local', 'local-fallback'])('%s reminds teachers without releasing to students even after 72 hours', async mode => {
    const flow = workflow(); await flow.onGenerated(report(mode), job());
    expect(pubs().docs[0]).toMatchObject({ status: 'needs_action', deadlineAt: null });
    expect(outbox().docs.map((d: any) => d.uid)).toEqual([10, 11]);
    vi.setSystemTime(+now + 80 * 3600000); await flow.tick();
    expect(pubs().docs[0].status).toBe('needs_action');
    expect(state.send.mock.calls.some(c => c[1] === 20)).toBe(false);
  });
  it('allows explicit manual publication of a local result, once per recipient', async () => {
    const flow = workflow(); await flow.onGenerated(report('local'), job());
    await flow.publish('school', pubId, 'job1', 10); await flow.publish('school', pubId, 'job1', 10);
    const messages = outbox().docs.filter((d: any) => d.content.includes('课后总结 ·'));
    expect(messages.map((d: any) => d.uid).sort()).toEqual([10, 11, 20]);
    expect(pubs().docs[0]).toMatchObject({ status: 'published', publishedBy: 10, pendingPublications: [] });
  });
  it('publishes an AI result exactly at its deadline and never sends early to students', async () => {
    const flow = workflow(); await flow.onGenerated(report(), job()); await flow.tick();
    expect(state.send.mock.calls.some(c => c[1] === 20)).toBe(false);
    vi.setSystemTime(+now + 12 * 3600000 - 1); await flow.tick(); expect(pubs().docs[0].status).toBe('review');
    vi.setSystemTime(+now + 12 * 3600000); await flow.tick(); await flow.tick();
    expect(pubs().docs[0]).toMatchObject({ status: 'published', publishedBy: 0 });
    expect(state.send.mock.calls.filter(c => c[1] === 20)).toHaveLength(1);
  });
  it('manual AI approval publishes immediately', async () => {
    const flow = workflow(); await flow.onGenerated(report(), job()); await flow.publish('school', pubId, 'job1', 10);
    expect(pubs().docs[0].status).toBe('published');
  });
  it('new generation blocks old expiry and stale browser forms, and ignores delayed old results', async () => {
    const flow = workflow(); await flow.onGenerated(report(), job());
    const nextJob = job('job2', new Date(+now + 1000)); await holdAttendancePublication(session, nextJob);
    expect(pubs().docs[0]).toMatchObject({ status: 'generating', sourceJobId: 'job2' });
    expect(pubs().docs[0].report).toBeUndefined();
    await expect(flow.publish('school', pubId, 'job1', 10)).rejects.toThrow('版本');
    await flow.onGenerated(report(), job()); expect(pubs().docs[0].status).toBe('generating');
    await flow.onGenerated({ ...report('ai', 'job2'), updatedAt: new Date(+now + 2000) }, nextJob);
    expect(pubs().docs[0]).toMatchObject({ status: 'review', sourceJobId: 'job2', deadlineAt: new Date(+now + 2000 + 12 * 3600000) });
  });
  it('recovers a saved report missed by the callback without resetting its deadline', async () => {
    collection('class_summary.reportHistory').docs.push(report());
    vi.setSystemTime(+now + 2 * 3600000); await workflow().tick();
    expect(pubs().docs[0].deadlineAt).toEqual(new Date(+now + 12 * 3600000));
    expect(collection('class_summary.reportHistory').docs[0].attendanceDeliverySynced).toBe(true);
  });
  it('retains a committed publication envelope through regeneration and restart', async () => {
    pubs().docs.push({ _id: pubId, domainId: 'school', sourceJobId: 'job1', revisionAt: now, status: 'published',
      pendingPublications: [{ sourceJobId: 'job1', report: report(), title: '课堂', uid: 20, teacherUids: [10] }] });
    await holdAttendancePublication(session, job('job2', new Date(+now + 1))); await workflow().tick();
    expect(pubs().docs[0].status).toBe('generating'); expect(pubs().docs[0].pendingPublications).toEqual([]);
    expect(state.send.mock.calls.filter(c => c[1] === 20)).toHaveLength(1);
  });
  it('retries message failures using a persisted lease without losing the message', async () => {
    const flow = workflow(); await flow.onGenerated(report('local'), job());
    state.send.mockRejectedValueOnce(new Error('offline')); await flow.tick();
    expect(outbox().docs.filter((d: any) => d.sentAt)).toHaveLength(1);
    vi.setSystemTime(+now + 5 * 60000); await workflow().tick();
    expect(outbox().docs.every((d: any) => d.sentAt)).toBe(true);
  });
  it('does not create publications for external or unlinked sessions', async () => {
    state.sessions.set('school:s1', { ...session, externalSource: {} }); await workflow().onGenerated(report(), job());
    expect(pubs().docs).toEqual([]);
  });
  it('scope reads and writes are isolated by domain', async () => {
    const flow = workflow(); await flow.onGenerated(report(), job());
    expect(await AttendanceWorkflow.list('other', 10, true)).toEqual([]);
    await expect(flow.publish('other', pubId, 'job1', 10)).rejects.toThrow();
    expect(pubs().docs[0].status).toBe('review');
  });
});

describe('attendance source and automatic generation', () => {
  const lesson = { _id: 'c1', domainId: 'school', title: '签到课堂', createdBy: 10, teacherUids: [10, 11],
    lessonStartAt: new Date(+now - 7200000), lessonEndAt: new Date(+now - 3600000), endAt: new Date(+now - 3600000) };
  function seed() {
    collection('points.classCheckin').docs.push(structuredClone(lesson));
    collection('points.ledger').docs.push(
      { domainId: 'school', source: 'class_checkin', relatedId: 'c1', uid: 20, delta: 0 },
      { domainId: 'school', source: 'class_checkin', relatedId: 'c1', uid: 20 },
      { domainId: 'other', source: 'class_checkin', relatedId: 'c1', uid: 30 },
      { domainId: 'school', source: 'daily_checkin', relatedId: 'c1', uid: 40 });
  }
  it('includes zero-point attendance and students without submissions, and shares one task across teachers', async () => {
    seed(); const flow = workflow(); const result = await flow.request('school', 'c1', 10, 24);
    const second = await flow.request('school', 'c1', 11, 12);
    expect(result?.selectedUids).toEqual([20]); expect(result?._id).toBe(second?._id);
    expect(state.createBatch).toHaveBeenCalledTimes(1);
    expect(state.saved[0][0]).toMatchObject({ uid: 20, facts: { submissions: 0, attempted: 0, solved: 0 } });
    expect(result?.attendance?.reviewHours).toBe(24);
    expect(collection('points.classCheckin').updateOne).not.toHaveBeenCalled();
    expect(collection('points.ledger').updateOne).not.toHaveBeenCalled();
  });
  it('inherits this exact classroom outline for future attendance sessions without treating its topics as learned', async () => {
    seed(); collection('points.classCheckin').docs[0].classroomId = 'class-one';
    const spy = vi.spyOn(CurriculumModel, 'settings').mockResolvedValue({ revision: 'v', syllabusIds: ['outline-one'], manualTopics: ['循环'], hiddenTopics: [], autoIncludePublished: true });
    try {
      const result = await workflow().request('school', 'c1', 10, 24);
      expect(result).toMatchObject({ classroomId: 'class-one', syllabusIds: ['outline-one'], syllabusId: 'outline-one' });
      expect(result?.knowledgeTopics || []).toEqual([]);
      expect(spy).toHaveBeenCalledWith('school', 'class-one');
    } finally { spy.mockRestore(); }
  });
  it('refuses unauthorized and cross-domain requests before reading learning records', async () => {
    seed(); await expect(workflow().request('other', 'c1', 10, 24)).rejects.toThrow();
    await expect(workflow().request('school', 'c1', 20, 24)).rejects.toThrow(); expect(state.range).not.toHaveBeenCalled();
  });
  it('manual attendance selection overrides default outlines and freezes the batch generation reference',async()=>{
    seed();collection('points.classCheckin').docs[0].classroomId='class-one';
    const spy=vi.spyOn(CurriculumModel,'settings').mockResolvedValue({revision:'v',syllabusIds:['default'],generationProfileId:'default-template',manualTopics:[],hiddenTopics:[],autoIncludePublished:true});
    try{
      const result=await workflow().request('school','c1',10,24,false,{syllabusIds:['manual'],profileId:'custom-template'});
      expect(result).toMatchObject({syllabusIds:['manual'],generationProfileId:'custom-template',syllabusSelectionConfigured:true});
      expect(state.createBatch.mock.calls[0][0]).toMatchObject({profileId:'custom-template',profileVersion:5});
      expect(state.createBatch.mock.calls[0][1][0]).toMatchObject({syllabusIds:['manual'],knowledgeTopics:[],profileId:'custom-template'});
    }finally{spy.mockRestore();}
  });
  it('does not save truncated facts and exposes a retryable failure with a teacher reminder', async () => {
    seed(); state.range.mockResolvedValue({ records: [], truncated: true });
    expect(await workflow().request('school', 'c1', 10, 24)).toBeNull();
    expect(state.saved).toEqual([]); expect(state.createBatch).not.toHaveBeenCalled();
    expect(collection('class_summary.attendanceTask').docs[0].status).toBe('retry');
    expect(outbox().docs[0].content).toContain('读取上限');
  });
  it('automatic discovery selects the enabled creator before other teachers and never duplicates a lesson', async () => {
    seed(); collection('class_summary.attendancePreference').docs.push(
      { domainId: 'school', teacherUid: 11, enabled: true, enabledAt: new Date(+now - 86400000), reviewHours: 12 },
      { domainId: 'school', teacherUid: 10, enabled: true, enabledAt: new Date(+now - 86400000), reviewHours: 24 });
    const flow = workflow(); await flow.tick(); await flow.tick();
    expect(state.createBatch).toHaveBeenCalledTimes(1);
    expect(state.createBatch.mock.calls[0][0].teacherUid).toBe(10);
  });
  it('enabling automation does not backfill lessons that already ended', async () => {
    seed(); await AttendanceWorkflow.savePreference('school', 10, true, 24); await workflow().tick();
    expect(state.createBatch).not.toHaveBeenCalled();
  });
});
