import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_PLUGIN_CONFIG } from '../src/config';
import { buildStatistics, statisticsRange } from '../src/statistics';
const mocks = vi.hoisted(() => ({ getClass: vi.fn(), listClasses: vi.fn(), statistics: vi.fn(), getPortrait: vi.fn(),
  savePortrait: vi.fn(), saveClass: vi.fn(), pull: vi.fn(), publish: vi.fn(), reports: vi.fn(), users: vi.fn(), metadata: vi.fn(),
  syllabuses: vi.fn(), syllabus: vi.fn(), settings: vi.fn(), sessions: vi.fn() }));
vi.mock('../src/teaching-model', () => ({ TeachingModel: { list: mocks.syllabuses, get: mocks.syllabus, pageSettings: mocks.settings } }));
vi.mock('../src/model', () => ({ ClassSummaryModel: { listSessionsInRange: mocks.sessions } }));
vi.mock('hydrooj', () => ({ Handler: class {}, ForbiddenError: class extends Error {}, NotFoundError: class extends Error {},
  ValidationError: class extends Error {}, PERM: { PERM_VIEW: 1n, PERM_EDIT_DOMAIN: 2n, PERM_CREATE_HOMEWORK: 4n, PERM_VIEW_PROBLEM_HIDDEN: 8n } }));
vi.mock('../src/hydro-api', () => ({ HydroClassSummaryApi: { user: { getList: mocks.users }, problem: { statisticsMetadata: mocks.metadata } } }));
vi.mock('../src/statistics-model', () => ({
  StatisticsModel: { getClass: mocks.getClass, listClasses: mocks.listClasses, statistics: mocks.statistics,
    getPortrait: mocks.getPortrait, savePortrait: mocks.savePortrait, saveClass: mocks.saveClass,
    pullPointsClass: mocks.pull, publishClassReport: mocks.publish, listClassReports: mocks.reports },
  canReadSummaryClassroom: (c: any, uid: number, admin: boolean) => admin || c.createdBy === uid || c.teacherUids.includes(uid),
  canManageSummaryClassroom: (c: any, uid: number, admin: boolean) => admin || (c.source === 'summary' && c.createdBy === uid),
}));
import { applyStatisticsHandlers, resolveStatisticsScope } from '../src/statistics-http';
const classroom = { id: 'points:c1', domainId: 'domain-a', name: '班级', uids: [3, 4], teacherUids: [6], createdBy: 2, source: 'points' };
const handler = (args: any = {}, uid = 3, perms: bigint[] = [1n]) => ({ args, domain: { _id: 'domain-a' },
  user: { _id: uid, hasPerm: (perm: bigint) => perms.includes(perm) }, response: {}, request: {},
  url: (name: string, params: any = {}) => `/${name}${params.pid ? `/${params.pid}` : ''}` });
