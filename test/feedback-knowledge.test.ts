import { describe, expect, it } from 'vitest';
import { parseKnowledgeMarks, buildKnowledgeContext } from '../src/knowledge';
import { cardContent, cardFooterSlogan, renderFeedbackSvg, wrapCardText } from '../src/feedback-card';
import { humanizeProblemReferences, reportDisplayPoints } from '../src/report';
const syllabus:any = {topics:[{name:'循环',detail:'循环结构',keywords:[],problemIds:[10]}]};
describe('knowledge evidence and local graphics', () => {
 it('does not invent scores or score unobserved topics', () => {
  expect(parseKnowledgeMarks([{topic:'循环',level:'not_observed',score:5}])[0].score).toBeUndefined();
  expect(parseKnowledgeMarks([{topic:'循环',score:8}])[0].score).toBeUndefined();
  expect(parseKnowledgeMarks([{topic:'循环',score:4}])[0].score).toBe(4);
 });
 it('does not match imported problems by local numeric IDs', () => {
  const problems:any = [{pid:10,title:'外部题目',tags:[],statementExcerpt:''}];
  expect(buildKnowledgeContext([],syllabus,problems,[],false).referenceTopics).toHaveLength(1);
  expect(buildKnowledgeContext([],syllabus,problems,[],true).referenceTopics).toHaveLength(0);
  expect(buildKnowledgeContext([],syllabus,problems,[],true).outlineTopics?.[0].problemIds).toEqual([]);
 });
 it('keeps syllabus matches as references, not teacher mastery', () => {
  const context = buildKnowledgeContext(['循环'],syllabus,[]);
  expect(context.referenceTopics).toHaveLength(1);expect(context.teacherMarks).toEqual([]);
 });
 it('merges multiple outlines without duplicating topics and keeps a stable multi-outline reference key',()=>{
  const first:any={_id:'outline-b',topics:[{name:'循环',detail:'for 循环',keywords:['for'],problemIds:[10]}]};
  const second:any={_id:'outline-a',topics:[{name:'循环',detail:'while 循环',keywords:['while'],problemIds:[11]},{name:'数组',detail:'数组基础',keywords:['数组'],problemIds:[]}]};
  const context=buildKnowledgeContext(['循环'],[first,second],[]);
  expect(context.syllabusIds).toEqual(['outline-b','outline-a']);
  expect(context.syllabusId).toBe('outline-a|outline-b');
  expect(context.outlineTopics?.map(topic=>topic.name)).toEqual(['循环','数组']);
  expect(context.outlineTopics?.[0].keywords).toEqual(['for','while']);
 });
 it('renders only selected cards, escapes injected content, wraps long text', () => {
  const svg=renderFeedbackSvg({name:'<script>alert(1)</script>',title:'反馈',subtitle:'课堂',note:'本地',knowledge:[],
   sections:[{id:'knowledge',title:'知识',icon:'',text:'<image href="https://example.com"/>'}],metrics:[{id:'attempted',label:'尝试',value:5,unit:'道'}]},['knowledge'],[]);
  expect(svg).toContain('&lt;script&gt;');expect(svg).not.toContain('<script>');expect(svg).not.toContain('>尝试<');expect(svg).not.toContain('<image');
  expect(wrapCardText('很长的一段课堂反馈内容',72,24).length).toBeGreaterThan(1);
 });
 it('refuses to fill absent radar dimensions with zero', () => {
  const card:any={name:'甲',title:'反馈',subtitle:'课',note:'本地',hasSyllabus:true,knowledge:[{topic:'输入',level:'applied',score:4}],sections:[],metrics:[]};
  const svg=renderFeedbackSvg(card,[],[],{radar:true,radarTopics:['输入']});
  expect(svg).not.toContain('请选择三至六'); expect(svg).not.toContain('<polygon');
  expect(svg).not.toContain('data-chart');
 });
 it('renders a six-axis radar locally using exactly the supplied teacher scores', () => {
  const knowledge=['输入','输出','变量','分支','循环','数组'].map((topic,i)=>({topic,level:'applied',score:i%5+1}));
  const svg=renderFeedbackSvg({name:'甲',title:'反馈',subtitle:'课',note:'本地',hasSyllabus:true,knowledge,sections:[],metrics:[]} as any,[],[],{radar:true,radarTopics:knowledge.map(x=>x.topic)});
  expect(svg).toContain('<polygon');expect(svg).toContain('当堂知识点');expect(svg).not.toContain('foreignObject');
 });
 it('uses linked problem titles, numbered sections and one knowledge row per topic', () => {
  const input:any={session:{},student:{},profile:{},analysis:{facts:{attempted:1,solved:0,submissions:2,wa:2,ce:0,tle:0},activities:[{label:'普通题库',attempted:1,solved:0}],problemTraces:[{pid:10,attempts:2,solved:false}],timeline:[]},
   problemEvidence:[{pid:10,title:'循环求和',sourceUrl:'/p/10',tags:[],statementExcerpt:''}],observation:{knowledge:[{topic:'循环',score:2,level:'needs_practice',note:'循环边界仍需核对'}]},knowledgeContext:{syllabusId:'s1',outlineTopics:[{name:'循环'}]}};
  const report:any={codeHabit:'循环求和中变量命名清晰',advice:'继续复盘循环求和',knowledgeAssessment:'循环仍需巩固'};
  const card=cardContent(input,'甲','老师：乙\n2026-09-03',report);
  card.sections.find(section=>section.id==='code')!.text='循环求和中变量命名清晰';
  const svg=renderFeedbackSvg(card,['completion','knowledge','code','advice'],['attempted'],{compact:true,ratings:'stars'});
  expect(svg).toContain('1. 学习完成情况');expect(svg).toContain('2. 当堂知识掌握');
  expect(svg).toContain('循环 ★★☆☆☆：循环边界仍需核对。');
  expect(svg.match(/循环 ★★☆☆☆/g)).toHaveLength(1);
  expect(svg.match(/href="\/p\/10"/g)?.length).toBeGreaterThanOrEqual(3);expect(svg).toContain('循环求和');expect(svg).not.toContain('#10');
 });
 it('adds only selected reinforcement problems as linked, compact card lines', () => {
  const input:any={session:{},student:{},profile:{},analysis:{facts:{attempted:1,solved:1,submissions:1,wa:0,ce:0,tle:0},activities:[],problemTraces:[],timeline:[]}};
  const problem:any={pid:31,title:'基础输入练习',topic:'基础输入输出',matchedTag:'基础输入输出',difficulty:2,level:'基础巩固',scoreSource:'unrated',url:'/p/31'};
  const card=cardContent(input,'甲','课堂',undefined,[problem]);
  expect(card.sections.find(section=>section.id==='recommendations')?.text).toContain('基础输入练习');
  const svg=renderFeedbackSvg(card,['recommendations'],[],{compact:true});
  expect(svg).toContain('href="/p/31"');
  expect(svg).toContain('难度 2/10');
  expect(renderFeedbackSvg(card,[],[],{compact:true})).not.toContain('基础输入练习');
 });
 it('keeps evidence limitations for teachers but removes internal sample hints from the exported card', () => {
  const input:any={session:{},student:{},profile:{},analysis:{facts:{attempted:1,solved:1,submissions:1,wa:0,ce:0,tle:0},activities:[],problemTraces:[{pid:10,attempts:1,solved:true}],timeline:[]},
   problemEvidence:[{pid:10,title:'质数判定',sourceUrl:'/p/10',tags:[],statementExcerpt:''}],codeSamples:[{rid:'r1',pid:10,code:'bool prime(int n) { return n > 1; }'}],knowledgeContext:{syllabusId:'s1',outlineTopics:[{name:'循环结构'}]}};
  const reason='单次样本正确实现质数判定循环；样本不足，仍需后续验证';
  const report:any={ratingSyllabusId:'s1',knowledgeRatings:[{topic:'循环结构',score:3,reason,rids:['r1']}],content:''};
  const card=cardContent(input,'甲','课堂',report);
  expect(card.knowledge[0].reason).toBe(reason);
  const svg=renderFeedbackSvg(card,['knowledge'],[],{compact:true,ratings:'stars'});
  expect(svg).toContain('本堂代码中正确实现');
  expect(svg).toContain('质数判定');
  expect(svg).not.toContain('单次样本');
  expect(svg).not.toContain('样本不足');
  expect(svg).not.toContain('仍需后续验证');
 });
 it('uses a configured local slogan and omits the small footer note', () => {
  const card:any={name:'甲',title:'反馈',subtitle:'课堂',note:'这行小字不应进入卡片',slogans:['认真复盘，让每一步都有收获。'],knowledge:[],sections:[],metrics:[]};
  const svg=renderFeedbackSvg(card,[],[]);
  expect(svg).toContain('认真复盘，让每一步都有收获。');
  expect(svg).not.toContain('这行小字不应进入卡片');
 });
 it.each(['循环边界处理正确，仍需验证','循环边界处理正确；仍需后续题目验证'])('removes legacy verification hints without losing the observable statement: %s',reason=>{
  const card:any={name:'甲',title:'反馈',subtitle:'课堂',knowledge:[{topic:'循环',level:'applied',score:3,reason}],sections:[{id:'knowledge',title:'知识',text:''},{id:'code',title:'习惯',text:reason}],metrics:[],problems:[]};
  const svg=renderFeedbackSvg(card,['knowledge','code'],[],{compact:true,ratings:'stars'});
  expect(svg).toContain('循环边界处理正确');
  expect(svg).not.toMatch(/仍需.*验证/);
  expect(card.knowledge[0].reason).toBe(reason);
 });
 it('selects varied slogans stably and never truncates an allowed 80-character slogan',()=>{
  const card:any={name:'甲',title:'反馈',subtitle:'课',knowledge:[],sections:[],metrics:[],note:'内部'};
  expect(cardFooterSlogan(card)).toBe(cardFooterSlogan({...card}));
  const variants=new Set(Array.from({length:20},(_,i)=>cardFooterSlogan({...card,name:`学员${i}`})));
  expect(variants.size).toBeGreaterThan(1);
  const long='学'.repeat(79)+'末';
  const svg=renderFeedbackSvg({...card,slogans:[long]},[],[]);
  expect(svg).toContain('末</text>');
 });
 it('replaces legacy numeric problem references with names and never exposes unknown IDs',()=>{
  expect(humanizeProblemReferences('未完成题目 #10，题目 #11 重复提交',[{pid:10,title:'循环求和'} as any])).toBe('未完成《循环求和》，对应题目 重复提交');
  expect(reportDisplayPoints('1、完成情况。\n\n完成情况。\n\n2、复盘题目 #10。',[{pid:10,title:'循环求和'} as any])).toEqual(['完成情况。','复盘《循环求和》。']);
 });
});
