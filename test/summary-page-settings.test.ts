import {describe,it,expect} from 'vitest';
import {parsePageSettings} from '../src/page-settings';

it('defaults class sharing to anonymous and accepts only the administrator-controlled named sharing option',()=>{
  expect(parsePageSettings(()=>'', 'system',2).allowNamedClassShare).toBe(false);
  expect(parsePageSettings(n=>n==='allowNamedClassShare'?'1':'', 'system',2).allowNamedClassShare).toBe(true);
});
import {activityIds,kindSources,summaryKind,SUMMARY_KINDS} from '../src/summary-kinds';
import {DEFAULT_SOURCE_FILTERS} from '../src/config';
describe('summary types and local branding',()=>{
 it('preserves old classroom mode and selects different default profiles',()=>{
  expect(summaryKind(undefined)).toBe('classroom');expect(SUMMARY_KINDS.homework.profileId).not.toBe(SUMMARY_KINDS.contest.profileId);
  expect(kindSources('homework',DEFAULT_SOURCE_FILTERS)).toEqual({problem:false,homework:true,contest:false,exam:false,training:false,remediation:false});
  expect(kindSources('contest',DEFAULT_SOURCE_FILTERS).homework).toBe(false);
 });
 it('validates activity IDs rather than guessing activity from problem numbers',()=>{
  expect(activityIds('abcdef0123456789abcdef01,abcdef0123456789abcdef01')).toHaveLength(1);
  expect(()=>activityIds('CC1')).toThrow('24 位');
 });
 it('preserves explicit campus choices and custom title',()=>{
  const fields:any={campuses:'高新\n四海\n曲江',defaultCampus:'四海',cardTitle:'本周作业反馈',cardSlogans:'认真复盘，让每一步都有收获。\n从本堂实践出发，让下一步更有方向。\n认真复盘，让每一步都有收获。'};
  expect(parsePageSettings(n=>fields[n],'system',2)).toMatchObject({campuses:['高新','四海','曲江'],defaultCampus:'四海',cardTitle:'本周作业反馈',logoData:'',cardSlogans:['认真复盘，让每一步都有收获。','从本堂实践出发，让下一步更有方向。']});
  expect(()=>parsePageSettings(n=>({...fields,defaultCampus:'未知校区'} as any)[n],'system',2)).toThrow('须在校区列表');
 });
 it('rejects server paths, external image URLs and SVG as embedded logo data',()=>{
  for(const logoData of ['http://127.0.0.1/x','file:///etc/passwd','data:image/svg+xml;base64,PHN2Zz4=','data:image/png;base64,YWJj']){
   expect(()=>parsePageSettings(n=>n==='logoData'?logoData:'','system',2)).toThrow();
  }
 });
});
