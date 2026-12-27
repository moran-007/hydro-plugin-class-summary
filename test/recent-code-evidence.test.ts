import {beforeEach,describe,expect,it,vi} from 'vitest';

const mocks=vi.hoisted(()=>({
 model:{getSession:vi.fn(),getSnapshot:vi.fn(),getProfile:vi.fn(),getObservation:vi.fn(),getAiSettings:vi.fn(),getReport:vi.fn(),newId:vi.fn(()=> 'report-test'),saveReport:vi.fn(async report=>report)},
 complete:vi.fn(),externalCodes:vi.fn(),syllabus:vi.fn(),
}));
vi.mock('../src/model',()=>({ClassSummaryModel:mocks.model}));
vi.mock('../src/managed-ai',()=>({managedComplete:mocks.complete}));
vi.mock('../src/ai-governance',()=>({AiGovernance:{effective:async()=>({settings:await mocks.model.getAiSettings()})}}));
vi.mock('../src/teaching-model',()=>({TeachingModel:{get:mocks.syllabus}}));
vi.mock('../src/external-service',()=>({ExternalModel:{codes:mocks.externalCodes},externalSessionUsers:()=>null}));

import {ReportGenerationService} from '../src/report-service';
import {DEFAULT_PLUGIN_CONFIG} from '../src/config';
import {buildStudentAnalyses} from '../src/analysis';
import {selectRecentCodeEvidence} from '../src/code-sampling';
import {normalizeEvidenceRatings,normalizeAssessment} from '../src/feedback-assessment';

const startAt=new Date('2026-09-04T05:30:00Z'),endAt=new Date('2026-09-04T07:30:00Z');
const current={rid:'68ba6a780000000000000001',pid:10,lang:'cc',status:1,code:'int main(){int n;cin>>n;}',submittedAt:new Date('2026-09-04T06:00:00Z')};
const recent={rid:'68b902000000000000000002',pid:9,lang:'cc',status:1,code:'int main() { int value; cin >> value; }',submittedAt:new Date('2026-09-03T06:00:00Z'),evidenceScope:'recent-history'};
const session:any={_id:'session-1',domainId:'d1',title:'课堂',className:'班级',teacherName:'老师',teacherUid:2,startAt,endAt,selectedUids:[3],candidateUids:[3],sourceFilters:{},trainingProblemIds:[],examContestIds:[],temporaryInstructions:'',status:'analyzed',createdAt:startAt,updatedAt:endAt};
const job:any={_id:'job-1',batchId:'batch-1',domainId:'d1',sessionId:'session-1',uid:3,profileId:'profile',profileVersion:1,teacherUid:2,status:'waiting',createdAt:endAt,updatedAt:endAt,includeRecentEvidence:true};

beforeEach(()=>{
 vi.clearAllMocks();
 mocks.model.getSession.mockResolvedValue(session);
 mocks.model.getSnapshot.mockResolvedValue(buildStudentAnalyses([{_id:current.rid,uid:3,pid:10,status:1,score:100,submittedAt:current.submittedAt}],{startAt,endAt,acceptedStatus:1,activeGapMinutes:15,contests:{},trainingProblemIds:new Set(),statusKinds:{wa:[2],ce:[7],tle:[3]}})[0]);
 mocks.model.getProfile.mockResolvedValue({name:'模板',scope:'institution',sections:['knowledge'],tone:[],minLength:100,maxLength:300,audience:'parent',version:1,avoidTerms:[],instructions:''});
 mocks.model.getObservation.mockResolvedValue(null);mocks.model.getReport.mockResolvedValue(null);mocks.syllabus.mockResolvedValue(null);
 mocks.model.getAiSettings.mockResolvedValue({enabled:true,provider:'custom',model:'unit',minCodeSamples:2,maxCodeSamples:8,codeSampleSelection:'balanced'});
 mocks.complete.mockResolvedValue({content:JSON.stringify({knowledgeAssessment:'',codeHabit:'变量命名清晰，缩进一致',advice:'继续复盘样例'}),model:'unit'});
});

