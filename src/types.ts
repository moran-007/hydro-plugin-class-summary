export type ActivityType = 'problem' | 'homework' | 'contest' | 'exam' | 'training' | 'remediation';

export interface ActivitySourceFilters {
  problem: boolean;
  homework: boolean;
  contest: boolean;
  exam: boolean;
  training: boolean;
  remediation: boolean;
}

export interface ContestContext {
  id: string;
  title: string;
  rule?: string;
  pids?: number[];
  beginAt?: Date;
  endAt?: Date;
}

export interface AnalysisOptions {
  trainingTitle?:string;
  trainingId?:string;
  startAt: Date;
  endAt: Date;
  acceptedStatus: number;
  acceptedScoreThreshold?: number;
  statusKinds: {
    wa: number[];
    ce: number[];
    tle: number[];
  };
  activeGapMinutes: number;
  contests: Record<string, ContestContext>;
  trainingProblemIds: Set<number>;
  examContestIds?: Set<string>;
  sourceFilters?: ActivitySourceFilters;
}

export interface ResolvedActivity {
  key: string;
  type: ActivityType;
  label: string;
  contestId?: string;
}

export interface ActivitySummary extends ResolvedActivity {
  attempted: number;
  solved: number;
  submissions: number;
  firstSubmissionAt: Date;
  lastSubmissionAt: Date;
}

export interface ProblemLearningTrace extends ResolvedActivity {
  pid: number;
  attempts: number;
  solved: boolean;
  firstTryAccepted: boolean;
  firstSubmissionAt: Date;
  lastSubmissionAt: Date;
  submissionSpanMinutes: number;
  statusSequence: number[];
  scoreSequence: number[];
  recordIds: string[];
}

export interface TimelineEntry extends ResolvedActivity {
  at: Date;
  pid: number;
  status: number;
  score: number;
  rid: string;
}

export interface StudentFacts {
  attempted: number;
  solved: number;
  submissions: number;
  firstTryAccepted: number;
  wa: number;
  ce: number;
  tle: number;
  acRate: number;
  firstTryRate: number;
  averageAttempts: number;
  firstSubmissionAt?: Date;
  lastSubmissionAt?: Date;
  submissionSpanMinutes: number;
  activeTimeMinutes: number;
}

export interface StudentAnalysis {
  uid: number;
  facts: StudentFacts;
  activities: ActivitySummary[];
  problemTraces: ProblemLearningTrace[];
  timeline: TimelineEntry[];
}

export type ObservationValue = 'excellent' | 'normal' | 'average' | 'needs_reminder' | 'strong'
  | 'some_hints' | 'many_hints' | 'independent' | 'active' | 'limited' | '';

export interface TeacherObservation {
  knowledge?: KnowledgeMark[];
  focus?: ObservationValue;
  independence?: ObservationValue;
  debugging?: ObservationValue;
  participation?: ObservationValue;
  weakness?: string;
  codeHabit?: string;
  codeHabitTags?: string[];
  nextStep?: string;
  note?: string;
}

export interface SourceCodeSample {
  rid: string;
  pid: number;
  lang: string;
  status: number;
  statusText?: string;
  submittedAt?: Date;
  code: string;
  truncated?: boolean;
  selectionReason?: string;
  sourceUrl?: string;
  evidenceScope?: 'session' | 'recent-history';
  problemTitle?: string;
  problemUrl?: string;
  promptMode?: 'full' | 'changes' | 'excerpt';
  comparedWithRid?: string;
  omittedLineCount?: number;
}

export type CodeSampleSelectionBasis = 'balanced' | 'recent' | 'problem_coverage' | 'diagnostic';

export interface CodeSampleSettings {
  minCodeSamples: number;
  maxCodeSamples: number;
  fullCodeSamples: number;
  codeSampleSelection: CodeSampleSelectionBasis;
}

export interface ProblemKnowledgeEvidence {
  pid: number;
  title: string;
  tags: string[];
  statementExcerpt: string;
  sourceUrl?: string;
}

export type ReportSection = 'overall' | 'completion' | 'knowledge' | 'weakness' | 'progress'
  | 'observation' | 'advice' | 'data';

