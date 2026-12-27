import {beforeEach,describe,it,expect,vi} from 'vitest';
const m=vi.hoisted(()=>({session:vi.fn(),profile:vi.fn(),settings:vi.fn(),syllabuses:vi.fn(),update:vi.fn(),observation:vi.fn(),batch:vi.fn(),notify:vi.fn()}));
vi.mock('hydrooj',()=>({Handler:class{},db:{collection:()=>({})},PERM:{PERM_EDIT_DOMAIN:1n},STATUS:{},ForbiddenError:class extends Error{},NotFoundError:class extends Error{},ValidationError:class extends Error{}}));
vi.mock('../src/model',()=>({ClassSummaryModel:{getSession:m.session,getProfile:m.profile,updateSession:m.update,saveObservation:m.observation,createBatch:m.batch,newId:(prefix:string)=>prefix+'-test'}}));
vi.mock('../src/curriculum',()=>({CurriculumModel:{settings:m.settings}}));
vi.mock('../src/teaching-model',()=>({TeachingModel:{getMany:m.syllabuses}}));
vi.mock('../src/statistics-model',()=>({StatisticsModel:{}}));
vi.mock('../src/ai-governance',()=>({AiGovernance:{effective:async()=>({settings:{enabled:false}})}}));
vi.mock('../src/external-service',()=>({externalSessionUsers:vi.fn(),externalOriginalUidForDisplay:vi.fn()}));
vi.mock('../src/hydro-api',()=>({HydroClassSummaryApi:{}}));
import {ClassSummaryGenerateHandler} from '../src/http';
import {DEFAULT_PLUGIN_CONFIG} from '../src/config';
const session={_id:'s',domainId:'school',teacherUid:10,selectedUids:[20,21],classroomId:'class1',knowledgeTopics:[]};
function handler(body:any,uid=10){return Object.assign(new ClassSummaryGenerateHandler(),{args:{id:'s'},domain:{_id:'school'},user:{_id:uid,hasPerm:()=>false},request:{body},response:{},pluginConfig:DEFAULT_PLUGIN_CONFIG,runner:{notify:m.notify},url:()=>'/batch'});}
beforeEach(()=>{vi.clearAllMocks();m.session.mockResolvedValue(session);m.profile.mockResolvedValue({profileId:'p',version:7,scope:'institution'});m.settings.mockResolvedValue({syllabusIds:['default']});m.syllabuses.mockImplementation(async(_domain:string,ids:string[])=>ids.filter(id=>id!=='foreign').map(_id=>({_id})));m.batch.mockImplementation(async batch=>batch);});
describe('single and batch generation share the same contract',()=>{
  it('queues the same template version and selected outlines for a single student and a batch',async()=>{
    const body={profileId:'p',selectedUids:['20','21'],syllabusSelectionConfigured:'1',syllabusIds:['a','b'],knowledgeTopics:'循环，数组',generationMode:'local'};
    await handler({...body,singleUid:'20'}).post();const single=m.batch.mock.calls[0][1];
    await handler(body).post();const batch=m.batch.mock.calls[1][1];
    const withoutClock=({createdAt,updatedAt,...job}:any)=>job;
    expect(single).toHaveLength(1);expect(batch).toHaveLength(2);expect(withoutClock(single[0])).toEqual(withoutClock(batch[0]));
    expect(batch[0]).toMatchObject({profileVersion:7,syllabusIds:['a','b'],knowledgeTopics:['循环','数组'],generationMode:'local'});
    expect(m.update).toHaveBeenCalledWith('school','s',expect.objectContaining({syllabusSelectionConfigured:true,syllabusIds:['a','b']}));
  });
  it('inherits class defaults for legacy form posts and permits explicitly choosing no outline',async()=>{
    await handler({profileId:'p',selectedUids:['20']}).post();expect(m.batch.mock.calls[0][1][0].syllabusIds).toEqual(['default']);
    await handler({profileId:'p',selectedUids:['20'],syllabusSelectionConfigured:'1'}).post();expect(m.batch.mock.calls[1][1][0].syllabusIds).toEqual([]);
  });
  it('rejects foreign outlines and unrelated teachers before saving or creating jobs',async()=>{
    await expect(handler({profileId:'p',selectedUids:['20'],syllabusSelectionConfigured:'1',syllabusIds:['foreign']}).post()).rejects.toThrow('大纲');
    await expect(handler({profileId:'p',selectedUids:['20']},30).post()).rejects.toThrow();
    expect(m.update).not.toHaveBeenCalled();expect(m.observation).not.toHaveBeenCalled();expect(m.batch).not.toHaveBeenCalled();
  });
});
