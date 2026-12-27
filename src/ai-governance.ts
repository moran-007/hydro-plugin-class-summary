import { db } from 'hydrooj';
import { createHash, randomUUID } from 'node:crypto';
import moment from 'moment-timezone';
import { ClassSummaryModel } from './model';
import { normalizeCodeSampleSettings } from './code-sampling';
import { configuredPriceQuote, usageCostMicros } from './ai-catalog';
import type { AiSettings, ManualPrice } from './types';
import type { UsageNumbers, PriceQuote } from './ai-catalog';

const siteColl = db.collection('class_summary.siteAi');
const grantsColl = db.collection('class_summary.aiGrant');
const usageColl = db.collection('class_summary.aiUsage');
const budgetColl = db.collection('class_summary.aiBudget');
const modelPriceColl = db.collection('class_summary.aiModelPrice');
const priceRevisionColl = db.collection('class_summary.aiPriceRevision');
const budgetId = (domainId: string, month: string) => createHash('sha256').update(domainId + ':' + month).digest('hex');
// A custom OpenAI-compatible endpoint is identified by both its model and its
// Base URL.  The unified price collections are keyed only by provider/model,
// so allowing `custom` here would make two unrelated endpoints with the same
// model name silently share a price.  Custom endpoints continue to use their
// endpoint-level `pricing` field in managed-ai.ts.
export const isUnifiedPricingProvider = (provider: string) =>
  provider !== 'custom' && provider !== 'disabled';
export const modelPriceId = (provider: string, model: string, domainId?: string) => domainId
  ? `domain:${createHash('sha256').update(`${domainId}\0${provider}\0${model}`).digest('hex')}`
  : `${provider}:${model}`;
