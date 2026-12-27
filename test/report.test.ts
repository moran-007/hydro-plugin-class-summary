import { describe, expect, it } from 'vitest';
import {
  buildDeterministicReport,
  buildGroundedReportFacts,
  buildReportPrompt,
  buildReportUpsertUpdate,
  composeReportProfile,
  normalizeAiAdvice,
  normalizeAiCodeHabit,
  normalizeAiKnowledgeAssessment,
  parseAiReportSupplement,
} from '../src/report';

const input = {
  session: {
    title: '9 月 2 日 C++ 提高班',
    startAt: new Date('2026-09-02T14:00:00+08:00'),
    endAt: new Date('2026-09-02T16:00:00+08:00'),
  },
  student: { uid: 7, name: '小明' },
  analysis: {
    facts: {
      attempted: 3,
      solved: 2,
      submissions: 6,
      firstTryAccepted: 1,
      wa: 2,
      ce: 1,
      tle: 0,
      acRate: 66.7,
      firstTryRate: 33.3,
      averageAttempts: 2,
      submissionSpanMinutes: 72,
      activeTimeMinutes: 41,
      firstSubmissionAt: new Date('2026-09-02T14:06:00+08:00'),
      lastSubmissionAt: new Date('2026-09-02T15:18:00+08:00'),
    },
    activities: [
      { type: 'problem', label: '普通题库', attempted: 1, solved: 1, submissions: 2 },
      { type: 'homework', label: '循环综合练习', attempted: 2, solved: 1, submissions: 4 },
    ],
    problemTraces: [],
    timeline: [],
  },
  observation: {
    focus: 'normal',
    independence: 'some_hints',
    debugging: 'independent',
    participation: 'active',
    note: '数组边界问题能够自己检查出来。',
    weakness: '循环边界检查仍不稳定。',
    codeHabit: '变量命名清晰，提交前会自行编译。',
  },
  profile: {
    name: '家长课后总结',
    audience: 'parent',
    sections: ['overall', 'completion', 'observation', 'advice'],
    tone: ['natural', 'encouraging'],
    minLength: 100,
    maxLength: 250,
    avoidTerms: ['AI分析认为'],
    instructions: '不要使用列表。',
    version: 2,
  },
  temporaryInstructions: '突出独立调试。',
};

