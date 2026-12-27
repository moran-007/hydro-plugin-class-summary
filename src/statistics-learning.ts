import moment from 'moment-timezone';
import { statisticsRange, type StatisticsRange } from './statistics';

export interface LearningStudent {
  uid: number;
  name: string;
  url: string;
  attempted: number;
  solved: number;
  submissions: number;
  acceptedSubmissions: number;
  passRate: number;
  activeDays: number;
  lastActiveDate: string;
}
export interface LearningProblemEvidence {
  uid: number;
  pid: number;
  submissions: number;
  acceptedSubmissions: number;
  solved: number;
}
export interface LearningVisibleProblem { pid: number; title: string; url: string; tags: string[] }
export function topicRanking(rows: Array<{ uid: number; topics: Array<{ name: string; solved: number; expected: number; completionRate: number | null }> }>, topic: string) {
  const ranked = rows.flatMap(row => {
    const value = row.topics.find(item => item.name === topic);
    return value && value.expected > 0 ? [{ uid: row.uid, solved: value.solved, expected: value.expected, completionRate: value.completionRate, rank: 0 }] : [];
  }).sort((a, b) => b.solved - a.solved || a.uid - b.uid);
  let rank = 0, last = -1;
  for (let index = 0; index < ranked.length; index++) {
    if (ranked[index].solved !== last) rank = index + 1;
    last = ranked[index].solved; ranked[index].rank = rank;
  }
  return ranked;
}
export interface LearningAnalysisInput {
  students: LearningStudent[];
  problems: LearningProblemEvidence[];
  visibleProblems: LearningVisibleProblem[];
  taskPids: number[];
  topics?: Array<{ name: string; problemIds: number[] }>;
  previous?: Array<{ uid: number; submissions: number; solved: number; activeDays: number }>;
  rangeLabel: string;
}

/** A bounded, explicit common set. IDs are local Hydro numeric problem IDs. */
export function parseTaskPids(value: unknown): number[] {
  const rows = Array.isArray(value) ? value : String(value ?? '').split(/[\s,，;；]+/).filter(Boolean);
  if (rows.length > 2000) throw new Error('本次分析题目集最多 200 道题');
  const ids = new Set<number>();
  for (const item of rows) {
    const pid = Number(item);
    if (!/^\d+$/.test(String(item)) || !Number.isSafeInteger(pid) || pid <= 0) throw new Error('题目编号须为正整数');
    ids.add(pid);
  }
  if (ids.size > 200) throw new Error('本次分析题目集最多 200 道题');
  return [...ids].sort((a, b) => a - b);
}

/** Compare elapsed calendar days, rather than a full future month against an elapsed month. */
export function previousStatisticsRange(range: StatisticsRange, now = new Date()): { range: StatisticsRange; partial: boolean } | null {
  const start = moment.tz(range.startDate, 'YYYY-MM-DD', true, range.timezone);
  const selectedEnd = moment.tz(range.endDate, 'YYYY-MM-DD', true, range.timezone);
  const today = moment(now).tz(range.timezone).startOf('day');
  if (!start.isValid() || !selectedEnd.isValid() || !today.isValid() || start.isAfter(today)) return null;
  const partial = !selectedEnd.isBefore(today);
  const currentEnd = selectedEnd.isAfter(today) ? today : selectedEnd;
  const days = currentEnd.diff(start, 'days') + 1;
  if (days < 1 || days > 366) return null;
  const previousStart = start.clone().subtract(days, 'days');
  if (previousStart.year() < 1970) return null;
  return { partial, range: statisticsRange({ period: 'custom', startDate: previousStart.format('YYYY-MM-DD'),
    endDate: start.clone().subtract(1, 'day').format('YYYY-MM-DD') }, range.timezone, now) };
}

const percent = (solved: number, expected: number) => expected ? Math.round(solved / expected * 1000) / 10 : 0;
const positiveInteger = (value: number) => Number.isSafeInteger(value) && value > 0;
const nonnegative = (value: number) => Number.isFinite(value) ? Math.max(0, value) : 0;

/**
 * Evidence-only teacher analysis. There is no AI topic inference or new persistent state.
 * Hidden/unknown metadata is discarded before topic mapping, feedback and linked reviews.
 */
