import {describe,it,expect} from 'vitest';
import {normalizeAssessment,normalizeEvidenceRatings,normalizeWeaknessAssessment} from '../src/feedback-assessment';
import {cardContent,renderFeedbackSvg} from '../src/feedback-card';
const samples=[{rid:'r1',pid:1,code:'a'},{rid:'r2',pid:2,code:'b'},{rid:'r3',pid:1,code:'c'}];
const input:any={session:{},student:{name:'甲'},profile:{},analysis:{facts:{attempted:2,solved:2,submissions:3,wa:0,ce:0,tle:0},activities:[],problemTraces:[{pid:1,solved:true},{pid:2,solved:true}],timeline:[]},codeSamples:samples,knowledgeContext:{syllabusId:'syllabus-1',outlineTopics:[{name:'输入'}]}};
const row={topic:'输入',score:5,reason:'不同题目展示了输入语句',rids:['r1','r2']};
describe('grounded card evaluation',()=>{
 it('rejects unknown record IDs, out-of-outline topics and absent outlines',()=>{
  expect(normalizeEvidenceRatings([{...row,rids:['foreign-rid']}],input,'knowledge')).toEqual([]);
  expect(normalizeEvidenceRatings([{...row,topic:'动态规划'}],input,'knowledge')).toEqual([]);
  expect(normalizeEvidenceRatings([row],{...input,knowledgeContext:undefined},'knowledge')).toEqual([]);
 });
 it('caps single-sample or single-problem scores and requires actual changes for debugging',()=>{
  expect(normalizeEvidenceRatings([{...row,rids:['r1']}],input,'knowledge')[0].score).toBe(3);
  expect(normalizeEvidenceRatings([{...row,topic:'调试修正'}],input,'ability')).toEqual([]);
  expect(normalizeEvidenceRatings([{...row,topic:'调试修正',rids:['r1','r3']}],input,'ability')[0].score).toBe(3);
 });
 it('rejects unsupported personality and focus claims',()=>{
  expect(normalizeAssessment({text:'专注认真，天赋突出',rids:['r1']},input)).toBeUndefined();
  expect(normalizeAssessment({text:'输入语句已有基本应用',rids:['r1']},input)?.rids).toEqual(['r1']);
 });
 it('accepts only source-grounded code or knowledge weaknesses and rejects judge-count summaries',()=>{
  expect(normalizeWeaknessAssessment({text:'循环边界条件遗漏，变量名未体现含义',rids:['r1']},input)?.text).toContain('边界条件');
  expect(normalizeWeaknessAssessment({text:'出现 2 次答案错误并重复提交',rids:['r1']},input)).toBeUndefined();
  expect(normalizeWeaknessAssessment({text:'循环边界条件遗漏',rids:['foreign']},input)).toBeUndefined();
  const report:any={content:'',weaknessAssessment:{text:'循环边界条件遗漏',rids:['r1']}};
  const card=cardContent(input,'甲','课堂',report);
  expect(card.sections.find(section=>section.id==='weakness')?.text).toBe('循环边界条件遗漏');
  expect(card.sections.find(section=>section.id==='weakness')?.text).not.toContain('答案错误');
 });
 it('uses automatic assessment only when teacher observation is absent',()=>{
  const report:any={content:'',aiAssessment:{text:'输入语句已有基本应用',rids:['r1']},ratingSyllabusId:'syllabus-1',knowledgeRatings:[row]};
  const card=cardContent(input,'甲','2026-09-03',report);
  expect(card.sections.find(s=>s.id==='teacher')).toMatchObject({title:'课堂学习评价',text:'输入语句已有基本应用'});
  const marked=cardContent({...input,observation:{note:'教师明确点评',knowledge:[{topic:'输入',score:2,level:'needs_practice'}]}},'甲','',report);
  expect(marked.knowledge[0].score).toBe(2);expect(marked.knowledge).toHaveLength(1);
  expect(marked.sections.find(s=>s.id==='teacher')?.text).toBe('教师明确点评');
 });
 it('never renders a knowledge radar without a syllabus; renders both charts in one row otherwise',()=>{
  const topics=['输入','输出','循环'].map(topic=>({topic,score:3,level:'applied',reason:'源码',rids:['r1']}));
  const card:any={name:'甲',title:'反馈',subtitle:'',note:'课堂学习参考',knowledge:topics,abilities:topics,sections:[],metrics:[]};
  expect(renderFeedbackSvg(card,[],[],{radar:true,radarTopics:topics.map(t=>t.topic)})).not.toContain('data-chart');
  const svg=renderFeedbackSvg({...card,hasSyllabus:true},[],[],{radar:true,radarTopics:topics.map(t=>t.topic),abilityRadar:true});
  expect(svg).toContain('data-chart="0"');expect(svg).toContain('data-chart="1"');
  expect(svg).toContain('x="550"');expect(svg).not.toContain('AI');
 });
 it('ignores knowledge scores from a different syllabus',()=>{
  expect(cardContent(input,'甲','',{content:'',ratingSyllabusId:'other',knowledgeRatings:[row]} as any).knowledge).toEqual([]);
 });
});
