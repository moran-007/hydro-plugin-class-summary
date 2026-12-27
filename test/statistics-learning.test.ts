import { describe, expect, it } from 'vitest';
import { buildStatistics, statisticsRange } from '../src/statistics';
import { learningAnalysis, parseTaskPids, previousStatisticsRange, topicRanking } from '../src/statistics-learning';

describe('per-student problem evidence', () => {
  it('deduplicates UID and PID across days and languages without changing submission counts', () => {
    const range = statisticsRange({ period: 'custom', startDate: '2026-10-01', endDate: '2026-10-16' }, 'Asia/Shanghai');
    const groups = [
      { _id: { date: '2026-10-01', uid: 3, pid: 11, lang: 'cc' }, submissions: 2, acceptedSubmissions: 0 },
      { _id: { date: '2026-10-02', uid: 3, pid: 11, lang: 'py' }, submissions: 3, acceptedSubmissions: 1 },
      { _id: { date: '2026-10-03', uid: 4, pid: 11 }, submissions: 1, acceptedSubmissions: 0 },
      { _id: { date: '2026-09-30', uid: 3, pid: 12 }, submissions: 9, acceptedSubmissions: 9 },
    ];
    const data = buildStatistics(groups, range, 'week', [3, 4, 5], true) as ReturnType<typeof buildStatistics> & { studentProblems?: unknown[] };
    expect(data.studentProblems).toEqual([
      { uid: 3, pid: 11, submissions: 5, acceptedSubmissions: 1, solved: 1 },
      { uid: 4, pid: 11, submissions: 1, acceptedSubmissions: 0, solved: 0 },
    ]);
    expect(data.totals).toMatchObject({ submissions: 6, solvedPairs: 1, studentCount: 3 });
    expect((buildStatistics(groups, range, 'week', [3, 4, 5]) as typeof data).studentProblems).toEqual([]);
  });
});

const student = (uid: number, submissions = 0, solved = 0) => ({ uid, name: `同学${uid}`, url: `/student/${uid}`,
  attempted: submissions ? 2 : 0, solved, submissions, acceptedSubmissions: solved, passRate: submissions ? solved / submissions * 100 : 0,
  activeDays: submissions ? 1 : 0, lastActiveDate: submissions ? '2026-10-10' : '' });
const visible = (pid: number, tags = ['循环']) => ({ pid, title: `题目${pid}`, url: `/p/${pid}`, tags });
function input() {
  return { students: [student(3, 8, 1), student(4, 3, 2), student(5)],
    problems: [
      { uid: 3, pid: 11, submissions: 2, acceptedSubmissions: 0, solved: 0 },
      { uid: 3, pid: 11, submissions: 3, acceptedSubmissions: 1, solved: 1 },
      { uid: 3, pid: 12, submissions: 2, acceptedSubmissions: 0, solved: 0 },
      { uid: 3, pid: 99, submissions: 1, acceptedSubmissions: 0, solved: 0 },
      { uid: 4, pid: 11, submissions: 2, acceptedSubmissions: 1, solved: 1 },
      { uid: 4, pid: 20, submissions: 1, acceptedSubmissions: 1, solved: 1 },
      { uid: 999, pid: 12, submissions: 50, acceptedSubmissions: 50, solved: 1 },
    ], visibleProblems: [visible(11), visible(12), visible(13, ['条件']), visible(14, ['条件']), visible(20, ['额外练习'])],
    taskPids: [11, 12, 13, 14], rangeLabel: '近30天' };
}

