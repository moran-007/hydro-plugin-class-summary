import { describe, expect, it } from 'vitest';
import {
  buildStudentAnalyses,
  sanitizeSelectedUids,
  selectCandidateUids,
} from '../src/analysis';

const at = (time: string) => new Date(`2026-09-02T${time}:00+08:00`);

const records = [
  { _id: 'r1', uid: 7, pid: 1001, status: 2, score: 0, submittedAt: at('14:05') },
  { _id: 'r2', uid: 7, pid: 1001, status: 1, score: 100, submittedAt: at('14:09') },
  { _id: 'r3', uid: 7, pid: 1020, contest: 'homework-23', status: 1, score: 100, submittedAt: at('14:26') },
  { _id: 'r4', uid: 7, pid: 2001, contest: 'exam-8', status: 3, score: 0, submittedAt: at('14:51') },
  { _id: 'r5', uid: 7, pid: 2001, contest: 'exam-8', status: 1, score: 100, submittedAt: at('15:24') },
  { _id: 'r6', uid: 8, pid: 3001, status: 4, score: 0, submittedAt: at('15:00') },
  { _id: 'system', uid: 1, pid: 1, status: 1, score: 100, submittedAt: at('15:10') },
];

const options = {
  startAt: at('14:00'),
  endAt: at('16:00'),
  acceptedStatus: 1,
  statusKinds: { wa: [2], ce: [4], tle: [5] },
  activeGapMinutes: 20,
  contests: {
    'homework-23': { id: 'homework-23', title: '循环综合练习', rule: 'homework', pids: [1020] },
    'exam-8': { id: 'exam-8', title: 'CSP-J 模拟考试 08', rule: 'oi', pids: [2001] },
  },
  trainingProblemIds: new Set([3001]),
};

describe('candidate selection', () => {
  it('only exposes real students who submitted in the selected interval', () => {
    const candidates = selectCandidateUids(records);
    expect(candidates).toEqual([7, 8]);
    expect(sanitizeSelectedUids(['8', '7', '8', '999', 'oops'], candidates)).toEqual([8, 7]);
    expect(sanitizeSelectedUids([], candidates)).toEqual([]);
  });
});

describe('student fact aggregation', () => {
  it('rounds active duration only after summing gaps so it cannot exceed the observed span', () => {
    const rows = [0, 31000, 62000, 93000].map((offset, index) => ({
      _id: `r${index}`, uid: 7, pid: 1, status: 1, score: 100, submittedAt: new Date(at('14:00').getTime() + offset),
    }));
    const [student] = buildStudentAnalyses(rows, options);
    expect(student.facts.activeTimeMinutes).toBe(2);
    expect(student.facts.activeTimeMinutes).toBeLessThanOrEqual(student.facts.submissionSpanMinutes);
  });

  it('computes facts locally and separates question bank, homework, exam and training', () => {
    const [student] = buildStudentAnalyses(records.filter((item) => item.uid === 7), options);

    expect(student.uid).toBe(7);
    expect(student.facts).toMatchObject({
      attempted: 3,
      solved: 3,
      submissions: 5,
      firstTryAccepted: 1,
      wa: 1,
      ce: 0,
      tle: 0,
      submissionSpanMinutes: 79,
      activeTimeMinutes: 21,
    });
    expect(student.activities.map((item) => [item.type, item.attempted, item.solved])).toEqual([
      ['problem', 1, 1],
      ['homework', 1, 1],
      ['exam', 1, 1],
    ]);
    expect(student.problemTraces[0]).toMatchObject({ pid: 1001, attempts: 2, solved: true, firstTryAccepted: false });
    expect(student.timeline[0].at).toEqual(at('14:05'));
    expect(student.timeline.at(-1)?.at).toEqual(at('15:24'));
  });

  it('classifies configured training problem ids for ordinary records', () => {
    const [student] = buildStudentAnalyses(records.filter((item) => item.uid === 8), options);
    expect(student.activities[0]).toMatchObject({ type: 'training', attempted: 1, solved: 0 });
    expect(student.facts.ce).toBe(1);
  });
});
