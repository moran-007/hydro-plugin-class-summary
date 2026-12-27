import moment from 'moment-timezone';

export interface SessionTimeRange {
  startAt: Date;
  endAt: Date;
  durationMinutes: number;
}

function parseLocalDateTime(value: unknown, fieldName: string, timezone: string) {
  const text = String(value || '').trim();
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2})?$/.test(text)) {
    throw new Error(`${fieldName}格式无效`);
  }
  if (!moment.tz.zone(timezone)) throw new Error(`插件时区无效：${timezone}`);
  const parsed = moment.tz(text, ['YYYY-MM-DDTHH:mm', 'YYYY-MM-DDTHH:mm:ss'], true, timezone);
  if (!parsed.isValid()) throw new Error(`${fieldName}格式无效`);
  return parsed.toDate();
}

export function parseSessionTimeRange(start: unknown, end: unknown, maxHours = 12, timezone = 'Asia/Shanghai'): SessionTimeRange {
  const startAt = parseLocalDateTime(start, '开始时间', timezone);
  const endAt = parseLocalDateTime(end, '结束时间', timezone);
  const durationMs = endAt.getTime() - startAt.getTime();
  if (durationMs <= 0) throw new Error('结束时间必须晚于开始时间');
  const safeMaxHours = Math.max(1, Number(maxHours) || 12);
  if (durationMs > safeMaxHours * 60 * 60 * 1000) {
    throw new Error(`课堂时段不能超过 ${safeMaxHours} 小时`);
  }
  return {
    startAt,
    endAt,
    durationMinutes: Math.round(durationMs / 60000),
  };
}
