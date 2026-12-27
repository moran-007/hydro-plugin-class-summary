import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ collections: new Map<string, any>() }));

vi.mock('hydrooj', () => {
  class Handler {}
  class ForbiddenError extends Error {}
  class ValidationError extends Error {}
  return {
    Handler, ForbiddenError, ValidationError, PERM: {}, PRIV: {}, DomainModel: {}, nanoid: () => 'id',
    db: { collection(name: string) {
      if (!mocks.collections.has(name)) mocks.collections.set(name, {
        find: vi.fn(), aggregate: vi.fn(), findOne: vi.fn(), updateOne: vi.fn(), insertOne: vi.fn(),
      });
      return mocks.collections.get(name);
    } },
  };
});

import { canPriceModel, discoverPricingModels, mergePricingModels } from '../src/ai-http';

const collection = (name: string) => mocks.collections.get(`class_summary.${name}`);
const findRows = (rows: any[]) => ({
  project: vi.fn().mockReturnThis(), limit: vi.fn().mockReturnThis(), toArray: vi.fn().mockResolvedValue(rows),
});

beforeEach(() => {
  vi.clearAllMocks();
  collection('aiSettings').find.mockReturnValue(findRows([]));
  collection('aiUsage').aggregate.mockReturnValue({ toArray: vi.fn().mockResolvedValue([]) });
});

describe('AI pricing model discovery', () => {
  it('shows only the current main and fallback models, including uncommon model ids', async () => {
    collection('aiSettings').find.mockReturnValue(findRows([
      { provider: 'custom', model: 'local-model', pricing: { input: 1, output: 2 },
        fallback: { provider: 'qwen', model: 'qwen-preview' } },
    ]));
    collection('aiUsage').aggregate.mockReturnValue({ toArray: vi.fn().mockResolvedValue([
      { provider: 'zhipu', model: 'glm-historical' },
      { provider: 'deepseek', model: 'deepseek-v4-flash-0731' },
    ]) });

    const models = await discoverPricingModels(
      { provider: 'deepseek', model: 'deepseek-current-uncommon', fallback: { provider: 'qwen', model: 'qwen-current-preview' } } as any,
      [{ provider: 'custom', model: 'retired-model', pricing: { input: 3, output: 4 } }],
    );

    expect(models.map(({ provider, model }) => `${provider}/${model}`)).toEqual([
      'deepseek/deepseek-current-uncommon', 'qwen/qwen-current-preview',
    ]);
    expect(collection('aiSettings').find).not.toHaveBeenCalled();
    expect(collection('aiUsage').aggregate).not.toHaveBeenCalled();
  });

  it('keeps a configured price when the same model is also present in unpriced usage', () => {
    expect(mergePricingModels([
      { provider: 'deepseek', model: 'deepseek-v4-flash-0731' },
      { provider: 'deepseek', model: 'deepseek-v4-flash-0731', pricing: { input: 3, output: 9 } },
    ])).toEqual([{ provider: 'deepseek', model: 'deepseek-v4-flash-0731', pricing: { input: 3, output: 9 } }]);
  });

  it('deduplicates official models and keeps each current custom endpoint visible by Base URL', async () => {
    await expect(discoverPricingModels({
      provider: 'deepseek', model: 'same-current-model',
      fallback: { provider: 'deepseek', model: 'same-current-model' },
    } as any)).resolves.toEqual([{ provider: 'deepseek', model: 'same-current-model' }]);
    await expect(discoverPricingModels({
      provider: 'custom', baseUrl: 'https://custom-main.example/v1', model: 'private-current-model', pricing: { input: 2, output: 6 },
      fallback: { provider: 'custom', baseUrl: 'https://custom-fallback.example/v1', model: 'private-current-model', pricing: { input: 3, output: 8 } },
    } as any)).resolves.toEqual([
      { provider: 'custom', baseUrl: 'https://custom-fallback.example/v1', model: 'private-current-model', pricing: { input: 3, output: 8 } },
      { provider: 'custom', baseUrl: 'https://custom-main.example/v1', model: 'private-current-model', pricing: { input: 2, output: 6 } },
    ]);
  });

  it('does not expose stored prices from this or another domain when the model is no longer current', async () => {
    const models = await discoverPricingModels({ provider: 'deepseek', model: 'domain-model' } as any, [
      { provider: 'deepseek', model: 'other-domain-only', domainId: 'domain-b' },
      { provider: 'deepseek', model: 'local-domain-price', domainId: 'domain-a' },
      { provider: 'deepseek', model: 'inherited-site-price' },
    ], 'domain-a');
    expect(models.map(item => item.model)).not.toContain('other-domain-only');
    expect(models.map(item => item.model)).toEqual(['domain-model']);
    expect(collection('aiSettings').find).not.toHaveBeenCalled();
    expect(collection('aiUsage').aggregate).not.toHaveBeenCalled();
  });

  it('allows only exact current models, not inactive catalog or posted model ids', () => {
    const discovered = [{ provider: 'deepseek', model: 'deepseek-v4-flash-0731' }];
    expect(canPriceModel('deepseek', 'deepseek-v4-flash', [])).toBe(false);
    expect(canPriceModel('deepseek', 'deepseek-v4-flash-0731', discovered)).toBe(true);
    // Custom endpoints can share a model name while pointing at different
    // Base URLs, so they must retain endpoint-level pricing and never enter
    // the provider/model-keyed unified table.
    expect(canPriceModel('custom', 'same-name-at-another-url', [
      { provider: 'custom', model: 'same-name-at-another-url' },
    ])).toBe(false);
    expect(canPriceModel('deepseek', 'invented-by-post', discovered)).toBe(false);
    expect(canPriceModel('deepseek\nforged', 'deepseek-v4-flash-0731', discovered)).toBe(false);
  });
});
