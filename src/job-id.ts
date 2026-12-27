import { createHash } from 'node:crypto';

export function reportJobId(sessionId: string, uid: number, profileId: string, profileVersion: number, forceNonce = '', evidenceVariant = ''): string {
  const parts: Array<string | number> = [sessionId, uid, profileId, profileVersion, forceNonce];
  if (evidenceVariant) parts.push(evidenceVariant);
  const identity = parts.join('\u0000');
  return `job_${createHash('sha1').update(identity, 'utf8').digest('hex')}`;
}

export function reportWasProducedByJob(report: { sourceJobId?: string } | null | undefined, jobId: string): boolean {
  return Boolean(report?.sourceJobId && report.sourceJobId === jobId);
}
