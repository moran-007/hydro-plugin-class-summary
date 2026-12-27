import {
  ForbiddenError,
  Handler,
  NotFoundError,
  PERM,
  STATUS,
  ValidationError,
} from 'hydrooj';
import moment from 'moment-timezone';
import { canAccessTeacherResource } from './access';
import { buildStudentAnalyses, filterRecordsBySources, sanitizeSelectedUids, selectCandidateUids } from './analysis';
import { DEFAULT_SOURCE_FILTERS } from './config';
import { trustedDomainId } from './domain';
import { safePublicError } from './errors';
import { externalOriginalUidForDisplay, externalSessionUsers } from './external-service';
import { parseInlineTeacherObservation, parseTeacherObservation, resolveGenerationTargets } from './generation-form';
import { HydroClassSummaryApi } from './hydro-api';
import { reportJobId } from './job-id';
import { ClassSummaryModel } from './model';
import { TeachingModel } from './teaching-model';
import { SUMMARY_KINDS, summaryKind, kindSources, activityIds, type SummaryKind } from './summary-kinds';
import {listSelectableActivities,type SelectedActivity} from './activity-selector';
import { KNOWLEDGE_LEVELS, sessionSyllabusIds, syllabusReferenceKey, topicNames } from './knowledge';
import { sessionGenerationReference, validatedSyllabusIds } from './generation-reference';
import { withKnowledgeStars } from './report-knowledge';
import { CurriculumModel } from './curriculum';
import { StatisticsModel } from './statistics-model';
import { AiGovernance } from './ai-governance';
import { buildPeriodicSummaryContent, resolvePeriodRange } from './periodic';
import { resolveProfileScope } from './profile-rules';
import { normalizeGenerationCooldownMinutes } from './rate-limit';
import { humanizeProblemReferences, reportDisplayPoints } from './report';
import { linkifyProblemTitles, resolveProblemUrl, type ProblemLinkEvidence } from './problem-links';
import type { ReportJobRunner } from './report-service';
import { parseSessionTimeRange } from './time-range';
import type {
  ActivitySourceFilters,
  AnalysisOptions,
  PluginConfig,
  ReportBatch,
  ReportJob,
  ReportProfile,
  ReportSection,
  StudentAnalysisSnapshot,
  TeachingSession,
} from './types';

type HandlerCtor = new (...args: any[]) => Handler;

const REPORT_SECTIONS: ReportSection[] = [
  'overall', 'completion', 'knowledge', 'weakness', 'progress', 'observation', 'advice', 'data',
];
const REPORT_SECTION_LABELS: Record<ReportSection, string> = {
  overall: '整体概况',
  completion: '完成情况',
  knowledge: '学习成果',
  weakness: '薄弱点',
  progress: '阶段变化',
  observation: '教师点评',
  advice: '后续建议',
  data: '客观数据',
};
const BATCH_STATUS_LABELS: Record<string, string> = {
  waiting: '等待中',
  processing: '生成中',
  completed: '已完成',
  partial: '部分失败',
};
const JOB_STATUS_LABELS: Record<string, string> = {
  staging: '准备中',
  waiting: '等待中',
  processing: '生成中',
  completed: '已完成',
  failed: '失败',
};
const SESSION_STATUS_LABELS: Record<string, string> = {
  analyzed: '已分析',
  generating: '生成中',
  ready: '已完成',
  partial: '部分失败',
};

function getArg(handler: Handler, name: string, fallback: any = '') {
  return handler.args?.[name] ?? handler.request?.body?.[name] ?? handler.request?.query?.[name] ?? fallback;
}

function getArgList(handler: Handler, name: string) {
  const value = getArg(handler, name, []);
  const rows = Array.isArray(value) ? value : [value];
  return rows.flatMap((item) => String(item || '').split(/[,，]/))
    .map((item) => item.trim())
    .filter(Boolean);
}

function currentDomainId(handler: Handler) {
  return trustedDomainId(handler);
}

function asBool(value: unknown) {
  return value === true || value === 'true' || value === 'on' || value === '1' || value === 1;
}

function cleanText(value: unknown, maxLength: number) {
  return String(value || '').trim().slice(0, maxLength);
}

function integer(value: unknown, fallback = 0) {
  const number = Number(value);
  return Number.isInteger(number) ? number : fallback;
}

function boundedNumber(value: unknown, fallback: number, min: number, max: number) {
  const number = Number(value);
  return Number.isFinite(number) ? Math.min(max, Math.max(min, number)) : fallback;
}

function parsePidList(value: unknown) {
  const rows = Array.isArray(value) ? value : String(value || '').split(/[\s,，;；]+/);
  return [...new Set(rows.map(Number).filter((pid) => Number.isInteger(pid) && pid > 0))];
}

function parseIdList(value: unknown) {
  const rows = Array.isArray(value) ? value : String(value || '').split(/[\s,，;；]+/);
  return [...new Set(rows.map((item) => String(item || '').trim()).filter(Boolean))];
}

function pad(value: number) {
  return String(value).padStart(2, '0');
}

function dateTimeInput(date: Date, timezone: string) {
  return moment(date).tz(timezone).format('YYYY-MM-DDTHH:mm');
}

function dateTimeText(value: unknown, timezone: string) {
  const date = new Date(value as any);
  return Number.isFinite(date.getTime())
    ? moment(date).tz(timezone).format('YYYY-MM-DD HH:mm:ss')
    : '-';
}

function userName(user: any, uid: number) {
  return String(user?.displayName || user?.uname || `学员 ${uid}`);
}

function sessionUsers(session: TeachingSession, uids: number[]) {
  return externalSessionUsers(session, uids) || HydroClassSummaryApi.user.getList(session.domainId, uids);
}

function sourceFiltersFrom(handler: Handler, useDefaults: boolean): ActivitySourceFilters {
  const kind=summaryKind(getArg(handler,'summaryKind'));
  if (useDefaults) return kindSources(kind,{ ...DEFAULT_SOURCE_FILTERS });
  return kindSources(kind,{
    problem: asBool(getArg(handler, 'source_problem')),
    homework: asBool(getArg(handler, 'source_homework')),
    contest: asBool(getArg(handler, 'source_contest')),
    exam: asBool(getArg(handler, 'source_exam')),
    training: asBool(getArg(handler, 'source_training')),
    remediation: asBool(getArg(handler, 'source_remediation')),
  });
}
function selectedActivityIds(handler:Handler){try{return activityIds(getArg(handler,'activityIds'));}catch(error){throw new ValidationError(safePublicError(error,'活动 ID 无效'));}}
async function resolveSelectedActivity(handler:Handler,domainId:string,kind:SummaryKind,required:boolean){
  if(kind==='classroom')return undefined;
  const id=cleanText(getArg(handler,'activityId'),100);
  if(!id){if(required)throw new ValidationError('请先选择一个具体的作业、比赛或训练');return undefined;}
  let rows:SelectedActivity[];
  try{rows=await listSelectableActivities(handler,domainId,kind,'',id);}catch(error){throw new ValidationError(safePublicError(error,'读取活动失败'));}
  if(!rows.length)throw new NotFoundError('所选活动不存在、类型不匹配或无权访问');
  if(kind==='training'&&!rows[0].pids.length)throw new ValidationError('所选训练没有可读取的题目');
  return rows[0];
}

function validateSources(filters: ActivitySourceFilters) {
  if (!Object.values(filters).some(Boolean)) throw new ValidationError('请至少选择一种提交来源');
}

