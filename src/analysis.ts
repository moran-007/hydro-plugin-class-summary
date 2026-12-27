import type {
  ActivitySummary,
  ActivityType,
  AnalysisOptions,
  ContestContext,
  ProblemLearningTrace,
  ResolvedActivity,
  StudentAnalysis,
  TimelineEntry,
} from './types';

const TYPE_ORDER: ActivityType[] = ['problem', 'training', 'homework', 'contest', 'exam', 'remediation'];

function compactId(value: unknown) {
  if (value === undefined || value === null) return '';
  if (typeof (value as any)?.toHexString === 'function') return (value as any).toHexString();
  return String(value);
}

export function submissionTimestamp(record: any) {
  if (record?.submittedAt) return new Date(record.submittedAt);
  if (record?._id?.getTimestamp) return record._id.getTimestamp();
  if (record?.judgeAt) return new Date(record.judgeAt);
  if (record?.createdAt) return new Date(record.createdAt);
  return new Date(0);
}

function isValidStudentUid(value: unknown) {
  const uid = Number(value);
  return Number.isInteger(uid) && uid > 1;
}

export function selectCandidateUids(records: unknown[]): number[] {
  const seen = new Set<number>();
  const result: number[] = [];
  for (const record of records as any[]) {
    const uid = Number(record?.uid);
    if (!isValidStudentUid(uid) || seen.has(uid)) continue;
    seen.add(uid);
    result.push(uid);
  }
  return result.sort((left, right) => left - right);
}

export function sanitizeSelectedUids(selected: unknown, candidates: number[]): number[] {
  const raw = Array.isArray(selected) ? selected : selected === undefined || selected === null ? [] : [selected];
  const allowed = new Set(candidates);
  const seen = new Set<number>();
  const result: number[] = [];
  for (const item of raw) {
    const uid = Number(item);
    if (!Number.isInteger(uid) || !allowed.has(uid) || seen.has(uid)) continue;
    seen.add(uid);
    result.push(uid);
  }
  return result;
}

function isExam(context: ContestContext | undefined, contestId: string, options: AnalysisOptions) {
  if (options.examContestIds?.has(contestId)) return true;
  return /考试|测验|测试|模拟(?:赛|考)?|\bexam\b|\btest\b/i.test(context?.title || '');
}

function latestRemediationContest(record: any, options: AnalysisOptions) {
  const at = submissionTimestamp(record).getTime();
  const pid = Number(record?.pid);
  return Object.values(options.contests)
    .filter((context) => context.rule !== 'homework'
      && Array.isArray(context.pids)
      && context.pids.map(Number).includes(pid)
      && context.endAt
      && new Date(context.endAt).getTime() <= at)
    .sort((left, right) => new Date(right.endAt!).getTime() - new Date(left.endAt!).getTime())[0];
}

export function resolveRecordActivity(record: any, options: AnalysisOptions): ResolvedActivity {
  const contestId = compactId(record?.contest);
  if (contestId && options.contests[contestId]) {
    const context = options.contests[contestId];
    if (context.rule === 'homework') {
      return { key: `homework:${contestId}`, type: 'homework', label: context.title || `作业 ${contestId}`, contestId };
    }
    if (isExam(context, contestId, options)) {
      return { key: `exam:${contestId}`, type: 'exam', label: context.title || `考试 ${contestId}`, contestId };
    }
    return { key: `contest:${contestId}`, type: 'contest', label: context.title || `比赛 ${contestId}`, contestId };
  }

  const pid = Number(record?.pid);
  if (options.trainingProblemIds.has(pid)) {
    return { key: `training:${options.trainingId||'configured'}`, type: 'training', label: options.trainingTitle || '训练计划' };
  }
  const remediation = latestRemediationContest(record, options);
  if (remediation) {
    return {
      key: `remediation:${remediation.id}`,
      type: 'remediation',
      label: `赛后补题：${remediation.title}`,
      contestId: remediation.id,
    };
  }
  return { key: 'problem:normal', type: 'problem', label: '普通题库' };
}

function allowedByFilter(activity: ResolvedActivity, options: AnalysisOptions) {
  return !options.sourceFilters || options.sourceFilters[activity.type];
}

export function filterRecordsBySources(records: any[], options: AnalysisOptions) {
  return records.filter((record) => allowedByFilter(resolveRecordActivity(record, options), options));
}

function accepted(record: any, options: AnalysisOptions) {
  if (Number(record?.status) === options.acceptedStatus) return true;
  const score = Number(record?.score);
  return Number.isFinite(score) && score >= Number(options.acceptedScoreThreshold ?? 100);
}

