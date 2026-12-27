import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { classroomShare } from '../src/statistics-share';

const input = { name: '周六班', rangeLabel: '2026-10-01 ～ 2026-10-16', studentCount: 3,
  activeStudents: 2, submissions: 12, attemptedPairs: 5, solvedPairs: 3 };

describe('anonymous classroom sharing', () => {
  it('exports factual class totals while ignoring additional private student fields', () => {
    const result = classroomShare({ ...input, students: [{ uid: 987654, name: '秘密学员', note: '私密评语', rank: 1 }],
      teacherNote: '私密备注', url: '/user/987654' } as any);
    expect(result.text).toContain('周六班');
    expect(result.text).toContain('全班 3 人');
    expect(result.text).toContain('有提交记录 2 人');
    expect(result.text).toContain('提交 12 次');
    expect(result.text).toContain('已通过 3 人题次');
    expect(result.text + result.svg).not.toMatch(/987654|秘密学员|私密评语|私密备注|\/user\/|名次|排名/);
    expect(result.svg).toContain('<svg');
  });
  it('separates task completion from submission success and derives its denominator from facts', () => {
    const result = classroomShare({ ...input, task: { expectedPairs: 12, solvedPairs: 3, completionRate: 99 },
      topics: [{ name: '循环', expectedPairs: 6, solvedPairs: 2 }], review: ['复习循环边界，并用一个小例子检查结果。'] });
    expect(result.text).toContain('任务完成：3 / 12 人题次（25%）');
    expect(result.text).toContain('循环：2 / 6 人题次（33.3%）');
    expect(result.text).toContain('复习循环边界');
    expect(result.text).not.toMatch(/99%|通过率|掌握率/);
  });
  it('allows named facts only with an explicit opt-in, never private fields or identifiers', () => {
    const student = { name: '小明', attempted: 4, solved: 2, taskCompletionRate: 50,
      uid: 987654, url: '/user/987654', note: '私密评语', rank: 3 };
    const anonymous = classroomShare({ ...input, students: [student] });
    expect(anonymous.text).toContain('匿名班级报告');
    expect(anonymous.text + anonymous.svg).not.toContain('小明');
    const named = classroomShare({ ...input, identified: true, students: [student] });
    expect(named.text).toContain('具名班级报告');
    expect(named.text).toContain('小明：尝试 4 题，已通过 2 题；任务完成 50%');
    expect(named.text + named.svg).not.toMatch(/987654|私密评语|\/user\//);
  });
  it('bounds named rows and preserves a transparent omitted-count notice', () => {
    const result = classroomShare({ ...input, identified: true, students: Array.from({ length: 120 }, (_, i) =>
      ({ name: `同学${i}` + '长'.repeat(100), attempted: i, solved: i, taskCompletionRate: 50 })) });
    expect(result.text).toContain('另 70 人');
    expect(result.text).not.toContain('同学50');
    expect(result.text.length).toBeLessThan(12000);
    expect(Number(result.svg.match(/<svg[^>]+height="(\d+)"/)?.[1])).toBeLessThan(12000);
  });
  it('renders no-record and missing-denominator states without invented conclusions', () => {
    const result = classroomShare({ ...input, studentCount: 0, activeStudents: 0, submissions: 0, attemptedPairs: 0, solvedPairs: 0,
      task: { expectedPairs: 0, solvedPairs: 0, completionRate: 0 } });
    expect(result.text).toContain('暂无提交记录');
    expect(result.text).toContain('尚无可计算的任务题目集');
    expect(result.text).not.toMatch(/NaN|Infinity|100%|落后|能力|掌握/);
    expect(result.svg).not.toMatch(/NaN|Infinity/);
  });
  it('escapes XML and keeps a long anonymous report within one bounded export canvas', () => {
    const result = classroomShare({ ...input, name: '<script>alert("x")</script> & A', rangeLabel: '<range>',
      topics: Array.from({ length: 100 }, (_, i) => ({ name: `<topic${i}>` + '长'.repeat(4000), expectedPairs: 3, solvedPairs: 1 })),
      review: Array.from({ length: 100 }, () => '<img onerror="x">' + '复'.repeat(10000)) });
    expect(result.svg).toContain('&lt;script&gt;');
    expect(result.svg).toContain('&amp;');
    expect(result.svg).not.toMatch(/<script|<img|<topic|onload=|href=/);
    expect(result.text.length).toBeLessThan(5000);
    expect(result.svg.length).toBeLessThan(30000);
    const height = Number(result.svg.match(/<svg[^>]+height="(\d+)"/)?.[1]);
    expect(height).toBeGreaterThan(200);
    expect(height).toBeLessThan(5000);
  });
  it('reuses the same local exporter without changing the existing feedback script', () => {
    const shared = readFileSync(new URL('../templates/class_summary_card_export.html', import.meta.url), 'utf8');
    const feedback = readFileSync(new URL('../templates/class_summary_feedback.html', import.meta.url), 'utf8');
    const share = readFileSync(new URL('../templates/class_summary_statistics_share.html', import.meta.url), 'utf8');
    expect(feedback).toContain('{% include "class_summary_card_export.html" %}');
    expect(share).toContain('{% include "class_summary_card_export.html" %}');
    expect(shared).toContain('async function buildPdf(');
    expect(shared).toContain('height > 15000');
    expect(shared).not.toMatch(/fetch\(|XMLHttpRequest|navigator\.sendBeacon/);
    expect(share).toContain('手动');
  });
  it('renders permission-dependent identity controls and safely preserves the current analysis filters', () => {
    const nunjucks = createRequire(import.meta.url)('nunjucks');
    const env = new nunjucks.Environment(new nunjucks.FileSystemLoader(path.resolve('templates')), { autoescape: true });
    const view = { share: { ...classroomShare(input), identified: false, canIdentify: false },
      query: { scope: 'class', classId: 'summary:<demo>', taskPids: '1,2', shareIdentified: '0' } };
    const anonymous = env.render('class_summary_statistics_share.html', { view });
    expect(anonymous).not.toContain('name="shareIdentified"');
    const allowed = env.render('class_summary_statistics_share.html', { view: { ...view, share: { ...view.share, canIdentify: true } } });
    expect(allowed).toContain('name="classId" value="summary:&lt;demo&gt;"');
    expect(allowed).toContain('name="taskPids" value="1,2"');
    expect(allowed.match(/name="shareIdentified"/g)).toHaveLength(1);
    expect(allowed.match(/id="cs-export-png"/g)).toHaveLength(1);
    expect(allowed.match(/async function buildPdf\(/g)).toHaveLength(1);
    expect(allowed).not.toContain('<demo>');
  });
});
