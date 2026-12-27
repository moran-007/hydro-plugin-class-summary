import type { ActivitySourceFilters, PluginConfig } from './types';
import { outputTokenLimit } from './output-token-limit';

export const DEFAULT_SOURCE_FILTERS: ActivitySourceFilters = {
  problem: true,
  homework: true,
  contest: true,
  exam: true,
  training: true,
  remediation: true,
};

export const DEFAULT_PLUGIN_CONFIG: PluginConfig = {
  maxActivitySummaryDays:31,
  enableExternalTesting: true,
  timezone: 'Asia/Shanghai',
  maxSessionHours: 12,
  maxRecordsPerSession: 20000,
  acceptedScoreThreshold: 100,
  activeGapMinutes: 20,
  credentialEncryptionSecret: '',
  allowInsecureAiEndpoint: false,
  aiRequestTimeoutMs: 90000,
  maxAiOutputTokens: 0,
  siteAiConcurrency: 5,
  teacherAiConcurrency: 2,
};

function boundedNumber(value: unknown, fallback: number, min: number, max: number) {
  const number = Number(value);
  if (!Number.isFinite(number)) return fallback;
  return Math.min(max, Math.max(min, number));
}

export function normalizePluginConfig(raw: Partial<PluginConfig> = {}): PluginConfig {
  let maxAiOutputTokens = 0;
  try { maxAiOutputTokens = outputTokenLimit(raw.maxAiOutputTokens); } catch { /* Invalid legacy value falls back to off. */ }
  return {
    maxActivitySummaryDays:Math.round(boundedNumber(raw.maxActivitySummaryDays,31,1,366)),
    enableExternalTesting: raw.enableExternalTesting !== false,
    timezone: String(raw.timezone || DEFAULT_PLUGIN_CONFIG.timezone),
    maxSessionHours: boundedNumber(raw.maxSessionHours, DEFAULT_PLUGIN_CONFIG.maxSessionHours, 1, 72),
    maxRecordsPerSession: Math.round(boundedNumber(raw.maxRecordsPerSession, DEFAULT_PLUGIN_CONFIG.maxRecordsPerSession, 100, 100000)),
    acceptedScoreThreshold: boundedNumber(raw.acceptedScoreThreshold, DEFAULT_PLUGIN_CONFIG.acceptedScoreThreshold, 0, 100),
    activeGapMinutes: boundedNumber(raw.activeGapMinutes, DEFAULT_PLUGIN_CONFIG.activeGapMinutes, 1, 120),
    credentialEncryptionSecret: String(process.env.CLASS_SUMMARY_ENCRYPTION_SECRET || raw.credentialEncryptionSecret || ''),
    allowInsecureAiEndpoint: Boolean(raw.allowInsecureAiEndpoint),
    aiRequestTimeoutMs: Math.round(boundedNumber(raw.aiRequestTimeoutMs, DEFAULT_PLUGIN_CONFIG.aiRequestTimeoutMs, 5000, 300000)),
    maxAiOutputTokens,
    siteAiConcurrency: Math.round(boundedNumber(raw.siteAiConcurrency, DEFAULT_PLUGIN_CONFIG.siteAiConcurrency, 1, 20)),
    teacherAiConcurrency: Math.round(boundedNumber(raw.teacherAiConcurrency, DEFAULT_PLUGIN_CONFIG.teacherAiConcurrency, 1, 10)),
  };
}