function round(value: number, digits = 1) {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

function minutesBetween(left: Date, right: Date) {
  return Math.max(0, Math.round((right.getTime() - left.getTime()) / 60000));
}

export function buildStudentAnalyses(records: unknown[], options: AnalysisOptions): StudentAnalysis[] {
  const relevant = filterRecordsBySources(records as any[], options)
    .filter((record) => {
      const at = submissionTimestamp(record).getTime();
      return isValidStudentUid(record?.uid) && at >= options.startAt.getTime() && at <= options.endAt.getTime();
    });
  const byStudent = new Map<number, any[]>();
  for (const record of relevant) {
    const uid = Number(record.uid);
    if (!byStudent.has(uid)) byStudent.set(uid, []);
    byStudent.get(uid)!.push(record);
  }

  return [...byStudent.entries()].sort(([left], [right]) => left - right).map(([uid, studentRecords]) => {
    studentRecords.sort((left, right) => submissionTimestamp(left).getTime() - submissionTimestamp(right).getTime());
    const traceMap = new Map<string, { activity: ResolvedActivity; records: any[] }>();
    const activityMap = new Map<string, { activity: ResolvedActivity; records: any[]; traces: Set<string> }>();
    const timeline: TimelineEntry[] = [];

    for (const record of studentRecords) {
      const activity = resolveRecordActivity(record, options);
      const pid = Number(record.pid);
      const traceKey = `${activity.key}:${pid}`;
      if (!traceMap.has(traceKey)) traceMap.set(traceKey, { activity, records: [] });
      traceMap.get(traceKey)!.records.push(record);
      if (!activityMap.has(activity.key)) activityMap.set(activity.key, { activity, records: [], traces: new Set() });
      activityMap.get(activity.key)!.records.push(record);
      activityMap.get(activity.key)!.traces.add(traceKey);
      timeline.push({
        ...activity,
        at: submissionTimestamp(record),
        pid,
        status: Number(record.status),
        score: Number(record.score || 0),
        rid: compactId(record._id ?? record.rid),
      });
    }

    const problemTraces: ProblemLearningTrace[] = [...traceMap.values()].map(({ activity, records: traceRecords }) => {
      const firstSubmissionAt = submissionTimestamp(traceRecords[0]);
      const lastSubmissionAt = submissionTimestamp(traceRecords.at(-1));
      return {
        ...activity,
        pid: Number(traceRecords[0].pid),
        attempts: traceRecords.length,
        solved: traceRecords.some((record) => accepted(record, options)),
        firstTryAccepted: accepted(traceRecords[0], options),
        firstSubmissionAt,
        lastSubmissionAt,
        submissionSpanMinutes: minutesBetween(firstSubmissionAt, lastSubmissionAt),
        statusSequence: traceRecords.map((record) => Number(record.status)),
        scoreSequence: traceRecords.map((record) => Number(record.score || 0)),
        recordIds: traceRecords.map((record) => compactId(record._id ?? record.rid)),
      };
    }).sort((left, right) => left.firstSubmissionAt.getTime() - right.firstSubmissionAt.getTime());

    const traceByKey = new Map(problemTraces.map((trace) => [`${trace.key}:${trace.pid}`, trace]));
    const activities: ActivitySummary[] = [...activityMap.values()].map(({ activity, records: activityRecords, traces }) => ({
      ...activity,
      attempted: traces.size,
      solved: [...traces].filter((key) => traceByKey.get(key)?.solved).length,
      submissions: activityRecords.length,
      firstSubmissionAt: submissionTimestamp(activityRecords[0]),
      lastSubmissionAt: submissionTimestamp(activityRecords.at(-1)),
    })).sort((left, right) => TYPE_ORDER.indexOf(left.type) - TYPE_ORDER.indexOf(right.type)
      || left.firstSubmissionAt.getTime() - right.firstSubmissionAt.getTime());

    const firstSubmissionAt = timeline[0]?.at;
    const lastSubmissionAt = timeline.at(-1)?.at;
    let activeTimeMilliseconds = 0;
    for (let index = 1; index < timeline.length; index++) {
      const gap = Math.max(0, timeline[index].at.getTime() - timeline[index - 1].at.getTime());
      if (gap <= options.activeGapMinutes * 60000) activeTimeMilliseconds += gap;
    }
    const activeTimeMinutes = Math.round(activeTimeMilliseconds / 60000);
    const attempted = problemTraces.length;
    const solved = problemTraces.filter((trace) => trace.solved).length;
    const firstTryAccepted = problemTraces.filter((trace) => trace.firstTryAccepted).length;
    return {
      uid,
      facts: {
        attempted,
        solved,
        submissions: studentRecords.length,
        firstTryAccepted,
        wa: studentRecords.filter((record) => options.statusKinds.wa.includes(Number(record.status))).length,
        ce: studentRecords.filter((record) => options.statusKinds.ce.includes(Number(record.status))).length,
        tle: studentRecords.filter((record) => options.statusKinds.tle.includes(Number(record.status))).length,
        acRate: attempted ? round(solved / attempted * 100) : 0,
        firstTryRate: attempted ? round(firstTryAccepted / attempted * 100) : 0,
        averageAttempts: attempted ? round(studentRecords.length / attempted, 2) : 0,
        firstSubmissionAt,
        lastSubmissionAt,
        submissionSpanMinutes: firstSubmissionAt && lastSubmissionAt ? minutesBetween(firstSubmissionAt, lastSubmissionAt) : 0,
        activeTimeMinutes,
      },
      activities,
      problemTraces,
      timeline,
    };
  });
}