function analysisOptions(
  config: PluginConfig,
  range: { startAt: Date; endAt: Date },
  contests: any,
  sourceFilters: ActivitySourceFilters,
  trainingProblemIds: number[],
  examContestIds: string[],
): AnalysisOptions {
  return {
    ...range,
    acceptedStatus: STATUS.STATUS_ACCEPTED,
    acceptedScoreThreshold: config.acceptedScoreThreshold,
    statusKinds: {
      wa: [STATUS.STATUS_WRONG_ANSWER],
      ce: [STATUS.STATUS_COMPILE_ERROR],
      tle: [STATUS.STATUS_TIME_LIMIT_EXCEEDED],
    },
    activeGapMinutes: config.activeGapMinutes,
    contests,
    trainingProblemIds: new Set(trainingProblemIds),
    examContestIds: new Set(examContestIds),
    sourceFilters,
  };
}

async function loadRangeData(
  domainId: string,
  config: PluginConfig,
  startValue: unknown,
  endValue: unknown,
  sourceFilters: ActivitySourceFilters,
  trainingProblemIds: number[],
  examContestIds: string[],
  kind:SummaryKind='classroom',chosenActivities:string[]=[],selectedActivity?:SelectedActivity,
) {
  validateSources(sourceFilters);
  let range: ReturnType<typeof parseSessionTimeRange>;
  try {
    range = parseSessionTimeRange(startValue, endValue, kind==='classroom'?config.maxSessionHours:(config.maxActivitySummaryDays||31)*24, config.timezone);
  } catch (error) {
    throw new ValidationError(safePublicError(error, '课堂时间范围无效'));
  }
  const queried = await HydroClassSummaryApi.record.listInRange(
    domainId,
    range.startAt,
    range.endAt,
    config.maxRecordsPerSession,
    chosenActivities,
    kind==='training'?trainingProblemIds:[],
  );
  const contests = await HydroClassSummaryApi.contest.contextsForRecords(
    domainId,
    queried.records,
    range.startAt,
    range.endAt,
  );
  const options = analysisOptions(config, range, contests, sourceFilters, trainingProblemIds, examContestIds);
  if(kind==='training'){options.trainingTitle=selectedActivity?.title;options.trainingId=selectedActivity?.id;}
  const records = filterRecordsBySources(queried.records, options);
  const candidates = selectCandidateUids(records);
  const analyses = buildStudentAnalyses(records, options);
  return { ...range, ...queried, contests, options, records, candidates, analyses };
}

function presentationAnalysis(analysis: any, timezone: string) {
  return {
    ...analysis,
    facts: {
      ...analysis.facts,
      firstSubmissionAtText: analysis.facts.firstSubmissionAt ? dateTimeText(analysis.facts.firstSubmissionAt, timezone) : '-',
      lastSubmissionAtText: analysis.facts.lastSubmissionAt ? dateTimeText(analysis.facts.lastSubmissionAt, timezone) : '-',
    },
    activities: analysis.activities.map((activity: any) => ({
      ...activity,
      firstSubmissionAtText: dateTimeText(activity.firstSubmissionAt, timezone),
      lastSubmissionAtText: dateTimeText(activity.lastSubmissionAt, timezone),
    })),
    problemTraces: analysis.problemTraces.map((trace: any) => ({
      ...trace,
      firstSubmissionAtText: dateTimeText(trace.firstSubmissionAt, timezone),
      lastSubmissionAtText: dateTimeText(trace.lastSubmissionAt, timezone),
      statusSequenceText: trace.statusSequence.map((status: number) => String(HydroClassSummaryApi.statusTexts[status] || status)).join(' → '),
    })),
    timeline: analysis.timeline.map((item: any) => ({
      ...item,
      atText: dateTimeText(item.at, timezone),
      statusText: String(HydroClassSummaryApi.statusTexts[item.status] || item.status),
    })),
  };
}

function sessionPresentation(session: TeachingSession, timezone: string) {
  return {
    ...session,
    summaryKindLabel:SUMMARY_KINDS[summaryKind(session.summaryKind)].label,
    startAtText: dateTimeText(session.startAt, timezone),
    endAtText: dateTimeText(session.endAt, timezone),
    createdAtText: dateTimeText(session.createdAt, timezone),
  };
}

function isDomainAdmin(handler: Handler) {
  return Boolean(handler.user?.hasPerm?.(PERM.PERM_EDIT_DOMAIN));
}

function profilePresentation(profile: ReportProfile) {
  const toneLabels: Record<string, string> = {
    professional: '专业', natural: '自然', encouraging: '鼓励', concise: '简洁', detailed: '详细',
  };
  return {
    ...profile,
    scopeText: profile.scope === 'institution' ? '机构模板' : '教师模板',
    audienceText: profile.audience === 'parent' ? '家长' : profile.audience === 'teacher' ? '教师内部' : '学生',
    sectionLabels: (profile.sections || []).map((section) => REPORT_SECTION_LABELS[section] || section),
    toneText: (profile.tone || []).map((tone) => toneLabels[tone] || tone).join('，'),
  };
}

function readableProblemTitle(value: unknown) {
  const title = String(value || '').trim();
  return title && !/^题目\s*#?\d+$/.test(title) ? title : '';
}

async function periodicProblemLinks(
  handler: ClassSummaryBaseHandler,
  domainId: string,
  snapshots: StudentAnalysisSnapshot[],
): Promise<Array<ProblemLinkEvidence & { pid: number; title: string; sourceUrl: string }>> {
  const sessionIds = [...new Set(snapshots.map((snapshot) => snapshot.sessionId))];
  const sessions = await Promise.all(sessionIds.map((sessionId) => ClassSummaryModel.getSession(domainId, sessionId)));
  const sessionMap = new Map(sessions.filter(Boolean).map((session) => [session!._id, session!]));
  const localPids = [...new Set(snapshots.flatMap((snapshot) => {
    const session = sessionMap.get(snapshot.sessionId);
    return session?.externalSource ? [] : snapshot.problemTraces.map((trace) => Number(trace.pid));
  }))];
  const localProblems = localPids.length ? await HydroClassSummaryApi.problem.getList(domainId, localPids) : {};
  const links = new Map<string, ProblemLinkEvidence & { pid: number; title: string; sourceUrl: string }>();
  for (const snapshot of snapshots) {
    const session = sessionMap.get(snapshot.sessionId);
    for (const trace of snapshot.problemTraces) {
      const pid = Number(trace.pid);
      const externalProblem = session?.externalSource?.problems.find((problem) => Number(problem.pid) === pid);
      const localProblem = localProblems[pid] || localProblems[String(pid)];
      const title = readableProblemTitle(externalProblem?.title || localProblem?.title);
      if (!title) continue;
      const sourceUrl = session?.externalSource
        ? new URL(`p/${pid}`, session.externalSource.baseUrl).toString()
        : handler.url('problem_detail', { pid });
      links.set(`${title}\u0000${sourceUrl}`, { pid, title, sourceUrl });
    }
  }
  return [...links.values()];
}

function linkedProblemParagraphs(content: unknown, links: ProblemLinkEvidence[]) {
  const normalized = humanizeProblemReferences(String(content || ''), links as any);
  return normalized.split(/\r?\n\s*\r?\n/).map((paragraph) => paragraph.trim()).filter(Boolean)
    .map((paragraph) => linkifyProblemTitles(paragraph, links));
}

