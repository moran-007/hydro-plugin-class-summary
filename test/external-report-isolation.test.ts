import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  model: {
    getSession: vi.fn(), getSnapshot: vi.fn(), getProfile: vi.fn(), getObservation: vi.fn(), getAiSettings: vi.fn(), getReport: vi.fn(),
    newId: vi.fn(() => 'report-test'), saveReport: vi.fn(async (report) => report),
  }, codes: vi.fn(), complete: vi.fn(),
}));
vi.mock('../src/model', () => ({ ClassSummaryModel: mocks.model }));
vi.mock('../src/external-service', async () => ({
  ExternalModel: { codes: mocks.codes },
  externalSessionUsers: (await import('../src/external-source')).externalSessionUsers,
}));
vi.mock('../src/managed-ai', () => ({ managedComplete: mocks.complete }));
vi.mock('../src/ai-governance', () => ({ AiGovernance: { effective: async () => ({ settings: await mocks.model.getAiSettings() }) } }));
vi.mock('../src/teaching-model', () => ({ TeachingModel: { get: vi.fn() } }));

import { ReportGenerationService } from '../src/report-service';
import { DEFAULT_PLUGIN_CONFIG } from '../src/config';
import { buildStudentAnalyses } from '../src/analysis';
import { encryptApiKey } from '../src/credentials';

const startAt = new Date('2026-08-30T07:16:00Z'); const endAt = new Date('2026-08-30T09:16:00Z');
const sourceCode = { rid: '6a93f4c8101373b34d286910', pid: 323, lang: 'cc.cc14o2', status: 1, code: 'int external_evidence = 42;', sourceUrl: 'https://example.com/d/yufa/record/6a93f4c8101373b34d286910' };
const sampleSettings = { minCodeSamples: 3, maxCodeSamples: 8, codeSampleSelection: 'balanced' };
const session = { _id: 'external_session_test', domainId: 'local-domain', title: '外部匿名测试', startAt, endAt,
  externalSource: { baseUrl: 'https://example.com/d/yufa/', domainId: 'yufa', importId: 'import-1', importedAt: new Date(),
    students: [{ uid: 2, originalUid: 1493, name: '外部学员 01' }], warnings: [], codeSampleSettings: sampleSettings,
    problems: [{ pid: 323, title: '外部数学题', tags: ['循环'], statementExcerpt: 'external problem content' },
      { pid: 999, title: 'other student problem', tags: [], statementExcerpt: 'do not include' }],
  },
};
const job = { _id: 'job-1', domainId: 'local-domain', sessionId: session._id, uid: 2, profileId: 'profile', profileVersion: 1 };

beforeEach(() => {
  vi.clearAllMocks();
  mocks.model.getSession.mockResolvedValue(session);
  mocks.model.getSnapshot.mockResolvedValue(buildStudentAnalyses([{ _id: sourceCode.rid, uid: 2, pid: 323, score: 100, status: 1, submittedAt: endAt }], {
    startAt, endAt, acceptedStatus: 1, activeGapMinutes: 15, contests: {}, trainingProblemIds: new Set(), statusKinds: { wa: [2], ce: [7], tle: [3] },
  })[0]);
  mocks.model.getProfile.mockResolvedValue({ name: '测试模板', sections: ['knowledge'], tone: [], minLength: 150, maxLength: 300, audience: 'parent', version: 1, avoidTerms: [], instructions: '' });
  mocks.model.getObservation.mockResolvedValue(null);
  mocks.model.getAiSettings.mockResolvedValue({ enabled: false, provider: 'disabled' });
  mocks.model.getReport.mockResolvedValue(null);
  mocks.codes.mockResolvedValue([sourceCode]);
});

