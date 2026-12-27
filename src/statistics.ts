import moment from 'moment-timezone';

export type StatisticsPeriod = 'week' | 'month' | 'year' | 'custom';
export type StatisticsGranularity = 'day' | 'week' | 'month';
export interface StatisticsRange {
  period: StatisticsPeriod;
  startDate: string;
  endDate: string;
  startAt: Date;
  endAtExclusive: Date;
  timezone: string;
  label: string;
}
/** One database-aggregated student/problem/day. No source code is loaded. */
export interface StatisticsGroup {
  _id: { date: string; uid: number; pid: number; lang?: string };
  submissions: number;
  acceptedSubmissions: number;
}
export interface StatisticsCounts {
  submissions: number;
  acceptedSubmissions: number;
  attempted: number;
  solved: number;
  attemptedPairs: number;
  solvedPairs: number;
  passRate: number;
}

export function statisticsRange(values: Record<string, unknown>, timezone: string, now = new Date()): StatisticsRange {
  if (!moment.tz.zone(timezone)) throw new Error('统计时区无效');
  const period = String(values.period || 'year') as StatisticsPeriod;
  if (!['week', 'month', 'year', 'custom'].includes(period)) throw new Error('请选择有效的统计周期');
  const reference = values.date ? moment.tz(String(values.date), 'YYYY-MM-DD', true, timezone) : moment(now).tz(timezone);
  if (!reference.isValid()) throw new Error('统计日期无效');
  let start = reference.clone().startOf(period === 'week' ? 'isoWeek' : period === 'month' ? 'month' : 'year');
  let end = start.clone().add(1, period === 'week' ? 'week' : period === 'month' ? 'month' : 'year');
  if (period === 'custom') {
    start = moment.tz(String(values.startDate || ''), 'YYYY-MM-DD', true, timezone);
    const last = moment.tz(String(values.endDate || ''), 'YYYY-MM-DD', true, timezone);
    if (!start.isValid() || !last.isValid()) throw new Error('请填写有效的起止日期');
    end = last.add(1, 'day');
  }
  const days = end.diff(start, 'days');
  if (days < 1 || days > 366) throw new Error('统计范围须为 1～366 天，可分年度查询');
  if (start.year() < 1970 || end.year() > 2106) throw new Error('统计日期超出评测记录支持范围');
  const startDate = start.format('YYYY-MM-DD');
  const endDate = end.clone().subtract(1, 'day').format('YYYY-MM-DD');
  return { period, startDate, endDate, startAt: start.toDate(), endAtExclusive: end.toDate(), timezone,
    label: period === 'year' ? `${start.year()} 年` : `${startDate} 至 ${endDate}` };
}

export function statisticsGranularity(value: unknown): StatisticsGranularity {
  const granularity = String(value || 'week');
  if (!['day', 'week', 'month'].includes(granularity)) throw new Error('请选择日、周或月');
  return granularity as StatisticsGranularity;
}

export function statisticsUids(value: unknown): number[] {
  const rows = Array.isArray(value) ? value : String(value ?? '').split(/[\s,，;；]+/).filter(Boolean);
  const ids = new Set<number>();
  for (const item of rows) {
    const uid = Number(item);
    if (!/^\d+$/.test(String(item)) || !Number.isSafeInteger(uid) || uid <= 1) throw new Error('学员 UID 须为大于 1 的整数');
    ids.add(uid);
  }
  if (ids.size > 1000) throw new Error('班级名单最多 1000 人');
  return [...ids].sort((a, b) => a - b);
}

export function portraitTags(value: unknown): string[] {
  const rows = Array.isArray(value) ? value.map(String) : String(value || '').split(/[,，\n;；]+/);
  const tags = [...new Set(rows.map(item => item.trim()).filter(Boolean))];
  if (tags.length > 20 || tags.some(item => item.length > 30)) throw new Error('个人标签最多 20 个，每个最多 30 字');
  return tags;
}