describe('learning task evidence and review', () => {
  it('ranks one common topic independently of other topics, with equal denominators and competition ties', () => {
    const view = learningAnalysis(input());
    expect(topicRanking(view.rows, '循环').map(row => [row.uid, row.rank, row.solved, row.expected])).toEqual([[3,1,1,2],[4,1,1,2],[5,3,0,2]]);
    expect(topicRanking(view.rows, '条件').map(row => row.rank)).toEqual([1,1,1]);
    expect(topicRanking(learningAnalysis({ ...input(), taskPids: [] }).rows, '循环')).toEqual([]);
  });
  it('uses the same explicit task denominator for every roster member and competition ties', () => {
    const view = learningAnalysis(input());
    expect(view).toMatchObject({ taskMode: true, taskCount: 4, expectedPairs: 12, solvedPairs: 2, attemptedPairs: 3, completionRate: 16.7 });
    expect(view.rows.map(row => row.rank)).toEqual([1, 1, 3]);
    expect(view.rows[0].task).toEqual({ expected: 4, attempted: 2, solved: 1, unattempted: 2, unfinished: 1, completionRate: 25 });
    expect(view.rows[2].task).toEqual({ expected: 4, attempted: 0, solved: 0, unattempted: 4, unfinished: 0, completionRate: 0 });
    expect(view.topics.find(topic => topic.name === '循环')).toMatchObject({ pids: [11, 12], expectedPairs: 6, solvedPairs: 2, attemptedPairs: 3, completionRate: 33.3 });
    expect(view.topics.some(topic => topic.name === '额外练习')).toBe(false);
  });
  it('distinguishes no attempts from attempted but unpassed and provides real bounded review stages', () => {
    const row = learningAnalysis(input()).rows[0];
    expect(row.review.map(stage => stage.stage)).toEqual(['retry', 'start', 'retest']);
    expect(row.review.map(stage => stage.problems.map(problem => problem.pid))).toEqual([[12], [13, 14], [11]]);
    expect(row.feedback).toContain('1 道已尝试未通过');
    expect(row.feedback).toContain('2 道尚无提交');
    expect(row.feedback).not.toMatch(/掌握|能力|态度|懒惰|不认真/);
    expect(row.review[0].text).toMatch(/复盘|测试/);
  });
  it('requires an explicit shared task set for completion rates and rankings', () => {
    const view = learningAnalysis({ ...input(), taskPids: [] });
    expect(view.completionRate).toBeNull();
    expect(view.expectedPairs).toBe(0);
    expect(view.rows.every(row => row.rank === null && row.task === null)).toBe(true);
    expect(view.topics.every(topic => topic.completionRate === null && topic.expectedPairs === 0)).toBe(true);
    expect(view.rows[0].review[0].problems[0].pid).toBe(12);
  });
  it('uses explicit syllabus problem mappings without guessing keywords or taking problem tags instead', () => {
    const view = learningAnalysis({ ...input(), topics: [{ name: '教师指定专题', problemIds: [11, 13] }, { name: '不存在映射', problemIds: [999] }] });
    expect(view.topics.map(topic => topic.name)).toEqual(['教师指定专题']);
    expect(view.topics[0]).toMatchObject({ pids: [11, 13], expectedPairs: 6, solvedPairs: 2, attemptedPairs: 2 });
    expect(view.rows[0].topics).toEqual([{ name: '教师指定专题', expected: 2, attempted: 1, solved: 1, completionRate: 50 }]);
    expect(learningAnalysis({ ...input(), topics: [] }).topics).toEqual([]);
  });
  it('never exposes hidden or unknown problem identifiers and excludes non-roster records', () => {
    const view = learningAnalysis({ ...input(), taskPids: [11, 12, 99] });
    expect(view.taskCount).toBe(2);
    expect(view.expectedPairs).toBe(6);
    expect(view.rows).toHaveLength(3);
    expect(JSON.stringify(view)).not.toContain('99');
    expect(view.rows[0].review.flatMap(stage => stage.problems).map(problem => problem.pid)).not.toContain(99);
  });
  it('does not invent personal evidence for zero-record students and keeps an empty roster finite', () => {
    const view = learningAnalysis(input());
    expect(view.rows[2].feedback).toContain('暂无提交记录');
    expect(view.rows[2].review[0].text).toMatch(/确认|计划/);
    expect(view.rows[2].review.flatMap(stage => stage.problems).every(problem => [11, 12, 13, 14].includes(problem.pid))).toBe(true);
    const empty = learningAnalysis({ ...input(), students: [] });
    expect(empty).toMatchObject({ expectedPairs: 0, solvedPairs: 0, attemptedPairs: 0, completionRate: null, rows: [] });
  });
  it('reports absolute activity changes and calls out insufficient baseline without invented percentage growth', () => {
    const view = learningAnalysis({ ...input(), previous: [{ uid: 3, submissions: 5, solved: 2, activeDays: 3 }] });
    expect(view.rows[0].growth).toEqual({ hasBaseline: true, submissionsDelta: 3, solvedDelta: -1, activeDaysDelta: -2, previousSubmissions: 5 });
    expect(view.rows[1].growth).toEqual({ hasBaseline: false, submissionsDelta: 3, solvedDelta: 2, activeDaysDelta: 1, previousSubmissions: 0 });
    expect(view.rows[1].feedback).toMatch(/上期无提交|基线不足/);
    expect(view.rows[1].feedback).not.toMatch(/增长.*%|提升.*%/);
    expect(learningAnalysis(input()).rows[0].growth).toBeNull();
  });
  it('caps each real-problem review stage at eight and class topic suggestions at three', () => {
    const ids = Array.from({ length: 40 }, (_, index) => index + 1);
    const view = learningAnalysis({ students: [student(3, 20)],
      problems: ids.slice(0, 20).map(pid => ({ uid: 3, pid, submissions: 1, acceptedSubmissions: 0, solved: 0 })),
      visibleProblems: ids.map(pid => visible(pid, [`专题${pid % 5}`])), taskPids: ids, rangeLabel: '近30天' });
    expect(view.rows[0].review).toHaveLength(2);
    expect(view.rows[0].review.every(stage => stage.problems.length <= 8)).toBe(true);
    expect(view.review.length).toBeLessThanOrEqual(3);
    expect(view.review.every(text => !/掌握|能力|态度/.test(text))).toBe(true);
  });
  it('handles a full roster and two hundred common problems without multiplying submission counts', () => {
    const ids = Array.from({ length: 200 }, (_, i) => i + 1);
    const view = learningAnalysis({ students: Array.from({ length: 1000 }, (_, i) => student(i + 3)), problems: [],
      visibleProblems: ids.map(pid => visible(pid)), taskPids: ids, rangeLabel: '本月' });
    expect(view).toMatchObject({ expectedPairs: 200000, solvedPairs: 0, attemptedPairs: 0 });
    expect(view.rows).toHaveLength(1000);
    expect(view.rows.every(row => row.task?.unattempted === 200 && row.rank === 1)).toBe(true);
  });
});

