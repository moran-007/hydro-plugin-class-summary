import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createRequire } from 'node:module';
import path from 'node:path';
const mocks = vi.hoisted(() => ({ routes: new Map<string, any>(), lesson: vi.fn(), preference: vi.fn(), savePreference: vi.fn(),
  list: vi.fn(), taskList: vi.fn(), publication: vi.fn(), request: vi.fn(), publish: vi.fn(), course:vi.fn(), syllabuses:vi.fn(), profiles:vi.fn(),profile:vi.fn() }));
vi.mock('../src/curriculum',()=>({CurriculumModel:{settings:mocks.course}}));
vi.mock('../src/model',()=>({ClassSummaryModel:{listProfiles:mocks.profiles,getProfile:mocks.profile}}));
vi.mock('../src/teaching-model',()=>({TeachingModel:{list:mocks.syllabuses}}));
vi.mock('hydrooj', () => ({ Handler: class {}, PERM: { PERM_CREATE_HOMEWORK: 2n, PERM_EDIT_DOMAIN: 4n },
  ForbiddenError: class extends Error {}, ValidationError: class extends Error {}, NotFoundError: class extends Error {} }));
vi.mock('../src/attendance-workflow', () => ({ AttendanceWorkflow: {
  lesson: mocks.lesson, preference: mocks.preference, savePreference: mocks.savePreference, list: mocks.list,
  taskList: mocks.taskList, publication: mocks.publication,
  canUseLesson: (lesson: any, uid: number, admin: boolean) => admin || lesson.createdBy === uid || lesson.teacherUids.includes(uid),
}, lessonRange: () => ({}), reviewHours: (value: unknown) => {
  const h = Number(value); if (!Number.isInteger(h) || h < 12 || h > 72) throw new Error('审核时间无效'); return h;
} }));
import { applyAttendanceHandlers } from '../src/attendance-http';
import { DEFAULT_PLUGIN_CONFIG } from '../src/config';
function handler(route = 'class_summary_attendance', uid = 10, admin = false, args = {}) {
  const h = new (mocks.routes.get(route))();
  h.args = args; h.domain = { _id: 'school' }; h.request = { body: {}, query: {} }; h.response = {};
  h.user = { _id: uid, hasPerm: (p: bigint) => p === 4n && admin };
  h.url = (name: string, values: any = {}) => `/${name}/${values.id || ''}`;
  return h;
}
beforeEach(() => {
  vi.clearAllMocks(); mocks.routes.clear();
  applyAttendanceHandlers({ Route: (name: string, _path: string, ctor: any) => mocks.routes.set(name, ctor) }, DEFAULT_PLUGIN_CONFIG,
    { request: mocks.request, publish: mocks.publish } as any);
  mocks.preference.mockResolvedValue(null); mocks.list.mockResolvedValue([]); mocks.taskList.mockResolvedValue([]);
  mocks.lesson.mockResolvedValue({ _id: 'c1', createdBy: 10, teacherUids: [10, 11] });
  mocks.publication.mockResolvedValue({ _id: 'pub1', teacherUid: 10, teacherUids: [10, 11] });
  mocks.request.mockResolvedValue({ _id: 'session1' });
  mocks.course.mockResolvedValue({syllabusIds:['s1'],generationProfileId:'p1'});
  mocks.profiles.mockResolvedValue([{profileId:'p1',scope:'institution',version:5}]);mocks.profile.mockResolvedValue({scope:'institution'});
  mocks.syllabuses.mockResolvedValue([{_id:'s1',title:'循环课'}]);
});
describe('attendance handlers', () => {
  it('shows classroom defaults and projects old report scores as stars without another AI call',async()=>{
    mocks.lesson.mockResolvedValue({...await mocks.lesson(),classroomId:'class1'});
    mocks.list.mockResolvedValue([{report:{content:'旧总结',ratingSyllabusId:'s1',codeEvidence:[{rid:'r1'}],knowledgeRatings:[{topic:'循环',score:3,reason:'循环边界明确',rids:['r1']}]}}]);
    const h=handler(undefined,10,false,{checkinId:'c1'});await h.get();
    expect(h.response.body.syllabuses[0].selected).toBe(true);
    expect(h.response.body.profiles[0].selected).toBe(true);
    expect(h.response.body.rows[0].report.content).toContain('循环 ★★★☆☆');
    expect(mocks.request).not.toHaveBeenCalled();
  });
  it('carries the same selected outline and template into the shared generation workflow',async()=>{
    await handler(undefined,10,false,{action:'generate',checkinId:'c1',syllabusSelectionConfigured:'1',syllabusIds:['s1','s2'],profileId:'p1'}).post();
    expect(mocks.request).toHaveBeenCalledWith('school','c1',10,24,true,{syllabusIds:['s1','s2'],profileId:'p1'});
  });
  it('uses the trusted domain and saves settings only for the authenticated teacher', async () => {
    await handler(undefined, 10, false, { action: 'settings', enabled: 'on', reviewHours: '72', teacherUid: 999, domainId: 'other' }).post();
    expect(mocks.savePreference).toHaveBeenCalledWith('school', 10, true, 72);
  });
  it('rejects invalid review windows before writes', async () => {
    await expect(handler(undefined, 10, false, { action: 'settings', reviewHours: 3 }).post()).rejects.toThrow();
    expect(mocks.savePreference).not.toHaveBeenCalled();
  });
  it('rejects unrelated teachers for generating, reading a specific review and publishing', async () => {
    await expect(handler(undefined, 20, false, { action: 'generate', checkinId: 'c1' }).post()).rejects.toThrow();
    await expect(handler(undefined, 20, false, { publicationId: 'pub1' }).get()).rejects.toThrow();
    await expect(handler('class_summary_attendance_publish', 20, false, { id: 'pub1', sourceJobId: 'job1' }).post()).rejects.toThrow();
    expect(mocks.request).not.toHaveBeenCalled(); expect(mocks.publish).not.toHaveBeenCalled();
  });
  it('allows snapshot co-teachers to approve a specific version', async () => {
    await handler('class_summary_attendance_publish', 11, false, { id: 'pub1', sourceJobId: 'job1' }).post();
    expect(mocks.publish).toHaveBeenCalledWith('school', 'pub1', 'job1', 11);
  });
  it('allows domain administration and carries the displayed report version into publication', async () => {
    await handler('class_summary_attendance_publish', 99, true, { id: 'pub1', sourceJobId: 'old-job' }).post();
    expect(mocks.publish).toHaveBeenCalledWith('school', 'pub1', 'old-job', 99);
  });
  it('retains a concrete generation error instead of redirecting as success', async () => {
    mocks.request.mockRejectedValueOnce(new Error('尚未下课'));
    await expect(handler(undefined, 10, false, { action: 'generate', checkinId: 'c1' }).post()).rejects.toThrow('尚未下课');
  });
});