describe('report rendering', () => {
  it('provides a useful local report without an AI key and hides judge jargon from parents', () => {
    const report = buildDeterministicReport(input);
    expect(report).toContain('完成了 2 道');
    expect(report).toContain('本次做了 3 道题，提交了 6 次');
    expect(report).toContain('孩子的薄弱点：循环边界检查仍不稳定');
    expect(report).toContain('代码习惯：变量命名清晰，提交前会自行编译');
    expect(report).toContain('数组边界问题能够自己检查出来');
    expect(report).not.toMatch(/\bAC\b|\bWA\b|AI分析认为/);
  });

  it('keeps facts separate from writing instructions in the AI prompt package', () => {
    const prompt = buildReportPrompt({
      ...input,
      codeSamples: [{ rid: 'record-1', pid: 448, lang: 'cc', code: 'int main(){ int result = 0; return result; }' }],
      problemEvidence: [{ pid: 448, title: '循环练习', tags: ['循环'], statementExcerpt: '使用循环处理输入序列。' }],
    });
    expect(prompt.system).toContain('不得计算、复述、改写或补充任何事实');
    expect(prompt.system).toContain('系统安全规则优先');
    expect(prompt.system).toContain('严格 JSON');
    expect(prompt.user).toContain('"attempted": 3');
    expect(prompt.user).toContain('int main()');
    expect(prompt.user).toContain('循环练习');
    expect(prompt.user).toContain('模板版本：2');
    expect(prompt.user).toContain('突出独立调试');
    expect(prompt.user).toContain('程序锁定事实');
  });

  it('sends only outline topics matched by the current problem, source code, or teacher marks', () => {
    const prompt = buildReportPrompt({
      ...input,
      observation: { ...input.observation, knowledge: [{ topic: '格式化输出', level: 'practicing' }] },
      codeSamples: [{ rid: 'record-1', pid: 6, lang: 'cc', code: 'double c; cout << fixed << setprecision(2) << c;' }],
      problemEvidence: [{ pid: 6, title: '温度表达转化', tags: ['浮点数'], statementExcerpt: '按公式转换并保留两位小数。' }],
      knowledgeContext: {
        syllabusId: 'outline-1', syllabusIds: ['outline-1'], selectedTopics: [], teacherMarks: [], referenceTopics: [],
        outlineTopics: [
          { name: '浮点精度', detail: '选择 double 并处理精度', keywords: ['浮点数', 'double'], problemIds: [] },
          { name: '格式化输出', detail: '使用 fixed 与 setprecision', keywords: ['setprecision'], problemIds: [] },
          { name: '深度优先搜索', detail: '递归搜索与回溯', keywords: ['DFS', '回溯'], problemIds: [] },
        ],
      },
    });
    expect(prompt.user).toContain('浮点精度');
    expect(prompt.user).toContain('格式化输出');
    expect(prompt.user).not.toContain('深度优先搜索');
    expect(prompt.user).not.toContain('递归搜索与回溯');
  });

  it('does not guess code habits when neither source code nor a teacher observation is available', () => {
    const withoutObservation = { ...input, observation: undefined };
    const facts = buildGroundedReportFacts(withoutObservation);
    expect(facts.codeHabit).toContain('暂无足够证据判断');
    expect(facts.weakness).not.toContain('2 次答案错误');
    expect(facts.weakness).toContain('尚未形成可核验的具体薄弱点');
  });

  it('only accepts AI text as advice and rejects attempts to rewrite facts', () => {
    expect(normalizeAiAdvice('后续需要：优先复盘未完成题目，并在下次课堂继续观察。')).toBe('优先复盘未完成题目，并在下次课堂继续观察');
    expect(normalizeAiAdvice('本次完成了 3 道题，掌握得很好。')).toBe('');
    expect(buildDeterministicReport(input, '后续需要：先复盘错题，再进行同类练习。')).toContain('后续需要：先复盘错题，再进行同类练习。');
  });

  it('accepts AI code-habit analysis only when real source code was supplied', () => {
    expect(parseAiReportSupplement('```json\n{"knowledgeAssessment":"循环结构能够用于完成题目，边界处理仍需巩固","codeHabit":"变量命名清楚，缩进一致","advice":"提交前先完成编译检查"}\n```'))
      .toEqual({ knowledgeAssessment: '循环结构能够用于完成题目，边界处理仍需巩固', codeHabit: '变量命名清楚，缩进一致', advice: '提交前先完成编译检查' });
    expect(normalizeAiCodeHabit('代码习惯：变量命名清楚，缩进一致。', true)).toBe('变量命名清楚，缩进一致');
    expect(normalizeAiCodeHabit('变量命名清楚，缩进一致。', false)).toBe('');
    expect(buildDeterministicReport({
      ...input,
      observation: undefined,
      codeSamples: [{ rid: 'record-1', pid: 448, lang: 'cc', status: 1, code: 'int main(){}' }],
    }, '', '变量命名清楚，缩进一致'))
      .toContain('代码习惯：变量命名清楚，缩进一致');
  });

  it('adds a grounded in-class knowledge assessment only when problem, source or teacher evidence exists', () => {
    expect(normalizeAiKnowledgeAssessment('当堂知识点：循环结构能够用于完成题目，边界处理仍需巩固。', true))
      .toBe('循环结构能够用于完成题目，边界处理仍需巩固');
    expect(normalizeAiKnowledgeAssessment('已经完全掌握所有知识点。', false)).toBe('');
    expect(normalizeAiKnowledgeAssessment('3 道题全部通过，完成率 100%。', true)).toBe('');
    const report = buildDeterministicReport({
      ...input,
      observation: { ...input.observation, note: '循环边界仍需提醒。' },
      codeSamples: [{ rid: 'record-1', pid: 448, lang: 'cc', status: 1, code: 'for(int i=0;i<n;i++){}' }],
      problemEvidence: [{ pid: 448, title: '循环练习', tags: ['循环'], statementExcerpt: '使用循环处理序列。' }],
    }, '', '缩进一致', '循环结构能够用于完成题目，边界处理仍需巩固');
    expect(report).toContain('当堂知识点：循环结构能够用于完成题目，边界处理仍需巩固');
  });

  it('locks and composes institution rules below teacher-specific rules', () => {
    const base = {
      profileId: 'base', domainId: 'system', name: '机构模板', scope: 'institution' as const,
      audience: 'parent' as const, sections: ['overall' as const], tone: ['professional'],
      minLength: 100, maxLength: 300, avoidTerms: ['夸张'], instructions: '不做夸张表述。',
      version: 3, createdAt: new Date(), createdBy: 2,
    };
    const teacher = {
      ...base, profileId: 'teacher', name: '教师模板', scope: 'teacher' as const, ownerUid: 7,
      tone: ['natural'], avoidTerms: ['术语'], instructions: '最后给出建议。', version: 2,
    };
    const composed = composeReportProfile(base, teacher);
    expect(composed.tone).toEqual(['professional', 'natural']);
    expect(composed.avoidTerms).toEqual(['夸张', '术语']);
    expect(composed.instructions).toContain('机构模板要求：不做夸张表述。');
    expect(composed.instructions).toContain('教师模板要求：最后给出建议。');
  });

  it('never updates MongoDB _id in both $set and $setOnInsert when saving a report', () => {
    const createdAt = new Date('2026-09-02T14:00:00+08:00');
    const update = buildReportUpsertUpdate({
      _id: 'report_1',
      domainId: 'system',
      sessionId: 'session_1',
      uid: 3,
      profileId: 'profile_1',
      profileVersion: 1,
      content: '测试总结',
      mode: 'local',
      model: '',
      usage: {},
      createdAt,
      updatedAt: createdAt,
    });
    expect(update.$set).not.toHaveProperty('_id');
    expect(update.$set).not.toHaveProperty('createdAt');
    expect(update.$setOnInsert).toEqual({ _id: 'report_1', createdAt });
  });
});
