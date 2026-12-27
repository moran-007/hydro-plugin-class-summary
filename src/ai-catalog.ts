import type { AiEndpoint, AiProvider, ManualPrice } from './types';

export const PRICE_CHECKED_AT = '2026-09-03';
export const PRICE_SOURCES = {
  deepseek: 'https://api-docs.deepseek.com/zh-cn/quick_start/pricing/',
  qwen: 'https://help.aliyun.com/zh/model-studio/model-pricing',
  zhipu: 'https://bigmodel.cn/pricing',
};
export const AI_CATALOG = [
  { id: 'deepseek', label: 'DeepSeek', url: 'https://api.deepseek.com', models: [
    { id: 'deepseek-v4-flash', label: 'DeepSeek V4 Flash · 日常反馈', suggestedPrice: { input: 3, output: 9, cachedInput: 0.1 }, builtInRule: '工作日高峰 3 / 9 / 0.1，其他时段半价' },
    { id: 'deepseek-v4-pro', label: 'DeepSeek V4 Pro · 复杂分析', suggestedPrice: { input: 9, output: 27, cachedInput: 0.3 }, builtInRule: 'Flash 的 3 倍；工作日高峰 9 / 27 / 0.3，其他时段半价' },
  ] },
  { id: 'qwen', label: '通义千问 / 百炼（北京）', url: 'https://dashscope.aliyuncs.com/compatible-mode/v1', models: [
    { id: 'qwen-flash', label: 'Qwen Flash · 经济型', suggestedPrice: { input: 1.2, output: 12 }, builtInRule: '按输入长度分档：0.15 / 1.5 至 1.2 / 12' },
    { id: 'qwen-plus', label: 'Qwen Plus · 均衡型', suggestedPrice: { input: 4.8, output: 64 }, builtInRule: '按输入长度与思考模式分档：0.8 / 2 至 4.8 / 64' },
    { id: 'qwen3.7-plus', label: 'Qwen 3.7 Plus', suggestedPrice: { input: 6, output: 24 }, builtInRule: '按输入长度分档：2 / 8 或 6 / 24' },
    { id: 'qwen3.8-max', label: 'Qwen 3.8 Max', suggestedPrice: { input: 12, output: 36 }, builtInRule: '固定 12 / 36' },
  ] },
  { id: 'zhipu', label: '智谱 GLM', url: 'https://open.bigmodel.cn/api/paas/v4', models: [
    { id: 'glm-4.7', label: 'GLM 4.7', suggestedPrice: { input: 4, output: 16, cachedInput: 0.8 }, builtInRule: '按输入、输出长度分档：2 / 8 / 0.4 至 4 / 16 / 0.8' },
    { id: 'glm-5', label: 'GLM 5', suggestedPrice: { input: 6, output: 22, cachedInput: 1.5 }, builtInRule: '按输入长度分档：4 / 18 / 1 或 6 / 22 / 1.5' },
    { id: 'glm-5.2', label: 'GLM 5.2', suggestedPrice: { input: 8, output: 28, cachedInput: 2 }, builtInRule: '固定 8 / 28 / 2' },
  ] },
  { id: 'custom', label: '自定义兼容接口', url: '', models: [] },
] as const;