const nunjucks = createRequire(import.meta.url)('nunjucks');
const layoutLoader = new nunjucks.Loader();
layoutLoader.getSource = (name: string) => name === 'layout/basic.html' ? { src: '{% block content %}{% endblock %}', path: name } : null;
const env = new nunjucks.Environment([layoutLoader, new nunjucks.FileSystemLoader(path.resolve('templates'))], { autoescape: true });
describe('attendance page rendering', () => {
  it('renders the review controls and escapes report text, including generating and failed rows', () => {
    const html = env.render('class_summary_attendance.html', { pref: { enabled: true, reviewHours: 24 }, failedTasks: [], rows: [
      { uid: 20, status: 'needs_action', report: { mode: 'local', content: '<script>bad</script>' }, sourceJobId: 'job1' },
      { uid: 21, status: 'generating' }, { uid: 22, status: 'generation_failed' },
      { uid: 23, status: 'review', report: { mode: 'ai', content: 'AI 结果' } },
      { uid: 24, status: 'published', report: { mode: 'ai', content: '已发' } },
    ] });
    expect(html).toContain('已核对本地总结，直接发布'); expect(html).toContain('审核通过并发布');
    expect(html).toContain('&lt;script&gt;bad&lt;/script&gt;'); expect(html).not.toContain('<script>bad');
    expect(html.match(/name="sourceJobId"/g)).toHaveLength(2);
    expect(html).toContain('min="12" max="72"'); expect(html).not.toContain('undefined');
  });
});
