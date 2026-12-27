import type { EvidenceRating, KnowledgeContext, KnowledgeMark, ProblemKnowledgeEvidence, SyllabusTopic } from './types';

export interface RecommendationCandidate {
  docId: number;
  title: string;
  tags: string[];
  difficulty?: number;
  hidden?: boolean;
}

export interface RecommendedProblem {
  pid: number;
  title: string;
  topic: string;
  matchedTag: string;
  difficulty: number;
  level: string;
  score?: number;
  scoreSource: 'teacher' | 'report' | 'unrated';
}

export interface RecommendationInput {
  knowledgeContext: KnowledgeContext;
  teacherMarks?: KnowledgeMark[];
  reportRatings?: EvidenceRating[];
  reportSyllabusId?: string;
  currentProblemEvidence?: Array<Pick<ProblemKnowledgeEvidence, 'pid' | 'tags'>>;
  attemptedPids?: number[];
  solvedPids?: number[];
}

interface Target {
  topic: string;
  aliases: string[];
  score?: number;
  scoreSource: RecommendedProblem['scoreSource'];
  minDifficulty: number;
  maxDifficulty: number;
  level: string;
}

function label(value: unknown) { return String(value || '').trim().replace(/\s+/g, ' '); }
function tagKey(value: unknown) { return label(value).toLocaleLowerCase('zh-CN'); }
function shortTopic(value: string) { return value.replace(/^\s*(?:J[1-5]|第[一二三四五六七八九十\d]+课)\s*[｜|：:]\s*/i, '').trim(); }
function scoreOf(mark: KnowledgeMark | undefined) {
  if (!mark || mark.level === 'not_observed') return undefined;
  if (Number.isInteger(mark.score) && mark.score! >= 1 && mark.score! <= 5) return mark.score;
  return mark.level === 'needs_practice' ? 2 : mark.level === 'applied' ? 4 : undefined;
}
function band(score: number | undefined) {
  if (score === undefined || score <= 2) return { minDifficulty: 1, maxDifficulty: 3, level: '基础巩固' };
  if (score === 3) return { minDifficulty: 3, maxDifficulty: 5, level: '进阶练习' };
  if (score === 4) return { minDifficulty: 5, maxDifficulty: 7, level: '拓展练习' };
  return { minDifficulty: 7, maxDifficulty: 9, level: '挑战练习' };
}

export function recommendationTargets(input: RecommendationInput): Target[] {
  const context = input.knowledgeContext;
  const manual = input.teacherMarks || context.teacherMarks || [];
  const outlineNames = new Set((context.outlineTopics || []).map(topic => label(topic.name)));
  const ratings = input.reportSyllabusId && input.reportSyllabusId === context.syllabusId
    ? (input.reportRatings || []).filter(row => outlineNames.has(label(row.topic))) : [];
  const current = input.currentProblemEvidence || [];
  const submitted = new Set(current.map(problem => problem.pid));
  const confirmedByProblems = (context.outlineTopics || []).filter(topic =>
    (topic.problemIds || []).some(pid => submitted.has(pid)) || current.some(problem =>
      (problem.tags || []).some(tag => [topic.name, shortTopic(topic.name), ...(topic.keywords || [])].some(alias => tagKey(tag) === tagKey(alias)))));
  const studied = new Set([
    ...(context.selectedTopics || []),
    ...confirmedByProblems.map(topic => topic.name),
    ...manual.filter(mark => mark.level !== 'not_observed').map(mark => mark.topic),
    ...ratings.filter(row => row.rids?.length).map(row => row.topic),
  ].map(label).filter(Boolean));
  const outlines = new Map((context.outlineTopics || []).map(topic => [label(topic.name), topic] as const));
  const targets = [...studied].slice(0, 20).map(topic => {
    const mark = manual.find(row => label(row.topic) === topic);
    const manualScore = scoreOf(mark);
    const rating = ratings.find(row => label(row.topic) === topic && row.rids?.length && Number.isInteger(row.score) && row.score >= 1 && row.score <= 5);
    const score = manualScore ?? rating?.score;
    const scoreSource: Target['scoreSource'] = manualScore !== undefined ? 'teacher' : rating ? 'report' : 'unrated';
    const outline: SyllabusTopic | undefined = outlines.get(topic);
    const aliases = [...new Set([topic, shortTopic(topic), ...(outline?.keywords || [])].map(label)
      .filter(value => value.length >= 2 && value.length <= 60))].slice(0, 12);
    return { topic, aliases, score, scoreSource, ...band(score) };
  }).filter(target => target.aliases.length);
  return targets.sort((a, b) => (a.score ?? 1) - (b.score ?? 1) || a.topic.localeCompare(b.topic, 'zh-CN'));
}

export function recommendationQueryTags(input: RecommendationInput) {
  return [...new Set(recommendationTargets(input).flatMap(target => target.aliases))].slice(0, 100);
}

export function selectRecommendedProblems(
  input: RecommendationInput,
  candidates: RecommendationCandidate[],
  maxTotal = 6,
): RecommendedProblem[] {
  const excluded = new Set([...(input.attemptedPids || []), ...(input.solvedPids || [])].map(Number));
  const result: RecommendedProblem[] = [];
  const used = new Set<number>();
  for (const target of recommendationTargets(input)) {
    if (result.length >= maxTotal) break;
    const aliases = new Set(target.aliases.map(tagKey));
    const matching = candidates.filter(candidate => {
      const difficulty = Number(candidate.difficulty);
      return Number.isSafeInteger(candidate.docId) && candidate.docId > 0 && !candidate.hidden
        && !excluded.has(candidate.docId) && !used.has(candidate.docId)
        && label(candidate.title) && Number.isInteger(difficulty)
        && difficulty >= target.minDifficulty && difficulty <= target.maxDifficulty
        && candidate.tags.some(tag => aliases.has(tagKey(tag)));
    }).sort((a, b) => Number(a.difficulty) - Number(b.difficulty) || a.docId - b.docId);
    for (const candidate of matching.slice(0, 2)) {
      if (result.length >= maxTotal) break;
      used.add(candidate.docId);
      result.push({ pid: candidate.docId, title: label(candidate.title), topic: target.topic,
        matchedTag: candidate.tags.find(tag => aliases.has(tagKey(tag)))!, difficulty: Number(candidate.difficulty),
        level: target.level, score: target.score, scoreSource: target.scoreSource });
    }
  }
  return result;
}
