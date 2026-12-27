import moment from 'moment-timezone';
import type { StatisticsRange, StatisticsGranularity } from './statistics';
interface DisplayDay { date: string; submissions: number; acceptedSubmissions: number }

/** Both charts consume the same API series; only elapsed periods enter the view. */
export function statisticsDisplay(days: DisplayDay[], series: DisplayDay[], range: StatisticsRange, now = new Date(), granularity?: StatisticsGranularity) {
  const today = moment(now).tz(range.timezone).format('YYYY-MM-DD');
  const endDate = today < range.endDate ? today : range.endDate;
  const resolution = granularity || (series[0]?.date.length === 7 ? 'month'
    : series.length > 1 && moment(series[1].date).diff(moment(series[0].date), 'days') > 1 ? 'week' : 'day');
  const visibleSeries = series.filter(row => `${row.date.length === 7 ? `${row.date}-01` : row.date}` <= endDate).map(row => {
    const start = row.date.length === 7 ? `${row.date}-01` : row.date;
    const last = moment.tz(start, range.timezone).add(1, resolution === 'month' ? 'month' : resolution === 'week' ? 'week' : 'day')
      .subtract(1, 'day').format('YYYY-MM-DD');
    return { ...row, periodKey: row.date, date: start < range.startDate ? range.startDate : start, endDate: last < endDate ? last : endDate, level: 0 };
  });
  const peak = Math.max(1, ...visibleSeries.map(row => row.submissions));
  for (const row of visibleSeries) row.level = row.submissions ? Math.ceil(row.submissions / peak * 4) : 0;
  const columns: Array<{ label: string; cells: Array<typeof visibleSeries[number] | null> }> = [];
  if (resolution === 'month') {
    for (const row of visibleSeries) columns.push({ label: `${Number(row.date.slice(5, 7))}月`, cells: [row] });
  } else if (resolution === 'week') {
    for (const row of visibleSeries) columns.push({ label: `${row.date.slice(5)}～${row.endDate.slice(5)}`, cells: [row] });
  } else if (visibleSeries.length) {
    const padding = moment.tz(visibleSeries[0].date, range.timezone).isoWeekday() - 1;
    const cells = [...Array.from({ length: padding }, () => null), ...visibleSeries];
    for (let i = 0; i < cells.length; i += 7) {
      const group = cells.slice(i, i + 7), first = group.find(row => row?.date.endsWith('-01'));
      columns.push({ label: first ? `${Number(first.date.slice(5, 7))}月` : '', cells: group });
    }
  }
  const points = visibleSeries.map((row, index) => ({ ...row,
    x: 45 + (index + 0.5) * 470 / visibleSeries.length, barWidth: Math.min(16, 470 / visibleSeries.length * 0.3),
    height: row.submissions / peak * 145, acceptedHeight: row.acceptedSubmissions / peak * 145,
    y: 175 - row.submissions / peak * 145, acceptedY: 175 - row.acceptedSubmissions / peak * 145 }));
  return { resolution, columns, empty: !visibleSeries.length, endDate: days.filter(day => day.date <= today).at(-1)?.date || '', series: visibleSeries,
    chart: { peak, points, submissions: points.map(p => `${p.x},${p.y}`).join(' '), accepted: points.map(p => `${p.x},${p.acceptedY}`).join(' ') } };
}
