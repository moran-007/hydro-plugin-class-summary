import type { EvidenceRating, ReportRenderInput } from './types';

export const ABILITY_TOPICS = ['题意落实', '知识应用', '代码规范', '调试修正', '边界处理', '结果正确性'];
const evidenceText = (value: unknown) => typeof value === 'string' ? value.trim() : '';
function refs(value: unknown, input: ReportRenderInput) {
  if(!Array.isArray(value) || !value.length || value.length>8)return [];
  const known=new Set((input.codeSamples||[]).map(s=>s.rid));
  const rids=[...new Set(value.map(String))];
  return rids.every(r=>known.has(r))?rids:[];
}
export function normalizeAssessment(value: any, input: ReportRenderInput) {
  const text=evidenceText(value?.text),rids=refs(value?.rids,input);
  if(!text||!rids.length||/天赋|智力|完全掌握|永远|情绪|专注|积极|认真|态度|独立完成|本地测试/.test(text))return undefined;
  if(/\d+\s*(?:道|题|次|%)/.test(text))return undefined;
  return {text,rids};
}
export function normalizeWeaknessAssessment(value: any, input: ReportRenderInput) {
  const text=evidenceText(value?.text),rids=refs(value?.rids,input);
  if(!text||!rids.length)return undefined;
  if(/\d+\s*(?:道|题|次|%)|答案错误|编译(?:错误|问题)?次数|运行超时次数|重复提交|未完成(?:了|数量)?|通过率|完成率/.test(text))return undefined;
  if(/天赋|智力|永久|情绪|态度|专注|认真|独立完成|本地测试/.test(text))return undefined;
  return {text,rids};
}
export function normalizeEvidenceRatings(value: unknown, input: ReportRenderInput, kind: 'knowledge'|'ability'): EvidenceRating[] {
  if(!Array.isArray(value))return [];
  const allowed=kind==='ability'?ABILITY_TOPICS:input.knowledgeContext?.syllabusId?(input.knowledgeContext.outlineTopics||[]).map(t=>t.name):[];
  const result:EvidenceRating[]=[];
  for(const row of value.slice(0,12)){
    const topic=evidenceText(row?.topic),reason=evidenceText(row?.reason),rids=refs(row?.rids,input);
    let score=Number(row?.score);
    if(!allowed.includes(topic)||result.some(r=>r.topic===topic)||!reason||!rids.length||!Number.isInteger(score)||score<1||score>5)continue;
    if(/天赋|智力|完全掌握|永久|情绪|态度|专注|课堂参与|独立完成|本地测试/.test(reason))continue;
    if(/题目(?:已)?形成完成记录|是否稳定掌握|仅(?:为|作)?(?:当堂)?参考|本堂练习$/.test(reason))continue;
    const samples=(input.codeSamples||[]).filter(s=>rids.includes(s.rid));
    const pids=new Set(samples.map(s=>s.pid));
    // A single sample remains useful, but cannot prove stable cross-problem application.
    if(samples.length<2 || pids.size<2)score=Math.min(score,3);
    if(topic==='调试修正'&&!samples.some(s=>samples.some(t=>t.pid===s.pid&&t.rid!==s.rid&&t.code!==s.code)))continue;
    if(score===5&&[...pids].some(pid=>!input.analysis.problemTraces.some(t=>t.pid===pid&&t.solved)))score=4;
    result.push({topic,score,reason,rids});
    if(result.length===6)break;
  }
  return result;
}
