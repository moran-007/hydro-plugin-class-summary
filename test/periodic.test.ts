import { describe, expect, it } from 'vitest';
import { buildPeriodicSummaryContent, resolvePeriodRange } from '../src/periodic';

function snapshot(sessionId: string, attempted: number, solved: number, submissions: number, pid: number, isSolved: boolean) {
  return {
    _id: `snapshot-${sessionId}`, domainId: 'system', sessionId, uid: 3,
    generatedAt: new Date(), generatorVersion: 1,
    facts: {
      attempted, solved, submissions, firstTryAccepted: isSolved ? 1 : 0, wa: submissions - solved, ce: 0, tle: 0,
      acRate: 0, firstTryRate: 0, averageAttempts: 0, submissionSpanMinutes: 0, activeTimeMinutes: 0,
    },
    activities: [{
      key: 'problem', type: 'problem' as const, label: '普通题库', attempted, solved, submissions,
      firstSubmissionAt: new Date(), lastSubmissionAt: new Date(),
    }], timeline: [],
    problemTraces: [{
      key: `problem:${pid}`, type: 'problem' as const, label: '普通题库', pid, attempts: 1,
      solved: isSolved, firstTryAccepted: isSolved, firstSubmissionAt: new Date(), lastSubmissionAt: new Date(),
      submissionSpanMinutes: 0, statusSequence: [], scoreSequence: [], recordIds: [],
    }],
  };
}

describe('periodic summaries', () => {
  it('resolves month, quarter and year boundaries in the configured timezone', () => {
    const month = resolvePeriodRange('month', '2026-07-15', 'Asia/Shanghai');
    expect(month.label).toBe('2026 年 7 月');
    expect(month.startAt.toISOString()).toBe('2026-06-30T16:00:00.000Z');
    const quarter = resolvePeriodRange('quarter', '2026-07-15', 'Asia/Shanghai');
    expect(quarter.label).toBe('2026 年第 3 季度');
    expect(quarter.endAt.toISOString()).toBe('2026-09-30T15:59:59.999Z');
    expect(resolvePeriodRange('year', '2026-07-15', 'Asia/Shanghai').label).toBe('2026 年');
  });

  it('aggregates detailed answer facts first and uses only structured teacher or source-code evidence', () => {
    const result = buildPeriodicSummaryContent('测试学员', { label: '2026 年 7 月' }, [
      snapshot('one', 2, 1, 4, 101, false),
      snapshot('two', 3, 3, 3, 102, true),
    ], [{ sessionId: 'one', note: '课堂中能主动核对样例。' }], [
      { sessionId: 'two', codeHabit: '变量命名清晰，缩进一致', content: '错误的历史正文：完成了 999 道题' },
    ], new Map([[101, '循环求和'], [102, '数组统计']]));
    expect(result.facts).toMatchObject({ sessions: 2, attempted: 5, solved: 4, submissions: 7 });
    expect(result.content).toContain('测试学员在 2026 年 7 月');
    expect(result.content).toContain('累计做了 5 题次，提交了 7 次，完成了 4 题次');
    expect(result.content).toContain('未完成题目 循环求和');
    expect(result.content).toContain('首次提交通过 1 题次');
    expect(result.content).toContain('普通题库 5 题次');
    expect(result.content).toContain('变量命名清晰，缩进一致');
    expect(result.content).toContain('课堂中能主动核对样例');
    expect(result.content).not.toContain('999');
    expect(result.content).not.toContain('掌握了');
    expect(result.content).not.toContain('#101');
  });
});
