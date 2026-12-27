import { Handler, PERM, PRIV, DomainModel, ForbiddenError, ValidationError } from 'hydrooj';
import moment from 'moment-timezone';
import { AiGovernance, isUnifiedPricingProvider } from './ai-governance';
import { ClassSummaryModel } from './model';
import { AI_CATALOG, PRICE_CHECKED_AT, PRICE_SOURCES } from './ai-catalog';
import { parseAiSettings, parseOutputTokenSettings, positiveNumber, publicEndpoint } from './ai-settings-form';
import { normalizeCodeSampleSettings } from './code-sampling';
import { trustedDomainId } from './domain';
import { managedComplete } from './managed-ai';
import { TeachingModel } from './teaching-model';
import { parsePageSettings } from './page-settings';
import { safePublicError } from './errors';
import type { AiSettings, ManualPrice, PluginConfig } from './types';
interface PricingModelEndpoint { provider: string; model: string; baseUrl?: string; pricing?: ManualPrice; domainId?: string }
function pricingModelEndpoint(value: any): PricingModelEndpoint | undefined {
  if (typeof value?.provider !== 'string' || typeof value?.model !== 'string') return undefined;
  const provider = value.provider.trim(); const model = value.model.trim();
  if (!provider || provider === 'disabled' || provider.length > 40 || !/^[A-Za-z0-9._-]+$/.test(provider)) return undefined;
  if (!AI_CATALOG.some(item => item.id === provider)) return undefined;
  if (!model || model.length > 120 || /[\r\n]/.test(model)) return undefined;
  const baseUrl = typeof value.baseUrl === 'string' ? value.baseUrl.trim().replace(/\/$/, '') : '';
  return { provider, model, ...(baseUrl ? { baseUrl } : {}), ...(value.pricing ? { pricing: value.pricing } : {}),
    ...(typeof value.domainId === 'string' && value.domainId.trim() ? { domainId: value.domainId.trim() } : {}) };
}
export function mergePricingModels(values: any[]): PricingModelEndpoint[] {
  const found = new Map<string, PricingModelEndpoint>();
  for (const value of values) {
    const endpoint = pricingModelEndpoint(value); if (!endpoint) continue;
    const key = endpoint.provider === 'custom'
      ? `${endpoint.provider}\n${endpoint.baseUrl || ''}\n${endpoint.model}`
      : `${endpoint.provider}\n${endpoint.model}`;
    const previous = found.get(key);
    if (!previous) found.set(key, endpoint);
    else if (!previous.pricing && endpoint.pricing) found.set(key, endpoint);
  }
  return [...found.values()].sort((a, b) => a.provider.localeCompare(b.provider) || a.model.localeCompare(b.model)
    || (a.baseUrl || '').localeCompare(b.baseUrl || ''));
}
export async function discoverPricingModels(settings: AiSettings | null, _storedPrices: PricingModelEndpoint[] = [], _domainId?: string): Promise<PricingModelEndpoint[]> {
  // The pricing screen follows the models that can receive the next request.
  // Stored prices and usage history remain available for accounting, but must
  // not make retired models look active or writable again.
  return mergePricingModels([settings, settings?.fallback]);
}
export function canPriceModel(provider: string, model: string, discovered: PricingModelEndpoint[]): boolean {
  const endpoint = pricingModelEndpoint({ provider, model }); if (!endpoint) return false;
  if (!isUnifiedPricingProvider(endpoint.provider)) return false;
  return discovered.some(item => item.provider === endpoint.provider && item.model === endpoint.model);
}
const arg = (h: Handler, name: string, fallback?: any) => h.args?.[name] ?? h.request?.body?.[name] ?? h.request?.query?.[name] ?? fallback;
const superUser = (h: Handler) => Boolean(h.user.hasPriv?.(PRIV.PRIV_EDIT_SYSTEM));
const onlySuper = (h: Handler) => { if (!superUser(h)) throw new ForbiddenError('仅超级管理员可管理全站 AI 分配'); };
const defaults = (domainId: string): AiSettings => ({ domainId, provider: 'disabled', baseUrl: '', model: '', enabled: false, temperature: 0.4,
  generationCooldownMinutes: 5, ...normalizeCodeSampleSettings(), monthlyBudgetCny: 0, monthlyTokenBudget: 0, updatedAt: new Date(), updatedBy: 0 });