async function loadPeriodicData(handler: ClassSummaryBaseHandler, range: ReturnType<typeof resolvePeriodRange>, requestedUid: number) {
  const domainId = currentDomainId(handler);
  const teacherUid = isDomainAdmin(handler) ? undefined : Number(handler.user._id);
  const sessions = await ClassSummaryModel.listSessionsInRange(domainId, range.startAt, range.endAt, teacherUid);
  const sessionIds = sessions.map((session) => session._id);
  const [snapshots, observations] = await Promise.all([
    ClassSummaryModel.listSnapshotsForSessions(domainId, sessionIds),
    ClassSummaryModel.listObservationsForSessions(domainId, sessionIds),
  ]);
  const candidateUids = [...new Set(snapshots.map((snapshot) => Number(snapshot.uid)))].sort((a, b) => a - b);
  const users = await HydroClassSummaryApi.user.getList(domainId, candidateUids);
  const uid = candidateUids.includes(requestedUid) ? requestedUid : candidateUids[0] || 0;
  const selectedSnapshots = snapshots.filter((snapshot) => snapshot.uid === uid);
  const selectedSessionIds = new Set(selectedSnapshots.map((snapshot) => snapshot.sessionId));
  const selectedObservations = observations.filter((item: any) => item.uid === uid && selectedSessionIds.has(item.sessionId));
  const selectedReports = uid
    ? await ClassSummaryModel.listCurrentReportsForSessions(domainId, [...selectedSessionIds], uid)
    : [];
  const studentName = uid ? userName(users[uid] || users[String(uid)], uid) : '';
  const problemLinks = await periodicProblemLinks(handler, domainId, selectedSnapshots);
  const problemTitles = new Map(problemLinks.map((item) => [item.pid, item.title]));
  const summary = uid
    ? buildPeriodicSummaryContent(studentName, range, selectedSnapshots, selectedObservations, selectedReports, problemTitles)
    : null;
  return {
    uid,
    studentName,
    selectedSnapshots,
    selectedObservations,
    selectedSessionIds: [...selectedSessionIds],
    summary,
    problemLinks,
    candidates: candidateUids.map((candidateUid) => ({
      uid: candidateUid,
      name: userName(users[candidateUid] || users[String(candidateUid)], candidateUid),
    })),
  };
}

function ensureTeacherResourceAccess(handler: Handler, ownerUid: number, teacherUids: number[] = []) {
  if (canAccessTeacherResource(Number(handler.user?._id), isDomainAdmin(handler), Number(ownerUid), teacherUids)) return;
  throw new ForbiddenError('只能访问自己创建的课堂；域管理员可访问全部课堂');
}

abstract class ClassSummaryBaseHandler extends Handler {
  pluginConfig!: PluginConfig;
  runner!: ReportJobRunner;
}

export class ClassSummarySessionsHandler extends ClassSummaryBaseHandler {
  async get() {
    const domainId = currentDomainId(this);
    await ClassSummaryModel.ensureDefaultProfile(domainId, Number(this.user._id));
    const sessions = await ClassSummaryModel.listSessions(
      domainId,
      50,
      isDomainAdmin(this) ? undefined : Number(this.user._id),
    );
    this.response.template = 'class_summary_sessions.html';
    this.response.body = {
      sessions: sessions.map((session) => ({
        ...sessionPresentation(session, this.pluginConfig.timezone),
        statusText: SESSION_STATUS_LABELS[session.status] || session.status,
        detailUrl: this.url('class_summary_session_detail', { id: session._id }),
      })),
      createUrl: this.url('class_summary_create'),
      profilesUrl: this.url('class_summary_profiles'),
      aiSettingsUrl: this.user.hasPerm?.(PERM.PERM_EDIT_DOMAIN) ? this.url('class_summary_ai_settings') : '',
      batchesUrl: this.url('class_summary_batches'),
      periodicUrl: this.url('class_summary_periodic'),
      statisticsUrl: this.url('class_summary_statistics'),
      externalUrl: isDomainAdmin(this) && this.pluginConfig.enableExternalTesting ? this.url('class_summary_external') : '',
    };
  }
}

async function creationClassroom(handler: Handler, domainId: string) {
  const id=cleanText(getArg(handler,'classroomId'),120);
  if(!id)return null;
  const classroom=await CurriculumModel.classroom(domainId,id);
  if(!classroom)throw new NotFoundError('选择的班级不存在');
  ensureTeacherResourceAccess(handler,Number(classroom.createdBy),classroom.teacherUids||[]);
  return classroom;
}

export class ClassSummaryCreateHandler extends ClassSummaryBaseHandler {
  async get() {
    const domainId = currentDomainId(this);
    const classroom=await creationClassroom(this,domainId);
    const classes=(await StatisticsModel.listClasses(domainId,Number(this.user._id),isDomainAdmin(this))).filter(item=>item.source==='points');
    const kind=summaryKind(getArg(this,'summaryKind'));
    const hasRange = Boolean(getArg(this, 'startAt') && getArg(this, 'endAt'));
    const selectedActivity=await resolveSelectedActivity(this,domainId,kind,hasRange);
    const chosenActivities=selectedActivity&&kind!=='training'?[selectedActivity.id]:kind==='classroom'?selectedActivityIds(this):[];
    const choices=await listSelectableActivities(this,domainId,kind);
    if(selectedActivity&&!choices.some(a=>a.id===selectedActivity.id))choices.unshift(selectedActivity);
    const now = new Date();
    now.setSeconds(0, 0);
    now.setMinutes(Math.floor(now.getMinutes() / 5) * 5);
    const startDefault = new Date(now.getTime() - 2 * 60 * 60 * 1000);
    const sourceFilters = sourceFiltersFrom(this, !hasRange);
    const trainingProblemIds = kind==='training'?selectedActivity?.pids||[]:parsePidList(getArg(this, 'trainingPids'));
    const examContestIds = parseIdList(getArg(this, 'examContestIds'));
    let candidates: any[] = [];
    let preview: any = null;
    if (hasRange) {
      const data = await loadRangeData(
        domainId,
        this.pluginConfig,
        getArg(this, 'startAt'),
        getArg(this, 'endAt'),
        sourceFilters,
        trainingProblemIds,
        examContestIds,
        kind,chosenActivities,selectedActivity,
      );
      const users = await HydroClassSummaryApi.user.getList(domainId, data.candidates);
      const byUid = new Map(data.analyses.map((analysis) => [
        analysis.uid,
        presentationAnalysis(analysis, this.pluginConfig.timezone),
      ]));
      candidates = data.candidates.filter(uid=>!classroom||(classroom.uids||[]).includes(uid)).map((uid) => ({
        uid,
        name: userName(users[uid] || users[String(uid)], uid),
        analysis: byUid.get(uid),
      }));
      preview = {
        recordCount: data.records.length,
        candidateCount: candidates.length,
        truncated: data.truncated,
      };
    }
    this.response.template = 'class_summary_create.html';
    this.response.body = {
      fields: {
        classroomId:classroom?._id||'',
        summaryKind:kind,activityIds:chosenActivities.join(', '),activityId:selectedActivity?.id||'',
        title: cleanText(getArg(this, 'title'), 120)||selectedActivity?.title||'',
        className: cleanText(getArg(this, 'className'), 120)||classroom?.name||'',
        teacherName: cleanText(getArg(this, 'teacherName'), 80) || userName(this.user, Number(this.user._id)),
        startAt: String(getArg(this, 'startAt') || dateTimeInput(startDefault, this.pluginConfig.timezone)),
        endAt: String(getArg(this, 'endAt') || dateTimeInput(now, this.pluginConfig.timezone)),
        trainingPids: trainingProblemIds.join(', '),
        examContestIds: examContestIds.join(', '),
        temporaryInstructions: cleanText(getArg(this, 'temporaryInstructions'), 1000),
      },
      sourceFilters,
      classrooms:classes.map(item=>({...item,id:item.id.slice('points:'.length)})),
      activityChoices:choices.map(a=>({...a,pids:undefined,beginAtInput:a.beginAt?dateTimeInput(a.beginAt,this.pluginConfig.timezone):'',endAtInput:a.endAt?dateTimeInput(a.endAt,this.pluginConfig.timezone):''})),
      activitiesUrl:this.url('class_summary_activity_choices'),
      candidates,
      preview,
      listUrl: this.url('class_summary_sessions'),
      previewUrl: this.url('class_summary_create'),
      saveUrl: this.url('class_summary_create'),
    };
  }

