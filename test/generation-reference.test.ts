import {beforeEach,describe,expect,it,vi} from 'vitest';
const mocks=vi.hoisted(()=>({settings:vi.fn(),getMany:vi.fn()}));
vi.mock('../src/curriculum',()=>({CurriculumModel:{settings:mocks.settings}}));
vi.mock('../src/teaching-model',()=>({TeachingModel:{getMany:mocks.getMany}}));
import {sessionGenerationReference,validatedSyllabusIds} from '../src/generation-reference';
beforeEach(()=>{vi.clearAllMocks();mocks.settings.mockResolvedValue({syllabusIds:['class-syllabus'],generationProfileId:'p5'});mocks.getMany.mockImplementation(async(_d,ids)=>ids.map(_id=>({_id,topics:[]})));});
describe('class defaults and explicit lesson references',()=>{
 it('resolves defaults within the exact trusted class and supports manual clearing',async()=>{
  const session:any={domainId:'d1',classroomId:'c1'};
  expect(await sessionGenerationReference(session)).toMatchObject({ids:['class-syllabus'],inherited:true,profileId:'p5'});
  expect(mocks.settings).toHaveBeenCalledWith('d1','c1');
  expect(await sessionGenerationReference({...session,syllabusIds:[],syllabusSelectionConfigured:true})).toMatchObject({ids:[],inherited:false});
 });
 it('never binds external data to a local same-number classroom',async()=>{
  expect(await sessionGenerationReference({domainId:'d1',classroomId:'c1',externalSource:{}} as any)).toMatchObject({ids:[],inherited:false});
  expect(mocks.settings).not.toHaveBeenCalled();
 });
 it('rejects inaccessible or too many outlines instead of silently truncating',async()=>{
  mocks.getMany.mockResolvedValue([]);
  await expect(validatedSyllabusIds('d1',['foreign'])).rejects.toThrow('不可用');
  await expect(validatedSyllabusIds('d1',Array.from({length:21},(_,i)=>String(i)))).rejects.toThrow('20');
 });
});
