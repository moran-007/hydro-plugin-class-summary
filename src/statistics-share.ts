import { wrapCardText } from './feedback-card';

export interface ClassroomShareInput {
  name: string;
  rangeLabel: string;
  studentCount: number;
  activeStudents: number;
  submissions: number;
  attemptedPairs: number;
  solvedPairs: number;
  task?: { expectedPairs: number; solvedPairs: number; completionRate: number };
  topics?: Array<{ name: string; expectedPairs: number; solvedPairs: number }>;
  review?: string[];
  /** The HTTP boundary must check the administrator setting before opting in. */
  identified?: boolean;
  students?: Array<{ name: string; attempted: number; solved: number; taskCompletionRate?: number }>;
}

const count = (value: number) => Number.isFinite(value) ? Math.max(0, Math.min(Number.MAX_SAFE_INTEGER, Math.floor(value))) : 0;
const escapeXml = (value: string) => value.replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' }[char]!));
function label(value: unknown, max: number) {
  const chars = Array.from(String(value ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim());
  return chars.slice(0, max).join('') + (chars.length > max ? '…' : '');
}
function completion(solved: number, expected: number) {
  if (!expected) return '尚无可计算的任务题目集';
  if (solved > expected) return `${solved} / ${expected} 人题次（数据待核验）`;
  return `${solved} / ${expected} 人题次（${Math.round(solved / expected * 1000) / 10}%）`;
}

/** A shareable, bounded report built from an explicit allowlist, never raw classroom rows. */
export function classroomShare(input: ClassroomShareInput): { text: string; svg: string } {
  const name = label(input.name, 48) || '班级';
  const range = label(input.rangeLabel, 80) || '当前统计时段';
  const studentCount = count(input.studentCount), active = count(input.activeStudents);
  const submissions = count(input.submissions), attempted = count(input.attemptedPairs), solved = count(input.solvedPairs);
  const identified = input.identified === true;
  const mode = identified ? '具名班级报告（含学员姓名，请确认分享对象）' : '匿名班级报告（不含个人明细）';
  const overview = [`全班 ${studentCount} 人，有提交记录 ${active} 人。`,
    `提交 ${submissions} 次；已尝试 ${attempted} 人题次，已通过 ${solved} 人题次。`,
    '人题次按同一学员、同一题目去重；任务完成比例与提交 AC 率分开统计。'];
  if (!submissions) overview.push('本期暂无提交记录，请先确认统计时段和任务安排。');
  if (input.task) overview.push(`任务完成：${completion(count(input.task.solvedPairs), count(input.task.expectedPairs))}`);
  const sections: Array<{ title: string; lines: string[] }> = [{ title: '本期学习记录', lines: overview }];
  const topics = (input.topics || []).slice(0, 8).map(topic =>
    `${label(topic.name, 32) || '未命名知识点'}：${completion(count(topic.solvedPairs), count(topic.expectedPairs))}`);
  if (topics.length) sections.push({ title: '共同题目集的知识点完成情况', lines: [...topics,
    ...(input.topics!.length > 8 ? [`仅列出前 8 个知识点，其余 ${input.topics!.length - 8} 个请在教师看板查看。`] : []),
    '以上是题目集的完成参考，不作为长期掌握或能力评定。'] });
  const review = (input.review || []).slice(0, 5).map(item => label(item, 180)).filter(Boolean);
  if (!review.length) review.push(!submissions
    ? '教师先确认是否布置过练习；有任务时，从一道基础题开始记录学习过程。'
    : attempted > solved
      ? '先复盘本期已尝试但未通过的题目：重述题意，检查样例与边界，再独立修改并验证。'
      : '选择本期已完成的一道题，脱离原代码复述思路并重新实现，下一次练习再验证。');
  sections.push({ title: '后续复习建议（教师确认后采用）', lines: review });
  if (identified) {
    const students = input.students || [];
    const rows = students.slice(0, 50).map(student => {
      const rate = student.taskCompletionRate;
      const task = typeof rate === 'number' && Number.isFinite(rate) && rate >= 0 && rate <= 100
        ? `；任务完成 ${Math.round(rate * 10) / 10}%` : '';
      return `${label(student.name, 32) || '未命名学员'}：尝试 ${count(student.attempted)} 题，已通过 ${count(student.solved)} 题${task}`;
    });
    if (!rows.length) rows.push('本次未提供个人明细。');
    if (students.length > 50) rows.push(`仅展示前 50 人，另 ${students.length - 50} 人请在教师看板或教师 CSV 查看。`);
    sections.push({ title: '学员学习记录', lines: rows });
  }
  const footer = '教师预览后可手动复制或下载；本页不发送消息，不触发 AI，也不改变原始记录。';
  const text = [`${name} · 班级学习概览`, mode, range, '', ...sections.flatMap(section => [section.title, ...section.lines, '']), footer].join('\n');
  const nodes: string[] = [];
  const textNode = (x: number, y: number, value: string, size = 22, fill = '#243c59', weight = 400) =>
    `<text x="${x}" y="${y}" font-size="${size}" fill="${fill}" font-weight="${weight}">${escapeXml(value)}</text>`;
  let y = 64;
  nodes.push(textNode(48, y, '班级学习概览', 36, '#092b6d', 700)); y += 40;
  for (const line of wrapCardText(`${name} · ${mode}`, 980, 20)) { nodes.push(textNode(48, y, line, 20, '#1451b4')); y += 28; }
  for (const line of wrapCardText(range, 980, 19)) { nodes.push(textNode(48, y, line, 19, '#607592')); y += 27; }
  y += 20;
  for (const section of sections) {
    const lines = section.lines.flatMap(line => wrapCardText(line, 932, 22));
    const height = 72 + lines.length * 32;
    nodes.push(`<rect x="40" y="${y}" width="1000" height="${height}" rx="18" fill="white" stroke="#c7daf6"/>`,
      textNode(64, y + 39, section.title, 25, '#1451b4', 700));
    lines.forEach((line, index) => nodes.push(textNode(64, y + 78 + index * 32, line)));
    y += height + 16;
  }
  for (const line of wrapCardText(footer, 970, 17)) { nodes.push(textNode(48, y + 21, line, 17, '#607592')); y += 26; }
  const height = y + 32;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1080" height="${height}" viewBox="0 0 1080 ${height}" role="img" aria-label="班级学习概览"><rect width="1080" height="${height}" fill="#f5f9ff"/><g font-family="'Microsoft YaHei','PingFang SC','Noto Sans CJK SC',sans-serif">${nodes.join('')}</g></svg>`;
  return { text, svg };
}