  async post() {
    const domainId = currentDomainId(this);
    const classroom=await creationClassroom(this,domainId);
    const course=classroom?await CurriculumModel.settings(domainId,String(classroom._id)):null;
    let syllabusIds:string[]=[];
    try{syllabusIds=await validatedSyllabusIds(domainId,course?.syllabusIds||[]);}catch(error){throw new ValidationError((error as Error).message);}
    const kind=summaryKind(getArg(this,'summaryKind')),selectedActivity=await resolveSelectedActivity(this,domainId,kind,true);
    const chosenActivities=selectedActivity&&kind!=='training'?[selectedActivity.id]:kind==='classroom'?selectedActivityIds(this):[];
    const sourceFilters = sourceFiltersFrom(this, false);
    const trainingProblemIds = kind==='training'?selectedActivity?.pids||[]:parsePidList(getArg(this, 'trainingPids'));
    const examContestIds = parseIdList(getArg(this, 'examContestIds'));
    const data = await loadRangeData(
      domainId,
      this.pluginConfig,
      getArg(this, 'startAt'),
      getArg(this, 'endAt'),
      sourceFilters,
      trainingProblemIds,
      examContestIds,
      kind,chosenActivities,selectedActivity,
    );
    if (data.truncated) throw new ValidationError(`该时段提交超过 ${this.pluginConfig.maxRecordsPerSession} 条，请缩短时间范围或提高插件上限`);
    const selectedUids = sanitizeSelectedUids(getArgList(this, 'selectedUids'), data.candidates);
    if (!selectedUids.length) throw new ValidationError('请至少选择一名有提交记录的学员');
    if(classroom&&selectedUids.some(uid=>!(classroom.uids||[]).includes(uid)))throw new ValidationError('所选学员不属于当前班级，请重新分析并选择');
    const className = cleanText(getArg(this, 'className'), 120)||classroom?.name||'';
    const title = cleanText(getArg(this, 'title'), 120)
      || selectedActivity?.title || `${className || SUMMARY_KINDS[kind].label} ${moment(data.startAt).tz(this.pluginConfig.timezone).format('YYYY-MM-DD')}`;
    const now = new Date();
    const session: TeachingSession = {
      ...(classroom?{classroomId:String(classroom._id),syllabusIds,syllabusId:syllabusIds[0]||'',generationProfileId:course?.generationProfileId||''}:{}),
      summaryKind:kind,activityIds:chosenActivities,
      selectedActivity:selectedActivity?{id:selectedActivity.id,kind,title:selectedActivity.title}:undefined,
      _id: ClassSummaryModel.newId('session'),
      domainId,
      title,
      className,
      teacherName: cleanText(getArg(this, 'teacherName'), 80) || userName(this.user, Number(this.user._id)),
      teacherUid: Number(this.user._id),
      startAt: data.startAt,
      endAt: data.endAt,
      sourceFilters,
      trainingProblemIds,
      examContestIds,
      candidateUids: data.candidates,
      selectedUids,
      temporaryInstructions: cleanText(getArg(this, 'temporaryInstructions'), 1000),
      status: 'analyzed',
      createdAt: now,
      updatedAt: now,
    };
    const selected = new Set(selectedUids);
    await ClassSummaryModel.createSession(session, data.analyses.filter((analysis) => selected.has(analysis.uid)));
    this.response.redirect = this.url('class_summary_session_detail', { id: session._id });
  }
}

export class ClassSummaryActivityChoicesHandler extends ClassSummaryBaseHandler {
  async get(){
    const kind=summaryKind(getArg(this,'kind')),domainId=currentDomainId(this);
    const choices=await listSelectableActivities(this,domainId,kind,cleanText(getArg(this,'q'),80));
    this.response.body={items:choices.map(a=>({id:a.id,title:a.title,kind:a.kind,
      beginAt:a.beginAt?dateTimeInput(a.beginAt,this.pluginConfig.timezone):'',endAt:a.endAt?dateTimeInput(a.endAt,this.pluginConfig.timezone):''})),limited:choices.length>=100};
  }
}

export class ClassSummarySessionDetailHandler extends ClassSummaryBaseHandler {
  async get() {
    const domainId = currentDomainId(this);
    await ClassSummaryModel.ensureDefaultProfile(domainId, Number(this.user._id));
    const id = cleanText(getArg(this, 'id'), 100);
    const session = await ClassSummaryModel.getSession(domainId, id);
    if (!session) throw new NotFoundError('课堂 Session 不存在');
    ensureTeacherResourceAccess(this, session.teacherUid, session.attendance?.teacherUids);
    const [snapshots, users, observations, reports, profiles, batches] = await Promise.all([
      ClassSummaryModel.listSnapshots(domainId, id),
      sessionUsers(session, session.selectedUids),
      ClassSummaryModel.listObservations(domainId, id),
      ClassSummaryModel.listReports(domainId, id),
      ClassSummaryModel.listProfiles(domainId, Number(this.user._id)),
      ClassSummaryModel.listSessionBatches(domainId, id, 10),
    ]);
    const reportsByUid = new Map<number, any>();
    for (const report of reports) if (!reportsByUid.has(report.uid)) reportsByUid.set(report.uid, report);
    const generationReference = await sessionGenerationReference(session);
    const selectedSyllabusIds=new Set(generationReference.ids);
    const syllabuses=(await TeachingModel.list(domainId)).map(syllabus=>({...syllabus,selected:selectedSyllabusIds.has(syllabus._id),shared:syllabus.domainId!==domainId}));
    const generateUrl=this.url('class_summary_generate', { id });
    this.response.template = 'class_summary_session_detail.html';
    this.response.body = {
      syllabuses,
      inheritedSyllabuses: generationReference.inherited,
      syllabusUrl: this.url('class_summary_syllabus'),
      curriculumUrl: session.classroomId && !session.externalSource ? this.url('class_summary_classroom_curriculum', {id:session.classroomId}) : '',
      knowledgeUrl: this.url('class_summary_session_knowledge', { id }),
      session: sessionPresentation(session, this.pluginConfig.timezone),
      rows: snapshots.map((snapshot) => ({
        uid: snapshot.uid,
        name: userName(users[snapshot.uid] || users[String(snapshot.uid)], snapshot.uid),
        externalUid: externalOriginalUidForDisplay(session, snapshot.uid),
        analysis: presentationAnalysis(snapshot, this.pluginConfig.timezone),
        observation: {
          ...(observations[snapshot.uid] || {}),
        },
        report: reportsByUid.get(snapshot.uid),
        detailUrl: this.url('class_summary_student_detail', { id, uid: snapshot.uid }),
        feedbackUrl: this.url('class_summary_feedback', { id, uid: snapshot.uid }),
      })),
      profiles:profiles.map(profile=>({...profile,preferred:profile.profileId===(generationReference.profileId || SUMMARY_KINDS[summaryKind(session.summaryKind)].profileId)})),
      batches: batches.map((batch) => ({
        ...batch,
        statusText: BATCH_STATUS_LABELS[batch.status] || batch.status,
        createdAtText: dateTimeText(batch.createdAt, this.pluginConfig.timezone),
        detailUrl: this.url('class_summary_batch', { id: batch._id }),
      })),
      generateUrl,
      generateLocalUrl:`${generateUrl}?generationMode=local`,
      generateAiUrl:`${generateUrl}?generationMode=ai`,
      listUrl: this.url('class_summary_sessions'),
      profilesUrl: this.url('class_summary_profiles'),
      batchesUrl: this.url('class_summary_batches'),
    };
  }
}

