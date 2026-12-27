import type { AiProvider, AiSettings } from './types';
import { usageFromPayload } from './ai-catalog';
import type { UsageNumbers } from './ai-catalog';
import { outputTokenLimit } from './output-token-limit';

const PROVIDER_DEFAULTS: Record<AiProvider, { baseUrl: string; model: string }> = {
  disabled: { baseUrl: '', model: '' },
  deepseek: { baseUrl: 'https://api.deepseek.com', model: 'deepseek-v4-flash' },
  qwen: { baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', model: 'qwen-plus' },
  zhipu: { baseUrl: 'https://open.bigmodel.cn/api/paas/v4', model: 'glm-5.2' },
  custom: { baseUrl: '', model: '' },
};

export function providerDefaults(provider: unknown) {
  const key = String(provider || 'disabled') as AiProvider;
  return { ...(PROVIDER_DEFAULTS[key] || PROVIDER_DEFAULTS.disabled) };
}

export function chatCompletionsEndpoint(baseUrl: string): string {
  const trimmed = String(baseUrl || '').trim().replace(/\/+$/, '');
  if (!trimmed) throw new Error('AI Base URL 不能为空');
  const url = new URL(trimmed);
  if (!['http:', 'https:'].includes(url.protocol)) throw new Error('AI Base URL 仅支持 HTTP 或 HTTPS');
  return trimmed.endsWith('/chat/completions') ? trimmed : `${trimmed}/chat/completions`;
}

export interface AiPrompt {
  system: string;
  user: string;
}

export interface AiCompletionResult {
  cachedTokens?: number;
  billedUsage?: UsageNumbers;
  content: string;
  model: string;
  finishReason?: string;
  promptTokens?: number;
  completionTokens?: number;
  totalTokens?: number;
}
export class AiRequestError extends Error {
  constructor(message: string, public billedUsage?: UsageNumbers, public httpStatus?: number) { super(message); }
}

export interface CompleteReportOptions {
  settings: AiSettings;
  apiKey: string;
  prompt: AiPrompt;
  timeoutMs: number;
  maxOutputTokens?: number;
  allowInsecureEndpoint?: boolean;
  fetchImpl?: typeof fetch;
}

function validateEndpoint(endpoint: string, allowInsecureEndpoint: boolean) {
  const url = new URL(endpoint);
  if (url.protocol === 'https:') return;
  if (allowInsecureEndpoint && url.protocol === 'http:') return;
  throw new Error('AI 接口必须使用 HTTPS；如需局域网 HTTP，请在插件配置中显式开启');
}

function isQwenCompatibleEndpoint(settings: AiSettings): boolean {
  if (settings.provider === 'qwen') return true;
  if (settings.provider !== 'custom') return false;
  return /^(qwen|qwq)(?:[-_.\d]|$)/i.test(String(settings.model || '').trim());
}

function usesThinkingObject(settings: AiSettings): boolean {
  return ['deepseek', 'zhipu'].includes(settings.provider)
    || settings.provider === 'custom' && /^(?:deepseek|glm)(?:[-_.\d]|$)/i.test(settings.model.trim());
}

async function completionPayload(response: Response): Promise<any> {
  if (!response.headers.get('content-type')?.includes('text/event-stream')) return response.json();
  if (!response.body) throw new AiRequestError('AI 流式响应为空');
  const reader = response.body.getReader(), decoder = new TextDecoder();
  const parts: string[] = [];
  let buffer = '', model = '', finishReason = '', done = false, usage: any;
  const event = (frame: string) => {
    const data = frame.split(/\r?\n/).filter(line => line.startsWith('data:')).map(line => line.slice(5).trimStart()).join('\n').trim();
    if (!data) return;
    if (data === '[DONE]') { done = true; return; }
    const value = JSON.parse(data);
    if (value.usage) usage = value.usage;
    if (value.error) throw new AiRequestError('AI 提供商返回流式错误', usageFromPayload({ usage }));
    if (value.model) model = String(value.model);
    const choice = value.choices?.find((c: any) => c.index === 0 || c.index === undefined);
    const content = choice?.delta?.content ?? choice?.message?.content;
    if (typeof content === 'string') parts.push(content);
    if (choice?.finish_reason) finishReason = String(choice.finish_reason);
  };
  const consume = () => {
    let match: RegExpExecArray | null;
    while (!done && (match = /\r?\n\r?\n/.exec(buffer))) {
      const frame = buffer.slice(0, match.index);
      buffer = buffer.slice(match.index + match[0].length);
      event(frame);
    }
  };
  try {
    while (!done) {
      const chunk = await reader.read();
      if (chunk.done) { buffer += decoder.decode(); consume(); if (buffer.trim() && !done) event(buffer); break; }
      buffer += decoder.decode(chunk.value, { stream: true }); consume();
    }
    if (!done && !finishReason) throw new AiRequestError('AI 流式响应提前中断，未获得完整结果', usageFromPayload({ usage }));
    return { model, choices: [{ message: { content: parts.join('') }, finish_reason: finishReason }], usage };
  } catch (error: any) {
    if (error?.name === 'AbortError') Object.assign(error, { billedUsage: usageFromPayload({ usage }) });
    if (error instanceof AiRequestError || error?.name === 'AbortError') throw error;
    throw new AiRequestError('AI 流式响应解析失败或连接中断', usageFromPayload({ usage }));
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

export async function completeReport(options: CompleteReportOptions): Promise<AiCompletionResult> {
  if (!options.settings.enabled || options.settings.provider === 'disabled') throw new Error('AI 报告生成未启用');
  if (!options.apiKey) throw new Error('尚未配置 API Key');
  if (!options.settings.model.trim()) throw new Error('AI 模型名称不能为空');
  const endpoint = chatCompletionsEndpoint(options.settings.baseUrl);
  validateEndpoint(endpoint, Boolean(options.allowInsecureEndpoint));
  const fetchImpl = options.fetchImpl || fetch;
  const maxOutputTokens = outputTokenLimit(options.maxOutputTokens);
  const stream = Boolean(options.settings.thinkingEnabled);
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), Math.max(1000, options.timeoutMs));
  try {
    const response = await fetchImpl(endpoint, {
      method: 'POST',
      redirect: 'error',
      headers: {
        Authorization: `Bearer ${options.apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model: options.settings.model,
        messages: [
          { role: 'system', content: options.prompt.system },
          { role: 'user', content: options.prompt.user },
        ],
        temperature: options.settings.temperature,
        ...(isQwenCompatibleEndpoint(options.settings) ? { enable_thinking: Boolean(options.settings.thinkingEnabled) } : {}),
        ...(usesThinkingObject(options.settings) ? { thinking: { type: options.settings.thinkingEnabled ? 'enabled' : 'disabled' } } : {}),
        ...(maxOutputTokens ? { max_tokens: maxOutputTokens } : {}),
        stream,
        ...(stream ? { stream_options: { include_usage: true } } : {}),
      }),
      signal: controller.signal,
    });
    if (!response.ok) throw new AiRequestError(`AI 接口请求失败（HTTP ${response.status}）`, undefined, response.status);
    const payload = await completionPayload(response);
    const content = String(payload?.choices?.[0]?.message?.content || '').trim();
    const finishReason = String(payload?.choices?.[0]?.finish_reason || '');
    const billedUsage = usageFromPayload(payload);
    if (['length', 'max_tokens'].includes(finishReason)) {
      throw new AiRequestError(maxOutputTokens
        ? `AI 输出达到本次配置的 Token 上限（${maxOutputTokens}）；可在 AI 配置中关闭限制或填写更高值，思考与正文可能共用额度`
        : 'AI 输出达到提供商默认或模型上下文上限；本次未设置输出 Token 上限。请检查提供商与模型限制，插件不会重复请求同一主模型', billedUsage);
    }
    if (!content) throw new AiRequestError('AI 接口未返回总结正文', billedUsage);
    return {
      content,
      model: String(payload?.model || options.settings.model),
      finishReason: finishReason || undefined,
      billedUsage,
      cachedTokens: billedUsage?.cachedTokens,
      promptTokens: billedUsage?.promptTokens,
      completionTokens: billedUsage?.completionTokens,
      totalTokens: billedUsage?.totalTokens,
    };
  } catch (error: any) {
    if (error?.name === 'AbortError') throw new AiRequestError(`AI 接口请求超时（${Math.max(1, Math.round(options.timeoutMs / 1000))} 秒）；可调整插件 aiRequestTimeoutMs 后手动重试`, error.billedUsage);
    throw error;
  } finally {
    clearTimeout(timeout);
  }
}
