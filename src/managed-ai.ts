import { completeReport, AiRequestError, chatCompletionsEndpoint } from './ai-client';
import type { AiCompletionResult, AiPrompt } from './ai-client';
import { AiGovernance } from './ai-governance';
import type { AiUsage } from './ai-governance';
import { configuredPriceQuote, isManagedPricingEndpoint, referencePrice, reservationFor, usageCostMicros, usageFromPayload } from './ai-catalog';
import { decryptApiKey } from './credentials';
import { safePublicError } from './errors';
import type { AiEndpoint, AiSettings, PluginConfig } from './types';
import { outputTokenLimit, UNLIMITED_OUTPUT_RESERVATION_TOKENS } from './output-token-limit';

export async function managedComplete(args: {
  domainId: string; requestId: string; purpose: string; settings: AiSettings; prompt: AiPrompt; config: PluginConfig;
  maxOutputTokens?: number; validate?: (content: string) => void;
}): Promise<AiCompletionResult & { route: string; estimatedCostCny?: number }> {
  const endpoints: Array<{ endpoint: AiEndpoint; route: string }> = [{ endpoint: args.settings, route: '主模型' }];
  if (args.settings.fallback && args.settings.fallback.provider !== 'disabled') endpoints.push({ endpoint: args.settings.fallback, route: '备用模型' });
  const failures: string[] = [];
  let combinedCost = 0; let costKnown = true;
  for (const [index, item] of endpoints.entries()) {
    const { endpoint, route } = item;
    if (!endpoint.encryptedApiKey || !endpoint.model) { failures.push(`${route}尚未配置完整`); continue; }
    const url = new URL(chatCompletionsEndpoint(endpoint.baseUrl));
    if (url.protocol !== 'https:' && !args.config.allowInsecureAiEndpoint) throw new Error('AI 接口必须使用 HTTPS');
    const apiKey = decryptApiKey(endpoint.encryptedApiKey, args.config.credentialEncryptionSecret);
    const now = new Date(); const maxOutput = outputTokenLimit(args.maxOutputTokens ?? args.settings.maxOutputTokens ?? args.config.maxAiOutputTokens);
    // A saved domain/site price may cover preset or discovered models served
    // by an official provider endpoint. Custom endpoints continue to use
    // their endpoint-local price. Legacy
    // settings may still contain a preset provider with a private Base URL;
    // treat those like custom endpoints so they cannot inherit a price from a
    // different service that happens to use the same provider/model name.
    const modelPrice = isManagedPricingEndpoint(endpoint)
      ? await AiGovernance.modelPrice(endpoint.provider, endpoint.model, now, args.domainId)
      : null;
    const configuredPrice = modelPrice ? configuredPriceQuote(modelPrice.pricing, modelPrice.effectiveFrom,
      modelPrice.domainId ? '本域管理员价目表' : '全站统一价目表') : undefined;
    const reserved = reservationFor(endpoint, args.prompt, maxOutput || UNLIMITED_OUTPUT_RESERVATION_TOKENS, now, configuredPrice);
    if ((args.settings.monthlyBudgetCny || 0) > 0 && reserved.costMicros === null) throw new Error('已设置人民币预算，但该模型没有已核验单价；请在本域或全站价目表中配置，自定义接口也可在高级设置填写单价');
    const entry: AiUsage = {
      _id: `${args.requestId}:${index}`, domainId: args.domainId, month: AiGovernance.month(now),
      purpose: args.purpose, provider: endpoint.provider, model: endpoint.model, route, state: 'reserved', createdAt: now,
      reservedMicros: reserved.costMicros || 0, reservedTokens: reserved.tokens,
      outputTokenLimit: maxOutput, outputReservationIsEstimate: maxOutput === 0,
      ...(modelPrice ? { priceRevisionId: modelPrice.revisionId, pricingEffectiveFrom: modelPrice.effectiveFrom,
        priceScope: modelPrice.domainId ? 'domain' as const : 'site' as const,
        scope: modelPrice.domainId ? 'domain' as const : 'site' as const,
        ...(modelPrice.domainId ? { pricingDomainId: modelPrice.domainId } : {}) } : {}),
    };
    await AiGovernance.reserve(entry, args.settings.monthlyBudgetCny || 0, args.settings.monthlyTokenBudget || 0);
    let result: AiCompletionResult | undefined;
    try {
      result = await completeReport({ settings: { ...args.settings, ...endpoint, enabled: true }, apiKey, prompt: args.prompt,
        timeoutMs: args.config.aiRequestTimeoutMs, maxOutputTokens: maxOutput, allowInsecureEndpoint: args.config.allowInsecureAiEndpoint });
      args.validate?.(result.content);
    } catch (error: any) {
      const usage = result?.billedUsage || error?.billedUsage || (result ? usageFromPayload({ usage: { prompt_tokens: result.promptTokens, completion_tokens: result.completionTokens } }) : undefined);
      const price = usage ? configuredPrice || referencePrice(endpoint, usage.promptTokens, usage.completionTokens, now) : null;
      const cost = usage ? usageCostMicros(usage, price) : null;
      const definitelyRejected = error instanceof AiRequestError && [400, 401, 403, 404, 422, 429].includes(error.httpStatus || 0);
      const message = safePublicError(error, '模型调用失败');
      await AiGovernance.settle(entry, { state: usage || definitelyRejected ? 'failed' : 'uncertain', usage,
        costMicros: cost ?? (definitelyRejected ? 0 : null), price, error: message });
      if (cost === null && !definitelyRejected) costKnown = false; else combinedCost += cost || 0;
      failures.push(`${route}：${message}`);
      continue;
    }
    const usage = result.billedUsage || usageFromPayload({ usage: { prompt_tokens: result.promptTokens, completion_tokens: result.completionTokens } });
    const price = usage ? configuredPrice || referencePrice(endpoint, usage.promptTokens, usage.completionTokens, now) : null;
    const cost = usage ? usageCostMicros(usage, price) : null;
    await AiGovernance.settle(entry, { state: usage ? 'success' : 'uncertain', usage, costMicros: cost, price,
      error: usage ? undefined : '供应商未返回完整 Token 用量；按预留值计入预算，费用待核对' });
    if (cost === null) costKnown = false; else combinedCost += cost;
    return { ...result, route: failures.length ? `${route}成功（${failures.join('；')}）` : route,
      estimatedCostCny: costKnown ? combinedCost / 1000000 : undefined };
  }
  throw new Error(`主备模型均未成功，保留本地事实报告。 ${failures.join('；')}`);
}