let routes: Map<string, any>;
beforeEach(() => {
  vi.clearAllMocks(); routes = new Map();
  applyStatisticsHandlers({ Route: (name: string, _path: string, ctor: any) => routes.set(name, ctor) }, DEFAULT_PLUGIN_CONFIG);
  mocks.getClass.mockResolvedValue(classroom); mocks.listClasses.mockResolvedValue([]);
  mocks.users.mockResolvedValue({ 3: { uname: '学生3' }, 4: { uname: '学生4' } }); mocks.metadata.mockResolvedValue({});
  mocks.getPortrait.mockResolvedValue({ tags: [], note: '' });
  mocks.syllabuses.mockResolvedValue([]); mocks.syllabus.mockResolvedValue(null); mocks.settings.mockResolvedValue({ allowNamedClassShare: false }); mocks.sessions.mockResolvedValue([]);
  mocks.statistics.mockImplementation(async (_domain, range, granularity, roster, periods = false) => buildStatistics([], range, granularity, roster, periods));
  mocks.reports.mockResolvedValue([]);
});
const instance = (name: string, args: any = {}, uid = 3, perms = [1n]) => Object.assign(new (routes.get(name))(), handler(args, uid, perms));
describe('statistics authorization and integration', () => {
  it('offers the course outline from an authorized points classroom and classroom list', async () => {
    mocks.listClasses.mockResolvedValue([classroom]);
    const h = instance('class_summary_statistics', { scope: 'class', classId: classroom.id }, 6); await h.get();
    expect(h.response.body.curriculumUrl).toBe('/class_summary_classroom_curriculum');
    const list = instance('class_summary_statistics_classes', {}, 6); await list.get();
    expect(list.response.body.classrooms[0].curriculumUrl).toBe('/class_summary_classroom_curriculum');
  });
  it('enforces the domain administrator privacy setting even when a teacher forges named sharing', async () => {
    const args = { scope: 'class', classId: classroom.id, shareIdentified: '1' };
    const anonymous = instance('class_summary_statistics', args, 6); await anonymous.get();
    expect(anonymous.response.body.view.share.identified).toBe(false);
    expect(anonymous.response.body.view.share.text).not.toContain('学生3');
    mocks.settings.mockResolvedValue({ allowNamedClassShare: true });
    const named = instance('class_summary_statistics', args, 6); await named.get();
    expect(named.response.body.view.share.identified).toBe(true);
    expect(named.response.body.view.share.text).toContain('学生3');
    await expect(instance('class_summary_statistics', args, 3).get()).rejects.toThrow();
  });
  it('keeps the common task set through student drilldown and rejects hidden or missing tasks', async () => {
    mocks.metadata.mockResolvedValue({ 1: { title: '循环一', hidden: false, tags: ['循环'] }, 2: { title: '循环二', hidden: false, tags: ['循环'] } });
    const args = { scope: 'class', classId: classroom.id, taskPids: '2,1,2' };
    const h = instance('class_summary_statistics', args, 6); await h.get();
    expect(h.response.body.view.learning).toMatchObject({ taskMode: true, taskCount: 2, expectedPairs: 4, solvedPairs: 0 });
    expect(h.response.body.students[0].url).toContain('taskPids=1%2C2');
    const student = instance('class_summary_statistics', { ...args, scope: 'student', uid: 4 }, 6); await student.get();
    expect(student.response.body.view.contextClass.url).toContain('taskPids=1%2C2');
    mocks.metadata.mockResolvedValue({ 1: { title: '隐藏', hidden: true, tags: ['私有'] } });
    await expect(instance('class_summary_statistics', args, 6).get()).rejects.toThrow();
    expect(mocks.publish).not.toHaveBeenCalled();
  });
  it('offers a topic-specific ranking on the same common topic tasks with tied positions', async () => {
    mocks.metadata.mockResolvedValue({ 1: { title: '循环一', hidden: false, tags: ['循环'] } });
    const h = instance('class_summary_statistics', { scope: 'class', classId: classroom.id, taskPids: '1', rankTopic: '循环' }, 6); await h.get();
    expect(h.response.body.view.learning.topicRanking).toMatchObject({ topic: '循环', rows: [{ uid: 3, rank: 1, expected: 1, solved: 0 }, { uid: 4, rank: 1, expected: 1, solved: 0 }] });
  });
  it('exports learning evidence for the entire filtered roster beyond the first fifty students', async () => {
    const uids = Array.from({ length: 120 }, (_, i) => i + 3);
    mocks.getClass.mockResolvedValue({ ...classroom, uids });
    mocks.users.mockResolvedValue(Object.fromEntries(uids.map(uid => [uid, { uname: `学员${uid}` }])));
    mocks.metadata.mockResolvedValue({ 1: { title: '循环一', hidden: false, tags: ['循环'] } });
    const h = instance('class_summary_statistics_export', { scope: 'class', classId: classroom.id, taskPids: '1' }, 6); await h.get();
    const lines = h.response.body.split('\r\n');
    expect(lines).toHaveLength(121);
    expect(lines.at(-1)).toContain('学员122');
    expect(lines.at(-1)).toContain('"1","0","1","0","0"');
  });
  it('restricts syllabus and classroom report reuse to the trusted domain and current member', async () => {
    mocks.syllabus.mockResolvedValue({ _id: 'sy1', domainId: 'domain-a', title: '循环课', topics: [{ name: '循环', problemIds: [1] }] });
    mocks.metadata.mockResolvedValue({ 1: { title: '循环一', hidden: false, tags: ['其他'] } });
    mocks.sessions.mockResolvedValue([{ _id: 'session1', title: '已有课', selectedUids: [4] }, { _id: 'session2', title: '无关课', selectedUids: [3] }]);
    const h = instance('class_summary_statistics', { scope: 'student', classId: classroom.id, uid: 4, syllabusId: 'sy1' }, 6, [1n,4n]); await h.get();
    expect(mocks.syllabus).toHaveBeenCalledWith('domain-a', 'sy1');
    expect(h.response.body.view.learning.topics.map((item: any) => item.name)).toEqual(['循环']);
    expect(h.response.body.view.learning.sessions).toHaveLength(1);
    expect(mocks.sessions.mock.calls[0][3]).toBe(6);
  });
  it('refuses numeric problem mappings from an assigned foreign-domain syllabus even when local PIDs collide', async () => {
    mocks.syllabus.mockResolvedValue({ _id: 'shared', domainId: 'domain-b', assignedDomainIds: ['domain-a'], title: '来源域循环课', topics: [{ name: '循环', problemIds: [1] }] });
    mocks.metadata.mockResolvedValue({ 1: { title: '本域无关数组题', hidden: false, tags: ['数组'] } });
    const h = instance('class_summary_statistics', { scope: 'class', classId: classroom.id, syllabusId: 'shared', taskPids: '1' }, 6);
    await expect(h.get()).rejects.toThrow('来源域');
  });
  it('keeps the authorized class and range after saving a personal observation', async () => {
    const h = instance('class_summary_practice_portrait', { scope: 'student', uid: 4, classId: classroom.id,
      period: 'custom', startDate: '2026-09-01', endDate: '2026-09-30', granularity: 'week', tags: '循环' }, 6);
    await h.post();
    expect(h.response.redirect).toContain('classId=points%3Ac1');
    expect(h.response.redirect).toContain('startDate=2026-09-01');
  });
  it('opens the assigned class by default in HTML while the API still defaults to self', async () => {
    mocks.listClasses.mockResolvedValue([classroom]);
    const h = instance('class_summary_statistics', {}, 6); await h.get();
    expect(h.response.body.scope).toMatchObject({ kind: 'class', classId: classroom.id });
    expect(h.response.body.view.classroom.rows).toHaveLength(2);
    expect(h.response.body.view.classroom.rows.every((row: any) => row.submissions === 0)).toBe(true);
    const api = instance('class_summary_statistics_api', {}, 6); await api.get();
    expect(api.response.body.scope).toMatchObject({ kind: 'student', uid: 6 });
    expect(api.response.body.studentSeries).toBeUndefined();
  });
  it('checks class membership before drilling into a student and keeps the same time range and return link', async () => {
    const h = instance('class_summary_statistics', { scope: 'student', classId: classroom.id, uid: 4, period: 'month', date: '2026-09-01' }, 6);
    await h.get(); expect(h.response.body.scope.uid).toBe(4); expect(h.response.body.range.startDate).toBe('2026-09-01');
    expect(h.response.body.view.contextClass.url).toContain('scope=class'); expect(h.response.body.view.contextClass.url).toContain('classId=points%3Ac1');
    await expect(instance('class_summary_statistics', { scope: 'student', classId: classroom.id, uid: 7 }, 6).get()).rejects.toThrow('班级学员');
    await expect(instance('class_summary_statistics_export', { scope: 'class', classId: classroom.id }, 3).get()).rejects.toThrow();
    const csv = instance('class_summary_statistics_export', { scope: 'class', classId: classroom.id }, 6); await csv.get();
    expect(csv.response.type).toContain('text/csv'); expect(csv.response.body).toContain('学生4');
  });
  it('profile frame always reads the authenticated user even if a student/class/domain scope is forged', async () => {
    const h = instance('class_summary_learning_data', { scope: 'domain', uid: 9, classId: classroom.id }, 3); await h.get();
    expect(h.response.template).toBe('class_summary_learning_data.html');
    expect(h.response.body.scope).toMatchObject({ kind: 'student', uid: 3, classId: null });
    expect(mocks.statistics).toHaveBeenCalledWith('domain-a', expect.anything(), 'week', [3]);
  });
  it('defaults only the HTML page to a real thirty-day range and weekly aggregation', async () => {
    const html = instance('class_summary_statistics'); await html.get();
    expect(html.response.body.range.period).toBe('custom');
    expect(html.response.body.days).toHaveLength(30); expect(html.response.body.granularity).toBe('week');
    expect(html.response.body.view.recentWindow).toBe('recent30');
    const api = instance('class_summary_statistics_api'); await api.get();
    expect(api.response.body.range.period).toBe('year'); expect(api.response.body.granularity).toBe('week');
  });
  it('keeps the v1 API complete while clipping only the HTML visual display', async () => {
    const api = instance('class_summary_statistics_api', { date: '2099-01-01' }); await api.get();
    expect(api.response.body.days).toHaveLength(365); expect(api.response.body.display).toBeUndefined();
    const html = instance('class_summary_statistics', { date: '2099-01-01' }); await html.get();
    expect(html.response.body.display.empty).toBe(true); expect(html.response.body.days).toHaveLength(365);
  });
  it('defaults to own records, including an empty UID submitted by the form', async () => {
    expect(await resolveStatisticsScope(handler({ uid: '' }) as any)).toMatchObject({ uids: [3] });
    await instance('class_summary_statistics_api', { date: '2026-10-16' }).get();
    expect(mocks.statistics).toHaveBeenCalledWith('domain-a', expect.anything(), 'week', [3]);
  });
  it('rejects guest, arbitrary students and domain scope for ordinary users', async () => {
    await expect(resolveStatisticsScope(handler({}, 1) as any)).rejects.toThrow();
    await expect(resolveStatisticsScope(handler({ uid: 4 }) as any)).rejects.toThrow('任课');
    await expect(resolveStatisticsScope(handler({ scope: 'domain' }) as any)).rejects.toThrow('域管理员');
    await expect(resolveStatisticsScope(handler({ uid: '3,4' }) as any)).rejects.toThrow('UID');
  });
  it('allows an assigned teacher to read class members but not outsiders', async () => {
    mocks.listClasses.mockResolvedValue([classroom]);
    expect(await resolveStatisticsScope(handler({ uid: 4 }, 6) as any)).toMatchObject({ uids: [4] });
    expect(await resolveStatisticsScope(handler({ scope: 'class', classId: classroom.id }, 6) as any)).toMatchObject({ uids: [3, 4] });
    await expect(resolveStatisticsScope(handler({ uid: 7 }, 6) as any)).rejects.toThrow();
    await expect(resolveStatisticsScope(handler({ scope: 'class', classId: classroom.id }, 3) as any)).rejects.toThrow();
  });
  it('keeps an empty class empty and admin domain queries explicitly scoped to the trusted domain', async () => {
    mocks.getClass.mockResolvedValue({ ...classroom, uids: [] });
    await instance('class_summary_statistics_api', { scope: 'class', classId: classroom.id }, 2, [2n]).get();
    expect(mocks.statistics.mock.calls[0][3]).toEqual([]);
    await instance('class_summary_statistics_api', { scope: 'domain', domainId: 'other' }, 2, [2n]).get();
    expect(mocks.statistics.mock.calls[1][0]).toBe('domain-a');
    expect(mocks.statistics.mock.calls[1][3]).toBeUndefined();
  });
  it('refuses unauthorized profile writes, sync and summary publication before any persistence', async () => {
    await expect(instance('class_summary_practice_portrait', { uid: 4, tags: 'tag' }).post()).rejects.toThrow();
    await expect(instance('class_summary_statistics_sync', { scope: 'class', classId: classroom.id }).post()).rejects.toThrow();
    await expect(instance('class_summary_statistics', { scope: 'class', classId: classroom.id, statisticsAction: 'publish' }).post()).rejects.toThrow();
    expect(mocks.savePortrait).not.toHaveBeenCalled(); expect(mocks.pull).not.toHaveBeenCalled(); expect(mocks.publish).not.toHaveBeenCalled();
  });
  it('persists own tags and lets assigned teachers manually pull points rosters', async () => {
    await instance('class_summary_practice_portrait', { uid: 3, tags: '循环，边界', note: '需要练习' }).post();
    expect(mocks.savePortrait).toHaveBeenCalledWith('domain-a', 3, ['循环', '边界'], '需要练习', 3);
    await instance('class_summary_statistics_sync', { scope: 'class', classId: classroom.id }, 6).post();
    expect(mocks.pull).toHaveBeenCalledWith(classroom, 6);
  });
  it('publishes a versioned class snapshot without changing points accounts', async () => {
    await instance('class_summary_statistics', { scope: 'class', classId: classroom.id, statisticsAction: 'publish' }, 6).post();
    expect(mocks.publish).toHaveBeenCalledWith('domain-a', 'points:c1', expect.objectContaining({ schemaVersion: 1, totals: expect.anything() }), 6);
  });
  it('provides JSON sync/publication contracts for collaboration clients', async () => {
    const sync = instance('class_summary_statistics_sync', { scope: 'class', classId: classroom.id, format: 'json' }, 6);
    await sync.post();
    expect(sync.response.body).toEqual({ schemaVersion: 1, domainId: 'domain-a', sourceClassId: 'points:c1', classId: 'summary:points_c1' });
    mocks.publish.mockResolvedValue('published-1');
    const publish = instance('class_summary_statistics_reports_api', { scope: 'class', classId: classroom.id }, 6);
    await publish.post();
    expect(publish.response.body).toMatchObject({ reportId: 'published-1', schemaVersion: 1, classId: 'points:c1' });
    const history = instance('class_summary_statistics_reports_api', { scope: 'class', classId: classroom.id }, 6);
    await history.get();
    expect(mocks.reports).toHaveBeenCalledWith('domain-a', 'points:c1');
    expect(history.response.body.schemaVersion).toBe(1);
  });
  it('hides inaccessible problem titles and tags, and returns errors instead of truncated annual data', async () => {
    const range = statisticsRange({ date: '2026-10-16' }, 'Asia/Shanghai');
    mocks.statistics.mockResolvedValue(buildStatistics([{ _id: { date: '2026-10-01', uid: 3, pid: 1 }, submissions: 1, acceptedSubmissions: 1 }], range, 'week'));
    mocks.metadata.mockResolvedValue({ 1: { title: '隐藏题', hidden: true, tags: ['私有标签'] } });
    const h = instance('class_summary_statistics_api'); await h.get();
    expect(JSON.stringify(h.response.body)).not.toContain('隐藏题'); expect(h.response.body.portrait.topics).toEqual([]);
    mocks.statistics.mockRejectedValue(new Error('timeout'));
    await expect(instance('class_summary_statistics_api').get()).rejects.toThrow('没有返回不完整');
  });
});