export interface ReportProfile {
  profileId: string;
  domainId: string;
  name: string;
  scope: 'institution' | 'teacher';
  ownerUid?: number;
  baseProfileId?: string;
  baseProfileVersion?: number;
  audience: 'parent' | 'teacher' | 'student';
  sections: ReportSection[];
  tone: string[];
  minLength: number;
  maxLength: number;
  avoidTerms: string[];
  instructions: string;
  version: number;
  createdAt: Date;
  createdBy: number;
}

export interface TeachingSession {
  syllabusSelectionConfigured?: boolean;
  generationProfileId?: string;
  classroomId?: string;
  attendance?: { checkinId: string; reviewHours: number; teacherUids: number[] };
  selectedActivity?:{id:string;kind:string;title:string};
  summaryKind?: import('./summary-kinds').SummaryKind;
  activityIds?: string[];
  knowledgeTopics?: string[];
  syllabusIds?: string[];
  syllabusId?: string;
  _id: string;
  domainId: string;
  title: string;
  className: string;
  teacherName: string;
  teacherUid: number;
  startAt: Date;
  endAt: Date;
  sourceFilters: ActivitySourceFilters;
  trainingProblemIds: number[];
  examContestIds: string[];
  candidateUids: number[];
  selectedUids: number[];
  temporaryInstructions: string;
  status: 'analyzed' | 'generating' | 'ready' | 'partial';
  createdAt: Date;
  updatedAt: Date;
  externalSource?: import('./external-source').ExternalSourceInfo;
}

export interface StudentAnalysisSnapshot extends StudentAnalysis {
  _id: string;
  domainId: string;
  sessionId: string;
  generatedAt: Date;
  generatorVersion: number;
}

export interface ReportRenderInput {
  practicePortrait?: { tags: string[]; note: string; updatedBy?: number | null };
  knowledgeContext?: KnowledgeContext;
  session: Pick<TeachingSession, 'title' | 'startAt' | 'endAt' | 'summaryKind'>;
  student: { uid: number; name: string };
  analysis: Pick<StudentAnalysis, 'facts' | 'activities' | 'problemTraces' | 'timeline'>;
  observation?: TeacherObservation;
  codeSamples?: SourceCodeSample[];
  historicalCodeSamples?: SourceCodeSample[];
  codeSampleSettings?: CodeSampleSettings;
  problemEvidence?: ProblemKnowledgeEvidence[];
  profile: Omit<ReportProfile, 'profileId' | 'domainId' | 'scope' | 'createdAt' | 'createdBy'> & Partial<ReportProfile>;
  institutionProfile?: Partial<ReportProfile>;
  temporaryInstructions?: string;
}

export interface PluginConfig {
  maxActivitySummaryDays?: number;
  enableExternalTesting: boolean;
  timezone: string;
  maxSessionHours: number;
  maxRecordsPerSession: number;
  acceptedScoreThreshold: number;
  activeGapMinutes: number;
  credentialEncryptionSecret: string;
  allowInsecureAiEndpoint: boolean;
  aiRequestTimeoutMs: number;
  maxAiOutputTokens: number;
  siteAiConcurrency: number;
  teacherAiConcurrency: number;
}

export type AiProvider = 'disabled' | 'deepseek' | 'qwen' | 'zhipu' | 'custom';

export interface AiSettings extends CodeSampleSettings {
  maxOutputTokens?: number;
  thinkingEnabled?: boolean;
  fallback?: AiEndpoint;
  monthlyBudgetCny?: number;
  monthlyTokenBudget?: number;
  pricing?: ManualPrice;
  domainId: string;
  provider: AiProvider;
  baseUrl: string;
  model: string;
  encryptedApiKey?: string;
  temperature: number;
  generationCooldownMinutes: number;
  enabled: boolean;
  updatedAt: Date;
  updatedBy: number;
}

