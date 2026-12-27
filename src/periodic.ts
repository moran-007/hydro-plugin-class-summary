import moment from 'moment-timezone';
import { observationCodeHabitText } from './report';
import type {
  PeriodType,
  PeriodicSummaryFacts,
  StudentAnalysisSnapshot,
  TeacherObservation,
} from './types';

export interface PeriodRange {
  type: PeriodType;
  startAt: Date;
  endAt: Date;
  label: string;
  referenceDate: string;
}

export interface PeriodicObservation extends TeacherObservation {
  sessionId?: string;
}

export interface PeriodicReportEvidence {
  sessionId?: string;
  codeHabit?: string;
  content?: string;
}

function unique(items: string[]) {
  return [...new Set(items.filter(Boolean))];
}

function clean(value: unknown) {
  return String(value || '').trim().replace(/[。；;\s]+$/, '');
}

export function resolvePeriodRange(typeValue: unknown, referenceValue: unknown, timezone: string): PeriodRange {
  const type: PeriodType = ['month', 'quarter', 'year'].includes(String(typeValue))
    ? String(typeValue) as PeriodType
    : 'month';
  const referenceDate = String(referenceValue || moment().tz(timezone).format('YYYY-MM-DD'));
  const point = moment.tz(referenceDate, 'YYYY-MM-DD', true, timezone);
  if (!point.isValid()) throw new Error('汇总日期无效');
  let start = point.clone().startOf('month');
  let end = point.clone().endOf('month');
  let label = point.format('YYYY 年 M 月');
  if (type === 'quarter') {
    const quarter = Math.floor(point.month() / 3) + 1;
    start = point.clone().month((quarter - 1) * 3).startOf('month');
    end = start.clone().add(3, 'months').subtract(1, 'millisecond');
    label = `${point.year()} 年第 ${quarter} 季度`;
  } else if (type === 'year') {
    start = point.clone().startOf('year');
    end = point.clone().endOf('year');
    label = `${point.year()} 年`;
  }
  return { type, startAt: start.toDate(), endAt: end.toDate(), label, referenceDate };
}

export function buildPeriodicSummaryContent(
  studentName: string,
  range: Pick<PeriodRange, 'label'>,
  snapshots: StudentAnalysisSnapshot[],
  observations: PeriodicObservation[],
  reports: PeriodicReportEvidence[] = [],
  problemTitles: ReadonlyMap<number, string> = new Map(),
) {
  const facts: PeriodicSummaryFacts = snapshots.reduce((total, snapshot) => ({
    sessions: total.sessions + 1,
    attempted: total.attempted + Number(snapshot.facts.attempted || 0),
    solved: total.solved + Number(snapshot.facts.solved || 0),
    submissions: total.submissions + Number(snapshot.facts.submissions || 0),
    firstTryAccepted: total.firstTryAccepted + Number(snapshot.facts.firstTryAccepted || 0),
    wa: total.wa + Number(snapshot.facts.wa || 0),
    ce: total.ce + Number(snapshot.facts.ce || 0),
    tle: total.tle + Number(snapshot.facts.tle || 0),
  }), { sessions: 0, attempted: 0, solved: 0, submissions: 0, firstTryAccepted: 0, wa: 0, ce: 0, tle: 0 });

  const activityTotals = new Map<string, { label: string; attempted: number; solved: number; submissions: number }>();
  for (const snapshot of snapshots) {
    for (const activity of snapshot.activities) {
      const key = activity.type || activity.label;
      const current = activityTotals.get(key) || { label: activity.label || activity.type, attempted: 0, solved: 0, submissions: 0 };
      current.attempted += Number(activity.attempted || 0);
      current.solved += Number(activity.solved || 0);
      current.submissions += Number(activity.submissions || 0);
      activityTotals.set(key, current);
    }
  }
  const activityText = [...activityTotals.values()]
    .map((item) => `${item.label} ${item.attempted} 题次（完成 ${item.solved}、提交 ${item.submissions} 次）`)
    .join('；');

  const teacherWeaknesses = unique(observations.map((item) => clean(item.weakness)));
  const unfinishedPids = [...new Set(snapshots.flatMap((snapshot) => snapshot.problemTraces
    .filter((trace) => !trace.solved)
    .map((trace) => Number(trace.pid))))];
  const retriedPids = [...new Set(snapshots.flatMap((snapshot) => snapshot.problemTraces
    .filter((trace) => trace.attempts > 1)
    .map((trace) => Number(trace.pid))))];
  const named = (pids: number[]) => unique(pids.map((pid) => clean(problemTitles.get(pid))));
  const unfinishedTitles = named(unfinishedPids);
  const retriedTitles = named(retriedPids);
  const weaknessEvidence = [
    unfinishedTitles.length ? `未完成题目 ${unfinishedTitles.join('、')}` : unfinishedPids.length ? `有 ${unfinishedPids.length} 道题尚未完成` : '',
    facts.wa ? `${facts.wa} 次答案错误` : '',
    facts.ce ? `${facts.ce} 次编译问题` : '',
    facts.tle ? `${facts.tle} 次运行超时` : '',
    retriedTitles.length ? `重复提交涉及 ${retriedTitles.join('、')}` : retriedPids.length ? `有 ${retriedPids.length} 道题出现重复提交` : '',
  ].filter(Boolean);
  const weakness = unique([...teacherWeaknesses, ...weaknessEvidence]).join('；')
    || '现有答题记录和教师观察未显示明确薄弱点';

  const codeHabits = unique(observations.flatMap((item) => [
    ...observationCodeHabitText(item),
    clean(item.codeHabit),
  ]).concat(reports.map((item) => clean(item.codeHabit))));
  const codeHabit = codeHabits.join('、') || '本周期没有已保存的源代码分析证据，暂无足够证据判断';
  const notes = unique(observations.map((item) => clean(item.note))).slice(-5);

  const nextSteps = [
    unfinishedTitles.length ? `优先复盘未完成题目 ${unfinishedTitles.join('、')}` : unfinishedPids.length ? '优先复盘本周期尚未完成的题目' : '',
    facts.ce ? '持续执行提交前编译检查' : '',
    facts.wa ? '归纳答案错误对应题目的样例与边界情况' : '',
    facts.tle ? '复盘运行超时题目的复杂度与实现' : '',
    !unfinishedPids.length && !facts.wa && !facts.ce && !facts.tle ? '继续保持，并通过下一周期的课堂记录验证稳定性' : '',
  ].filter(Boolean);

  const lines = [
    `${studentName}在 ${range.label}共纳入 ${facts.sessions} 节课堂，累计做了 ${facts.attempted} 题次，提交了 ${facts.submissions} 次，完成了 ${facts.solved} 题次。`,
    `具体答题情况：首次提交通过 ${facts.firstTryAccepted} 题次${activityText ? `；${activityText}` : ''}。`,
    `阶段薄弱点：${weakness}。`,
    `代码习惯：${codeHabit}。`,
    `后续需要：${nextSteps.join('；')}。`,
    notes.length ? `教师历史点评：${notes.join('；')}。` : '',
  ].filter(Boolean);
  return { facts, content: lines.join('\n\n'), observationCount: observations.length };
}
