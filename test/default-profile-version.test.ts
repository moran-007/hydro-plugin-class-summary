import {it,expect,vi} from 'vitest';
const state=vi.hoisted(()=>({rows:[{domainId:'school',profileId:'institution-parent-default',version:1},{domainId:'school',profileId:'institution-parent-default',version:6}]}));
vi.mock('hydrooj',()=>({db:{collection:()=>({updateOne:async()=>({}),findOne:async()=>state.rows[0],find:(query:any)=>{
  let rows=state.rows.filter(r=>r.domainId===query.domainId&&r.profileId===query.profileId);
  const cursor={sort:()=>{rows.sort((a,b)=>b.version-a.version);return cursor;},limit:()=>cursor,next:async()=>rows[0]};return cursor;
}})}}));
import {ClassSummaryModel} from '../src/model';
it('automatic default selection uses the latest version just like manual profile selection',async()=>{
  expect((await ClassSummaryModel.ensureDefaultProfile('school',10)).version).toBe(6);
  expect(await ClassSummaryModel.ensureDefaultProfile('school',10)).toEqual(await ClassSummaryModel.getProfile('school','institution-parent-default'));
});