export class ClassSummaryStudentDetailHandler extends ClassSummaryBaseHandler {
  async get() {
    const domainId = currentDomainId(this);
    const sessionId = cleanText(getArg(this, 'id'), 100);
    const uid = integer(getArg(this, 'uid'));
    const session = await ClassSummaryModel.getSession(domainId, sessionId);
    if (!session) throw new NotFoundError('学员课堂分析不存在');
    ensureTeacherResourceAccess(this, session.teacherUid, session.attendance?.teacherUids);
    const [snapshot, observation, reports, users] = await Promise.all([
      ClassSummaryModel.getSnapshot(domainId, sessionId, uid),
      ClassSummaryModel.getObservation(domainId, sessionId, uid),
      ClassSummaryModel.listReports(domainId, sessionId, uid),
      sessionUsers(session, [uid]),
    ]);
    if (!snapshot || !session.selectedUids.includes(uid)) throw new NotFoundError('学员课堂分析不存在');
    const pids = snapshot.problemTraces.map((trace) => trace.pid);
    const problems = session.externalSource
      ? Object.fromEntries(session.externalSource.problems.map((problem) => [problem.pid, problem]))
      : await HydroClassSummaryApi.problem.getList(domainId, pids);
    const analysis = presentationAnalysis(snapshot, this.pluginConfig.timezone);
    analysis.problemTraces = analysis.problemTraces.map((trace: any) => ({
      ...trace,
      problemTitle: String(problems[trace.pid]?.title || problems[String(trace.pid)]?.title || '题目名称暂不可用'),
      problemUrl: session.externalSource ? new URL(`p/${trace.pid}`, session.externalSource.baseUrl).toString() : this.url('problem_detail', { pid: trace.pid }),
    }));
    analysis.timeline = analysis.timeline.map((item: any) => ({
      ...item,
      problemTitle: String(problems[item.pid]?.title || problems[String(item.pid)]?.title || '题目名称暂不可用'),
      problemUrl: session.externalSource ? new URL(`p/${item.pid}`, session.externalSource.baseUrl).toString() : this.url('problem_detail', { pid: item.pid }),
      sourceUrl: session.externalSource ? new URL(`record/${item.rid}`, session.externalSource.baseUrl).toString() : '',
    }));
    const sessionProblemLinks = analysis.problemTraces.map((trace: any) => ({
      pid: Number(trace.pid), title: trace.problemTitle, sourceUrl: trace.problemUrl,
    }));
    this.response.template = 'class_summary_student_detail.html';
    this.response.body = {
      session: sessionPresentation(session, this.pluginConfig.timezone),
      student: { uid, name: userName(users[uid] || users[String(uid)], uid),
        externalUid: externalOriginalUidForDisplay(session, uid) },
      analysis,
      observation: { ...(observation || {}) },
      knowledgeLevels: KNOWLEDGE_LEVELS,
      knowledgeRows: observation?.knowledge?.length ? observation.knowledge : [{ topic: '', level: 'practicing', note: '' }],
      knowledgeTopics: [...new Set([...(session.knowledgeTopics || []), ...(await TeachingModel.getMany(domainId,sessionSyllabusIds(session))).flatMap(syllabus=>syllabus.topics.map(topic=>topic.name))])],
      knowledgeSaveUrl: this.url('class_summary_knowledge_marks', { id: sessionId, uid }),
      feedbackUrl: this.url('class_summary_feedback', { id: sessionId, uid }),
      reports: reports.map((report) => {
        const reportProblems=(report.knowledgeEvidence||[]).map((item:any)=>({
          ...item,
          title:String(item.title||problems[item.pid]?.title||problems[String(item.pid)]?.title||'题目名称暂不可用'),
          sourceUrl:item.sourceUrl||(session.externalSource?new URL(`p/${item.pid}`,session.externalSource.baseUrl).toString():this.url('problem_detail',{pid:item.pid})),
        }));
        const historyProblemLinks = (report.codeEvidence||[]).filter(item=>item.evidenceScope==='recent-history'&&item.problemTitle)
          .map(item=>({pid:item.pid,title:item.problemTitle,sourceUrl:resolveProblemUrl(item.problemUrl,
            session.externalSource?new URL(`p/${item.pid}`,session.externalSource.baseUrl).toString():this.url('problem_detail',{pid:item.pid}))}));
        const allProblemLinks = [...new Map([...historyProblemLinks, ...sessionProblemLinks, ...reportProblems]
          .map((item: any) => [Number(item.pid), item])).values()];
        const titleByPid=new Map(allProblemLinks.map((item:any)=>[Number(item.pid),item.title]));
        const urlByPid=new Map(allProblemLinks.map((item:any)=>[Number(item.pid),item.sourceUrl]));
        return {
        ...report,
        displayPointSegments:reportDisplayPoints(withKnowledgeStars(report),allProblemLinks as any)
          .map((point)=>linkifyProblemTitles(point,allProblemLinks)),
        problemEvidence:reportProblems,
        codeEvidence:(report.codeEvidence||[]).map((item:any)=>({
          ...item,
          problemTitle:String(item.problemTitle||titleByPid.get(Number(item.pid))||problems[item.pid]?.title||problems[String(item.pid)]?.title||'题目名称暂不可用'),
          problemUrl:resolveProblemUrl(item.problemUrl||urlByPid.get(Number(item.pid)),
            session.externalSource?new URL(`p/${item.pid}`,session.externalSource.baseUrl).toString():this.url('problem_detail',{pid:item.pid})),
          sourceUrl:item.sourceUrl||(!session.externalSource?this.url('record_detail',{rid:item.rid}):''),
          submittedAtText:item.submittedAt ? dateTimeText(item.submittedAt, this.pluginConfig.timezone) : '',
        })),
      }}),
      observationUrl: this.url('class_summary_observation', { id: sessionId, uid }),
      sessionUrl: this.url('class_summary_session_detail', { id: sessionId }),
    };
  }
}

export class ClassSummaryObservationHandler extends ClassSummaryBaseHandler {
  async post() {
    const domainId = currentDomainId(this);
    const sessionId = cleanText(getArg(this, 'id'), 100);
    const uid = integer(getArg(this, 'uid'));
    const session = await ClassSummaryModel.getSession(domainId, sessionId);
    if (!session || !session.selectedUids.includes(uid)) throw new NotFoundError('学员课堂分析不存在');
    ensureTeacherResourceAccess(this, session.teacherUid, session.attendance?.teacherUids);
    const observation = parseTeacherObservation((name) => getArg(this, name));
    await ClassSummaryModel.saveObservation(domainId, sessionId, uid, observation, Number(this.user._id));
    this.response.redirect = cleanText(getArg(this, 'returnTo'), 20) === 'session'
      ? this.url('class_summary_session_detail', { id: sessionId })
      : this.url('class_summary_student_detail', { id: sessionId, uid });
  }
}