export interface AiGrant {
  _id: string; source: 'local' | 'site' | 'disabled';
  monthlyBudgetCny: number; monthlyTokenBudget: number; updatedBy: number; updatedAt: Date;
}
export interface AiUsage {
  outputTokenLimit?: number; outputReservationIsEstimate?: boolean;
  _id: string; domainId: string; month: string; purpose: string; provider: string; model: string;
  route: string; state: 'reserved' | 'success' | 'failed' | 'uncertain'; createdAt: Date;
  reservedMicros: number; reservedTokens: number; usage?: UsageNumbers; costMicros?: number | null;
  price?: PriceQuote | null; priceRevisionId?: string; pricingEffectiveFrom?: Date;
  priceScope?: 'site' | 'domain'; /** @deprecated compatibility alias */ scope?: 'site' | 'domain'; pricingDomainId?: string;
  reconciledAt?: Date; reconciledBy?: number; error?: string; settledAt?: Date;
}
export interface AiModelPrice {
  _id: string; provider: string; model: string; pricing: ManualPrice; effectiveFrom: Date;
  revisionId: string; updatedAt: Date; updatedBy: number; priceScope: 'site' | 'domain'; /** @deprecated compatibility alias */ scope?: 'site' | 'domain'; domainId?: string;
}
export interface AiPriceRevision {
  _id: string; provider: string; model: string; pricing: ManualPrice; previousPricing?: ManualPrice;
  mode: 'all' | 'future'; effectiveFrom: Date; updatedAt: Date; updatedBy: number;
  priceScope: 'site' | 'domain'; /** @deprecated compatibility alias */ scope?: 'site' | 'domain'; domainId?: string;
  status: 'applying' | 'complete' | 'failed'; reviewedRecords?: number; recalculatedRecords?: number;
  skippedRecords?: number; error?: string;
}
export const AiGovernance = {
  async ensureIndexes() {
    await Promise.all([
      db.ensureIndexes(usageColl, { key: { domainId: 1, month: 1, createdAt: -1 }, name: 'aiUsageDomain' }),
      db.ensureIndexes(usageColl, { key: { provider: 1, model: 1, createdAt: 1 }, name: 'aiUsageModelPricing' }),
      db.ensureIndexes(usageColl, { key: { domainId: 1, provider: 1, model: 1, createdAt: 1 }, name: 'aiUsageDomainModelPricing' }),
      db.ensureIndexes(grantsColl, { key: { source: 1 }, name: 'aiGrantSource' }),
      db.ensureIndexes(priceRevisionColl, { key: { updatedAt: -1 }, name: 'aiPriceRevisionTime' }),
      db.ensureIndexes(priceRevisionColl, { key: { domainId: 1, updatedAt: -1 }, name: 'aiPriceRevisionDomainTime' }),
      db.ensureIndexes(modelPriceColl, { key: { domainId: 1, provider: 1, model: 1 }, name: 'aiModelPriceScope' }),
    ]);
  },
  site(): Promise<AiSettings | null> { return siteColl.findOne({ _id: 'shared' }); },
  async saveSite(settings: AiSettings) { const { domainId: _domain, ...rest } = settings; await siteColl.updateOne({ _id: 'shared' }, { $set: rest }, { upsert: true }); },
  grant(domainId: string): Promise<AiGrant | null> { return grantsColl.findOne({ _id: domainId }); },
  saveGrant(grant: AiGrant) { const { _id, ...rest } = grant; return grantsColl.updateOne({ _id }, { $set: rest }, { upsert: true }); },
  grants(): Promise<AiGrant[]> { return grantsColl.find({}).limit(1000).toArray(); },
  async modelPrice(provider: string, model: string, at = new Date(), domainId?: string): Promise<AiModelPrice | null> {
    if (!isUnifiedPricingProvider(provider)) return null;
    if (domainId) {
      const domainPrice = await modelPriceColl.findOne({ _id: modelPriceId(provider, model, domainId), effectiveFrom: { $lte: at } });
      if (domainPrice) return domainPrice as AiModelPrice;
    }
    return modelPriceColl.findOne({ _id: modelPriceId(provider, model), effectiveFrom: { $lte: at } });
  },
  modelPrices(domainId?: string): Promise<AiModelPrice[]> {
    return modelPriceColl.find({ provider: { $nin: ['custom', 'disabled'] }, ...(domainId ? { domainId } : { domainId: { $exists: false } }) }).limit(1000).toArray();
  },
  priceRevisions(domainId?: string): Promise<AiPriceRevision[]> {
    return priceRevisionColl.find({ provider: { $nin: ['custom', 'disabled'] }, ...(domainId ? { domainId } : { domainId: { $exists: false } }) }).sort({ updatedAt: -1 }).limit(30).toArray();
  },
  async reconcileModelPrice(price: AiModelPrice, revisionId: string, updatedBy: number, before: Date) {
    if (!isUnifiedPricingProvider(price.provider)) throw new Error('自定义兼容接口不进入统一价目表，请在端点高级设置填写单价');
    let reviewedRecords = 0; let recalculatedRecords = 0; let skippedRecords = 0;
    const domainScoped = Boolean(price.domainId);
    const quote = configuredPriceQuote(price.pricing, price.effectiveFrom, domainScoped ? '本域管理员价目表' : '全站统一价目表');
    const cursor = usageColl.find({ provider: price.provider, model: price.model, createdAt: { $lt: before },
      ...(price.domainId ? { domainId: price.domainId } : {
        priceScope: { $ne: 'domain' }, scope: { $ne: 'domain' }, pricingDomainId: { $exists: false },
      }) });
    for await (const entry of cursor as AsyncIterable<AiUsage>) {
      reviewedRecords += 1;
      if (!entry.usage) { skippedRecords += 1; continue; }
      const costMicros = usageCostMicros(entry.usage, quote);
      if (costMicros === null) { skippedRecords += 1; continue; }
      const previousBudgetMicros = entry.costMicros ?? (entry.state === 'failed' ? 0 : entry.reservedMicros);
      const result = await usageColl.updateOne({ _id: entry._id, priceRevisionId: { $ne: revisionId } }, { $set: {
        costMicros, price: quote, priceRevisionId: revisionId, pricingEffectiveFrom: price.effectiveFrom,
        priceScope: domainScoped ? 'domain' : 'site', scope: domainScoped ? 'domain' : 'site', ...(price.domainId ? { pricingDomainId: price.domainId } : {}),
        reconciledAt: new Date(), reconciledBy: updatedBy,
      } });
      if (!result.modifiedCount) continue;
      const entryBudgetId = budgetId(entry.domainId, entry.month);
      try {
        await budgetColl.updateOne({ _id: entryBudgetId }, {
          $setOnInsert: { domainId: entry.domainId, month: entry.month, chargedMicros: 0, chargedTokens: 0 },
        }, { upsert: true });
      } catch (error: any) {
        if (error.code !== 11000) throw error; // A concurrent reconciliation created the bucket.
      }
      await budgetColl.updateOne({ _id: entryBudgetId }, { $inc: { chargedMicros: costMicros - previousBudgetMicros } });
      recalculatedRecords += 1;
    }
    return { reviewedRecords, recalculatedRecords, skippedRecords };
  },
  async saveModelPrice(provider: string, model: string, pricing: ManualPrice, mode: 'all' | 'future', updatedBy: number, domainId?: string) {
    if (!isUnifiedPricingProvider(provider)) throw new Error('自定义兼容接口不进入统一价目表，请在端点高级设置填写单价');
    const now = new Date(); const _id = modelPriceId(provider, model, domainId); const revisionId = randomUUID();
    const previous = await modelPriceColl.findOne({ _id }) as AiModelPrice | null;
    const priceScope = domainId ? 'domain' : 'site';
    const price: AiModelPrice = { _id, provider, model, pricing, effectiveFrom: now, revisionId, updatedAt: now, updatedBy, priceScope, scope: priceScope,
      ...(domainId ? { domainId } : {}) };
    const revision: AiPriceRevision = { _id: revisionId, provider, model, pricing, previousPricing: previous?.pricing,
      mode, effectiveFrom: now, updatedAt: now, updatedBy, status: 'applying', priceScope, scope: priceScope, ...(domainId ? { domainId } : {}) };
    await priceRevisionColl.insertOne(revision);
    try {
      const { _id: _priceId, ...stored } = price;
      await modelPriceColl.updateOne({ _id }, { $set: stored }, { upsert: true });
      const result = mode === 'all'
        ? await AiGovernance.reconcileModelPrice(price, revisionId, updatedBy, now)
        : { reviewedRecords: 0, recalculatedRecords: 0, skippedRecords: 0 };
      await priceRevisionColl.updateOne({ _id: revisionId }, { $set: { status: 'complete', ...result } });
      return { price, revision: { ...revision, status: 'complete' as const, ...result } };
    } catch (error: any) {
      await priceRevisionColl.updateOne({ _id: revisionId }, { $set: { status: 'failed', error: String(error?.message || error).slice(0, 500) } });
      throw error;
    }
  },
  async effective(domainId: string): Promise<{ settings: AiSettings | null; grant: AiGrant | null }> {
    const [local, grant] = await Promise.all([ClassSummaryModel.getAiSettings(domainId), this.grant(domainId)]);
    if (grant?.source === 'disabled') return { settings: local ? { ...local, enabled: false } : null, grant };
    if (grant?.source !== 'site') return { settings: local ? { ...local,
      monthlyBudgetCny: grant?.monthlyBudgetCny ?? local.monthlyBudgetCny,
      monthlyTokenBudget: grant?.monthlyTokenBudget ?? local.monthlyTokenBudget } : null, grant };
    const site = await this.site();
    if (!site) return { settings: null, grant };
    return { settings: { ...site, domainId, maxOutputTokens: local?.maxOutputTokens ?? site.maxOutputTokens,
      generationCooldownMinutes: local?.generationCooldownMinutes ?? site.generationCooldownMinutes ?? 5,
      ...normalizeCodeSampleSettings({ minCodeSamples: local?.minCodeSamples ?? site.minCodeSamples,
        maxCodeSamples: local?.maxCodeSamples ?? site.maxCodeSamples,
        fullCodeSamples: local?.fullCodeSamples ?? site.fullCodeSamples,
        codeSampleSelection: local?.codeSampleSelection ?? site.codeSampleSelection }),
      monthlyBudgetCny: grant.monthlyBudgetCny, monthlyTokenBudget: grant.monthlyTokenBudget }, grant };
  },
  async reserve(entry: AiUsage, budgetCny: number, tokenBudget: number) {
    const id = budgetId(entry.domainId, entry.month);
    // Store a deterministic attempt ID first. A crashed or repeated job must never repeat a billed call.
    try { await usageColl.insertOne(entry); } catch (error: any) {
      if (error.code === 11000) throw new Error('该模型调用已有计费记录或仍待核对，不会重复收费调用；请创建新的生成任务');
      throw error;
    }
    try {
      await budgetColl.updateOne({ _id: id }, { $setOnInsert: { domainId: entry.domainId, month: entry.month, chargedMicros: 0, chargedTokens: 0 } }, { upsert: true });
    } catch (error: any) { if (error.code !== 11000) throw error; /* A concurrent first reservation created the bucket. */ }
    const query: any = { _id: id };
    if (budgetCny > 0 || tokenBudget > 0) query.$expr = { $and: [
      ...(budgetCny > 0 ? [{ $lte: [{ $add: ['$chargedMicros', entry.reservedMicros] }, Math.floor(budgetCny * 1000000)] }] : []),
      ...(tokenBudget > 0 ? [{ $lte: [{ $add: ['$chargedTokens', entry.reservedTokens] }, tokenBudget] }] : []),
    ] };
    const result = await budgetColl.updateOne(query, { $inc: { chargedMicros: entry.reservedMicros, chargedTokens: entry.reservedTokens } });
    if (!result.modifiedCount) {
      await usageColl.updateOne({ _id: entry._id }, { $set: { state: 'failed', error: '月度预算不足，未调用模型', settledAt: new Date(), reservedMicros: 0, reservedTokens: 0 } });
      throw new Error('本域月度金额或 Token 预算不足（含执行中及待核对调用），未调用 AI');
    }
  },
  async settle(entry: AiUsage, patch: Partial<AiUsage>) {
    const result = await usageColl.updateOne({ _id: entry._id, state: 'reserved' }, { $set: { ...patch, settledAt: new Date() } });
    if (!result.modifiedCount) return;
    // Unknown usage deliberately keeps its reservation; never describe a timed-out potentially billed request as free.
    const realTokens = patch.usage ? patch.usage.promptTokens + patch.usage.completionTokens : patch.state === 'failed' ? 0 : entry.reservedTokens;
    const realMicros = patch.costMicros ?? (patch.state === 'failed' ? 0 : entry.reservedMicros);
    const id = budgetId(entry.domainId, entry.month);
    await budgetColl.updateOne({ _id: id }, { $inc: { chargedMicros: realMicros - entry.reservedMicros, chargedTokens: realTokens - entry.reservedTokens } });
  },
  month(now = new Date()) { return moment(now).tz('Asia/Shanghai').format('YYYY-MM'); },
  async overview(domainId?: string, month: string = AiGovernance.month()) {
    const query = { month, ...(domainId ? { domainId } : {}) };
    const [totals, recent] = await Promise.all([
      usageColl.aggregate([{ $match: query }, { $group: {
        _id: '$domainId', calls: { $sum: 1 }, input: { $sum: { $ifNull: ['$usage.promptTokens', 0] } },
        output: { $sum: { $ifNull: ['$usage.completionTokens', 0] } },
        costMicros: { $sum: { $ifNull: ['$costMicros', 0] } },
        uncertain: { $sum: { $cond: [{ $in: ['$state', ['reserved', 'uncertain']] }, 1, 0] } },
        unpriced: { $sum: { $cond: [{ $and: [{ $eq: ['$costMicros', null] }, { $eq: ['$state', 'success'] }] }, 1, 0] } },
      } }]).toArray(), usageColl.find(query).sort({ createdAt: -1 }).limit(50).toArray(),
    ]);
    const budgets = await budgetColl.find(query).toArray();
    return { month, totals, budgets, recent };
  },
};