export interface ReportRender {
  generationReference?: { syllabusIds: string[]; knowledgeTopics: string[] };
  teacherKnowledge?: KnowledgeMark[];
  attendanceDelivery?: { revisionAt: Date };
  aiAssessment?: { text: string; rids: string[] };
  weaknessAssessment?: { text: string; rids: string[] };
  knowledgeRatings?: EvidenceRating[];
  abilityRatings?: EvidenceRating[];
  ratingSyllabusId?: string;
  advice?: string;
  aiRoute?: string;
  estimatedCostCny?: number;
  _id: string;
  domainId: string;
  sessionId: string;
  uid: number;
  profileId: string;
  profileVersion: number;
  sourceJobId: string;
  content: string;
  mode: 'local' | 'ai' | 'local-fallback';
  model?: string;
  usage?: {
    promptTokens?: number;
    completionTokens?: number;
    totalTokens?: number;
  };
  aiError?: string;
  evidenceWarning?: string;
  codeHabit?: string;
  knowledgeAssessment?: string;
  codeEvidence?: Array<Omit<SourceCodeSample, 'code'>>;
  knowledgeEvidence?: Array<Omit<ProblemKnowledgeEvidence, 'statementExcerpt'>>;
  createdAt: Date;
  updatedAt: Date;
}

export interface KnowledgeMark {
  topic: string;
  score?: number;
  level: 'practicing' | 'applied' | 'needs_practice' | 'not_observed';
  note?: string;
}
export interface EvidenceRating { topic: string; score: number; reason: string; rids: string[] }
export interface FeedbackPageSettings {
  allowNamedClassShare?: boolean;
  cardTitle?: string;
  domainId: string; logoData: string; campuses: string[]; defaultCampus: string; cardSlogans: string[];
  updatedAt?: Date; updatedBy?: number;
}
export interface SyllabusTopic { name: string; detail: string; keywords: string[]; problemIds: number[] }
export interface CourseSyllabus {
  _id: string;
  domainId: string;
  title: string;
  topics: SyllabusTopic[];
  markdown?: string;
  assignedDomainIds?: string[];
  updatedAt: Date;
  updatedBy: number;
}
export interface KnowledgeContext {
  syllabusIds?: string[];
  syllabusId?: string;
  outlineTopics?: SyllabusTopic[];
  selectedTopics: string[];
  referenceTopics: SyllabusTopic[];
  teacherMarks: KnowledgeMark[];
}
export interface ManualPrice { input: number; output: number; cachedInput?: number }
export interface AiEndpoint {
  provider: AiProvider; baseUrl: string; model: string; encryptedApiKey?: string;
  thinkingEnabled?: boolean; pricing?: ManualPrice;
}

export interface ReportBatch {
  _id: string;
  domainId: string;
  sessionId: string;
  profileId: string;
  profileVersion: number;
  teacherUid: number;
  includeRecentEvidence?: boolean;
  generationMode?: 'ai' | 'local';
  total: number;
  waiting: number;
  processing: number;
  completed: number;
  failed: number;
  duplicateSkipped: number;
  cooldownSkipped: number;
  status: 'waiting' | 'processing' | 'completed' | 'partial';
  createdAt: Date;
  updatedAt: Date;
}

export interface ReportJob {
  syllabusIds?: string[];
  knowledgeTopics?: string[];
  _id: string;
  batchId: string;
  domainId: string;
  sessionId: string;
  uid: number;
  profileId: string;
  profileVersion: number;
  teacherUid: number;
  includeRecentEvidence?: boolean;
  generationMode?: 'ai' | 'local';
  status: 'staging' | 'waiting' | 'processing' | 'completed' | 'failed';
  error?: string;
  createdAt: Date;
  updatedAt: Date;
  startedAt?: Date;
  finishedAt?: Date;
}

export type PeriodType = 'month' | 'quarter' | 'year';

export interface PeriodicSummaryFacts {
  sessions: number;
  attempted: number;
  solved: number;
  submissions: number;
  firstTryAccepted: number;
  wa: number;
  ce: number;
  tle: number;
}

export interface PeriodicSummaryRender {
  _id: string;
  domainId: string;
  teacherUid: number;
  uid: number;
  periodType: PeriodType;
  periodStart: Date;
  periodEnd: Date;
  periodLabel: string;
  sessionIds: string[];
  observationCount: number;
  facts: PeriodicSummaryFacts;
  content: string;
  createdAt: Date;
}