describe('task input validation', () => {
  it('accepts positive numeric problem ids, deduplicates and bounds the shared set', () => {
    expect(parseTaskPids('3, 2；3\n1')).toEqual([1, 2, 3]);
    expect(parseTaskPids([3, '2', '3'])).toEqual([2, 3]);
    expect(parseTaskPids(undefined)).toEqual([]);
    for (const value of ['1.1', '-3', '0', '1e2', '题1', [true], '9007199254740992']) expect(() => parseTaskPids(value)).toThrow();
    expect(() => parseTaskPids(Array.from({ length: 201 }, (_, index) => index + 1))).toThrow(/200/);
  });
});

describe('equal calendar-day previous periods', () => {
  it('clips a partially future range and compares the same number of elapsed calendar days', () => {
    const range = statisticsRange({ period: 'month', date: '2026-10-01' }, 'Asia/Shanghai');
    const previous = previousStatisticsRange(range, new Date('2026-10-16T07:00:00Z'))!;
    expect(previous).toMatchObject({ partial: true, range: { startDate: '2026-09-15', endDate: '2026-09-30', timezone: 'Asia/Shanghai' } });
  });
  it('handles calendar boundaries in the platform timezone, including DST', () => {
    const range = statisticsRange({ period: 'custom', startDate: '2026-03-08', endDate: '2026-03-09' }, 'America/New_York');
    const previous = previousStatisticsRange(range, new Date('2026-03-09T02:00:00Z'))!;
    expect(previous).toMatchObject({ partial: true, range: { startDate: '2026-03-07', endDate: '2026-03-07' } });
    const complete = previousStatisticsRange(range, new Date('2026-03-10T05:00:00Z'))!;
    expect(complete).toMatchObject({ partial: false, range: { startDate: '2026-03-06', endDate: '2026-03-07' } });
  });
  it('returns no comparison for a future-only range or a previous period before supported records', () => {
    expect(previousStatisticsRange(statisticsRange({ period: 'month', date: '2027-01-01' }, 'Asia/Shanghai'), new Date('2026-10-16T07:00:00Z'))).toBeNull();
    expect(previousStatisticsRange(statisticsRange({ period: 'custom', startDate: '1970-01-01', endDate: '1970-01-01' }, 'UTC'), new Date())).toBeNull();
  });
});
