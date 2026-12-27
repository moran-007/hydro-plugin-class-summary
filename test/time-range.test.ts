import { describe, expect, it } from 'vitest';
import { parseSessionTimeRange } from '../src/time-range';

describe('parseSessionTimeRange', () => {
  it('accepts a two-hour local datetime range', () => {
    const range = parseSessionTimeRange('2026-09-02T13:30', '2026-09-02T15:30');

    expect(range.durationMinutes).toBe(120);
    expect(range.startAt.getFullYear()).toBe(2026);
    expect(range.startAt.getMonth()).toBe(8);
    expect(range.startAt.getDate()).toBe(2);
    expect(range.startAt.getHours()).toBe(13);
    expect(range.startAt.getMinutes()).toBe(30);
  });

  it('rejects reversed and excessively broad ranges before querying Hydro', () => {
    expect(() => parseSessionTimeRange('2026-09-02T15:30', '2026-09-02T13:30'))
      .toThrow('结束时间必须晚于开始时间');
    expect(() => parseSessionTimeRange('2026-09-01T00:00', '2026-09-02T00:01', 24))
      .toThrow('课堂时段不能超过 24 小时');
  });

  it('interprets datetime-local values in the configured timezone instead of the server timezone', () => {
    const utc = parseSessionTimeRange('2026-09-02T13:30', '2026-09-02T15:30', 12, 'UTC');
    expect(utc.startAt.toISOString()).toBe('2026-09-02T13:30:00.000Z');

    const shanghai = parseSessionTimeRange('2026-09-02T13:30', '2026-09-02T15:30', 12, 'Asia/Shanghai');
    expect(shanghai.startAt.toISOString()).toBe('2026-09-02T05:30:00.000Z');
  });
});