export class ClassSummaryGenerateHandler extends ClassSummaryBaseHandler {
  async post() {
    const domainId = currentDomainId(this);
    const sessionId = cleanText(getArg(this, 'id'), 100);
    const session = await ClassSummaryModel.getSession(domainId, sessionId);
    if (!session) throw new NotFoundError('课堂 Session 不存在');
    ensureTeacherResourceAccess(this, session.teacherUid, session.attendance?.teacherUids);
    const profileId = cleanText(getArg(this, 'profileId'), 100);
    const profile = await ClassSummaryModel.getProfile(domainId, profileId);
    if (!profile) throw new ValidationError('请选择有效的总结模板');
    if (profile.scope === 'teacher' && profile.ownerUid !== Number(this.user._id)) throw new ForbiddenError('无权使用该教师模板');
    const requested = getArgList(this, 'selectedUids');
    const selectedUids = resolveGenerationTargets(getArg(this, 'singleUid'), requested, session.selectedUids);
    if (!selectedUids.length) throw new ValidationError('请选择至少一名学员');
    const reference = await sessionGenerationReference(session);
    let syllabusIds: string[];
    try { syllabusIds = await validatedSyllabusIds(domainId, asBool(getArg(this,'syllabusSelectionConfigured')) ? getArgList(this,'syllabusIds') : reference.ids); }
    catch(error) { throw new ValidationError(safePublicError(error,'课程大纲选择无效')); }
    const knowledgeTopics = asBool(getArg(this,'syllabusSelectionConfigured')) ? topicNames(getArgList(this,'knowledgeTopics')) : session.knowledgeTopics || [];
    const generationMode=String(getArg(this,'generationMode'))==='local'?'local' as const:'ai' as const;
    const { settings: aiSettings } = await AiGovernance.effective(domainId);
    if (generationMode==='ai'&&session.externalSource && aiSettings?.enabled && aiSettings.provider !== 'disabled' && !asBool(getArg(this, 'externalAiConsent'))) {
      throw new ValidationError('请先确认有权将外部代码样本发送至当前 AI 提供商；仅采集和预览不会调用 AI');
    }
    await ClassSummaryModel.updateSession(domainId,sessionId,{syllabusIds,syllabusId:syllabusIds[0]||'',
      syllabusSelectionConfigured:true,knowledgeTopics,generationProfileId:profileId});
    await Promise.all(selectedUids.map((uid) => ClassSummaryModel.saveObservation(
      domainId,
      sessionId,
      uid,
      parseInlineTeacherObservation(uid, (name) => getArg(this, name)),
      Number(this.user._id),
    )));
    const forceRegenerate = asBool(getArg(this, 'forceRegenerate'));
    const includeRecentEvidence = Boolean((!session.externalSource || session.externalSource.recentEvidenceIncluded)
      && asBool(getArg(this, 'includeRecentEvidence')));
    const regenerationNonce = forceRegenerate ? ClassSummaryModel.newId('regenerate') : '';
    const now = new Date();
    const batchId = ClassSummaryModel.newId('batch');
    const batch: ReportBatch = {
      _id: batchId,
      domainId,
      sessionId,
      profileId: profile.profileId,
      profileVersion: profile.version,
      teacherUid: Number(this.user._id),
      includeRecentEvidence,
      generationMode,
      total: selectedUids.length,
      waiting: selectedUids.length,
      processing: 0,
      completed: 0,
      failed: 0,
      duplicateSkipped: 0,
      cooldownSkipped: 0,
      status: 'waiting',
      createdAt: now,
      updatedAt: now,
    };
    const jobs: ReportJob[] = selectedUids.map((uid) => ({
      _id: reportJobId(sessionId, uid, profile.profileId, profile.version, regenerationNonce,
        `${includeRecentEvidence ? 'recent-history' : 'session-only'}:${generationMode}:${JSON.stringify([syllabusReferenceKey(syllabusIds),[...knowledgeTopics].sort()])}`),
      batchId,
      domainId,
      sessionId,
      uid,
      profileId: profile.profileId,
      profileVersion: profile.version,
      teacherUid: Number(this.user._id),
      includeRecentEvidence,
      generationMode,
      syllabusIds, knowledgeTopics,
      status: 'waiting',
      createdAt: now,
      updatedAt: now,
    }));
    const createdBatch = await ClassSummaryModel.createBatch(batch, jobs, {
      enabled: generationMode==='ai'&&Boolean(aiSettings?.enabled && aiSettings.provider !== 'disabled'),
      cooldownMinutes: normalizeGenerationCooldownMinutes(aiSettings?.generationCooldownMinutes, 5),
      now,
    });
    if (createdBatch.total > 0) {
      await ClassSummaryModel.updateSession(domainId, sessionId, { status: 'generating' });
      this.runner.notify();
    }
    this.response.redirect = this.url('class_summary_batch', { id: batchId });
  }
}

export class ClassSummaryBatchHandler extends ClassSummaryBaseHandler {
  async get() {
    const domainId = currentDomainId(this);
    const batchId = cleanText(getArg(this, 'id'), 100);
    const batch = await ClassSummaryModel.getBatch(domainId, batchId);
    if (!batch) throw new NotFoundError('批量生成任务不存在');
    const [session, jobs] = await Promise.all([
      ClassSummaryModel.getSession(domainId, batch.sessionId),
      ClassSummaryModel.listJobs(batchId),
    ]);
    if (!session) throw new NotFoundError('课堂 Session 不存在');
    ensureTeacherResourceAccess(this, session.teacherUid, session.attendance?.teacherUids);
    const [jobUsers, reports] = await Promise.all([
      sessionUsers(session, jobs.map((job) => job.uid)),
      ClassSummaryModel.reportsForJobs(domainId, jobs.map((job) => job._id)),
    ]);
    const settled = ['completed', 'partial'].includes(batch.status);
    this.response.template = 'class_summary_batch.html';
    this.response.body = {
      batch: {
        ...batch,
        generationModeText:batch.generationMode==='local'?'本地事实生成':'AI 生成（不可用时本地降级）',
        statusText: BATCH_STATUS_LABELS[batch.status] || batch.status,
        progressPercent: batch.total ? Math.round((batch.completed + batch.failed) / batch.total * 100) : 100,
      },
      session: sessionPresentation(session, this.pluginConfig.timezone),
      jobs: jobs.map((job) => ({
        ...job,
        name: userName(jobUsers[job.uid] || jobUsers[String(job.uid)], job.uid),
        statusText: JOB_STATUS_LABELS[job.status] || job.status,
        result: reports[job._id] ? {
          mode: reports[job._id].mode,
          modeText: reports[job._id].mode === 'ai' ? 'AI 已生成'
            : reports[job._id].mode === 'local-fallback' ? 'AI 异常，已生成本地报告'
              : '本地报告',
          message: reports[job._id].aiError || '',
          reportUrl: `${this.url('class_summary_student_detail', { id: session._id, uid: job.uid })}#report-${reports[job._id]._id}`,
        } : null,
      })),
      refresh: !settled,
      settled,
      sessionUrl: this.url('class_summary_session_detail', { id: session._id }),
      queueUrl: this.url('class_summary_batches'),
    };
  }
}