function publicSettings(settings: AiSettings, config: PluginConfig) { return { ...publicEndpoint(settings), enabled: settings.enabled,
  maxOutputTokens: settings.maxOutputTokens ?? config.maxAiOutputTokens,
  temperature: settings.temperature, generationCooldownMinutes: settings.generationCooldownMinutes,
  ...normalizeCodeSampleSettings(settings), monthlyBudgetCny: settings.monthlyBudgetCny || 0, monthlyTokenBudget: settings.monthlyTokenBudget || 0 }; }
function monthArg(h: Handler) { const m = String(arg(h, 'month', AiGovernance.month())); if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(m)) throw new ValidationError('月份格式应为年-月'); return m; }
function requiredPrice(h: Handler, name: string, label: string) {
  const value = arg(h, name); if (value === undefined || value === null || String(value).trim() === '') throw new Error(`${label}不能为空；免费价格请明确填 0`);
  return positiveNumber(value, label, 100000);
}
const priceText = (pricing?: ManualPrice) => pricing
  ? `${pricing.input} / ${pricing.output} / ${pricing.cachedInput ?? '同输入'}` : '—';
function usagePresentation(data: any) {
  const states: Record<string,string> = { reserved: '执行中 / 待核对', success: '成功', failed: '失败 / 拦截', uncertain: '用量待核对' };
  const overall = data.totals.reduce((sum: any, row: any) => { for (const k of ['calls','input','output','costMicros','uncertain','unpriced']) sum[k] += Number(row[k] || 0); return sum; }, { calls:0,input:0,output:0,costMicros:0,uncertain:0,unpriced:0 });
  return { ...data, overall: { ...overall, costText: '¥ ' + (overall.costMicros/1000000).toFixed(6) }, totals: data.totals.map((r: any) => ({ ...r, costText: '¥ ' + (r.costMicros/1000000).toFixed(6) })),
    recent: data.recent.map((r: any) => ({ domainId: r.domainId, model: r.model, route: r.route, state: states[r.state], purpose: r.purpose,
      input: r.usage?.promptTokens ?? '未返回', output: r.usage?.completionTokens ?? '未返回', error: r.error,
      cost: r.costMicros == null ? '待核对 / 无定价' : '¥ ' + (r.costMicros/1000000).toFixed(6),
      priceVersion: r.priceRevisionId ? String(r.priceRevisionId).slice(0, 8) : (r.price?.label || '内置规则'),
      reconciledAt: r.reconciledAt ? moment(r.reconciledAt).tz('Asia/Shanghai').format('MM-DD HH:mm:ss') : '',
      createdAt: moment(r.createdAt).tz('Asia/Shanghai').format('MM-DD HH:mm:ss') })),
    budgets: data.budgets.map((r: any) => ({ domainId: r.domainId, tokens: r.chargedTokens, cost: '¥ ' + (r.chargedMicros/1000000).toFixed(6) })) };
}
export function applyAiHandlers(ctx: any, config: PluginConfig) {
  async function savePrice(h: Handler, domainId?: string) {
    const providerId = String(arg(h, 'priceProvider', '')).trim(); const modelId = String(arg(h, 'priceModel', '')).trim();
    const localPrices = await AiGovernance.modelPrices(domainId);
    const inheritedPrices = domainId ? await AiGovernance.modelPrices() : [];
    const effectiveSettings = domainId ? (await AiGovernance.effective(domainId)).settings : await AiGovernance.site();
    const discoveredModels = await discoverPricingModels(effectiveSettings, [...localPrices, ...inheritedPrices], domainId);
    if (!canPriceModel(providerId, modelId, discoveredModels)) throw new Error('请选择价目表中的有效模型');
    const mode = String(arg(h, 'priceMode', '')); if (!['all', 'future'].includes(mode)) throw new Error('请选择有效的核对范围');
    const cacheValue = arg(h, 'priceCachedInput');
    const pricing: ManualPrice = { input: requiredPrice(h, 'priceInput', '输入单价'), output: requiredPrice(h, 'priceOutput', '输出单价'),
      ...(cacheValue === undefined || cacheValue === null || String(cacheValue).trim() === '' ? {} : { cachedInput: positiveNumber(cacheValue, '缓存输入单价', 100000) }) };
    return AiGovernance.saveModelPrice(providerId, modelId, pricing, mode as 'all' | 'future', Number(h.user._id), domainId);
  }
  function priceRedirect(h: Handler, route: string, modelId: string, mode: string, revision: any) {
    h.response.redirect = h.url(route) + `?priceMode=${mode}&priceModel=${encodeURIComponent(modelId)}&priceReviewed=${revision.reviewedRecords}&priceRecalculated=${revision.recalculatedRecords}&priceSkipped=${revision.skippedRecords}`;
  }
  async function show(h: Handler, site: boolean) {
    const domainId = trustedDomainId(h); const effective = await AiGovernance.effective(domainId);
    const local = await ClassSummaryModel.getAiSettings(domainId);
    const settings = (site ? await AiGovernance.site() : effective.settings || local) || defaults(domainId);
    const usage = usagePresentation(await AiGovernance.overview(site ? undefined : domainId, monthArg(h)));
    const endpoints = [{ prefix: '', title: '主模型', ...publicEndpoint(settings) }, { prefix: 'fallback_', title: '备用模型（最多兜底一次）', ...publicEndpoint(settings.fallback) }];
    const grants = site ? await AiGovernance.grants() : [];
    const domains = site ? await DomainModel.getMulti({}).project({ _id: 1, name: 1 }).limit(1000).toArray() : [];
    const [storedPrices, inheritedPrices] = site
      ? [await AiGovernance.modelPrices(), []]
      : await Promise.all([AiGovernance.modelPrices(domainId), AiGovernance.modelPrices()]);
    const discoveredModels = await discoverPricingModels(settings);
    const activeModelKeys = new Set(discoveredModels.filter(item => isUnifiedPricingProvider(item.provider))
      .map(item => `${item.provider}\n${item.model}`));
    const modelPrices = discoveredModels.map(item => {
      const provider = AI_CATALOG.find(provider => provider.id === item.provider);
      const model = provider?.models.find(model => model.id === item.model);
      const custom = !isUnifiedPricingProvider(item.provider);
      const stored = custom ? undefined : storedPrices.find(price => price.provider === item.provider && price.model === item.model);
      const inherited = custom ? undefined : inheritedPrices.find(price => price.provider === item.provider && price.model === item.model);
      const effectivePrice = stored || inherited;
      const pricing: ManualPrice | undefined = custom ? item.pricing : effectivePrice?.pricing || model?.suggestedPrice || item.pricing;
      const matchesMain = item.provider === settings.provider && item.model === settings.model
        && (!custom || item.baseUrl === settings.baseUrl?.replace(/\/$/, ''));
      return { provider: item.provider, providerLabel: provider?.label || item.provider, model: item.model,
        label: model?.label || `${item.model}（当前型号）`, builtInRule: model?.builtInRule || '当前型号没有内置参考价，请按供应商账单填写',
        custom, endpointIndex: matchesMain ? 1 : 2, roleLabel: matchesMain ? '主模型' : '备用模型',
        configured: custom ? Boolean(pricing) : Boolean(stored), inherited: Boolean(!custom && !stored && inherited),
        input: pricing?.input ?? '', output: pricing?.output ?? '', cachedInput: pricing?.cachedInput ?? '',
        effectiveFrom: effectivePrice ? moment(effectivePrice.effectiveFrom).tz('Asia/Shanghai').format('YYYY-MM-DD HH:mm:ss') : '', updatedBy: effectivePrice?.updatedBy,
        revisionId: effectivePrice?.revisionId ? effectivePrice.revisionId.slice(0, 8) : '' };
    });
    const priceRevisions = (await AiGovernance.priceRevisions(site ? undefined : domainId))
      .filter(item => activeModelKeys.has(`${item.provider}\n${item.model}`)).map(item => ({
      ...item, priceText: priceText(item.pricing), previousPriceText: priceText(item.previousPricing),
      modeText: item.mode === 'all' ? '核对之前所有' : '从此刻之后生效',
      statusText: item.status === 'complete' ? '已完成' : item.status === 'failed' ? '失败' : '处理中',
      updatedAtText: moment(item.updatedAt).tz('Asia/Shanghai').format('YYYY-MM-DD HH:mm:ss'),
    }));
    h.response.template = 'class_summary_ai_dashboard.html';
    h.response.body = { site, canSiteManage: superUser(h), locked: !site && !!effective.grant && effective.grant.source !== 'local',
      source: effective.grant?.source || 'local', centralBudget: !site && !!effective.grant,
      settings: publicSettings(settings, config), endpoints, catalog: AI_CATALOG,
      priceCheckedAt: PRICE_CHECKED_AT, priceSources: PRICE_SOURCES, usage, modelPrices, priceRevisions,
      sharedCount: grants.filter(g => g.source === 'site' && domains.some((d: any) => d._id === g._id)).length,
      domains: domains.map((d: any) => ({ id: d._id, name: d.name || d._id, grant: grants.find(g => g._id === d._id) })).sort((a: any,b: any)=>Number(b.grant?.source==='site')-Number(a.grant?.source==='site')),
      saveUrl: h.url(site ? 'class_summary_site_ai' : 'class_summary_ai_settings'),
      testUrl: site ? '' : h.url('class_summary_ai_test'),
      siteUrl: h.url('class_summary_site_ai'), aiUrl: h.url('class_summary_ai_settings'), syllabusUrl: h.url('class_summary_syllabus'),
      sessionsUrl: h.url('class_summary_sessions'), saved: String(arg(h, 'saved')) === '1',
      priceMode: String(arg(h, 'priceMode', '')), priceModel: String(arg(h, 'priceModel', '')),
      priceReviewed: Number(arg(h, 'priceReviewed', 0)) || 0, priceRecalculated: Number(arg(h, 'priceRecalculated', 0)) || 0,
      priceSkipped: Number(arg(h, 'priceSkipped', 0)) || 0,
      encryptionReady: config.credentialEncryptionSecret.length >= 24,
      pageSettings: await TeachingModel.pageSettings(domainId),pageSaveUrl:h.url('class_summary_page_settings'),
    };
  }
  class AiSettingsHandler extends Handler {
    async get() { await show(this, false); }
    async post() {
      const domainId = trustedDomainId(this); const uid = Number(this.user._id); const previous = await ClassSummaryModel.getAiSettings(domainId);
      const grant = await AiGovernance.grant(domainId);
      try {
        if (arg(this, 'aiAction') === 'modelPrice') {
          const mode = String(arg(this, 'priceMode', '')); const modelId = String(arg(this, 'priceModel', '')).trim();
          const { revision } = await savePrice(this, domainId);
          priceRedirect(this, 'class_summary_ai_settings', modelId, mode, revision);
          return;
        } else if (grant && grant.source !== 'local') {
          // Delegated credentials stay solely in the site profile; only domain-specific sampling/limits are editable here.
          const { _id: _storedId, ...localOnly } = (previous || defaults(domainId)) as AiSettings & { _id?: unknown };
          await ClassSummaryModel.saveAiSettings({ ...localOnly,
            maxOutputTokens: parseOutputTokenSettings(n => arg(this,n), previous),
            ...normalizeCodeSampleSettings({ minCodeSamples: arg(this, 'minCodeSamples'), maxCodeSamples: arg(this, 'maxCodeSamples'),
              fullCodeSamples: arg(this, 'fullCodeSamples'), codeSampleSelection: arg(this, 'codeSampleSelection') }),
            generationCooldownMinutes: positiveNumber(arg(this, 'generationCooldownMinutes'), '冷却分钟', 1440, true), updatedBy: uid, updatedAt: new Date() });
        } else {
          const settings = parseAiSettings(n => arg(this,n), domainId, uid, previous, config);
          if (grant) { settings.monthlyBudgetCny = grant.monthlyBudgetCny; settings.monthlyTokenBudget = grant.monthlyTokenBudget; }
          await ClassSummaryModel.saveAiSettings(settings);
        }
        this.response.redirect = this.url('class_summary_ai_settings') + '?saved=1';
      } catch (error) { throw new ValidationError(safePublicError(error, '配置未保存')); }
    }
  }
  class SiteAiHandler extends Handler {
    async get() { onlySuper(this); await show(this, true); }
    async post() {
      onlySuper(this);
      try {
        if (arg(this, 'aiAction') === 'modelPrice') {
          const mode = String(arg(this, 'priceMode', '')); const modelId = String(arg(this, 'priceModel', '')).trim();
          const { revision } = await savePrice(this);
          priceRedirect(this, 'class_summary_site_ai', modelId, mode, revision);
          return;
        } else if (arg(this, 'aiAction') === 'grant') {
          const domainId = String(arg(this, 'targetDomain', ''));
          const domain = await DomainModel.get(domainId); if (!domain) throw new Error('请选择有效的域');
          const source = String(arg(this, 'source')); if (!['local','site','disabled'].includes(source)) throw new Error('AI 来源无效');
          if (source === 'site' && !(await AiGovernance.site())?.enabled) throw new Error('请先保存并启用全站主模型');
          await AiGovernance.saveGrant({ _id: domainId, source: source as any,
            monthlyBudgetCny: positiveNumber(arg(this, 'grantBudget'), '域人民币月预算', 1000000),
            monthlyTokenBudget: positiveNumber(arg(this, 'grantTokens'), '域 Token 月预算', 1000000000, true), updatedBy: Number(this.user._id), updatedAt: new Date() });
        } else {
          const settings = parseAiSettings(n => arg(this,n), 'shared', Number(this.user._id), await AiGovernance.site(), config);
          await AiGovernance.saveSite(settings);
        }
        this.response.redirect = this.url('class_summary_site_ai') + '?saved=1';
      } catch (error) { throw new ValidationError(safePublicError(error, '配置未保存')); }
    }
  }
  class AiTestHandler extends Handler {
    async post() {
      const domainId = trustedDomainId(this); const { settings, grant } = await AiGovernance.effective(domainId);
      if (grant?.source === 'disabled') throw new ForbiddenError('超级管理员已关闭本域 AI');
      if (!settings?.encryptedApiKey) throw new ValidationError('请先保存可用的主模型 Key');
      this.response.template = 'class_summary_message.html';
      try {
        const result = await managedComplete({ domainId, requestId: ClassSummaryModel.newId('connection'), purpose: '管理员连接测试',
          settings, config, maxOutputTokens: 128, prompt: { system: '你是连接测试助手，不要输出敏感信息。', user: '仅回复：连接正常' } });
        this.response.body = { title: 'AI 连接测试成功', message: `${result.route}；模型：${result.model}。用量已计入本域统计；没有发送学员数据。`, backUrl: this.url('class_summary_ai_settings') };
      } catch (error) { this.response.body = { title: 'AI 连接测试未成功', message: safePublicError(error, '模型调用失败'), backUrl: this.url('class_summary_ai_settings') }; }
    }
  }
  class PageSettingsHandler extends Handler {
    async post(){
      try {await TeachingModel.savePageSettings(parsePageSettings(n=>arg(this,n),trustedDomainId(this),Number(this.user._id)));}
      catch(error){throw new ValidationError(safePublicError(error,'页面配置未保存'));}
      this.response.redirect=this.url(arg(this,'site')==='1'&&superUser(this)?'class_summary_site_ai':'class_summary_ai_settings')+'?saved=1';
    }
  }
  ctx.Route('class_summary_page_settings','/class-summary/settings/page',PageSettingsHandler,PERM.PERM_EDIT_DOMAIN);
  ctx.Route('class_summary_ai_settings', '/class-summary/settings/ai', AiSettingsHandler, PERM.PERM_EDIT_DOMAIN);
  ctx.Route('class_summary_ai_test', '/class-summary/settings/ai/test', AiTestHandler, PERM.PERM_EDIT_DOMAIN);
  ctx.Route('class_summary_site_ai', '/class-summary/settings/site-ai', SiteAiHandler, PERM.PERM_EDIT_DOMAIN);
}