describe('external report isolation', () => {
  it('uses only imported source and problem snapshots even for local reports', async () => {
    const users = vi.fn(); const codes = vi.fn(); const problems = vi.fn();
    const service = new ReportGenerationService(DEFAULT_PLUGIN_CONFIG, users, codes, problems);
    const result = await service.generate(job as any);
    expect(users).not.toHaveBeenCalled(); expect(codes).not.toHaveBeenCalled(); expect(problems).not.toHaveBeenCalled();
    expect(mocks.codes).toHaveBeenCalledWith('local-domain', session._id, 2);
    expect(result.mode).toBe('local'); expect(mocks.complete).not.toHaveBeenCalled();
    expect(result.codeEvidence[0].sourceUrl).toBe(sourceCode.sourceUrl);
    expect(result.knowledgeEvidence.map((problem: any) => problem.pid)).toEqual([323]);
  });
  it('does not fall back to same-number local records if imported code is unavailable', async () => {
    mocks.codes.mockRejectedValue(new Error('外部代码快照不存在'));
    const codes = vi.fn();
    const service = new ReportGenerationService(DEFAULT_PLUGIN_CONFIG, vi.fn(), codes, vi.fn());
    const result = await service.generate(job as any);
    expect(codes).not.toHaveBeenCalled(); expect(result.codeEvidence).toEqual([]);
    expect(result.evidenceWarning).toContain('外部代码快照不存在');
  });
  it('sends anonymous evidence to AI without external login information or other student problems', async () => {
    const secret = 'local-unit-test-encryption-secret';
    mocks.model.getAiSettings.mockResolvedValue({ enabled: true, provider: 'custom', encryptedApiKey: encryptApiKey('unit-key', secret), model: 'unit-model' });
    mocks.complete.mockResolvedValue({ content: JSON.stringify({ codeHabit: '使用描述性变量名', knowledgeAssessment: '循环题目已形成应用证据，仍需后续验证', advice: '建议复盘样例' }), model: 'unit-model' });
    const service = new ReportGenerationService({ ...DEFAULT_PLUGIN_CONFIG, credentialEncryptionSecret: secret }, vi.fn(), vi.fn(), vi.fn());
    const result = await service.generate(job as any);
    expect(result.mode).toBe('ai');
    const aiPrompt = mocks.complete.mock.calls[0][0].prompt;
    expect(aiPrompt.system).toMatch(/学员名称.*不可信/);
    const prompt = aiPrompt.user;
    expect(prompt).toContain('外部学员 01'); expect(prompt).toContain('external_evidence');
    expect(prompt).not.toContain('1493'); expect(prompt).not.toContain('other student problem');
    expect(prompt).not.toContain('encryptedPassword');
  });
  it('can send a verified external display name while still excluding original UID and local users', async () => {
    const secret = 'local-unit-test-encryption-secret';
    mocks.model.getSession.mockResolvedValue({ ...session, externalSource: { ...session.externalSource, anonymized: false,
      students: [{ uid: 2, originalUid: 1493, name: '外站可见名称' }] } });
    mocks.model.getAiSettings.mockResolvedValue({ enabled: true, provider: 'custom', encryptedApiKey: encryptApiKey('unit-key', secret), model: 'unit-model' });
    mocks.complete.mockResolvedValue({ content: JSON.stringify({ codeHabit: '使用描述性变量名', knowledgeAssessment: '循环题目已有应用证据', advice: '建议复盘样例' }), model: 'unit-model' });
    const users = vi.fn(); const service = new ReportGenerationService({ ...DEFAULT_PLUGIN_CONFIG, credentialEncryptionSecret: secret }, users, vi.fn(), vi.fn());
    const result = await service.generate(job as any);
    expect(result.mode).toBe('ai'); expect(users).not.toHaveBeenCalled();
    const prompt = mocks.complete.mock.calls[0][0].prompt.user;
    expect(prompt).toContain('外站可见名称'); expect(prompt).toContain('external_evidence');
    expect(prompt).not.toContain('1493'); expect(prompt).not.toContain('other student problem');
  });
});