export class ClassSummaryBatchesHandler extends ClassSummaryBaseHandler {
  async get() {
    const domainId = currentDomainId(this);
    const batches = await ClassSummaryModel.listBatches(
      domainId,
      100,
      isDomainAdmin(this) ? undefined : Number(this.user._id),
    );
    const sessions = await Promise.all([...new Set(batches.map((batch) => batch.sessionId))]
      .map((id) => ClassSummaryModel.getSession(domainId, id)));
    const sessionMap = new Map(sessions.filter(Boolean).map((session) => [session!._id, session!]));
    this.response.template = 'class_summary_batches.html';
    this.response.body = {
      batches: batches.map((batch) => {
        const session = sessionMap.get(batch.sessionId);
        return {
          ...batch,
          sessionTitle: session?.title || batch.sessionId,
          statusText: BATCH_STATUS_LABELS[batch.status] || batch.status,
          progressText: `${batch.completed + batch.failed} / ${batch.total}`,
          skipped: Number(batch.duplicateSkipped || 0) + Number(batch.cooldownSkipped || 0),
          createdAtText: dateTimeText(batch.createdAt, this.pluginConfig.timezone),
          updatedAtText: dateTimeText(batch.updatedAt, this.pluginConfig.timezone),
          detailUrl: this.url('class_summary_batch', { id: batch._id }),
          sessionUrl: session ? this.url('class_summary_session_detail', { id: session._id }) : '',
        };
      }),
      hasActive: batches.some((batch) => !['completed', 'partial'].includes(batch.status)),
      sessionsUrl: this.url('class_summary_sessions'),
    };
  }
}

export class ClassSummaryPeriodicHandler extends ClassSummaryBaseHandler {
  async get() {
    const domainId = currentDomainId(this);
    const storedId = cleanText(getArg(this, 'id'), 100);
    const history = await ClassSummaryModel.listPeriodicSummaries(
      domainId,
      50,
      isDomainAdmin(this) ? undefined : Number(this.user._id),
    );
    if (storedId) {
      const stored = await ClassSummaryModel.getPeriodicSummary(domainId, storedId);
      if (!stored) throw new NotFoundError('阶段总结不存在');
      ensureTeacherResourceAccess(this, stored.teacherUid);
      const users = await HydroClassSummaryApi.user.getList(domainId, [stored.uid, ...history.map((item) => item.uid)]);
      const storedSnapshots = (await ClassSummaryModel.listSnapshotsForSessions(domainId, stored.sessionIds))
        .filter((snapshot) => Number(snapshot.uid) === Number(stored.uid));
      const problemLinks = await periodicProblemLinks(this, domainId, storedSnapshots);
      this.response.template = 'class_summary_periodic.html';
      this.response.body = {
        stored: {
          ...stored,
          studentName: userName(users[stored.uid] || users[String(stored.uid)], stored.uid),
          createdAtText: dateTimeText(stored.createdAt, this.pluginConfig.timezone),
          displayParagraphs: linkedProblemParagraphs(stored.content, problemLinks),
        },
        history: history.map((item) => ({
          ...item,
          studentName: userName(users[item.uid] || users[String(item.uid)], item.uid),
          createdAtText: dateTimeText(item.createdAt, this.pluginConfig.timezone),
          detailUrl: `${this.url('class_summary_periodic')}?id=${encodeURIComponent(item._id)}`,
        })),
        sessionsUrl: this.url('class_summary_sessions'),
        queryUrl: this.url('class_summary_periodic'),
      };
      return;
    }
    let range: ReturnType<typeof resolvePeriodRange>;
    try {
      range = resolvePeriodRange(getArg(this, 'periodType'), getArg(this, 'referenceDate'), this.pluginConfig.timezone);
    } catch (error) {
      throw new ValidationError(safePublicError(error, '阶段汇总日期无效'));
    }
    const data = await loadPeriodicData(this, range, integer(getArg(this, 'uid')));
    const historyUsers = await HydroClassSummaryApi.user.getList(domainId, history.map((item) => item.uid));
    this.response.template = 'class_summary_periodic.html';
    this.response.body = {
      fields: { periodType: range.type, referenceDate: range.referenceDate, uid: data.uid },
      range: {
        ...range,
        startAtText: dateTimeText(range.startAt, this.pluginConfig.timezone),
        endAtText: dateTimeText(range.endAt, this.pluginConfig.timezone),
      },
      candidates: data.candidates,
      preview: data.summary ? {
        studentName: data.studentName,
        uid: data.uid,
        ...data.summary,
        displayParagraphs: linkedProblemParagraphs(data.summary.content, data.problemLinks),
      } : null,
      history: history.map((item) => ({
        ...item,
        studentName: userName(historyUsers[item.uid] || historyUsers[String(item.uid)], item.uid),
        createdAtText: dateTimeText(item.createdAt, this.pluginConfig.timezone),
        detailUrl: `${this.url('class_summary_periodic')}?id=${encodeURIComponent(item._id)}`,
      })),
      sessionsUrl: this.url('class_summary_sessions'),
      queryUrl: this.url('class_summary_periodic'),
      saveUrl: this.url('class_summary_periodic'),
    };
  }

  async post() {
    const domainId = currentDomainId(this);
    let range: ReturnType<typeof resolvePeriodRange>;
    try {
      range = resolvePeriodRange(getArg(this, 'periodType'), getArg(this, 'referenceDate'), this.pluginConfig.timezone);
    } catch (error) {
      throw new ValidationError(safePublicError(error, '阶段汇总日期无效'));
    }
    const data = await loadPeriodicData(this, range, integer(getArg(this, 'uid')));
    if (!data.uid || !data.summary || !data.selectedSnapshots.length) throw new ValidationError('该周期内没有可汇总的学员记录');
    const stored = await ClassSummaryModel.savePeriodicSummary({
      _id: ClassSummaryModel.newId('period'),
      domainId,
      teacherUid: Number(this.user._id),
      uid: data.uid,
      periodType: range.type,
      periodStart: range.startAt,
      periodEnd: range.endAt,
      periodLabel: range.label,
      sessionIds: data.selectedSessionIds,
      observationCount: data.summary.observationCount,
      facts: data.summary.facts,
      content: data.summary.content,
      createdAt: new Date(),
    });
    this.response.redirect = `${this.url('class_summary_periodic')}?id=${encodeURIComponent(stored._id)}`;
  }
}

export class ClassSummaryProfilesHandler extends ClassSummaryBaseHandler {
  async get() {
    const domainId = currentDomainId(this);
    await ClassSummaryModel.ensureDefaultProfile(domainId, Number(this.user._id));
    const profiles = await ClassSummaryModel.listProfiles(domainId, Number(this.user._id));
    this.response.template = 'class_summary_profiles.html';
    this.response.body = {
      profiles: profiles.map((profile) => ({
        ...profilePresentation(profile),
        createdAtText: dateTimeText(profile.createdAt, this.pluginConfig.timezone),
        editable: profile.scope === 'teacher' || isDomainAdmin(this),
        editUrl: this.url('class_summary_profile_edit', { profileId: profile.profileId }),
      })),
      createUrl: this.url('class_summary_profile_create'),
      sessionsUrl: this.url('class_summary_sessions'),
    };
  }
}

