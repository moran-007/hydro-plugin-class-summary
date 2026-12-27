import { TeachingModel } from './teaching-model';
import { ClassSummaryModel } from './model';
import { StatisticsModel } from './statistics-model';
import { HydroClassSummaryApi } from './hydro-api';
import { learningAnalysis, parseTaskPids, previousStatisticsRange, topicRanking } from './statistics-learning';
import { classroomShare } from './statistics-share';
import type { buildStatistics, StatisticsRange, StatisticsGranularity } from './statistics';

type Data = ReturnType<typeof buildStatistics>;
type Metadata = Record<number, { title: string; hidden: boolean; tags: string[] }>;
export async function teachingStatistics(input: {
  domainId: string; viewerUid: number; teacher: boolean; canOpenSessions: boolean; admin: boolean; canSeeHidden: boolean;
  kind: 'student' | 'class'; name: string; uid: number; uids: number[];
  range: StatisticsRange; granularity: StatisticsGranularity; data: Data;
  students: Array<Data['students'][number] & { name: string; url: string }>;
  docs: Metadata; options: Record<string, unknown>;
  problemUrl: (pid: number) => string; sessionUrl: (id: string, uid: number) => string;
}) {
  const { domainId, range, options } = input;
  const syllabusId = input.teacher ? String(options.syllabusId || '').trim() : '';
  if (syllabusId.length > 120) throw new Error('大纲参数过长');
  const syllabus = syllabusId ? await TeachingModel.get(domainId, syllabusId) : null;
  if (syllabusId && !syllabus) throw new Error('所选课程大纲在当前域不可用');
  if (syllabus && syllabus.domainId !== domainId) throw new Error('共享大纲的题号属于来源域，请使用本域大纲，或不选大纲并填写本域分析题目集');
  const explicitPids = parseTaskPids(options.taskPids);
  const taskPids = explicitPids.length ? explicitPids : parseTaskPids(syllabus?.topics.flatMap(topic => topic.problemIds) || []);
  const taskDocs = taskPids.length ? await HydroClassSummaryApi.problem.statisticsMetadata(domainId, taskPids) : {};
  if (taskPids.some(pid => !taskDocs[pid] || taskDocs[pid].hidden && !input.canSeeHidden)) {
    throw new Error('分析题目集中包含不存在或不可见的题目，请核对题目编号');
  }
  const docs = { ...input.docs, ...taskDocs };
  const visibleProblems = Object.entries(docs).filter(([, doc]) => !doc.hidden || input.canSeeHidden)
    .map(([pid, doc]) => ({ pid: Number(pid), title: doc.title, tags: doc.tags || [], url: input.problemUrl(Number(pid)) }));
  const comparison = String(options.compare) === '1' ? previousStatisticsRange(range) : null;
  let previous: Data | undefined;
  if (comparison) previous = await StatisticsModel.statistics(domainId, comparison.range, input.granularity, input.uids);
  const analysis = learningAnalysis({ students: input.students, problems: input.data.studentProblems,
    visibleProblems, taskPids, topics: syllabus?.topics, previous: previous?.students, rangeLabel: range.label });
  const rankTopic = analysis.taskMode ? String(options.rankTopic || analysis.topics[0]?.name || '').trim() : '';
  if (rankTopic && !analysis.topics.some(topic => topic.name === rankTopic)) throw new Error('所选排名知识点不属于当前题目集，请重新选择');
  const ranking = input.kind === 'class' && rankTopic ? { topic: rankTopic, rows: topicRanking(analysis.rows, rankTopic) } : null;
  const [syllabuses, settings] = await Promise.all([
    input.teacher ? TeachingModel.list(domainId) : Promise.resolve([]),
    input.kind === 'class' ? TeachingModel.pageSettings(domainId) : Promise.resolve(null),
  ]);
  // Named export permission is always read from the trusted domain settings, never from a query flag.
  const canIdentify = settings?.allowNamedClassShare === true;
  const identified = canIdentify && String(options.shareIdentified) === '1';
  const share = input.kind === 'class' ? { ...classroomShare({ name: input.name, rangeLabel: range.label,
    studentCount: input.students.length, activeStudents: input.data.totals.activeStudents,
    submissions: input.data.totals.submissions, attemptedPairs: input.data.totals.attemptedPairs, solvedPairs: input.data.totals.solvedPairs,
    ...(analysis.taskMode ? { task: { expectedPairs: analysis.expectedPairs, solvedPairs: analysis.solvedPairs,
      completionRate: analysis.completionRate || 0 } } : {}),
    topics: analysis.taskMode ? analysis.topics.map(topic => ({ name: topic.name, expectedPairs: topic.expectedPairs, solvedPairs: topic.solvedPairs })) : [],
    review: analysis.review, identified,
    students: identified ? input.students.map(student => ({ name: student.name, attempted: student.attempted, solved: student.solved,
      taskCompletionRate: analysis.rows.find(row => row.uid === student.uid)?.task?.completionRate })) : [],
  }), canIdentify, identified } : null;
  const sessions = input.kind === 'student' && input.canOpenSessions ? (await ClassSummaryModel.listSessionsInRange(domainId,
    range.startAt, new Date(range.endAtExclusive.getTime() - 1), input.admin ? undefined : input.viewerUid))
    .filter(session => session.selectedUids.includes(input.uid)).slice(-5).reverse()
    .map(session => ({ title: session.title, url: input.sessionUrl(session._id, input.uid) })) : [];
  return {
    query: { syllabusId, taskPids: taskPids.join(','), rankTopic, compare: String(options.compare) === '1' ? '1' : '', shareIdentified: identified ? '1' : '' },
    learning: { ...analysis, syllabusTitle: syllabus?.title || '', syllabuses: syllabuses.filter(row => row.domainId === domainId).map(row => ({ id: row._id, title: row.title })),
      comparison: comparison ? { label: comparison.range.label, partial: comparison.partial } : null,
      comparisonUnavailable: String(options.compare) === '1' && !comparison, sessions,
      mappingSource: syllabus ? '所选大纲中明确填写的题目编号' : '题目已有标签（仅作练习参考）',
      topicRanking: ranking, topicCompletion: [...analysis.topics].sort((a, b) => (a.completionRate ?? 0) - (b.completionRate ?? 0)), teacher: input.teacher },
    share,
  };
}
