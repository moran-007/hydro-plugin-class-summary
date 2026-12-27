import { describe, it, expect } from 'vitest';
import { buildStatistics, statisticsRange } from '../src/statistics';
import { classroomStatistics, classroomCsv } from '../src/statistics-classroom';
const now = new Date('2026-10-16T07:00:00Z');
const range = statisticsRange({ period: 'custom', startDate: '2026-09-17', endDate: '2026-10-16' }, 'Asia/Shanghai');
function fixture(roster = [3, 4, 5]) {
  const data = buildStatistics([
    { _id: { date: '2026-09-20', uid: 3, pid: 1, lang: 'cc' }, submissions: 2, acceptedSubmissions: 0 },
    { _id: { date: '2026-09-21', uid: 3, pid: 1, lang: 'cc' }, submissions: 3, acceptedSubmissions: 1 },
    { _id: { date: '2026-09-21', uid: 3, pid: 1, lang: 'py' }, submissions: 1, acceptedSubmissions: 1 },
    { _id: { date: '2026-10-15', uid: 4, pid: 2 }, submissions: 1, acceptedSubmissions: 0 },
  ], range, 'week', roster, true);
  return { data, students: data.students.map(row => ({ ...row, name: row.uid === 3 ? '甲同学' : '学员 ' + row.uid, url: '/statistics?uid=' + row.uid })) };
}
describe('classroom comparison', () => {
  it('includes every roster member, zero periods, last activity and independently deduplicated per-student periods', () => {
    const { data, students } = fixture(), view = classroomStatistics(students, data.studentSeries, data.series, range, 'week', {}, now);
    expect(view).toMatchObject({ totalStudents: 3, activeStudents: 2, inactiveStudents: 1, unfinishedStudents: 1, attemptedPairs: 2, solvedPairs: 1 });
    const active = view.rows.find(row => row.uid === 3)!;
    expect(active).toMatchObject({ attempted: 1, solved: 1, submissions: 6, lastActiveDate: '2026-09-21' });
    expect(active.periods).toHaveLength(5);
    expect(active.periods[0]).toMatchObject({ attempted: 1, solved: 0 }); expect(active.periods[1]).toMatchObject({ attempted: 1, solved: 1 });
    expect(view.rows.find(row => row.uid === 5)!.periods.every(period => period.attempted === 0)).toBe(true);
    expect(view.rows.find(row => row.uid === 5)!.feedback).toContain('暂无提交');
    expect(active.feedback).not.toMatch(/掌握|认真|懒惰/);
  });
  it('filters the entire roster before pagination and sorting; no inactive students disappear', () => {
    const { data, students } = fixture(Array.from({ length: 120 }, (_, i) => i + 3));
    const view = classroomStatistics(students, data.studentSeries, data.series, range, 'week', { studentFilter: 'inactive', studentQ: '122' }, now);
    expect(view.rows.map(row => row.uid)).toEqual([122]);
    const page = classroomStatistics(students, data.studentSeries, data.series, range, 'week', { studentPage: 3 }, now);
    expect(page.total).toBe(120); expect(page.rows).toHaveLength(20); expect(page.allRows).toHaveLength(120);
    expect(() => classroomStatistics(students, data.studentSeries, data.series, range, 'week', { studentPage: -1 }, now)).toThrow();
  });
  it('escapes CSV formula injection and includes all matching students, including zeros', () => {
    const { data, students } = fixture(); students[0].name = '=HYPERLINK("evil")';
    const view = classroomStatistics(students, data.studentSeries, data.series, range, 'week', {}, now), csv = classroomCsv(view.allRows);
    expect(csv.startsWith('\uFEFF')).toBe(true); expect(csv).toContain('\"\'=HYPERLINK(\"\"evil\"\")\"');
    expect(csv).toContain('学员 5'); expect(csv.split('\r\n')).toHaveLength(4);
  });
});