class Counter {
  submissions = 0;
  acceptedSubmissions = 0;
  problems = new Set<number>();
  solvedProblems = new Set<number>();
  pairs = new Set<string>();
  solvedPairs = new Set<string>();
  dates = new Set<string>();
  add(row: StatisticsGroup) {
    this.submissions += row.submissions;
    this.acceptedSubmissions += row.acceptedSubmissions;
    this.problems.add(row._id.pid);
    this.pairs.add(`${row._id.uid}:${row._id.pid}`);
    this.dates.add(row._id.date);
    if (row.acceptedSubmissions) {
      this.solvedProblems.add(row._id.pid);
      this.solvedPairs.add(`${row._id.uid}:${row._id.pid}`);
    }
  }
  result(): StatisticsCounts {
    return { submissions: this.submissions, acceptedSubmissions: this.acceptedSubmissions,
      attempted: this.problems.size, solved: this.solvedProblems.size,
      attemptedPairs: this.pairs.size, solvedPairs: this.solvedPairs.size,
      passRate: this.submissions ? Math.round(this.acceptedSubmissions / this.submissions * 1000) / 10 : 0 };
  }
}

export function buildStatistics(groups: StatisticsGroup[], range: StatisticsRange,
  granularity: StatisticsGranularity, roster: number[] = [], includeStudentSeries = false) {
  const total = new Counter();
  const daily = new Map<string, Counter>();
  const periods = new Map<string, Counter>();
  const students = new Map<number, Counter>(roster.map(uid => [uid, new Counter()]));
  const studentPeriods = new Map<number, Map<string, Counter>>();
  const studentProblems = new Map<number, Map<number, Counter>>();
  const problems = new Map<number, Counter>();
  const languages = new Map<string, number>();
  const bucket = (date: string) => granularity === 'day' ? date : granularity === 'month' ? date.slice(0, 7)
    : moment.tz(date, 'YYYY-MM-DD', range.timezone).startOf('isoWeek').format('YYYY-MM-DD');
  const get = <K>(map: Map<K, Counter>, key: K) => {
    if (!map.has(key)) map.set(key, new Counter());
    return map.get(key)!;
  };
  const stop = moment.tz(range.endDate, 'YYYY-MM-DD', range.timezone).add(1, 'day');
  for (let day = moment.tz(range.startDate, 'YYYY-MM-DD', range.timezone); day.isBefore(stop); day.add(1, 'day')) {
    const date = day.format('YYYY-MM-DD');
    daily.set(date, new Counter());
    get(periods, bucket(date));
  }
  for (const row of groups) {
    if (!daily.has(row._id.date)) continue;
    total.add(row);
    daily.get(row._id.date)!.add(row);
    get(periods, bucket(row._id.date)).add(row);
    get(students, row._id.uid).add(row);
    if (includeStudentSeries) {
      if (!studentPeriods.has(row._id.uid)) studentPeriods.set(row._id.uid, new Map());
      get(studentPeriods.get(row._id.uid)!, bucket(row._id.date)).add(row);
      if (!studentProblems.has(row._id.uid)) studentProblems.set(row._id.uid, new Map());
      get(studentProblems.get(row._id.uid)!, row._id.pid).add(row);
    }
    get(problems, row._id.pid).add(row);
    const lang = String(row._id.lang || '未知语言');
    languages.set(lang, (languages.get(lang) || 0) + row.submissions);
  }
  const days = [...daily].map(([date, counts]) => ({ date, ...counts.result() }));
  const maximum = Math.max(1, ...days.map(day => day.submissions));
  const level = (n: number) => n === 0 ? 0 : Math.min(4, Math.max(1, Math.ceil(n / maximum * 4)));
  const padding = moment.tz(range.startDate, 'YYYY-MM-DD', range.timezone).isoWeekday() - 1;
  const heatmap = [...Array.from({ length: padding }, () => ({ date: '', submissions: 0, acceptedSubmissions: 0, level: 0 })),
    ...days.map(day => ({ ...day, level: level(day.submissions) }))];
  const weeks = Array.from({ length: Math.ceil(heatmap.length / 7) }, (_, i) => heatmap.slice(i * 7, i * 7 + 7));
  const series = [...periods].map(([date, counts]) => ({ date, ...counts.result() }));
  const peak = Math.max(1, ...series.map(point => point.submissions));
  let longestStreak = 0; let streak = 0;
  for (const day of days) { streak = day.submissions ? streak + 1 : 0; longestStreak = Math.max(longestStreak, streak); }
  const busiestDay = days.reduce((best, day) => day.submissions > best.submissions ? day : best, { date: '', submissions: 0 });
  const chart = series.map((point, i) => ({ ...point,
    x: 45 + (series.length === 1 ? 430 : i / (series.length - 1) * 860),
    y: 175 - point.submissions / peak * 145, acceptedY: 175 - point.acceptedSubmissions / peak * 145 }));
  return {
    totals: { ...total.result(), activeDays: total.dates.size,
      activeStudents: [...students.values()].filter(counts => counts.submissions > 0).length, studentCount: students.size },
    days, weeks, monthLabels: weeks.map(week => {
      const first = week.find(day => day.date.endsWith('-01'));
      return first ? `${Number(first.date.slice(5, 7))}月` : '';
    }), series, chart: { peak, points: chart,
      submissions: chart.map(p => `${p.x},${p.y}`).join(' '),
      accepted: chart.map(p => `${p.x},${p.acceptedY}`).join(' ') },
    portrait: { longestStreak, busiestDay,
      languages: [...languages].sort((a, b) => b[1] - a[1]).map(([name, submissions]) => ({ name, submissions })),
      tags: [
        ...(total.dates.size >= 7 ? [{ label: '持续练习', evidence: `本周期有 ${total.dates.size} 个活跃日` }] : []),
        ...(longestStreak >= 3 ? [{ label: '连续打卡', evidence: `最长连续 ${longestStreak} 天提交` }] : []),
        ...(total.problems.size >= 20 ? [{ label: '广泛尝试', evidence: `接触 ${total.problems.size} 道不同题目` }] : []),
        ...(total.submissions >= 10 && total.result().passRate >= 80 ? [{ label: '通过率较高', evidence: `本周期提交通过率 ${total.result().passRate}%` }] : []),
        ...(total.submissions >= 10 && total.submissions > total.pairs.size * 2 ? [{ label: '多次迭代', evidence: `共 ${total.submissions} 次提交、${total.pairs.size} 个学员题目组合` }] : []),
      ] },
    students: [...students].sort(([a], [b]) => a - b).map(([uid, counts]) => ({ uid, ...counts.result(), activeDays: counts.dates.size,
      lastActiveDate: [...counts.dates].sort().at(-1) || '' })),
    studentSeries: [...studentPeriods].map(([uid, counters]) => ({ uid, series: [...counters].map(([date, counts]) => ({ date, ...counts.result() })) })),
    studentProblems: [...studentProblems].sort(([a], [b]) => a - b).flatMap(([uid, counters]) =>
      [...counters].sort(([a], [b]) => a - b).map(([pid, counts]) => ({ uid, pid,
        submissions: counts.submissions, acceptedSubmissions: counts.acceptedSubmissions, solved: Number(counts.solvedProblems.has(pid)) }))),
    problems: [...problems].sort(([a], [b]) => a - b).map(([pid, counts]) => ({ pid, ...counts.result(), students: new Set([...counts.pairs].map(pair => pair.split(':')[0])).size })),
  };
}

export function statisticsSummary(name: string, range: StatisticsRange, totals: ReturnType<typeof buildStatistics>['totals'], isClass: boolean) {
  return `${name}在${range.label}共提交 ${totals.submissions} 次，其中通过提交 ${totals.acceptedSubmissions} 次，通过率 ${totals.passRate}%；`
    + `去重做过 ${totals.attempted} 道题，其中 ${totals.solved} 道在本周期有通过记录；共有 ${totals.activeDays} 个活跃日。`
    + (isClass ? `统计学员 ${totals.studentCount} 人，${totals.activeStudents} 人有提交；按学员分别去重合计做过 ${totals.attemptedPairs} 题次、通过 ${totals.solvedPairs} 题次。` : '');
}
