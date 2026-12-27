import { parseSyllabusTopics, topicNames } from './knowledge';
import type { SyllabusTopic } from './types';
export const SYLLABUS_EXAMPLES = [
 { name: 'C++ 基础入门', text: '# C++ 基础入门\n\n## 基础输入输出\n说明：理解 cin 和 cout，核对输入输出格式。\n关键词：输入，输出，cin，cout\n题号：\n\n## 变量与表达式\n说明：理解变量赋值、运算顺序以及整除与实数运算。\n关键词：变量，表达式，整除\n\n## 条件分支\n说明：理解 if/else 分支，关注判断条件和边界。\n关键词：分支，if，else\n\n## 循环结构\n说明：确定循环范围与终止条件，验证边界。\n关键词：循环，for，while' },
 { name: 'Python 基础入门', text: '# Python 基础入门\n\n## 输入与输出\n说明：使用 input 和 print，区分文本与数值。\n关键词：input，print，输入，输出\n\n## 列表与遍历\n说明：按索引访问列表，并使用循环遍历。\n关键词：列表，索引，遍历\n\n## 条件与循环\n说明：理解缩进、分支和循环退出条件。\n关键词：缩进，if，for，while' },
];
export function formatSyllabusMarkdown(title: string, topics: SyllabusTopic[]) {
 return `# ${title}\n\n` + topics.map(t=>`## ${t.name}\n说明：${t.detail}\n关键词：${t.keywords.join('，')}\n题号：${t.problemIds.join('，')}`).join('\n\n');
}
export function parseSyllabusMarkdown(markdown: string) {
 if (markdown.length > 150000) throw new Error('Markdown 过长，最多 150000 字符');
 let title=''; const topics: SyllabusTopic[]=[]; let current: SyllabusTopic | undefined;
 for(const raw of markdown.replace(/\r/g,'').split('\n')) {
  const line=raw.trim(); if(!line)continue;
  if(/^#\s+/.test(line)){if(title)throw new Error('一份 Markdown 只能有一个一级课程标题');title=line.replace(/^#\s+/,'').trim();continue;}
  if(/^##\s+/.test(line)){current={name:line.replace(/^##\s+/,'').trim(),detail:'',keywords:[],problemIds:[]};topics.push(current);continue;}
  if(!current)continue;
  const field=line.replace(/^[-*]\s+/, '');
  if(/^关键词\s*[:：]/.test(field))current.keywords=topicNames(field.replace(/^关键词\s*[:：]/,''));
  else if(/^(本站)?题号\s*[:：]/.test(field)){
   const values=field.replace(/^(本站)?题号\s*[:：]/,'').trim().split(/[\s,，]+/).filter(Boolean);
   if(values.some(v=>!/^\d+$/.test(v)||Number(v)<=0))throw new Error('题号必须是本站正整数题号，多个用逗号分隔');
   current.problemIds=values.map(Number);
  } else current.detail += (current.detail?'\n':'') + field.replace(/^说明\s*[:：]/,'');
 }
 if(!title || title.length>100)throw new Error('请用“# 课程名称”填写 1～100 字的一级标题');
 if(!topics.length)throw new Error('至少添加一个“## 知识点名称”二级标题');
 if(topics.some(t=>!t.name || t.name.length>60 || t.detail.length>1000))throw new Error('知识点名称最多 60 字、说明最多 1000 字，请精简后保存');
 return {title,topics:parseSyllabusTopics(topics.map(t=>t.name),topics.map(t=>t.detail),topics.map(t=>t.keywords.join(',')),topics.map(t=>t.problemIds.join(',')))};
}
