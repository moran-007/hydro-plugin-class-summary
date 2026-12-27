import { createHash } from 'node:crypto';

export function normalizeGenerationCooldownMinutes(value: unknown, fallback = 5): number {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return normalizeGenerationCooldownMinutes(fallback, 5);
  return Math.min(1440, Math.max(0, Math.round(parsed)));
}

export function generationCooldownCutoff(now: Date, cooldownMinutes: number): Date {
  return new Date(now.getTime() - normalizeGenerationCooldownMinutes(cooldownMinutes) * 60 * 1000);
}

export function generationLockId(domainId: string, sessionId: string, uid: number): string {
  const identity = [domainId, sessionId, uid].join('\u0000');
  return `generation_${createHash('sha256').update(identity, 'utf8').digest('hex')}`;
}
