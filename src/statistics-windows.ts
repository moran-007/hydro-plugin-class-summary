import moment from 'moment-timezone';
import type { StatisticsGranularity, StatisticsRange } from './statistics';

export const statisticsWindows = [
  ['recent7', '近 7 天'], ['recent30', '近 30 天'], ['recent90', '近 90 天'], ['recent180', '近 180 天'], ['recent365', '近 12 个月'],
  ['today', '今日'], ['yesterday', '昨日'], ['week', '本周'], ['lastWeek', '上周'], ['month', '本月'], ['lastMonth', '上月'],
  ['quarter', '本季度'], ['lastQuarter', '上季度'], ['year', '本年'], ['lastYear', '去年'],
].map(([value, label]) => ({ value, label }));

/** UI presets only. The public v1 API keeps its existing range/default contract. */
export function statisticsWindow(window: string, timezone: string, now = new Date()) {
  if (!statisticsWindows.some(option => option.value === window)) throw new Error('统计时间范围无效');
  let start = moment(now).tz(timezone).startOf('day'), end = start.clone();
  if (window === 'yesterday') { start.subtract(1, 'day'); end = start.clone(); }
  else if (window.startsWith('recent')) {
    const days = Number(window.slice(6));
    if (days === 365) start.startOf('month').subtract(11, 'months');
    else start.subtract(days - 1, 'days');
  } else if (window !== 'today') {
    const unit = window.replace(/^last/, '').toLowerCase() as 'week' | 'month' | 'quarter' | 'year';
    start.startOf(unit === 'week' ? 'isoWeek' : unit);
    if (window.startsWith('last')) { end = start.clone().subtract(1, 'day'); start.subtract(1, unit); }
  }
  return { period: 'custom', startDate: start.format('YYYY-MM-DD'), endDate: end.format('YYYY-MM-DD') };
}

export function statisticsResolution(range: StatisticsRange, requested = '', window = '', now = new Date()): StatisticsGranularity {
  const end = moment.min(moment(range.endAtExclusive), moment(now).tz(range.timezone).add(1, 'day').startOf('day'));
  const days = Math.max(0, end.diff(moment(range.startAt), 'days', true));
  if (!['', 'auto', 'day', 'week', 'month'].includes(requested)) throw new Error('统计粒度无效');
  const automatic = /year/i.test(window) || window === 'recent365' || days > 90 ? 'month' : days > 7 ? 'week' : 'day';
  // Historical/custom reports keep their entire chosen range; aggregate before rendering rather than truncate totals.
  if (requested === 'day') return days > 93 ? 'month' : days > 31 ? 'week' : 'day';
  if (requested === 'week') return days > 93 ? 'month' : 'week';
  return requested === 'month' ? 'month' : automatic;
}
