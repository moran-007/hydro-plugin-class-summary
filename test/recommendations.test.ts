import { describe, expect, it } from 'vitest';
import { recommendationQueryTags, recommendationTargets, selectRecommendedProblems } from '../src/recommendations';

const context: any = {
  syllabusId: 'current-outline', selectedTopics: ['J1｜基础输入输出'],
  referenceTopics: [{ name: 'J1｜变量与数据类型' }], teacherMarks: [],
  outlineTopics: [
    { name: 'J1｜基础输入输出', keywords: ['输入输出', 'cin'], problemIds: [] },
    { name: 'J1｜变量与数据类型', keywords: ['数据类型', 'double'], problemIds: [] },
    { name: 'J5｜最短路', keywords: ['Dijkstra'], problemIds: [] },
  ],
};
const candidates = [
  { docId: 1, title: '基础读写', tags: ['基础输入输出'], difficulty: 2 },
  { docId: 2, title: '类型选择', tags: ['数据类型'], difficulty: 3 },
  { docId: 3, title: '高阶类型题', tags: ['数据类型'], difficulty: 7 },
  { docId: 4, title: '旧课堂题', tags: ['输入输出'], difficulty: 2 },
  { docId: 5, title: '已通过题', tags: ['输入输出'], difficulty: 2 },
  { docId: 6, title: '隐藏题', tags: ['输入输出'], difficulty: 2, hidden: true },
  { docId: 7, title: '难度未设置', tags: ['输入输出'], difficulty: 0 },
  { docId: 8, title: '标签不符', tags: ['最短路'], difficulty: 2 },
];
const currentProblemEvidence = [{ pid: 99, tags: ['数据类型'] }];

describe('tag-based classroom reinforcement', () => {
  it('matches only studied topics, not the entire syllabus', () => {
    const tags = recommendationQueryTags({ knowledgeContext: context, currentProblemEvidence });
    expect(tags).toContain('基础输入输出');
    expect(tags).toContain('数据类型');
    expect(tags).not.toContain('Dijkstra');
    expect(recommendationQueryTags({ knowledgeContext: context })).not.toContain('数据类型');
  });
  it('uses teacher mastery first and valid saved report ratings second', () => {
    const targets = recommendationTargets({ knowledgeContext: context,
      teacherMarks: [{ topic: 'J1｜基础输入输出', score: 2, level: 'needs_practice' }],
      reportRatings: [{ topic: 'J1｜基础输入输出', score: 5, reason: '代码依据', rids: ['r1'] },
        { topic: 'J1｜变量与数据类型', score: 4, reason: '代码依据', rids: ['r2'] }],
      reportSyllabusId: 'current-outline' });
    expect(targets.find(row => row.topic.includes('基础输入输出'))).toMatchObject({ score: 2, scoreSource: 'teacher', minDifficulty: 1, maxDifficulty: 3 });
    expect(targets.find(row => row.topic.includes('变量与数据类型'))).toMatchObject({ score: 4, scoreSource: 'report', minDifficulty: 5, maxDifficulty: 7 });
    expect(recommendationTargets({ knowledgeContext: context,
      reportRatings: [{ topic: 'J1｜基础输入输出', score: 5, reason: '', rids: ['r1'] }],
      reportSyllabusId: 'old-outline' }).find(row => row.topic.includes('基础输入输出'))?.score).toBeUndefined();
    expect(recommendationQueryTags({ knowledgeContext: context,
      reportRatings: [{ topic: 'J9｜已删除章节', score: 5, reason: '旧代码依据', rids: ['r1'] }],
      reportSyllabusId: 'current-outline' })).not.toContain('已删除章节');
  });
  it('excludes hidden, attempted, already solved, untagged and ungraded problems', () => {
    const selected = selectRecommendedProblems({ knowledgeContext: context, currentProblemEvidence, attemptedPids: [4], solvedPids: [5] }, candidates);
    expect(selected.map(row => row.pid).sort((a, b) => a - b)).toEqual([1, 2]);
    expect(selected.every(row => row.level === '基础巩固')).toBe(true);
  });
  it('chooses higher-difficulty problems only when mastery evidence supports them', () => {
    const selected = selectRecommendedProblems({ knowledgeContext: context, currentProblemEvidence,
      teacherMarks: [{ topic: 'J1｜变量与数据类型', score: 4, level: 'applied' }] }, candidates);
    expect(selected.some(row => row.pid === 3 && row.level === '拓展练习')).toBe(true);
    expect(selected.some(row => row.pid === 2)).toBe(false);
  });
});
