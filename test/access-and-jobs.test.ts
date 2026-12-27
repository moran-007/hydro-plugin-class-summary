import { describe, expect, it } from 'vitest';
import { canAccessTeacherResource } from '../src/access';
import { reportJobId, reportWasProducedByJob } from '../src/job-id';
import { resolveProfileScope } from '../src/profile-rules';
import { generationCooldownCutoff, normalizeGenerationCooldownMinutes } from '../src/rate-limit';
import { settledSessionStatus } from '../src/job-state';
import { trustedDomainId } from '../src/domain';
import { safePublicError } from '../src/errors';

describe('teacher resource access', () => {
  it('allows only the creating teacher or a domain administrator', () => {
    expect(canAccessTeacherResource(7, false, 7)).toBe(true);
    expect(canAccessTeacherResource(8, false, 7)).toBe(false);
    expect(canAccessTeacherResource(8, true, 7)).toBe(true);
  });

  it('takes the domain only from Hydro trusted context and ignores user-controlled args', () => {
    expect(trustedDomainId({
      args: { domainId: 'attacker-domain' },
      domain: { _id: 'trusted-domain' },
      UiContext: { domainId: 'ui-domain' },
    })).toBe('trusted-domain');
    expect(() => trustedDomainId({ args: { domainId: 'attacker-domain' } })).toThrow('域上下文');
  });
});

describe('report job idempotency', () => {
  it('uses a stable job id for normal generation and a unique nonce for explicit regeneration', () => {
    const first = reportJobId('session-1', 7, 'profile-1', 2);
    const duplicate = reportJobId('session-1', 7, 'profile-1', 2);
    const forced = reportJobId('session-1', 7, 'profile-1', 2, 'regenerate-1');
    const withRecentEvidence = reportJobId('session-1', 7, 'profile-1', 2, '', 'recent-history');

    expect(first).toBe(duplicate);
    expect(first).toMatch(/^job_[a-f0-9]{40}$/);
    expect(forced).not.toBe(first);
    expect(withRecentEvidence).not.toBe(first);
  });

  it('recognizes a report already persisted by the same queue job', () => {
    expect(reportWasProducedByJob({ sourceJobId: 'job-1' }, 'job-1')).toBe(true);
    expect(reportWasProducedByJob({ sourceJobId: 'job-2' }, 'job-1')).toBe(false);
    expect(reportWasProducedByJob(null, 'job-1')).toBe(false);
  });
});

describe('profile version scope', () => {
  it('does not allow a versioned profile to switch between institution and teacher scope', () => {
    expect(resolveProfileScope(undefined, 'teacher', false)).toBe('teacher');
    expect(resolveProfileScope(undefined, 'institution', true)).toBe('institution');
    expect(() => resolveProfileScope(undefined, 'institution', false)).toThrow('仅域管理员');
    expect(() => resolveProfileScope('institution', 'teacher', true)).toThrow('模板级别');
    expect(() => resolveProfileScope('teacher', 'institution', true)).toThrow('模板级别');
  });
});

describe('AI generation cooldown', () => {
  it('normalizes a configurable rolling window and calculates its cutoff', () => {
    expect(normalizeGenerationCooldownMinutes('5')).toBe(5);
    expect(normalizeGenerationCooldownMinutes('-1')).toBe(0);
    expect(normalizeGenerationCooldownMinutes('99999')).toBe(1440);
    expect(normalizeGenerationCooldownMinutes('invalid', 5)).toBe(5);
    expect(generationCooldownCutoff(new Date('2026-09-02T12:00:00.000Z'), 5).toISOString())
      .toBe('2026-09-02T11:55:00.000Z');
  });
});

describe('session queue status', () => {
  it('stays generating until every batch is settled and preserves failures', () => {
    expect(settledSessionStatus(true, false)).toBe('generating');
    expect(settledSessionStatus(true, true)).toBe('generating');
    expect(settledSessionStatus(false, false)).toBe('ready');
    expect(settledSessionStatus(false, true)).toBe('partial');
  });
});

describe('public error messages', () => {
  it('keeps errors useful without exposing provider credentials', () => {
    const message = safePublicError(new Error('HTTP 401 for Bearer secret-token using sk-sensitive-value'));
    expect(message).toContain('HTTP 401');
    expect(message).not.toContain('secret-token');
    expect(message).not.toContain('sk-sensitive-value');
  });
});
