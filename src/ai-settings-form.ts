import { AI_CATALOG } from './ai-catalog';
import { chatCompletionsEndpoint } from './ai-client';
import { encryptApiKey } from './credentials';
import { normalizeCodeSampleSettings } from './code-sampling';
import { outputTokenLimit } from './output-token-limit';
import type { AiEndpoint, AiSettings, PluginConfig } from './types';
export const checked = (v: unknown) => [true, 'true', 1, '1', 'on'].includes(v as any);
export function parseOutputTokenSettings(get: (name: string) => any, previous?: AiSettings | null) {
  if (!checked(get('outputTokenLimitConfigured'))) return previous?.maxOutputTokens;
  if (!checked(get('outputTokenLimitEnabled'))) return 0;
  const limit = outputTokenLimit(get('outputTokenLimit'));
  if (!limit) throw new Error('启用输出限制时请填写正整数，或取消勾选以关闭');
  return limit;
}
export function positiveNumber(value: unknown, label: string, max: number, integer = false) {
  const n = Number(value || 0);
  if (!Number.isFinite(n) || n < 0 || n > max || (integer && !Number.isInteger(n))) throw new Error(`${label}必须为 0～${max}${integer ? '的整数' : ''}`);
  return n;
}
export function parseEndpoint(get: (name: string) => any, prefix: string, previous: AiEndpoint | undefined, config: PluginConfig): AiEndpoint {
  const value = (name: string) => get(prefix + name);
  const provider = String(value('provider') || 'disabled');
  const preset = AI_CATALOG.find(p => p.id === provider);
  if (provider === 'disabled') return { provider: 'disabled', baseUrl: '', model: '' };
  if (!preset) throw new Error('请选择有效的 AI 提供商');
  // Preset URLs are enforced on the server, not merely greyed out in the browser.
  const baseUrl = provider === 'custom' ? String(value('baseUrl') || '').trim().replace(/\/$/, '') : preset.url;
  const url = new URL(chatCompletionsEndpoint(baseUrl));
  if (url.username || url.password || url.search || url.hash) throw new Error('接口地址不能包含账号、查询参数或片段');
  if (url.protocol !== 'https:' && !config.allowInsecureAiEndpoint) throw new Error('AI 接口必须使用 HTTPS');
  const model = String(value('model') || '').trim();
  if (!model || model.length > 120 || /[\r\n]/.test(model)) throw new Error('请填写有效的模型名称');
  const sameHost = previous?.baseUrl?.replace(/\/$/, '') === baseUrl && previous?.provider === provider;
  let encryptedApiKey = sameHost ? previous?.encryptedApiKey : undefined;
  if (checked(value('clearApiKey'))) encryptedApiKey = undefined;
  const key = String(value('apiKey') || '').trim();
  if (key.length > 2000) throw new Error('API Key 过长');
  if (key) encryptedApiKey = encryptApiKey(key, config.credentialEncryptionSecret);
  if (!sameHost && previous?.encryptedApiKey && !key) throw new Error('更换提供商或接口地址时请重新填写 Key，旧密钥不会发送到新地址');
  const customPrice = checked(value('customPrice'));
  if (customPrice && provider !== 'custom') throw new Error('预置模型请在全站 AI 管理的统一价目表中配置价格');
  if (customPrice && [value('inputPrice'), value('outputPrice')].some(p => p === undefined || String(p).trim() === '')) throw new Error('自定义单价请明确填写输入和输出价格；免费价格请填 0');
  const pricing = customPrice ? {
    input: positiveNumber(value('inputPrice'), '输入单价', 100000), output: positiveNumber(value('outputPrice'), '输出单价', 100000),
    ...(String(value('cachePrice') ?? '').trim() ? { cachedInput: positiveNumber(value('cachePrice'), '缓存输入单价', 100000) } : {}),
  } : undefined;
  return { provider: preset.id, baseUrl, model, encryptedApiKey, pricing, thinkingEnabled: checked(value('thinkingEnabled')) };
}
export function parseAiSettings(get: (name: string) => any, domainId: string, uid: number, previous: AiSettings | null, config: PluginConfig): AiSettings {
  const main = parseEndpoint(get, '', previous || undefined, config);
  const backup = parseEndpoint(get, 'fallback_', previous?.fallback, config);
  const enabled = main.provider !== 'disabled' && checked(get('enabled'));
  if (enabled && !main.encryptedApiKey) throw new Error('启用 AI 前请保存主模型 Key');
  if (backup.provider !== 'disabled' && !backup.encryptedApiKey) throw new Error('请填写备用模型 Key，或选择不启用备用模型');
  return { ...main, fallback: backup.provider === 'disabled' ? undefined : backup, domainId, enabled,
    maxOutputTokens: parseOutputTokenSettings(get, previous),
    temperature: positiveNumber(get('temperature') ?? 0.4, '表达变化程度', 1.5),
    generationCooldownMinutes: positiveNumber(get('generationCooldownMinutes') ?? 5, '生成冷却分钟', 1440, true),
    ...normalizeCodeSampleSettings({ minCodeSamples: get('minCodeSamples'), maxCodeSamples: get('maxCodeSamples'),
      fullCodeSamples: get('fullCodeSamples'), codeSampleSelection: get('codeSampleSelection') }),
    monthlyBudgetCny: positiveNumber(get('monthlyBudgetCny'), '人民币月预算', 1000000),
    monthlyTokenBudget: positiveNumber(get('monthlyTokenBudget'), 'Token 月预算', 1000000000, true),
    updatedAt: new Date(), updatedBy: uid };
}
export function publicEndpoint(endpoint?: AiEndpoint) {
  return { provider: endpoint?.provider || 'disabled', baseUrl: endpoint?.baseUrl || '', model: endpoint?.model || '',
    keyConfigured: Boolean(endpoint?.encryptedApiKey), thinkingEnabled: Boolean(endpoint?.thinkingEnabled), pricing: endpoint?.pricing };
}
