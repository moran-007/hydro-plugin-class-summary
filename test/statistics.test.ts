import { describe, expect, it } from 'vitest';
import { buildStatistics, statisticsRange, statisticsGranularity, statisticsUids, portraitTags, statisticsSummary } from '../src/statistics';

const group = (date: string, uid: number, pid: number, submissions: number, acceptedSubmissions: number, lang = 'cc') => ({
  _id: { date, uid, pid, lang }, submissions, acceptedSubmissions,
});
describe('record-based statistics', () => {
  it('uses inclusive local dates, exclusive end, leap years and Monday weeks', () => {
    const range = statisticsRange({ period: 'year', date: '2024-07-01' }, 'Asia/Shanghai');
    expect(range.startAt.toISOString()).toBe('2023-12-31T16:00:00.000Z');
    expect(range.endAtExclusive.toISOString()).toBe('2024-12-31T16:00:00.000Z');
    expect(buildStatistics([], range, 'day').days).toHaveLength(366);
    const week = statisticsRange({ period: 'week', date: '2026-10-18' }, 'Asia/Shanghai');
    expect(week.startDate).toBe('2026-10-12'); expect(week.endDate).toBe('2026-10-18');
    expect(statisticsRange({ period: 'month', date: '2026-10-16' }, 'Asia/Shanghai').endDate).toBe('2026-10-31');
  });
  it('rejects invalid ranges, invalid identities and oversized personal labels', () => {
    expect(() => statisticsRange({ period: 'custom', startDate: '2025-01-01', endDate: '2026-01-02' }, 'Asia/Shanghai')).toThrow('366');
    expect(() => statisticsRange({ period: 'custom', startDate: '2026-02-30', endDate: '2026-03-03' }, 'Asia/Shanghai')).toThrow('起止日期');
    expect(() => statisticsRange({ period: 'custom', startDate: '2026-03-04', endDate: '2026-03-03' }, 'Asia/Shanghai')).toThrow();
    expect(() => statisticsGranularity('hour')).toThrow();
    expect(statisticsUids('3，4 3')).toEqual([3, 4]);
    expect(() => statisticsUids('3x')).toThrow();
    expect(() => statisticsUids(1)).toThrow();
    expect(portraitTags('循环，边界\n循环')).toEqual(['循环', '边界']);
    expect(() => portraitTags('长'.repeat(31))).toThrow();
  });
  it('deduplicates same problem across dates, languages and students without losing attempts', () => {
    const range = statisticsRange({ period: 'custom', startDate: '2026-10-01', endDate: '2026-10-05' }, 'Asia/Shanghai');
    const data = buildStatistics([
      group('2026-10-01', 3, 10, 2, 0), group('2026-10-02', 3, 10, 3, 1),
      group('2026-10-02', 3, 10, 1, 1, 'py'), group('2026-10-03', 4, 10, 1, 1),
      group('2026-10-03', 3, 20, 1, 0), group('2026-10-06', 3, 99, 50, 50),
    ], range, 'week', [3, 4, 5]);
    expect(data.totals).toEqual({ submissions: 8, acceptedSubmissions: 3, attempted: 2, solved: 1,
      attemptedPairs: 3, solvedPairs: 2, passRate: 37.5, activeDays: 3, activeStudents: 2, studentCount: 3 });
    expect(data.students.find(row => row.uid === 3)).toMatchObject({ attempted: 2, solved: 1, submissions: 7 });
    expect(data.students.find(row => row.uid === 5)).toMatchObject({ attempted: 0, solved: 0, submissions: 0 });
    expect(data.problems[0]).toMatchObject({ pid: 10, students: 2, submissions: 7 });
    expect(data.days).toHaveLength(5); expect(data.days[4].submissions).toBe(0);
    expect(data.series).toHaveLength(2); expect(data.series[0].attempted).toBe(2);
    expect(data.series[1]).toMatchObject({ date: '2026-10-05', submissions: 0 });
    expect(data.portrait.longestStreak).toBe(3);
    expect(data.portrait.busiestDay).toMatchObject({ date: '2026-10-02', submissions: 4 });
    expect(data.portrait.languages.find(row => row.name === 'py')?.submissions).toBe(1);
    expect(data.portrait.tags.every(tag => tag.evidence.length > 0)).toBe(true);
    expect(statisticsSummary('班级', range, data.totals, true)).toContain('通过 2 题次');
  });
  it('does not sum monthly distinct problem counts into annual totals', () => {
    const range = statisticsRange({ period: 'year', date: '2026-10-16' }, 'Asia/Shanghai');
    const data = buildStatistics([group('2026-01-01', 3, 1, 1, 1), group('2026-02-01', 3, 1, 1, 1)], range, 'month');
    expect(data.series).toHaveLength(12);
    expect(data.series[0].solved + data.series[1].solved).toBe(2);
    expect(data.totals.solved).toBe(1);
    expect(data.weeks.flat().filter(day => day.date)).toHaveLength(365);
  });
  it('produces a complete empty calendar and avoids NaN for a one-day/empty period', () => {
    const range = statisticsRange({ period: 'custom', startDate: '2026-10-04', endDate: '2026-10-04' }, 'Asia/Shanghai');
    const data = buildStatistics([], range, 'day', []);
    expect(data.totals.passRate).toBe(0); expect(data.days).toHaveLength(1);
    expect(data.weeks[0]).toHaveLength(7);
    expect(JSON.stringify(data)).not.toContain('NaN');
    expect(data.portrait.tags).toEqual([]);
  });
});
