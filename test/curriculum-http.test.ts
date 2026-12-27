import { beforeEach, describe, it, expect, vi } from 'vitest';
const mocks = vi.hoisted(() => ({ routes: new Map(), classroom: vi.fn(), load: vi.fn(), save: vi.fn(), assess: vi.fn() }));
vi.mock('hydrooj', () => ({ Handler: class {}, PERM: { PERM_EDIT_DOMAIN: 4n, PERM_VIEW: 1n }, ForbiddenError: class extends Error {}, NotFoundError: class extends Error {}, ValidationError: class extends Error {} }));
vi.mock('../src/curriculum', () => ({ CurriculumModel: { classroom: mocks.classroom, load: mocks.load, saveSettings: mocks.save, assess: mocks.assess }, courseEvidence: () => [] }));
vi.mock('../src/teaching-model', () => ({ TeachingModel: { list: async () => [] } }));
vi.mock('../src/model',()=>({ClassSummaryModel:{listProfiles:async()=>[],getProfile:async(_d:string,id:string)=>id==='private'?{scope:'teacher'}:{scope:'institution'}}}));
vi.mock('../src/hydro-api', () => ({ HydroClassSummaryApi: { user: { getList: async () => ({ 20: { uname: '学员' } }) } } }));
import { applyCurriculumHandlers } from '../src/curriculum-http';
import { DEFAULT_PLUGIN_CONFIG } from '../src/config';
function handler(uid = 10, admin = false, body: any = {}, query: any = {}) {
  const h = new (mocks.routes.get('class_summary_classroom_curriculum'))();
  Object.assign(h, { domain: { _id: 'school' }, args: { id: 'class1' }, request: { body, query, headers: {} }, response: {},
    user: { _id: uid, hasPerm: (perm: bigint) => perm === 4n && admin }, url: (name: string) => '/' + name });
  return h;
}
beforeEach(() => {
  vi.clearAllMocks(); mocks.routes.clear(); applyCurriculumHandlers({ Route: (name: string, _path: string, type: any) => mocks.routes.set(name, type) }, DEFAULT_PLUGIN_CONFIG);
  mocks.classroom.mockResolvedValue({ _id: 'class1', domainId: 'school', createdBy: 10, teacherUids: [11], uids: [20], name: '班级' });
  mocks.load.mockResolvedValue({ settings: { revision: 'rev', syllabusIds: [], manualTopics: [], hiddenTopics: [], autoIncludePublished: true }, topics: [], students: [{ uid: 20, states: [], applied: 0, needsPractice: 0, practicing: 0, unknown: 0 }], published: [], manual: [] });
});
describe('course authorization and trusted scope', () => {
  it('denies students, unrelated teachers and anonymous users before reading learning data', async () => {
    for (const uid of [20, 30, 0]) await expect(handler(uid).get()).rejects.toThrow();
    expect(mocks.load).not.toHaveBeenCalled();
  });
  it('allows the creator, assigned co-teacher and domain administrator to read', async () => {
    for (const [uid, admin] of [[10, false], [11, false], [99, true]] as const) {
      const h = handler(uid, admin); await h.get(); expect(h.response.template).toBe('class_summary_curriculum.html');
    }
  });
  it('gives ordinary assigned teachers an accessible statistics return route and hides links requiring extra permissions', async () => {
    const h = handler(11); await h.get();
    expect(h.response.body.classroomUrl).toBe('/class_summary_statistics?scope=class&classId=points%3Aclass1');
    expect(h.response.body.listUrl).toBe(''); expect(h.response.body.syllabusUrl).toBe('');
  });
  it('only the domain administrator can configure an outline; current identity and domain cannot be replaced by form fields', async () => {
    await expect(handler(11, false, { action: 'settings' }).post()).rejects.toThrow(); expect(mocks.save).not.toHaveBeenCalled();
    await handler(99, true, { action: 'settings', domainId: 'other', actorUid: 30, syllabusIds: ['s1'], autoIncludePublished: '1', revision: 'rev' }).post();
    expect(mocks.save).toHaveBeenCalledWith('school', 'class1', 99, expect.objectContaining({ syllabusIds: ['s1'], revision: 'rev', autoIncludePublished: true }));
  });
  it('rejects cross-site settings and assessment submissions before mutation', async () => {
    for (const action of ['settings', 'assess']) {
      const h = handler(99, true, { action }); h.request.headers = { origin: 'https://foreign.test', host: 'oj.test' };
      await expect(h.post()).rejects.toThrow();
    }
    expect(mocks.save).not.toHaveBeenCalled(); expect(mocks.assess).not.toHaveBeenCalled();
  });
  it('validates and stores only an accessible institutional default generation template',async()=>{
    await handler(99,true,{action:'settings',generationProfileId:'p5'}).post();
    expect(mocks.save).toHaveBeenCalledWith('school','class1',99,expect.objectContaining({generationProfileId:'p5'}));
    mocks.save.mockClear();
    await expect(handler(99,true,{action:'settings',generationProfileId:'private'}).post()).rejects.toThrow('机构模板');
    expect(mocks.save).not.toHaveBeenCalled();
  });
  it('sends co-teacher assessments with authenticated actor, and clear buttons have an unambiguous action', async () => {
    await handler(11, false, { action: 'assess', uid: '20', topic: '循环', level: 'applied', score: '4', revision: 'rev' }).post();
    expect(mocks.assess).toHaveBeenCalledWith('school', expect.objectContaining({ _id: 'class1' }), 11, expect.objectContaining({ action: 'assess', uid: '20', score: '4' }));
    await handler(11, false, { action: 'assess', clearAssessment: '1', uid: '20', topic: '循环', revision: 'rev' }).post();
    expect(mocks.assess).toHaveBeenLastCalledWith('school', expect.anything(), 11, expect.objectContaining({ action: 'clearAssessment' }));
  });
  it('rejects other-student selectors and missing classrooms and does not return another domain', async () => {
    await expect(handler(10, false, {}, { uid: '21' }).get()).rejects.toThrow();
    mocks.classroom.mockResolvedValueOnce(null); await expect(handler().get()).rejects.toThrow();
    expect(mocks.classroom).toHaveBeenCalledWith('school', 'class1');
  });
});
