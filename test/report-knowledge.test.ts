import { describe,expect,it } from 'vitest';
import { reportKnowledgeRows,withKnowledgeStars,knowledgeStars } from '../src/report-knowledge';
import { generationSyllabusIds } from '../src/knowledge';
import { cardContent } from '../src/feedback-card';
const report:any={content:'本次做了 2 道题。\n\n当堂知识点：循环练习。\n\n后续需要：核对边界。',ratingSyllabusId:'a|b',knowledgeRatings:[
  {topic:'循环',score:4,reason:'循环终止条件与边界相符',rids:['r1']},
  {topic:'数组',score:2,reason:'数组边界缺少核对',rids:['history']},
],codeEvidence:[{rid:'r1',pid:10},{rid:'history',pid:11,evidenceScope:'recent-history'}]};
const context:any={syllabusId:'a|b',outlineTopics:[{name:'循环'},{name:'数组'}]};
describe('unified report knowledge stars',()=>{
  it('uses the same verified stars in canonical text, review projection and the feedback card',()=>{
    const input:any={knowledgeContext:context,analysis:{facts:{attempted:2,solved:1,submissions:3},activities:[],problemTraces:[]},profile:{},session:{}};
    const canonical=withKnowledgeStars(report,context);
    expect(canonical).toContain('循环 ★★★★☆');expect(canonical).not.toContain('数组 ★');
    expect(canonical.match(/当堂知识掌握：/g)).toHaveLength(1);
    expect(withKnowledgeStars({...report,content:canonical},context)).toBe(canonical);
    expect(cardContent(input,'学生','课',report).knowledge).toEqual(reportKnowledgeRows(report,context).map(row=>({...row,note:row.note||''})));
  });
  it('prefers the teacher mark and respects unobserved/unscored rows',()=>{
    const marks:any=[{topic:'循环',score:2,level:'needs_practice',note:'教师指出边界问题'},{topic:'数组',score:5,level:'not_observed'}];
    const text=withKnowledgeStars({...report,teacherKnowledge:marks},context);
    expect(text).toContain('循环 ★★☆☆☆');expect(text).not.toContain('循环 ★★★★☆');
    expect(text).toContain('数组：尚未观察');expect(text).not.toContain('数组 ★');
    expect(knowledgeStars(8)).toBe('');
  });
  it('does not invent ratings or borrow a different outline, unknown rid or historical source',()=>{
    expect(reportKnowledgeRows(report,{...context,syllabusId:'wrong'})).toEqual([]);
    expect(reportKnowledgeRows({...report,codeEvidence:[]})).toEqual([]);
    expect(withKnowledgeStars({content:'事实',knowledgeRatings:[]})).toBe('事实');
  });
  it('inherits a class default only until the lesson has an explicit selection, including none',()=>{
    expect(generationSyllabusIds({},['a','b','a'])).toEqual(['a','b']);
    expect(generationSyllabusIds({syllabusIds:['manual']},['a'])).toEqual(['manual']);
    expect(generationSyllabusIds({syllabusSelectionConfigured:true,syllabusIds:[]},['a'])).toEqual([]);
  });
});
