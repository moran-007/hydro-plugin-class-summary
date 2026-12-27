import type { TeachingSession } from './types';

export function settledSessionStatus(hasActiveJobs: boolean, hasFailedJobs: boolean): TeachingSession['status'] {
  if (hasActiveJobs) return 'generating';
  return hasFailedJobs ? 'partial' : 'ready';
}
