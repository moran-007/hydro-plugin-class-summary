import type { CourseSyllabus, KnowledgeContext, KnowledgeMark, ProblemKnowledgeEvidence, SyllabusTopic, TeachingSession } from './types';

export const KNOWLEDGE_LEVELS = [
  { value: 'practicing', label: '本堂练习' }, { value: 'applied', label: '本堂能够应用' },
  { value: 'needs_practice', label: '仍需巩固' }, { value: 'not_observed', label: '尚未观察' },
] as const;
export function topicNames(value: unknown): string[] {
  const values = (Array.isArray(value) ? value : [value]).flatMap(x => String(x || '').split(/[\n,，;；]+/));
  return [...new Set(values.map(x => String(x).trim().slice(0, 60)).filter(Boolean))].slice(0, 30);
}
export function parseKnowledgeMarks(value: unknown): KnowledgeMark[] {
  let rows: any = value;
  if (typeof rows === 'string') { try { rows = JSON.parse(rows || '[]'); } catch { throw new Error('知识点标记格式无效，请重新打开页面'); } }
  if (!Array.isArray(rows)) return [];
  if (rows.length > 30) throw new Error('每名学员最多标记 30 个知识点');
  return rows.map((row: any) => ({
    topic: String(row.topic || '').trim().slice(0, 60),
    level: KNOWLEDGE_LEVELS.some(x => x.value === row.level) ? row.level : 'practicing',
    note: String(row.note || '').trim().slice(0, 200),
    score: row.level !== 'not_observed' && Number.isInteger(Number(row.score)) && Number(row.score) >= 1 && Number(row.score) <= 5 ? Number(row.score) : undefined,
  })).filter((x: KnowledgeMark) => x.topic);
}
export function parseSyllabusTopics(names: unknown[], details: unknown[], keywords: unknown[], pids: unknown[]): SyllabusTopic[] {
  if (names.length > 100) throw new Error('一个大纲最多 100 个知识点');
  return names.map((name, i) => ({ name: String(name || '').trim().slice(0, 60),
    detail: String(details[i] || '').trim().slice(0, 1000), keywords: topicNames(keywords[i]),
    problemIds: [...new Set(String(pids[i] || '').split(/[\s,，]+/).map(Number).filter(x => Number.isSafeInteger(x) && x > 0))].slice(0, 100),
  })).filter(x => x.name);
}
export function sessionSyllabusIds(session: Pick<TeachingSession, 'syllabusIds'|'syllabusId'>) {
  return [...new Set([...(session.syllabusIds || []), session.syllabusId || ''].map(String).filter(Boolean))].slice(0,20);
}
export function generationSyllabusIds(session: Pick<TeachingSession, 'syllabusIds'|'syllabusId'|'syllabusSelectionConfigured'>, defaults: string[]) {
  const selected = sessionSyllabusIds(session);
  return session.syllabusSelectionConfigured || selected.length ? selected : [...new Set(defaults.map(String).filter(Boolean))].slice(0,20);
}
export function syllabusReferenceKey(ids: string[]) {
  const normalized=[...new Set(ids.map(String).filter(Boolean))].sort();
  return normalized.length===1?normalized[0]:normalized.join('|');
}
function mergedTopics(syllabuses: CourseSyllabus[]) {
  const topics=new Map<string,SyllabusTopic>();
  for(const syllabus of syllabuses)for(const topic of syllabus.topics||[]){
    const existing=topics.get(topic.name);
    if(!existing){topics.set(topic.name,{...topic,keywords:[...topic.keywords],problemIds:[...topic.problemIds]});continue;}
    existing.detail=[...new Set([existing.detail,topic.detail].filter(Boolean))].join('；').slice(0,1000);
    existing.keywords=[...new Set([...existing.keywords,...topic.keywords])].slice(0,60);
    existing.problemIds=[...new Set([...existing.problemIds,...topic.problemIds])].slice(0,100);
  }
  return [...topics.values()].slice(0,100);
}
export function buildKnowledgeContext(selected: string[], syllabusInput: CourseSyllabus | CourseSyllabus[] | null, problems: ProblemKnowledgeEvidence[], marks: KnowledgeMark[] = [], external = false): KnowledgeContext {
  const syllabuses=(Array.isArray(syllabusInput)?syllabusInput:[syllabusInput]).filter((item):item is CourseSyllabus=>Boolean(item));
  const syllabusIds=syllabuses.map(item=>item._id).filter(Boolean);
  const outlineTopics=mergedTopics(syllabuses);
  const pids = new Set(problems.map(p => p.pid));
  const matchText = problems.map(p => [p.title, ...p.tags, p.statementExcerpt].join(' ')).join('\n').toLowerCase();
  // An outline is a reference, never proof that a student studied or mastered the listed topics.
  const referenceTopics = outlineTopics.filter(t => selected.includes(t.name) || marks.some(m => m.topic === t.name)
    || (!external && t.problemIds.some(pid => pids.has(pid))) || [t.name, ...t.keywords].some(k => k.length >= 2 && matchText.includes(k.toLowerCase()))).slice(0, 20);
  const safeTopics=(topics:SyllabusTopic[])=>external?topics.map(t=>({...t,problemIds:[]})):topics;
  return { selectedTopics: selected, referenceTopics:safeTopics(referenceTopics), teacherMarks: marks,
    syllabusIds, syllabusId:syllabusReferenceKey(syllabusIds)||undefined,
    outlineTopics:syllabuses.length?safeTopics(outlineTopics):undefined };
}
export function manualKnowledgeText(marks: KnowledgeMark[] = []) {
  return marks.map(m => `${m.topic}：${KNOWLEDGE_LEVELS.find(x => x.value === m.level)?.label || '本堂练习'}${m.score ? `，教师评分 ${m.score}/5` : ''}${m.note ? `（${m.note}）` : ''}`).join('；');
}
