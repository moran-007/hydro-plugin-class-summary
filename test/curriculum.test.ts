import { describe, it, expect, vi } from 'vitest';
vi.mock('hydrooj', () => ({ db: { collection: () => ({}) } }));
import { buildCurriculum, courseEvidence, courseTopicNames, publishedCurriculum } from '../src/curriculum';
const course = (patch = {}) => ({ revision: 'v1', syllabusIds: ['s1'], manualTopics: ['输入输出', '循环'], hiddenTopics: [], autoIncludePublished: true, ...patch });
const snapshot = (patch: any = {}): any => ({ sourceJobId: 'job1', publishedAt: new Date('2026-10-25'), title: '第一课', startAt: new Date('2026-10-20'), endAt: new Date('2026-10-20T01:00Z'),
  syllabusIds: ['s1'], selectedTopics: ['循环'], teacherMarks: [], report: { ratingSyllabusId: 's1', knowledgeRatings: [], codeEvidence: [{ rid: 'r1', evidenceScope: 'session' }] }, ...patch });
const publication = (patch = {}, uid = 10) => ({ uid, sessionId: 'lesson1', snapshot: snapshot(patch) });

describe('classroom curriculum evidence', () => {
  it('archives the generated report reference and marks even after lesson settings change', () => {
    const report:any={sourceJobId:'generated-a',generationReference:{syllabusIds:['a'],knowledgeTopics:['循环']},teacherKnowledge:[],
      ratingSyllabusId:'a',knowledgeRatings:[{topic:'循环',score:4,rids:['r1'],reason:'正确终止循环'}],codeEvidence:[{rid:'r1'}]};
    const result=publishedCurriculum(report,{syllabusIds:['b'],knowledgeTopics:['数组']} as any,
      [{topic:'数组',level:'applied',score:5}],new Date());
    expect(result.syllabusIds).toEqual(['a']);expect(result.selectedTopics).toEqual(['循环']);expect(result.teacherMarks).toEqual([]);
    expect(courseEvidence(result)).toContainEqual(expect.objectContaining({topic:'循环',score:4,source:'report'}));
    expect(courseEvidence(result).some(row=>row.topic==='数组')).toBe(false);
  });
  it('a planned syllabus and class membership alone never imply study or mastery', () => {
    const view = buildCurriculum(course(), [], [], [], [10, 11]);
    expect(view.topics.map(row => row.name)).toEqual(['输入输出', '循环']);
    expect(view.students.every(row => row.unknown === 2 && row.applied === 0 && row.practicing === 0)).toBe(true);
  });
  it('published structured practice adds topics but does not infer a score', () => {
    const view = buildCurriculum(course({ manualTopics: [] }), [], [publication({ selectedTopics: ['循环', '条件判断'] })], [], [10, 11]);
    expect(view.topics).toHaveLength(2); expect(view.students[0].practicing).toBe(2); expect(view.students[0].applied).toBe(0);
    expect(view.students[1].unknown).toBe(2);
  });
  it('topic and lesson counts deduplicate multiple student summaries of the same classroom lesson', () => {
    const view = buildCurriculum(course({ manualTopics: ['循环'] }), [], [publication(), publication({}, 11)], [], [10, 11]);
    expect(view.topics[0].lessonCount).toBe(1); expect(view.topics[0].origins).toEqual(['管理员大纲', '已发布总结']);
  });
  it('only verified same-syllabus session evidence provides automatic scores, teacher marks take precedence', () => {
    const report = { ratingSyllabusId: 's1', codeEvidence: [{ rid: 'r1', evidenceScope: 'session' }, { rid: 'history', evidenceScope: 'recent-history' }], knowledgeRatings: [
      { topic: '循环', score: 4, rids: ['r1'], reason: '代码中可见边界处理' }, { topic: '无依据', score: 5, rids: ['missing'] },
      { topic: '历史代码', score: 5, rids: ['history'] }, { topic: '非法分数', score: 7, rids: ['r1'] }] };
    expect(courseEvidence(snapshot({ report }))).toEqual([expect.objectContaining({ topic: '循环', score: 4, source: 'report', level: 'applied' })]);
    expect(courseEvidence(snapshot({ report: { ...report, ratingSyllabusId: 'wrong' } }))).toEqual([expect.objectContaining({ source: 'practice' })]);
    expect(courseEvidence(snapshot({ report, teacherMarks: [{ topic: '循环', level: 'needs_practice', score: 2 }] }))[0]).toMatchObject({ source: 'teacher', score: 2, level: 'needs_practice' });
  });
  it('uses lesson time rather than publication time, and ungraded practice cannot erase an assessment', () => {
    const rated = publication({ teacherMarks: [{ topic: '循环', level: 'applied', score: 4 }] });
    const oldPublishedLate = publication({ endAt: new Date('2026-10-19'), publishedAt: new Date('2026-10-26'), teacherMarks: [{ topic: '循环', level: 'needs_practice', score: 1 }] });
    const recentPractice = publication({ endAt: new Date('2026-10-24') });
    const view = buildCurriculum(course(), [], [rated, oldPublishedLate, recentPractice], [], [10]);
    expect(view.students[0].states.find(row => row.name === '循环')).toMatchObject({ source: 'teacher', score: 4, level: 'applied' });
  });
  it('manual assessment affects only its own student and topic and can explicitly mark not observed', () => {
    const view = buildCurriculum(course(), [], [publication()], [{ uid: 10, topic: '循环', level: 'applied', score: 5, revision: 'grade', updatedAt: new Date('2026-10-25') }], [10, 11]);
    expect(view.students[0].applied).toBe(1); expect(view.students[1].applied).toBe(0);
    expect(view.students[0].states.find(row => row.name === '输入输出')?.level).toBe('not_observed');
  });
  it('disabling automatic outline additions and hiding a topic leave original evidence intact', () => {
    const published = [publication({ selectedTopics: ['循环', '额外内容'] })], before = structuredClone(published);
    expect(buildCurriculum(course({ autoIncludePublished: false }), [], published, [], [10]).topics.map(row => row.name)).toEqual(['输入输出', '循环']);
    const hidden = buildCurriculum(course({ hiddenTopics: ['循环'] }), [], published, [], [10]);
    expect(hidden.topics.map(row => row.name)).toEqual(['输入输出', '额外内容']);
    expect(published).toEqual(before);
  });
  it('normalizes duplicate manual topic names and validates size without silently truncating the outline', () => {
    expect(courseTopicNames(' 循环\n循环\n输入   输出\n')).toEqual(['循环', '输入 输出']);
    expect(() => courseTopicNames(Array(101).fill('循环'))).toThrow(); expect(() => courseTopicNames('字'.repeat(61))).toThrow();
  });
  it('published snapshots freeze the lesson reference and teacher marks rather than copying a whole unassessed outline', () => {
    const result = publishedCurriculum({ sourceJobId: 'j1' } as any, { title: '课时', startAt: new Date(1), endAt: new Date(2), syllabusIds: ['s1'], knowledgeTopics: ['循环'] } as any,
      [{ topic: '循环', level: 'not_observed', score: 5 }], new Date(3));
    expect(result.selectedTopics).toEqual(['循环']); expect(result.teacherMarks[0].score).toBeUndefined(); expect(result.syllabusIds).toEqual(['s1']);
  });
});
