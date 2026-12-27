import { describe, expect, it } from 'vitest';
import { AI_CATALOG, referencePrice, usageCostMicros, usageFromPayload, reservationFor } from '../src/ai-catalog';
import { parseEndpoint, publicEndpoint, parseAiSettings } from '../src/ai-settings-form';
import { DEFAULT_PLUGIN_CONFIG } from '../src/config';
const peak = new Date('2026-09-03T02:00:00Z'), off = new Date('2026-09-03T13:00:00Z');
const deep: any = { provider: 'deepseek', baseUrl: 'https://api.deepseek.com', model: 'deepseek-v4-flash' };
const config = { ...DEFAULT_PLUGIN_CONFIG, credentialEncryptionSecret: 'test-secret-long-enough-for-encryption' };
describe('official pricing and units', () => {
 it('gives every preset model an explicit editable price suggestion', () => {
  const models = AI_CATALOG.filter(provider => provider.id !== 'custom').flatMap(provider => provider.models);
  expect(models).toHaveLength(9);
  expect(models.every(model => Number.isFinite(model.suggestedPrice.input) && Number.isFinite(model.suggestedPrice.output))).toBe(true);
 });
 it('uses CNY per million, separating peak, cache and output', () => {
  expect(usageCostMicros({promptTokens:1000000,completionTokens:1000000},referencePrice(deep,1e6,1e6,peak))).toBe(12000000);
  expect(usageCostMicros({promptTokens:1000000,completionTokens:0,cachedTokens:1000000},referencePrice(deep,1e6,0,peak))).toBe(100000);
  expect(referencePrice(deep,100,100,off)?.input).toBe(1.5);
 });
 it('prices Qwen by input band and thinking rather than a universal flat price', () => {
  const q: any = {provider:'qwen',baseUrl:'https://dashscope.aliyuncs.com/compatible-mode/v1',model:'qwen-plus'};
  expect(referencePrice(q,128000,100)?.output).toBe(2);
  expect(referencePrice(q,128001,100)?.output).toBe(20);
  expect(referencePrice({...q,thinkingEnabled:true},128000,100)?.output).toBe(8);
 });
 it('never treats unknown endpoints as officially priced or free', () => {
  expect(referencePrice({...deep,baseUrl:'https://other.example'},10,10)).toBeNull();
  expect(referencePrice({...deep,model:'unknown'},10,10)).toBeNull();
  expect(usageCostMicros({promptTokens:1,completionTokens:2},null)).toBeNull();
 });
 it('handles zero usage and absence distinctly and reserves conservatively', () => {
  expect(usageFromPayload({usage:{prompt_tokens:0,completion_tokens:0}})?.totalTokens).toBe(0);
  expect(usageFromPayload({usage:{prompt_tokens:1}})).toBeUndefined();
  const r = reservationFor(deep,{system:'规则',user:'事实'},128,off);
  expect(r.costMicros).toBe(r.usage.promptTokens*3+128*9);
 });
});
describe('safe settings form', () => {
 it('enforces preset URL and never returns an encrypted or clear key', () => {
  const form:any = {provider:'deepseek',baseUrl:'https://evil.example',model:'deepseek-v4-flash',apiKey:'test-only-key'};
  const result = parseEndpoint(n=>form[n],'',undefined,config);
  expect(result.baseUrl).toBe(deep.baseUrl);
  expect(publicEndpoint(result).keyConfigured).toBe(true);
  expect(JSON.stringify(publicEndpoint(result))).not.toMatch(/encryptedApiKey|test-only-key|v1:/);
 });
 it('requires a new key when changing provider or host', () => {
  expect(()=>parseEndpoint(n=>({provider:'custom',baseUrl:'https://new.example',model:'x'} as any)[n],'',{...deep,encryptedApiKey:'old'},config)).toThrow('更换');
 });
 it('rejects implicit zero prices and incomplete fallback', () => {
  const values:any = {provider:'deepseek',model:'deepseek-v4-flash',customPrice:'on'};
  expect(()=>parseEndpoint(n=>values[n],'',undefined,config)).toThrow('统一价目表');
  const custom:any = {provider:'custom',baseUrl:'https://example.test',model:'private-model',customPrice:'on'};
  expect(()=>parseEndpoint(n=>custom[n],'',undefined,config)).toThrow('明确填写');
  expect(()=>parseAiSettings(n=>({provider:'disabled',fallback_provider:'deepseek',fallback_model:'deepseek-v4-flash'} as any)[n],'d',2,null,config)).toThrow('备用模型 Key');
 });
});
