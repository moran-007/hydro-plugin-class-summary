import { beforeEach, describe, expect, it, vi } from 'vitest';
const m=vi.hoisted(()=>({reserve:vi.fn(),settle:vi.fn(),complete:vi.fn(),modelPrice:vi.fn()}));
vi.mock('../src/ai-governance',()=>({AiGovernance:{month:()=> '2026-09',reserve:m.reserve,settle:m.settle,modelPrice:m.modelPrice}}));
vi.mock('../src/ai-client',async()=>({...await vi.importActual('../src/ai-client'),completeReport:m.complete}));
import { managedComplete } from '../src/managed-ai';
import { AiRequestError } from '../src/ai-client';
import { DEFAULT_PLUGIN_CONFIG } from '../src/config';
import { encryptApiKey } from '../src/credentials';
const config={...DEFAULT_PLUGIN_CONFIG,credentialEncryptionSecret:'a-secret-for-unit-tests-only-long'};
const endpoint:any={provider:'deepseek',model:'deepseek-v4-flash',baseUrl:'https://api.deepseek.com',encryptedApiKey:encryptApiKey('fake-unit-key',config.credentialEncryptionSecret)};
const args:any={domainId:'d1',requestId:'job',purpose:'unit',settings:{...endpoint,enabled:true,fallback:{...endpoint,model:'deepseek-v4-pro'}},config,prompt:{system:'规则',user:'事实'}};
const result={content:'ok',model:'mock',billedUsage:{promptTokens:100,completionTokens:10}};
beforeEach(()=>{vi.resetAllMocks();m.reserve.mockResolvedValue(undefined);m.settle.mockResolvedValue(undefined);m.modelPrice.mockResolvedValue(null);});
describe('managed primary / fallback budget',()=>{
 it('honors explicit off over a legacy global cap, with the same behavior on fallback',async()=>{
  m.complete.mockRejectedValueOnce(new Error('主模型失败')).mockResolvedValueOnce(result);
  await managedComplete({...args,config:{...config,maxAiOutputTokens:8000},settings:{...args.settings,maxOutputTokens:0}});
  expect(m.complete.mock.calls.map(c=>c[0].maxOutputTokens)).toEqual([0,0]);
  expect(m.reserve.mock.calls[0][0].reservedTokens).toBeGreaterThan(10000);
 });
 it('does not call fallback after primary success',async()=>{m.complete.mockResolvedValue(result);await managedComplete(args);expect(m.complete).toHaveBeenCalledTimes(1);expect(m.settle.mock.calls[0][1].state).toBe('success');});
 it('uses exactly one fallback and records both attempts independently',async()=>{m.complete.mockRejectedValueOnce(new AiRequestError('401',undefined,401)).mockResolvedValueOnce(result);const r=await managedComplete(args);expect(r.route).toContain('备用模型成功');expect(m.reserve.mock.calls.map(c=>c[0]._id)).toEqual(['job:0','job:1']);expect(m.settle.mock.calls[0][1].costMicros).toBe(0);});
 it('retains timeout reservation and unknown cost rather than claiming free',async()=>{m.complete.mockRejectedValueOnce(new Error('超时')).mockResolvedValueOnce(result);const r=await managedComplete(args);expect(r.estimatedCostCny).toBeUndefined();expect(m.settle.mock.calls[0][1].state).toBe('uncertain');});
 it('does not call any model on a denied budget',async()=>{m.reserve.mockRejectedValue(new Error('预算不足'));await expect(managedComplete(args)).rejects.toThrow('预算不足');expect(m.complete).not.toHaveBeenCalled();});
 it('does not bypass an amount cap for an unknown priced model',async()=>{await expect(managedComplete({...args,settings:{...args.settings,model:'unknown',monthlyBudgetCny:1}})).rejects.toThrow('没有已核验单价');expect(m.complete).not.toHaveBeenCalled();});
 it('records tokens from rejected content and tries fallback',async()=>{m.complete.mockResolvedValueOnce({...result,content:'bad'}).mockResolvedValueOnce(result);await managedComplete({...args,validate:(s:string)=>{if(s==='bad')throw new Error('校验失败');}});expect(m.settle.mock.calls[0][1].usage.promptTokens).toBe(100);expect(m.complete).toHaveBeenCalledTimes(2);});
 it('uses the unified model-price revision for reservations and settled cost',async()=>{m.modelPrice.mockResolvedValue({pricing:{input:1,output:2,cachedInput:0.5},effectiveFrom:new Date('2026-09-15T00:00:00Z'),revisionId:'price-v1',scope:'site'});m.complete.mockResolvedValue(result);await managedComplete(args);expect(m.reserve.mock.calls[0][0]).toMatchObject({priceRevisionId:'price-v1',priceScope:'site',scope:'site'});expect(m.settle.mock.calls[0][1]).toMatchObject({costMicros:120,price:{label:'全站统一价目表'}});});
 it('uses a domain price for a dynamically discovered preset-provider model and records its scope',async()=>{
  const dynamicArgs={...args,settings:{...args.settings,model:'deepseek-v4-flash-0731',fallback:undefined}};
  m.modelPrice.mockResolvedValue({pricing:{input:1,output:2,cachedInput:0.5},effectiveFrom:new Date('2026-09-15T00:00:00Z'),revisionId:'domain-price-v1',scope:'domain',domainId:'d1'});
  m.complete.mockResolvedValue(result);await managedComplete(dynamicArgs);
  expect(m.modelPrice).toHaveBeenCalledWith('deepseek','deepseek-v4-flash-0731',expect.any(Date),'d1');
  expect(m.reserve.mock.calls[0][0]).toMatchObject({domainId:'d1',model:'deepseek-v4-flash-0731',priceRevisionId:'domain-price-v1',priceScope:'domain',scope:'domain',pricingDomainId:'d1'});
  expect(m.settle.mock.calls[0][1]).toMatchObject({price:{label:'本域管理员价目表'}});
 });
 it('does not apply a unified preset price to a legacy private Base URL',async()=>{
  const privateEndpoint={...endpoint,baseUrl:'https://private.example/v1',pricing:undefined};
  m.modelPrice.mockResolvedValue({pricing:{input:1,output:2},effectiveFrom:new Date('2026-09-15T00:00:00Z'),revisionId:'site-price-v1',scope:'site'});
  m.complete.mockResolvedValue(result);
  await managedComplete({...args,settings:{...args.settings,...privateEndpoint,monthlyBudgetCny:0}});
  expect(m.modelPrice).not.toHaveBeenCalled();
  expect(m.reserve.mock.calls[0][0].priceRevisionId).toBeUndefined();
 });
 it('keeps pricing local to each custom endpoint even when model names match',async()=>{
  const customSettings={...args.settings,provider:'custom',baseUrl:'https://custom-a.example/v1',model:'shared-name',pricing:{input:7,output:11},fallback:undefined};
  m.modelPrice.mockResolvedValue({pricing:{input:1,output:2},effectiveFrom:new Date('2026-09-15T00:00:00Z'),revisionId:'wrong-shared-price',scope:'domain',domainId:'d1'});
  m.complete.mockResolvedValue(result);
  await managedComplete({...args,settings:customSettings});
  expect(m.modelPrice).not.toHaveBeenCalled();
  expect(m.settle.mock.calls[0][1]).toMatchObject({costMicros:810,price:{input:7,output:11,label:'管理员自定义参考价'}});
 });
 it('stops after two failures',async()=>{m.complete.mockRejectedValue(new Error('异常'));await expect(managedComplete(args)).rejects.toThrow('主备模型均未成功');expect(m.complete).toHaveBeenCalledTimes(2);});
});
