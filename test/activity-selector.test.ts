import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks=vi.hoisted(()=>({
  contestRows:[] as any[],trainingRows:[] as any[],contestQuery:null as any,trainingQuery:null as any,
  groups:[{name:'一班'}],parallel:vi.fn(),
}));
function cursor(kind:'contest'|'training',query:any){
  if(kind==='contest')mocks.contestQuery=query;else mocks.trainingQuery=query;
  const rows=kind==='contest'?mocks.contestRows:mocks.trainingRows;
  return {sort:vi.fn().mockReturnThis(),limit:vi.fn().mockReturnThis(),toArray:vi.fn(async()=>rows)};
}
vi.mock('hydrooj',()=>({
  Types:{ObjectId:[(value:string)=>({toString:()=>value}),()=>true]},
  ContestModel:{RULES:{homework:{},acm:{},oi:{},hidden:{hidden:true}},getMulti:vi.fn((_domain:string,query:any)=>cursor('contest',query))},
  TrainingModel:{getMulti:vi.fn((_domain:string,query:any)=>cursor('training',query)),getPids:vi.fn((dag:any[])=>dag.flatMap(item=>item.pids||[]))},
  UserModel:{listGroup:vi.fn(async()=>mocks.groups)},PERM:{PERM_VIEW_HIDDEN_CONTEST:'view-hidden'},
}));
import { listSelectableActivities } from '../src/activity-selector';

const handler=(hidden=false)=>({user:{_id:4,hasPerm:vi.fn(()=>hidden)},ctx:{parallel:mocks.parallel}});
describe('named activity selector',()=>{
  beforeEach(()=>{mocks.contestRows=[];mocks.trainingRows=[];mocks.contestQuery=null;mocks.trainingQuery=null;mocks.parallel.mockClear();});
  it('lists only homework documents visible to the teacher',async()=>{
    mocks.contestRows=[{docId:'aaaaaaaaaaaaaaaaaaaaaaaa',title:'循环作业',rule:'homework',pids:[1,2]}];
    const rows=await listSelectableActivities(handler(),'system','homework');
    expect(rows[0]).toMatchObject({title:'循环作业',kind:'homework',pids:[1,2]});
    expect(mocks.contestQuery.rule).toBe('homework');
    expect(mocks.contestQuery.$or).toContainEqual({assign:{$in:['一班']}});
    expect(mocks.parallel).toHaveBeenCalledWith('contest/list',mocks.contestQuery,expect.anything());
  });
  it('escapes search text and excludes homework and hidden contest rules',async()=>{
    await listSelectableActivities(handler(true),'system','contest','C++ (入门)');
    expect(mocks.contestQuery.rule.$in).toEqual(['acm','oi']);
    expect(mocks.contestQuery.title.$regex.test('C++ (入门)')).toBe(true);
    expect(mocks.contestQuery.$or).toBeUndefined();
  });
  it('resolves one selected training and derives positive unique problem IDs',async()=>{
    mocks.trainingRows=[{docId:'bbbbbbbbbbbbbbbbbbbbbbbb',title:'基础训练',dag:[{pids:[3,3,-1,4]}]}];
    const rows=await listSelectableActivities(handler(),'system','training','', 'bbbbbbbbbbbbbbbbbbbbbbbb');
    expect(String(mocks.trainingQuery.docId)).toBe('bbbbbbbbbbbbbbbbbbbbbbbb');
    expect(rows[0]).toMatchObject({title:'基础训练',kind:'training',pids:[3,4]});
    expect(mocks.parallel).toHaveBeenCalledWith('training/list',mocks.trainingQuery,expect.anything());
  });
  it('does not query activities for an ordinary classroom summary',async()=>{
    expect(await listSelectableActivities(handler(),'system','classroom')).toEqual([]);
    expect(mocks.parallel).not.toHaveBeenCalled();
  });
});
