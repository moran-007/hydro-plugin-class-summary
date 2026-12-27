import { describe,expect,it } from 'vitest';
import { parseSyllabusMarkdown,formatSyllabusMarkdown,SYLLABUS_EXAMPLES } from '../src/syllabus-format';
describe('Markdown syllabus',()=>{
 it('preloaded examples are valid and round-trip',()=>{for(const e of SYLLABUS_EXAMPLES){const parsed=parseSyllabusMarkdown(e.text);expect(parsed.topics.length).toBeGreaterThan(2);expect(parseSyllabusMarkdown(formatSyllabusMarkdown(parsed.title,parsed.topics))).toEqual(parsed);}});
 it('supports Chinese fields, bullet syntax and multiline detail',()=>{const s=parseSyllabusMarkdown('# 入门\n## 输出\n- 说明：理解输出\n核对换行\n关键词：输出，cout\n题号：134,448');expect(s.topics[0]).toMatchObject({name:'输出',keywords:['输出','cout'],problemIds:[134,448],detail:'理解输出\n核对换行'});});
 it('rejects missing headings, excess topics and invalid IDs',()=>{expect(()=>parseSyllabusMarkdown('## 无课程名称')).toThrow('一级标题');expect(()=>parseSyllabusMarkdown('# 入门\n## 输出\n题号：https://x')).toThrow('正整数');expect(()=>parseSyllabusMarkdown('# 多题\n'+Array.from({length:101},(_,i)=>'## 点'+i).join('\n'))).toThrow('100');});
 it('never evaluates HTML or formulas from Markdown',()=>{const s=parseSyllabusMarkdown('# 安全\n## 输出\n说明：<script>alert(1)</script>');expect(s.topics[0].detail).toBe('<script>alert(1)</script>');});
});