export function isPeakChinaTime(at: Date): boolean {
  const local = new Date(at.getTime() + 8 * 3600000);
  const day = local.getUTCDay(); const hour = local.getUTCHours();
  return day >= 1 && day <= 5 && ((hour >= 9 && hour < 12) || (hour >= 14 && hour < 18));
}
export function isCatalogEndpoint(endpoint: AiEndpoint): boolean {
  const provider = AI_CATALOG.find(item => item.id === endpoint.provider);
  return Boolean(provider && provider.id !== 'custom' && endpoint.baseUrl.replace(/\/$/, '') === provider.url
    && (provider.models as readonly { id: string }[]).some(model => model.id === endpoint.model));
}
export function isManagedPricingEndpoint(endpoint: AiEndpoint): boolean {
  const provider = AI_CATALOG.find(item => item.id === endpoint.provider);
  return Boolean(provider && provider.id !== 'custom' && endpoint.baseUrl.replace(/\/$/, '') === provider.url);
}
export interface UsageNumbers { promptTokens: number; completionTokens: number; cachedTokens?: number; totalTokens?: number }
export interface PriceQuote extends ManualPrice { label: string; source: string; checkedAt: string }
export function configuredPriceQuote(pricing: ManualPrice, checkedAt: Date | string, label = '管理员统一价目表'): PriceQuote {
  return { ...pricing, label, source: '', checkedAt: checkedAt instanceof Date ? checkedAt.toISOString() : checkedAt };
}
export function referencePrice(endpoint: AiEndpoint, input: number, output: number, at = new Date()): PriceQuote | null {
  if (endpoint.pricing) return configuredPriceQuote(endpoint.pricing, PRICE_CHECKED_AT, '管理员自定义参考价');
  const provider = AI_CATALOG.find(p => p.id === endpoint.provider);
  if (!provider || !isCatalogEndpoint(endpoint)) return null;
  const source = PRICE_SOURCES[endpoint.provider as keyof typeof PRICE_SOURCES];
  const price = (i: number, o: number, c?: number, label = '官方原价参考（人民币元/百万 Token）'): PriceQuote => ({
    input: i, output: o, cachedInput: c, label, source, checkedAt: PRICE_CHECKED_AT,
  });
  const model = endpoint.model; const thinking = Boolean(endpoint.thinkingEnabled);
  if (endpoint.provider === 'deepseek' && ['deepseek-v4-flash', 'deepseek-v4-pro'].includes(model)) {
    const factor = (model === 'deepseek-v4-pro' ? 3 : 1) * (isPeakChinaTime(at) ? 1 : 0.5);
    return price(3 * factor, 9 * factor, 0.1 * factor, `DeepSeek ${isPeakChinaTime(at) ? '工作日高峰' : '空闲时段'}参考价`);
  }
  if (input > 1000000) return null;
  if (endpoint.provider === 'qwen') {
    // Real-time, Beijing-region list prices; promotions, explicit cache creation/storage and batch discounts excluded.
    if (model === 'qwen-flash') return input <= 128000 ? price(0.15, 1.5) : input <= 256000 ? price(0.6, 6) : price(1.2, 12);
    if (model === 'qwen-plus') return input <= 128000 ? price(0.8, thinking ? 8 : 2)
      : input <= 256000 ? price(2.4, thinking ? 24 : 20) : price(4.8, thinking ? 64 : 48);
    if (model === 'qwen3.7-plus') return input <= 256000 ? price(2, 8) : price(6, 24);
    if (model === 'qwen3.8-max') return price(12, 36);
  }
  if (endpoint.provider === 'zhipu') {
    if (model === 'glm-5.2') return price(8, 28, 2);
    if (model === 'glm-5') return input < 32000 ? price(4, 18, 1) : price(6, 22, 1.5);
    if (model === 'glm-4.7' && input < 200000) return input >= 32000 ? price(4, 16, 0.8)
      : output < 200 ? price(2, 8, 0.4) : price(3, 14, 0.6);
  }
  return null;
}
export function tokenNumber(value: unknown): number | undefined {
  const n = Number(value);
  return value !== undefined && value !== null && Number.isSafeInteger(n) && n >= 0 ? n : undefined;
}
export function usageFromPayload(payload: any): UsageNumbers | undefined {
  const u = payload?.usage;
  const input = tokenNumber(u?.prompt_tokens); const output = tokenNumber(u?.completion_tokens);
  if (input === undefined || output === undefined) return undefined;
  return { promptTokens: input, completionTokens: output, totalTokens: input + output,
    cachedTokens: Math.min(input, tokenNumber(u?.prompt_cache_hit_tokens ?? u?.prompt_tokens_details?.cached_tokens) || 0) };
}
export function usageCostMicros(usage: UsageNumbers, quote: PriceQuote | null): number | null {
  if (!quote) return null;
  const cached = Math.min(usage.promptTokens, Math.max(0, usage.cachedTokens || 0));
  // 1 CNY = 1,000,000 micro-CNY; price is CNY / 1,000,000 tokens. Round upwards at micro-CNY precision.
  return Math.ceil((usage.promptTokens - cached) * quote.input + cached * (quote.cachedInput ?? quote.input) + usage.completionTokens * quote.output);
}
export function reservationFor(endpoint: AiEndpoint, prompt: { system: string; user: string }, outputLimit: number, at = new Date(), configuredPrice?: PriceQuote) {
  const input = Buffer.byteLength(prompt.system + prompt.user, 'utf8') + 1024;
  const usage = { promptTokens: input, completionTokens: outputLimit, cachedTokens: 0 };
  // Reserve at the higher of peak/off-peak rates in case a request crosses a billing boundary.
  const quotes = configuredPrice ? [configuredPrice] : [referencePrice(endpoint, input, outputLimit, at),
    referencePrice(endpoint, input, outputLimit, new Date('2026-09-03T02:00:00Z'))].filter(Boolean) as PriceQuote[];
  const costMicros = quotes.length ? Math.max(...quotes.map(p => usageCostMicros(usage, p)!)) : null;
  return { tokens: input + outputLimit, costMicros, usage };
}
export function providerTitle(provider: AiProvider | string) { return AI_CATALOG.find(x => x.id === provider)?.label || '未启用'; }
