import { describe, expect, it } from 'vitest';
import { statisticsWindow, statisticsResolution, statisticsWindows } from '../src/statistics-windows';
import { buildStatistics, statisticsRange } from '../src/statistics';
import { statisticsDisplay } from '../src/statistics-display';
const now = new Date('2026-10-16T07:00:00Z'), timezone = 'Asia/Shanghai';

describe('recent statistics presentation', () => {
  it('keeps default and preset charts compact while totals and periods use the same queried range', () => {
    for (const [preset, expected, count] of [['recent7', 'day', 7], ['recent30', 'week', 5], ['recent90', 'week', 14], ['recent365', 'month', 12]] as const) {
      const range = statisticsRange(statisticsWindow(preset, timezone, now), timezone, now);
      const scale = statisticsResolution(range, '', preset, now);
      expect(scale).toBe(expected);
      const data = buildStatistics([], range, scale, [3]), display = statisticsDisplay(data.days, data.series, range, now, scale);
      expect(display.series.length).toBe(count);
      expect(display.columns.flatMap(c => c.cells).filter(Boolean).map(c => c!.periodKey)).toEqual(display.chart.points.map(c => c.periodKey));
      expect(display.series.every(c => c.endDate <= '2026-10-16')).toBe(true);
    }
  });
  it('uses natural periods and leap/calendar boundaries in the source timezone', () => {
    const at = new Date('2026-01-02T07:00:00Z');
    expect(statisticsWindow('week', timezone, at).startDate).toBe('2025-12-29');
    expect(statisticsWindow('recent7', timezone, at).startDate).toBe('2025-12-27');
    expect(statisticsWindow('lastMonth', timezone, new Date('2024-03-01T07:00:00Z')).endDate).toBe('2024-02-29');
    expect(statisticsWindow('lastQuarter', timezone, at).startDate).toBe('2025-10-01');
    expect(statisticsWindow('today', 'America/New_York', new Date('2026-10-16T02:00:00Z')).startDate).toBe('2026-10-15');
    const dst = statisticsWindow('recent7', 'America/New_York', new Date('2026-03-10T07:00:00Z'));
    expect(dst.startDate).toBe('2026-03-04');
  });
  it('merges long historical charts before aggregation and leaves the v1 API default intact', () => {
    const year = statisticsRange({ date: '2025-01-01' }, timezone, now);
    expect(statisticsResolution(year, 'day', '', now)).toBe('month');
    expect(statisticsResolution(year, 'week', '', now)).toBe('month');
    expect(statisticsRange({}, timezone, now).period).toBe('year');
    for (const option of statisticsWindows) expect(statisticsWindow(option.value, timezone, now).endDate <= '2026-10-16').toBe(true);
    expect(() => statisticsWindow('all', timezone, now)).toThrow();
  });
});
