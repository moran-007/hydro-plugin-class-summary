import { parseKnowledgeMarks, KNOWLEDGE_LEVELS } from './knowledge';
import type { KnowledgeMark, ReportRender, KnowledgeContext, ReportRenderInput } from './types';

export interface ReportKnowledgeRow extends KnowledgeMark {
  source: 'teacher' | 'ai'; reason?: string; rids?: string[];
}

/** One presentation rule for canonical text, review pages, messages and feedback cards. */
export function reportKnowledgeRows(report: Partial<ReportRender> | undefined, context?: KnowledgeContext,
  marks?: KnowledgeMark[]): ReportKnowledgeRow[] {
  const manual = parseKnowledgeMarks(marks ?? report?.teacherKnowledge ?? []);
  const rows: ReportKnowledgeRow[] = [...new Map(manual.map(mark => [mark.topic, { ...mark, source: 'teacher' as const }])).values()];
  const key = context ? context.syllabusId : report?.ratingSyllabusId;
  if (!key || report?.ratingSyllabusId !== key) return rows;
  const names = context ? new Set((context.outlineTopics || []).map(topic => topic.name)) : null;
  const code = new Set((report?.codeEvidence || []).filter(item => item.evidenceScope !== 'recent-history').map(item => item.rid));
  for (const rating of report?.knowledgeRatings || []) {
    if (names && !names.has(rating.topic) || rows.some(row => row.topic === rating.topic)) continue;
    if (!Number.isInteger(rating.score) || rating.score < 1 || rating.score > 5 || !rating.reason?.trim()
      || !rating.rids?.length || !rating.rids.every(rid => code.has(rid))) continue;
    rows.push({ topic: rating.topic, score: rating.score,
      level: rating.score >= 4 ? 'applied' : rating.score <= 2 ? 'needs_practice' : 'practicing',
      source: 'ai', reason: rating.reason, rids: rating.rids });
  }
  return rows;
}

export function knowledgeStars(score: number | undefined) {
  return Number.isInteger(score) && score! >= 1 && score! <= 5 ? '★'.repeat(score!) + '☆'.repeat(5 - score!) : '';
}

export function knowledgeStarText(rows: ReportKnowledgeRow[]) {
  return rows.map(row => `${row.topic}${row.score ? ' ' + knowledgeStars(row.score) : ''}：${row.note || row.reason
    || KNOWLEDGE_LEVELS.find(level => level.value === row.level)?.label || '尚未观察'}`).join('\n');
}

export function withKnowledgeStars(report: Partial<ReportRender>, context?: KnowledgeContext, marks?: KnowledgeMark[]) {
  const rows = reportKnowledgeRows(report, context, marks);
  if (!rows.length) return report.content || '';
  const heading = '当堂知识掌握：';
  const block = heading + '\n' + knowledgeStarText(rows);
  const paragraphs = String(report.content || '').split(/\r?\n\s*\r?\n/);
  const existing = paragraphs.findIndex(p => /^(?:当堂知识点|当堂知识掌握)[：:]/.test(p.trim()));
  if (existing >= 0) paragraphs[existing] = block;
  else paragraphs.push(block);
  return paragraphs.join('\n\n');
}

export function inputKnowledgeReport(input: ReportRenderInput, ratings: ReportRender['knowledgeRatings']) {
  return { ratingSyllabusId: input.knowledgeContext?.syllabusId, knowledgeRatings: ratings,
    teacherKnowledge: parseKnowledgeMarks(input.observation?.knowledge || []),
    codeEvidence: (input.codeSamples || []).map(({ code: _code, ...sample }) => sample) };
}