export function learningAnalysis(input: LearningAnalysisInput) {
  const students = [...new Map(input.students.filter(row => positiveInteger(row.uid)).map(row => [row.uid, row])).values()];
  const roster = new Set(students.map(row => row.uid));
  const visible = new Map(input.visibleProblems.filter(row => positiveInteger(row.pid)).map(row => [row.pid, row]));
  const selected = parseTaskPids(input.taskPids);
  const taskMode = selected.length > 0;
  const taskPids = selected.filter(pid => visible.has(pid));
  const taskSet = new Set(taskPids);
  const evidence = new Map<number, Map<number, LearningProblemEvidence>>();
  for (const row of input.problems) {
    if (!roster.has(row.uid) || !visible.has(row.pid) || (taskMode && !taskSet.has(row.pid))) continue;
    if (!evidence.has(row.uid)) evidence.set(row.uid, new Map());
    const previous = evidence.get(row.uid)!.get(row.pid);
    evidence.get(row.uid)!.set(row.pid, { uid: row.uid, pid: row.pid,
      submissions: (previous?.submissions || 0) + nonnegative(row.submissions),
      acceptedSubmissions: (previous?.acceptedSubmissions || 0) + nonnegative(row.acceptedSubmissions),
      solved: Number(Boolean(previous?.solved || row.solved || row.acceptedSubmissions > 0)) });
  }
  const eligiblePids = taskMode ? taskPids : [...new Set([...evidence.values()].flatMap(items => [...items.keys()]))].sort((a, b) => a - b);
  const eligible = new Set(eligiblePids);
  const topicPids = new Map<string, Set<number>>();
  const addTopic = (name: string, pids: number[]) => {
    const label = String(name || '').trim();
    const known = pids.filter(pid => eligible.has(pid) && visible.has(pid));
    if (!label || !known.length) return;
    if (!topicPids.has(label)) topicPids.set(label, new Set());
    for (const pid of known) topicPids.get(label)!.add(pid);
  };
  if (input.topics !== undefined) {
    // An explicit syllabus is authoritative: no fall-through to tags or keyword guesses.
    for (const topic of input.topics) addTopic(topic.name, topic.problemIds || []);
  } else {
    for (const pid of eligiblePids) for (const name of visible.get(pid)!.tags || []) addTopic(name, [pid]);
  }
  const topicDefinitions = [...topicPids].map(([name, pids]) => ({ name, pids: [...pids].sort((a, b) => a - b) }));
  const previousByUid = new Map(input.previous?.map(row => [row.uid, row]) || []);
  const linked = (pids: number[]) => pids.slice(0, 8).map(pid => {
    const problem = visible.get(pid)!;
    return { pid, title: problem.title, url: problem.url };
  });
  let attemptedPairs = 0; let solvedPairs = 0;
  const rows = students.map(student => {
    const records = evidence.get(student.uid) || new Map<number, LearningProblemEvidence>();
    const attempted = [...records].filter(([, row]) => row.submissions > 0 || row.solved > 0).map(([pid]) => pid).sort((a, b) => a - b);
    const attemptedSet = new Set(attempted);
    const solved = attempted.filter(pid => records.get(pid)!.solved > 0);
    const failed = attempted.filter(pid => !records.get(pid)!.solved);
    const unattempted = taskPids.filter(pid => !attemptedSet.has(pid));
    attemptedPairs += attempted.length; solvedPairs += solved.length;
    const task = taskMode ? { expected: taskPids.length, attempted: attempted.length, solved: solved.length,
      unattempted: unattempted.length, unfinished: failed.length, completionRate: percent(solved.length, taskPids.length) } : null;
    const topics = topicDefinitions.map(topic => {
      const topicAttempted = topic.pids.filter(pid => records.get(pid)?.submissions || records.get(pid)?.solved).length;
      const topicSolved = topic.pids.filter(pid => records.get(pid)?.solved).length;
      return { name: topic.name, attempted: topicAttempted, solved: topicSolved, expected: taskMode ? topic.pids.length : 0,
        completionRate: taskMode ? percent(topicSolved, topic.pids.length) : null };
    });
    const previous = previousByUid.get(student.uid);
    const growth = input.previous ? { hasBaseline: Boolean(previous && previous.submissions > 0),
      submissionsDelta: student.submissions - (previous?.submissions || 0), solvedDelta: student.solved - (previous?.solved || 0),
      activeDaysDelta: student.activeDays - (previous?.activeDays || 0), previousSubmissions: previous?.submissions || 0 } : null;
    const review: Array<{ stage: string; title: string; text: string; problems: Array<{ pid: number; title: string; url: string }> }> = [];
    if (failed.length) review.push({ stage: 'retry', title: '先复盘已尝试未通过的题目',
      text: `先从以下 ${Math.min(8, failed.length)} 道可见题目选取适量题目，复盘提交反馈、边界测试和解题步骤；再次提交后再核对通过记录。`, problems: linked(failed) });
    if (unattempted.length) review.push({ stage: 'start', title: '安排尚未尝试的分析题目',
      text: student.submissions ? '与教师确认本次练习计划，先完成基础或课堂指定题，再安排其余尚无提交的题目。'
        : '本期暂无提交记录；先与教师确认练习计划、题目权限和统计范围，再从本次分析题目中选择适量题目开始。', problems: linked(unattempted) });
    if (solved.length) review.push({ stage: 'retest', title: '间隔复测已通过题目',
      text: '可在 1～3 天后脱离原代码复述思路并重做少量题目，约一周后再复测；具体间隔由教师按课程安排调整。', problems: linked(solved) });
    if (!review.length) review.push({ stage: 'confirm', title: '先补充复习依据',
      text: '当前范围暂无可用于题目级复习的可见记录。请教师确认练习计划、统计范围和可见题目后再制定复习安排。', problems: [] });
    let feedback = task
      ? `${input.rangeLabel}：本次 ${task.expected} 道分析题目中，已通过 ${task.solved} 道，${task.unfinished} 道已尝试未通过，${task.unattempted} 道尚无提交；完成率 ${task.completionRate}%。`
      : `${input.rangeLabel}：可见题目中通过 ${solved.length} 道、${failed.length} 道已尝试未通过；未指定共同题目集，不计算任务完成率和排名。`;
    if (!student.submissions) feedback += '本期暂无提交记录，请先确认练习计划和统计范围。';
    if (growth) feedback += growth.hasBaseline
      ? `相较上一等长时段，提交次数变化 ${growth.submissionsDelta >= 0 ? '+' : ''}${growth.submissionsDelta}，通过题数变化 ${growth.solvedDelta >= 0 ? '+' : ''}${growth.solvedDelta}；仅反映记录变化。`
      : '上期无提交记录，比较基线不足，不计算百分比增长。';
    return { uid: student.uid, task, topics, rank: null as number | null, growth, review, feedback };
  });
  if (taskMode && taskPids.length) {
    const sorted = [...rows].sort((a, b) => b.task!.solved - a.task!.solved || a.uid - b.uid);
    let rank = 0; let previousSolved = -1;
    sorted.forEach((row, index) => { if (row.task!.solved !== previousSolved) rank = index + 1;
      previousSolved = row.task!.solved; row.rank = rank; });
  }
  const topics = topicDefinitions.map(topic => {
    const values = rows.map(row => row.topics.find(item => item.name === topic.name)!);
    const expectedPairs = taskMode ? topic.pids.length * students.length : 0;
    const solvedPairs = values.reduce((sum, row) => sum + row.solved, 0);
    return { ...topic, expectedPairs, solvedPairs, attemptedPairs: values.reduce((sum, row) => sum + row.attempted, 0),
      completionRate: expectedPairs ? percent(solvedPairs, expectedPairs) : null };
  });
  const expectedPairs = taskMode ? taskPids.length * students.length : 0;
  const review = [...topics].sort((a, b) => {
    const aPending = (taskMode ? a.expectedPairs : a.attemptedPairs) - a.solvedPairs;
    const bPending = (taskMode ? b.expectedPairs : b.attemptedPairs) - b.solvedPairs;
    return bPending - aPending || a.name.localeCompare(b.name);
  }).slice(0, 3).map(topic => taskMode
    ? `${topic.name}：共同题目集内通过 ${topic.solvedPairs}/${topic.expectedPairs} 学员题次；先核对尚无提交与已尝试未通过的题目，安排课堂讲评和后续复测。`
    : `${topic.name}：可见记录中通过 ${topic.solvedPairs}/${topic.attemptedPairs} 学员题次；优先复盘已尝试未通过的题目，再进行间隔复测。`);
  return { taskMode, taskCount: taskPids.length, expectedPairs, solvedPairs, attemptedPairs,
    completionRate: expectedPairs ? percent(solvedPairs, expectedPairs) : null, topics, rows, review };
}