describe('manually confirmed recent code evidence',()=>{
 it('writes verified knowledge stars into the canonical report used by both individual and attendance generation',async()=>{
  mocks.syllabus.mockResolvedValue({_id:'s1',topics:[{name:'循环',detail:'',keywords:[],problemIds:[10]}]});
  mocks.model.getSession.mockResolvedValue({...session,syllabusIds:['s1']});
  mocks.complete.mockResolvedValue({content:JSON.stringify({codeHabit:'变量命名清晰',knowledgeRatings:[{topic:'循环',score:4,reason:'循环条件包含右边界',rids:[current.rid]}]}),model:'unit'});
  const service=new ReportGenerationService(DEFAULT_PLUGIN_CONFIG,vi.fn(async()=>({})),vi.fn(async()=>[current]),vi.fn(async()=>[]));
  const result=await service.generate({...job,includeRecentEvidence:false});
  expect(result.content).toContain('循环 ★★★☆☆');
  expect(result.knowledgeRatings).toEqual([expect.objectContaining({topic:'循环',score:3})]);
 });
 it('freezes selected outlines at queue time even when the classroom settings change afterwards',async()=>{
  mocks.model.getSession.mockResolvedValue({...session,syllabusIds:['later'],syllabusId:'later',knowledgeTopics:['后来知识点']});
  mocks.syllabus.mockImplementation(async(_domain,id)=>({_id:id,topics:[{name:'循环',detail:'',keywords:[],problemIds:[]}]}));
  const service=new ReportGenerationService(DEFAULT_PLUGIN_CONFIG,vi.fn(async()=>({})),vi.fn(async()=>[current]),vi.fn(async()=>[]));
  const result=await service.generate({...job,syllabusIds:['chosen'],knowledgeTopics:['循环']});
  expect(result.ratingSyllabusId).toBe('chosen');
  expect(result.generationReference).toEqual({syllabusIds:['chosen'],knowledgeTopics:['循环']});
  expect(result.teacherKnowledge).toEqual([]);
  expect(mocks.complete.mock.calls[0][0].prompt.user).not.toContain('后来知识点');
 });
 it('passes manual personal labels only as non-evidentiary context for real local users',async()=>{
  const portrait=vi.fn(async()=>({tags:['正在练习循环'],note:'需要核对条件',updatedBy:3}));
  const service=new ReportGenerationService(DEFAULT_PLUGIN_CONFIG,vi.fn(async()=>({3:{uname:'学生'}})),vi.fn(async()=>[current]),vi.fn(async()=>[]),vi.fn(async()=>[]),portrait);
  await service.generate({...job,includeRecentEvidence:false});
  expect(portrait).toHaveBeenCalledWith('d1',3);
  expect(mocks.complete.mock.calls[0][0].prompt.user).toContain('正在练习循环');
  expect(mocks.complete.mock.calls[0][0].prompt.user).toContain('不作为本堂掌握程度');
 });
 it('does not attach same-number local labels to an external student',async()=>{
  mocks.model.getSession.mockResolvedValue({...session,externalSource:{problems:[]}});
  mocks.externalCodes.mockResolvedValue([current]);
  const portrait=vi.fn();
  await new ReportGenerationService(DEFAULT_PLUGIN_CONFIG,vi.fn(async()=>({})),vi.fn(async()=>[]),vi.fn(async()=>[]),vi.fn(async()=>[]),portrait).generate(job);
  expect(portrait).not.toHaveBeenCalled();
 });
 it('honors an explicit local-generation task even when the domain AI is enabled',async()=>{
  const classCodes=vi.fn();
  const service=new ReportGenerationService(DEFAULT_PLUGIN_CONFIG,vi.fn(async()=>({3:{uname:'学生'}})),classCodes,vi.fn(async()=>[]));
  const result=await service.generate({...job,generationMode:'local'});
  expect(result.mode).toBe('local');
  expect(classCodes).not.toHaveBeenCalled();
  expect(mocks.complete).not.toHaveBeenCalled();
 });
 it('supplements only the AI evidence while keeping class facts unchanged',async()=>{
  const classCodes=vi.fn().mockResolvedValue([current]);
  const recentCodes=vi.fn().mockResolvedValue([recent]);
  const service=new ReportGenerationService(DEFAULT_PLUGIN_CONFIG,vi.fn(async()=>({3:{uname:'学生'}})),classCodes,vi.fn(async()=>[]),recentCodes as any);
  const result:any=await service.generate(job);
  expect(recentCodes).toHaveBeenCalledWith('d1',3,startAt,[current.rid],expect.objectContaining({minCodeSamples:1,maxCodeSamples:8}));
  expect(result.content).toContain('本次做了 1 道题，提交了 1 次，完成了 1 道');
  expect(result.codeEvidence).toEqual(expect.arrayContaining([expect.objectContaining({rid:recent.rid,evidenceScope:'recent-history'})]));
  expect(result.evidenceWarning).toContain('不计入本堂统计');
  expect(mocks.complete.mock.calls[0][0].prompt.user).toContain('近期历史代码');
 expect(mocks.complete.mock.calls[0][0].prompt.user).toContain(recent.code);
 });
 it.each(['unchecked','sufficient','ai-off'])('never reads history when %s',async mode=>{
  if(mode==='ai-off')mocks.model.getAiSettings.mockResolvedValue({enabled:false,provider:'disabled'});
  const recentCodes=vi.fn().mockResolvedValue([recent]);
  const classCodes=mode==='sufficient'?[current,{...current,rid:'another',code:'int main(){return 0;}'}]:[current];
  const service=new ReportGenerationService(DEFAULT_PLUGIN_CONFIG,vi.fn(async()=>({})),vi.fn(async()=>classCodes),vi.fn(async()=>[]),recentCodes);
  const result=await service.generate({...job,includeRecentEvidence:mode!=='unchecked'});
  expect(recentCodes).not.toHaveBeenCalled();
  expect(result.codeEvidence?.some(sample=>sample.evidenceScope==='recent-history')).toBe(false);
 });
 it('keeps the class report available when local historical code cannot be read',async()=>{
  const service=new ReportGenerationService(DEFAULT_PLUGIN_CONFIG,vi.fn(async()=>({})),vi.fn(async()=>[current]),vi.fn(async()=>[]),vi.fn(async()=>{throw new Error('test read failure');}));
  const result=await service.generate(job);
  expect(result.content).toContain('本次做了 1 道题，提交了 1 次');
  expect(result.evidenceWarning).toContain('近期历史代码读取失败');
  expect(result.codeEvidence).toHaveLength(1);
 });
 it.each([false,true])('requires generation consent for an imported history snapshot: %s',async confirmed=>{
  mocks.model.getSession.mockResolvedValue({...session,externalSource:{recentEvidenceIncluded:true,problems:[],codeSampleSettings:{minCodeSamples:2,maxCodeSamples:8,codeSampleSelection:'balanced'}}});
  mocks.externalCodes.mockResolvedValue([current,recent]);
  const local=vi.fn();const recentLocal=vi.fn();
  const result=await new ReportGenerationService(DEFAULT_PLUGIN_CONFIG,vi.fn(async()=>({})),local,vi.fn(async()=>[]),recentLocal).generate({...job,includeRecentEvidence:confirmed});
  expect(result.codeEvidence).toHaveLength(confirmed?2:1);
  expect(local).not.toHaveBeenCalled();expect(recentLocal).not.toHaveBeenCalled();
  expect(mocks.complete.mock.calls[0][0].prompt.user.includes(recent.code)).toBe(confirmed);
 });
 it('excludes history from classroom ratings and overall assessment',()=>{
  const input:any={codeSamples:[current],historicalCodeSamples:[recent],knowledgeContext:{syllabusId:'s',outlineTopics:[{name:'变量'}]},analysis:{problemTraces:[{pid:10,solved:true}]}};
  const row={topic:'变量',score:5,reason:'变量命名清晰',rids:[recent.rid]};
  expect(normalizeEvidenceRatings([row],input,'knowledge')).toEqual([]);
  expect(normalizeEvidenceRatings([{...row,topic:'代码规范'}],input,'ability')).toEqual([]);
  expect(normalizeAssessment({text:'变量命名清晰',rids:[recent.rid]},input)).toBeUndefined();
  expect(normalizeEvidenceRatings([{...row,rids:[current.rid]}],input,'knowledge')[0].score).toBe(3);
 });
 it('filters duplicate, current, future, undated and older-than-30-day evidence before selecting',()=>{
  const candidates=[{...recent,code:current.code},{...recent,rid:current.rid},
   {...recent,rid:'future',submittedAt:endAt},{...recent,rid:'current',submittedAt:startAt},
   {...recent,rid:'old',submittedAt:new Date(startAt.getTime()-31*86400000)},
   {...recent,rid:'undated',submittedAt:undefined},recent];
  const selected=selectRecentCodeEvidence([current],candidates as any,{minCodeSamples:3,maxCodeSamples:3},startAt,1);
  expect(selected.map(sample=>sample.rid)).toEqual([recent.rid]);
  expect(selected[0].selectionReason).not.toContain('课堂内');
  expect(selectRecentCodeEvidence([current],[recent] as any,{minCodeSamples:1,maxCodeSamples:1},startAt,1)).toEqual([]);
 });
});