export class ClassSummaryProfileEditorHandler extends ClassSummaryBaseHandler {
  async get() {
    const domainId = currentDomainId(this);
    const profileId = cleanText(getArg(this, 'profileId'), 100);
    const profile = profileId ? await ClassSummaryModel.getProfile(domainId, profileId) : null;
    if (profileId && !profile) throw new NotFoundError('总结模板不存在');
    if (profile?.scope === 'teacher' && profile.ownerUid !== Number(this.user._id)) throw new ForbiddenError('无权编辑该教师模板');
    if (profile?.scope === 'institution' && !this.user.hasPerm?.(PERM.PERM_EDIT_DOMAIN)) throw new ForbiddenError('仅域管理员可编辑机构模板');
    const availableProfiles = await ClassSummaryModel.listProfiles(domainId, Number(this.user._id));
    this.response.template = 'class_summary_profile_edit.html';
    this.response.body = {
      profile: profilePresentation((profile || {
        name: '',
        scope: 'teacher',
        audience: 'parent',
        sections: ['overall', 'completion', 'knowledge', 'weakness', 'observation', 'advice'],
        tone: ['professional', 'natural', 'encouraging'],
        minLength: 150,
        maxLength: 300,
        avoidTerms: ['AI分析认为'],
        instructions: '',
        version: 0,
      }) as ReportProfile),
      canCreateInstitution: Boolean(this.user.hasPerm?.(PERM.PERM_EDIT_DOMAIN)),
      saveUrl: profileId
        ? this.url('class_summary_profile_edit', { profileId })
        : this.url('class_summary_profile_create'),
      profilesUrl: this.url('class_summary_profiles'),
      sectionOptions: REPORT_SECTIONS.map((value) => ({ value, label: REPORT_SECTION_LABELS[value] })),
      toneOptions: [
        { value: 'professional', label: '专业' },
        { value: 'natural', label: '自然' },
        { value: 'encouraging', label: '鼓励' },
        { value: 'concise', label: '简洁' },
        { value: 'detailed', label: '详细' },
      ],
      institutionProfiles: availableProfiles.filter((item) => item.scope === 'institution'),
    };
  }

  async post() {
    const domainId = currentDomainId(this);
    const routeProfileId = cleanText(getArg(this, 'profileId'), 100);
    const existing = routeProfileId ? await ClassSummaryModel.getProfile(domainId, routeProfileId) : null;
    if (routeProfileId && !existing) throw new NotFoundError('总结模板不存在');
    if (existing?.scope === 'teacher' && existing.ownerUid !== Number(this.user._id)) throw new ForbiddenError('无权编辑该教师模板');
    if (existing?.scope === 'institution' && !this.user.hasPerm?.(PERM.PERM_EDIT_DOMAIN)) throw new ForbiddenError('仅域管理员可编辑机构模板');
    const requestedScopeValue = getArg(this, 'scope', existing?.scope || 'teacher');
    const requestedScope = requestedScopeValue === 'institution' ? 'institution' : 'teacher';
    let resolvedScope: ReportProfile['scope'];
    try {
      resolvedScope = resolveProfileScope(existing?.scope, requestedScope, isDomainAdmin(this));
    } catch (error: any) {
      throw new ForbiddenError(String(error?.message || error));
    }
    const audience = ['parent', 'teacher', 'student'].includes(String(getArg(this, 'audience')))
      ? getArg(this, 'audience') as ReportProfile['audience']
      : 'parent';
    const sections = getArgList(this, 'sections').filter((item): item is ReportSection => REPORT_SECTIONS.includes(item as ReportSection));
    if (!sections.length) throw new ValidationError('请至少选择一个报告结构段落');
    const minLength = Math.round(boundedNumber(getArg(this, 'minLength'), 150, 50, 3000));
    const maxLength = Math.round(boundedNumber(getArg(this, 'maxLength'), 300, minLength, 5000));
    const baseProfileId = resolvedScope === 'teacher' ? cleanText(getArg(this, 'baseProfileId'), 100) : '';
    const baseProfile = baseProfileId ? await ClassSummaryModel.getProfile(domainId, baseProfileId) : null;
    if (baseProfileId && (!baseProfile || baseProfile.scope !== 'institution')) throw new ValidationError('请选择有效的机构基础模板');
    const profile = await ClassSummaryModel.addProfileVersion({
      profileId: existing?.profileId || ClassSummaryModel.newId('profile'),
      domainId,
      name: cleanText(getArg(this, 'name'), 120) || '未命名总结模板',
      scope: resolvedScope,
      ownerUid: resolvedScope === 'teacher' ? Number(this.user._id) : undefined,
      baseProfileId: baseProfile?.profileId,
      baseProfileVersion: baseProfile?.version,
      audience,
      sections,
      tone: getArgList(this, 'tone').slice(0, 20),
      minLength,
      maxLength,
      avoidTerms: getArgList(this, 'avoidTerms').slice(0, 50),
      instructions: cleanText(getArg(this, 'instructions'), 2000),
      createdBy: Number(this.user._id),
    });
    this.response.redirect = this.url('class_summary_profile_edit', { profileId: profile.profileId });
  }
}


function bindConfig(Base: HandlerCtor, config: PluginConfig, runner: ReportJobRunner) {
  return class extends (Base as any) {
    pluginConfig = config;
    runner = runner;
  };
}

export function applyHandlers(ctx: any, config: PluginConfig, runner: ReportJobRunner) {
  const teacherPerm = PERM.PERM_CREATE_HOMEWORK;
  ctx.Route('class_summary_sessions', '/class-summary', bindConfig(ClassSummarySessionsHandler, config, runner), teacherPerm);
  ctx.Route('class_summary_create', '/class-summary/session/create', bindConfig(ClassSummaryCreateHandler, config, runner), teacherPerm);
  ctx.Route('class_summary_activity_choices','/class-summary/activities',bindConfig(ClassSummaryActivityChoicesHandler,config,runner),teacherPerm);
  ctx.Route('class_summary_session_detail', '/class-summary/session/:id', bindConfig(ClassSummarySessionDetailHandler, config, runner), teacherPerm);
  ctx.Route('class_summary_student_detail', '/class-summary/session/:id/student/:uid', bindConfig(ClassSummaryStudentDetailHandler, config, runner), teacherPerm);
  ctx.Route('class_summary_observation', '/class-summary/session/:id/student/:uid/observation', bindConfig(ClassSummaryObservationHandler, config, runner), teacherPerm);
  ctx.Route('class_summary_generate', '/class-summary/session/:id/generate', bindConfig(ClassSummaryGenerateHandler, config, runner), teacherPerm);
  ctx.Route('class_summary_batch', '/class-summary/batch/:id', bindConfig(ClassSummaryBatchHandler, config, runner), teacherPerm);
  ctx.Route('class_summary_batches', '/class-summary/batches', bindConfig(ClassSummaryBatchesHandler, config, runner), teacherPerm);
  ctx.Route('class_summary_periodic', '/class-summary/periodic', bindConfig(ClassSummaryPeriodicHandler, config, runner), teacherPerm);
  ctx.Route('class_summary_profiles', '/class-summary/profiles', bindConfig(ClassSummaryProfilesHandler, config, runner), teacherPerm);
  ctx.Route('class_summary_profile_create', '/class-summary/profiles/create', bindConfig(ClassSummaryProfileEditorHandler, config, runner), teacherPerm);
  ctx.Route('class_summary_profile_edit', '/class-summary/profiles/:profileId', bindConfig(ClassSummaryProfileEditorHandler, config, runner), teacherPerm);
}
