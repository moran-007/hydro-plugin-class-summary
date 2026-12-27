import { describe, expect, it } from 'vitest';
import { buildStatistics, statisticsRange } from '../src/statistics';
import { statisticsDisplay } from '../src/statistics-display';
const now = new Date('2026-10-16T07:00:00Z');
function display(period: string, date: string, granularity: 'day' | 'week' | 'month' = 'month', clock = now) {
  const range = statisticsRange({ period, date }, 'Asia/Shanghai');
  const data = buildStatistics([], range, granularity);
  return statisticsDisplay(data.days, data.series, range, clock, granularity);
}
describe('statistics display without changing stored/API facts', () => {
  it('aligns monthly heat cells and chart points, clipping future periods', () => {
    const view = display('year', '2026-10-16');
    expect(view.resolution).toBe('month'); expect(view.endDate).toBe('2026-10-16');
    expect(view.columns).toHaveLength(10); expect(view.series).toHaveLength(10);
    expect(view.columns.flatMap(c => c.cells).every(day => day.endDate <= '2026-10-16')).toBe(true);
    expect(view.chart.points.at(-1)!.x).toBeLessThan(515);
    expect(view.chart.points[0].x).toBeGreaterThan(45);
  });
  it('keeps daily cells for a month while excluding upcoming dates', () => {
    const view = display('month', '2026-10-16', 'day');
    expect(view.resolution).toBe('day');
    expect(view.columns.flatMap(c => c.cells).filter(Boolean)).toHaveLength(16);
    expect(view.series).toHaveLength(16);
  });
  it('retains elapsed zero-activity dates rather than hiding gaps in practice', () => {
    const view = display('month', '2026-01-01', 'day');
    expect(view.columns.flatMap(c => c.cells).filter(Boolean)).toHaveLength(31);
    expect(view.series[0].date).toBe('2026-01-01');
    expect(view.columns.flatMap(c => c.cells).filter(Boolean).every(day => day.submissions === 0)).toBe(true);
  });
  it('shows no heat cells or chart points for an entirely future range', () => {
    const view = display('year', '2027-01-01');
    expect(view.empty).toBe(true); expect(view.columns).toEqual([]); expect(view.series).toEqual([]);
  });
  it('uses the summary timezone at midnight, and retains a completed leap year', () => {
    expect(display('month', '2026-10-01', 'day', new Date('2026-10-15T16:01:00Z')).endDate).toBe('2026-10-16');
    expect(display('year', '2024-01-01').columns.flatMap(c => c.cells).at(-1)?.endDate).toBe('2024-12-31');
  });
  it('uses precisely the API buckets for both visuals and preserves raw series/totals', () => {
    const range = statisticsRange({ period: 'year', date: '2026-10-16' }, 'Asia/Shanghai');
    const data = buildStatistics([
      { _id: { date: '2026-10-01', uid: 3, pid: 1 }, submissions: 3, acceptedSubmissions: 1 },
      { _id: { date: '2026-10-02', uid: 3, pid: 1 }, submissions: 2, acceptedSubmissions: 1 },
    ], range, 'month');
    const original = JSON.stringify(data);
    const view = statisticsDisplay(data.days, data.series, range, now);
    const busy = view.columns.flatMap(c => c.cells).find(day => day.submissions);
    expect(busy).toMatchObject({ submissions: 5, acceptedSubmissions: 2 });
    expect(view.series.at(-1)).toMatchObject({ attempted: 1, solved: 1 });
    expect(view.columns.flatMap(c => c.cells).map(row => row?.periodKey)).toEqual(view.chart.points.map(row => row.periodKey));
    expect(JSON.stringify(data)).toBe(original);
  });
  it('aligns week and day selectors with exactly matching heat/curve keys', () => {
    for (const granularity of ['week', 'day'] as const) {
      const view = display('year', '2026-10-16', granularity);
      expect(view.resolution).toBe(granularity);
      expect(view.columns.flatMap(c => c.cells).filter(Boolean).map(row => row?.periodKey)).toEqual(view.chart.points.map(row => row.periodKey));
      expect(view.series[0].date).toBe('2026-01-01');
    }
  });
});
