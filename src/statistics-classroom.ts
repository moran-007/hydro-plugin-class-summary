import { statisticsDisplay } from './statistics-display';
import type { StatisticsRange, StatisticsGranularity } from './statistics';

interface Student { uid: number; name: string; url: string; attempted: number; solved: number; submissions: number;
  acceptedSubmissions: number; passRate: number; activeDays: number; lastActiveDate: string }
interface Period { date: string; attempted: number; solved: number; submissions: number; acceptedSubmissions: number }
export function classroomStatistics(students: Student[], studentSeries: Array<{ uid: number; series: Period[] }>,
  series: Period[], range: StatisticsRange, scale: StatisticsGranularity, options: Record<string, unknown>, now = new Date()) {
  const periods = statisticsDisplay([], series, range, now, scale).series;
  const byStudent = new Map(studentSeries.map(row => [row.uid, new Map(row.series.map(period => [period.date, period]))]));
  const max = Math.max(1, ...studentSeries.flatMap(row => row.series.map(period => period.attempted)));
  const all = students.map(row => {
    const unfinished = Math.max(0, row.attempted - row.solved);
    const feedback = `${row.name}，${range.label}内做过 ${row.attempted} 道题，通过 ${row.solved} 道，提交 ${row.submissions} 次，提交通过率 ${row.passRate}%，活跃 ${row.activeDays} 天。`
      + (!row.submissions ? '本周期暂无提交记录，可先确认学习安排。' : unfinished ? `有 ${unfinished} 道本期尝试的题目尚无通过记录，可结合题目明细安排反馈。` : '本期尝试的题目均有通过记录。');
    return { ...row, unfinished, feedback, status: !row.submissions ? '本期无提交' : unfinished ? '有待突破题目' : '本期尝试均有通过',
      periods: periods.map(period => {
        const counts = byStudent.get(row.uid)?.get(period.periodKey);
        return { ...period, attempted: counts?.attempted || 0, solved: counts?.solved || 0,
          level: counts?.attempted ? Math.ceil(counts.attempted / max * 4) : 0 };
      }) };
  });
  const query = String(options.studentQ || '').trim().slice(0, 100), filter = String(options.studentFilter || 'all');
  const sort = ['submissions', 'attempted', 'solved', 'activeDays', 'passRate', 'name'].includes(String(options.studentSort)) ? String(options.studentSort) : 'submissions';
  if (!['all', 'active', 'inactive', 'unfinished'].includes(filter)) throw new Error('学员筛选无效');
  const filtered = all.filter(row => (!query || `${row.name} ${row.uid}`.toLocaleLowerCase().includes(query.toLocaleLowerCase()))
    && (filter === 'all' || filter === 'active' && row.submissions > 0 || filter === 'inactive' && !row.submissions || filter === 'unfinished' && row.unfinished > 0));
  filtered.sort((a, b) => sort === 'name' ? a.name.localeCompare(b.name, 'zh-CN') || a.uid - b.uid
    : (b[sort as keyof Student] as number) - (a[sort as keyof Student] as number) || a.uid - b.uid);
  const requestedPage = Number(options.studentPage || 1);
  if (!Number.isSafeInteger(requestedPage) || requestedPage < 1) throw new Error('学员页码无效');
  const pageSize = 50, page = Math.min(requestedPage, Math.max(1, Math.ceil(filtered.length / pageSize)));
  return { query, filter, sort, page, pageSize, total: filtered.length, allRows: filtered, rows: filtered.slice((page - 1) * pageSize, page * pageSize),
    periods, totalStudents: all.length, activeStudents: all.filter(row => row.submissions > 0).length,
    inactiveStudents: all.filter(row => !row.submissions).length, unfinishedStudents: all.filter(row => row.unfinished > 0).length,
    attemptedPairs: all.reduce((sum, row) => sum + row.attempted, 0), solvedPairs: all.reduce((sum, row) => sum + row.solved, 0) };
}

export function classroomCsv(rows: Array<Student & { unfinished: number; feedback: string }>, learning?: Array<{
  uid: number; task: { expected: number; attempted: number; solved: number; unattempted: number; unfinished: number; completionRate: number } | null;
  growth: { hasBaseline: boolean; submissionsDelta: number; solvedDelta: number; activeDaysDelta: number } | null;
}>) {
  const cell = (value: string | number) => {
    let text = String(value);
    if (/^[\s]*[=+\-@]/.test(text) || /^[\t\r]/.test(text)) text = `'${text}`;
    return `"${text.replace(/"/g, '""')}"`;
  };
  const evidence = new Map((learning || []).map(row => [row.uid, row]));
  const extraHeaders = learning ? ['分析题目数', '本期已完成', '未尝试', '已尝试未通过', '任务完成比例(%)', '上期有记录', '提交变化', '通过题数变化', '活跃日变化'] : [];
  const records = [['UID', '学员', '做过题目', '通过题目', '本期未通过题目', '提交次数', '通过提交', '提交通过率(%)', '活跃天数', '最近提交日期', '反馈摘要', ...extraHeaders],
    ...rows.map(row => {
      const item = evidence.get(row.uid), task = item?.task, growth = item?.growth;
      const extra = learning ? [task?.expected ?? '', task?.solved ?? '', task?.unattempted ?? '', task?.unfinished ?? '', task?.completionRate ?? '',
        growth ? growth.hasBaseline ? '是' : '否' : '', growth?.submissionsDelta ?? '', growth?.solvedDelta ?? '', growth?.activeDaysDelta ?? ''] : [];
      return [row.uid, row.name, row.attempted, row.solved, row.unfinished, row.submissions, row.acceptedSubmissions, row.passRate, row.activeDays, row.lastActiveDate, row.feedback, ...extra];
    })];
  return '\uFEFF' + records.map(row => row.map(cell).join(',')).join('\r\n');
}
