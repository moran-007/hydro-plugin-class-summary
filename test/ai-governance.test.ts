import { beforeEach, describe, expect, it, vi } from 'vitest';
const m=vi.hoisted(()=>({cols:new Map<string,any>(),local:vi.fn()}));
vi.mock('hydrooj',()=>({db:{collection:(name:string)=>{const c={findOne:vi.fn(),insertOne:vi.fn(),updateOne:vi.fn(),find:vi.fn()};m.cols.set(name,c);return c;}}}));
vi.mock('../src/model',()=>({ClassSummaryModel:{getAiSettings:m.local}}));
import { AiGovernance } from '../src/ai-governance';
const coll=(n:string)=>m.cols.get('class_summary.'+n);
const rows=(items:any[])=>({sort:vi.fn().mockReturnThis(),limit:vi.fn().mockReturnThis(),toArray:vi.fn().mockResolvedValue(items)});
const entry:any={_id:'j:0',domainId:'domain-a',month:'2026-09',reservedMicros:1000,reservedTokens:200,state:'reserved'};
beforeEach(()=>{vi.resetAllMocks();for(const c of m.cols.values())c.updateOne.mockResolvedValue({modifiedCount:1});});
describe('domain allocation and atomic reservations',()=>{
 it('inherits a shared output limit until the domain explicitly disables it, without changing shared credentials',async()=>{
  coll('aiGrant').findOne.mockResolvedValue({source:'site'});coll('siteAi').findOne.mockResolvedValue({maxOutputTokens:123456,encryptedApiKey:'shared',thinkingEnabled:true});
  m.local.mockResolvedValue(null);expect((await AiGovernance.effective('a')).settings?.maxOutputTokens).toBe(123456);
  m.local.mockResolvedValue({maxOutputTokens:0,encryptedApiKey:'local'});expect((await AiGovernance.effective('a')).settings).toMatchObject({maxOutputTokens:0,encryptedApiKey:'shared',thinkingEnabled:true});
 });
 it('preserves local settings until explicitly granted',async()=>{m.local.mockResolvedValue({model:'local'});coll('aiGrant').findOne.mockResolvedValue(null);expect((await AiGovernance.effective('a')).settings?.model).toBe('local');});
 it('combines site credentials with only the requested domain budget and sampling',async()=>{
  m.local.mockResolvedValue({domainId:'a',encryptedApiKey:'local-key',maxCodeSamples:5});coll('aiGrant').findOne.mockResolvedValue({source:'site',monthlyBudgetCny:3,monthlyTokenBudget:1000});coll('siteAi').findOne.mockResolvedValue({domainId:'shared',model:'central',encryptedApiKey:'central-key',enabled:true});
  expect((await AiGovernance.effective('a')).settings).toMatchObject({domainId:'a',maxCodeSamples:5,monthlyBudgetCny:3,encryptedApiKey:'central-key'});
 });
 it('a disabled grant cannot be bypassed by local enabled',async()=>{m.local.mockResolvedValue({enabled:true});coll('aiGrant').findOne.mockResolvedValue({source:'disabled'});expect((await AiGovernance.effective('a')).settings?.enabled).toBe(false);});
 it('inherits shared generation defaults when a domain has no overrides',async()=>{
  m.local.mockResolvedValue(null);coll('aiGrant').findOne.mockResolvedValue({source:'site',monthlyBudgetCny:2,monthlyTokenBudget:3000});
  coll('siteAi').findOne.mockResolvedValue({enabled:true,generationCooldownMinutes:12,minCodeSamples:2,maxCodeSamples:10,codeSampleSelection:'recent'});
  expect((await AiGovernance.effective('a')).settings).toMatchObject({generationCooldownMinutes:12,minCodeSamples:2,maxCodeSamples:10,codeSampleSelection:'recent',monthlyBudgetCny:2});
 });
 it('keeps explicit domain overrides including zero cooldown',async()=>{
  m.local.mockResolvedValue({generationCooldownMinutes:0,minCodeSamples:1,maxCodeSamples:4,codeSampleSelection:'diagnostic'});
  coll('aiGrant').findOne.mockResolvedValue({source:'site'});coll('siteAi').findOne.mockResolvedValue({generationCooldownMinutes:12,minCodeSamples:3,maxCodeSamples:10,codeSampleSelection:'recent'});
  expect((await AiGovernance.effective('a')).settings).toMatchObject({generationCooldownMinutes:0,minCodeSamples:1,maxCodeSamples:4,codeSampleSelection:'diagnostic'});
 });
 it('a central cap overrides a locally increased cap',async()=>{m.local.mockResolvedValue({monthlyBudgetCny:9999});coll('aiGrant').findOne.mockResolvedValue({source:'local',monthlyBudgetCny:1,monthlyTokenBudget:100});expect((await AiGovernance.effective('a')).settings?.monthlyBudgetCny).toBe(1);});
 it('checks and increments the monthly bucket in the same database update',async()=>{
  await AiGovernance.reserve(entry,1,1000);const call=coll('aiBudget').updateOne.mock.calls[1];
  expect(call[0].$expr.$and).toEqual([{$lte:[{$add:['$chargedMicros',1000]},1000000]},{$lte:[{$add:['$chargedTokens',200]},1000]}]);expect(call[1].$inc).toEqual({chargedMicros:1000,chargedTokens:200});
 });
 it('rejects duplicate attempt IDs before reserving or issuing another call',async()=>{coll('aiUsage').insertOne.mockRejectedValue({code:11000});await expect(AiGovernance.reserve(entry,0,0)).rejects.toThrow('不会重复');expect(coll('aiBudget').updateOne).not.toHaveBeenCalled();});
 it('fails closed when the atomic budget predicate rejects the update',async()=>{coll('aiBudget').updateOne.mockResolvedValueOnce({modifiedCount:1}).mockResolvedValueOnce({modifiedCount:0});await expect(AiGovernance.reserve(entry,1,100)).rejects.toThrow('预算不足');});
 it('keeps uncertain reservations, settling known usage only once',async()=>{
  await AiGovernance.settle(entry,{state:'uncertain',costMicros:null});expect(coll('aiBudget').updateOne.mock.calls[0][1].$inc).toEqual({chargedMicros:0,chargedTokens:0});
  coll('aiUsage').updateOne.mockResolvedValueOnce({modifiedCount:0});await AiGovernance.settle(entry,{state:'success',costMicros:10,usage:{promptTokens:1,completionTokens:1}});expect(coll('aiBudget').updateOne).toHaveBeenCalledTimes(1);
 });
 it('prefers a domain model price and falls back to the legacy site price',async()=>{
  const at=new Date('2026-09-15T00:00:00Z');
  const domainPrice:any={_id:'domain-price',provider:'deepseek',model:'deepseek-v4-flash',scope:'domain',domainId:'domain-a',effectiveFrom:at};
  const sitePrice:any={_id:'deepseek:deepseek-v4-flash',provider:'deepseek',model:'deepseek-v4-flash',scope:'site',effectiveFrom:at};
  coll('aiModelPrice').findOne.mockResolvedValueOnce(domainPrice);
  await expect(AiGovernance.modelPrice('deepseek','deepseek-v4-flash',at,'domain-a')).resolves.toBe(domainPrice);
  expect(coll('aiModelPrice').findOne.mock.calls[0][0]._id).not.toBe(sitePrice._id);
  coll('aiModelPrice').findOne.mockReset().mockResolvedValueOnce(null).mockResolvedValueOnce(sitePrice);
  await expect(AiGovernance.modelPrice('deepseek','deepseek-v4-flash',at,'domain-a')).resolves.toBe(sitePrice);
  expect(coll('aiModelPrice').findOne).toHaveBeenLastCalledWith({_id:sitePrice._id,effectiveFrom:{$lte:at}});
 });
 it('never applies a unified price to custom endpoints',async()=>{
  await expect(AiGovernance.modelPrice('custom','same-model',new Date(),'domain-a')).resolves.toBeNull();
  expect(coll('aiModelPrice').findOne).not.toHaveBeenCalled();
 });
 it('keeps stored prices and revision history isolated by exact scope',async()=>{
  coll('aiModelPrice').find.mockReturnValue(rows([]));coll('aiPriceRevision').find.mockReturnValue(rows([]));
  await AiGovernance.modelPrices();
  expect(coll('aiModelPrice').find).toHaveBeenLastCalledWith({provider:{$nin:['custom','disabled']},domainId:{$exists:false}});
  await AiGovernance.modelPrices('domain-a');
  expect(coll('aiModelPrice').find).toHaveBeenLastCalledWith({provider:{$nin:['custom','disabled']},domainId:'domain-a'});
  await AiGovernance.priceRevisions();
  expect(coll('aiPriceRevision').find).toHaveBeenLastCalledWith({provider:{$nin:['custom','disabled']},domainId:{$exists:false}});
  await AiGovernance.priceRevisions('domain-a');
  expect(coll('aiPriceRevision').find).toHaveBeenLastCalledWith({provider:{$nin:['custom','disabled']},domainId:'domain-a'});
 });
 it('records a future-only unified price revision without touching old usage',async()=>{
  const result=await AiGovernance.saveModelPrice('deepseek','deepseek-v4-flash',{input:3,output:9,cachedInput:.1},'future',7);
  expect(result.revision).toMatchObject({mode:'future',status:'complete',recalculatedRecords:0});
  expect(coll('aiModelPrice').updateOne).toHaveBeenCalledWith({_id:'deepseek:deepseek-v4-flash'},expect.objectContaining({$set:expect.objectContaining({revisionId:expect.any(String),scope:'site',updatedBy:7})}),{upsert:true});
  expect(coll('aiUsage').find).not.toHaveBeenCalled();expect(coll('aiPriceRevision').insertOne).toHaveBeenCalledTimes(1);
 });
 it('stores each domain price independently from the legacy site record',async()=>{
  await AiGovernance.saveModelPrice('deepseek','deepseek-v4-flash',{input:4,output:10},'future',7,'domain-a');
  await AiGovernance.saveModelPrice('deepseek','deepseek-v4-flash',{input:5,output:11},'future',8,'domain-b');
  const [first,second]=coll('aiModelPrice').updateOne.mock.calls;
  expect(first[0]._id).not.toBe('deepseek:deepseek-v4-flash');expect(second[0]._id).not.toBe(first[0]._id);
  expect(first[1].$set).toMatchObject({provider:'deepseek',model:'deepseek-v4-flash',scope:'domain',domainId:'domain-a',updatedBy:7});
  expect(second[1].$set).toMatchObject({scope:'domain',domainId:'domain-b',updatedBy:8});
  expect(coll('aiPriceRevision').insertOne.mock.calls[0][0]).toMatchObject({scope:'domain',domainId:'domain-a'});
  expect(coll('aiPriceRevision').insertOne.mock.calls[1][0]).toMatchObject({scope:'domain',domainId:'domain-b'});
 });
 it('limits a domain-wide historical reconciliation to that domain',async()=>{
  coll('aiUsage').find.mockReturnValue([{...entry,provider:'deepseek',model:'deepseek-v4-flash',state:'success',usage:{promptTokens:10,completionTokens:2}}]);
  await AiGovernance.saveModelPrice('deepseek','deepseek-v4-flash',{input:3,output:9},'all',7,'domain-a');
  expect(coll('aiUsage').find.mock.calls[0][0]).toMatchObject({domainId:'domain-a',provider:'deepseek',model:'deepseek-v4-flash'});
  expect(coll('aiUsage').updateOne.mock.calls[0][1].$set).toMatchObject({priceScope:'domain'});
 });
 it('recalculates all reviewable history and adjusts its monthly budget bucket',async()=>{
  coll('aiUsage').find.mockReturnValue([
   {...entry,provider:'deepseek',model:'deepseek-v4-flash',state:'success',costMicros:null,usage:{promptTokens:10,completionTokens:2}},
   {...entry,_id:'j:1',provider:'deepseek',model:'deepseek-v4-flash',state:'uncertain'},
  ]);
  const result=await AiGovernance.saveModelPrice('deepseek','deepseek-v4-flash',{input:3,output:9,cachedInput:.1},'all',7);
  expect(coll('aiUsage').find.mock.calls[0][0]).toMatchObject({provider:'deepseek',model:'deepseek-v4-flash',priceScope:{$ne:'domain'},scope:{$ne:'domain'},pricingDomainId:{$exists:false}});
  expect(result.revision).toMatchObject({reviewedRecords:2,recalculatedRecords:1,skippedRecords:1});
  expect(coll('aiUsage').updateOne.mock.calls[0][1].$set).toMatchObject({costMicros:48,reconciledBy:7,priceScope:'site',price:{label:'全站统一价目表'}});
  expect(coll('aiBudget').updateOne.mock.calls.at(-1)[1].$inc).toEqual({chargedMicros:-952});
 });
 it('reconciles history without conflicting budget update paths',async()=>{
  coll('aiUsage').find.mockReturnValue([
   {...entry,provider:'qwen',model:'qwen-flash',state:'success',costMicros:null,usage:{promptTokens:10,completionTokens:2}},
  ]);
  coll('aiBudget').updateOne.mockImplementation(async(_query:any,update:any)=>{
   const inserted=Object.keys(update.$setOnInsert||{});const incremented=new Set(Object.keys(update.$inc||{}));
   const conflict=inserted.find((path)=>incremented.has(path));
   if(conflict)throw new Error(`Updating the path '${conflict}' would create a conflict at '${conflict}'`);
   return {modifiedCount:1};
  });
  const result=await AiGovernance.saveModelPrice('qwen','qwen-flash',{input:1.2,output:12,cachedInput:.1},'all',2);
  expect(result.revision).toMatchObject({status:'complete',reviewedRecords:1,recalculatedRecords:1});
  expect(coll('aiBudget').updateOne.mock.calls[0][1]).toEqual({$setOnInsert:{domainId:'domain-a',month:'2026-09',chargedMicros:0,chargedTokens:0}});
  expect(coll('aiBudget').updateOne.mock.calls[1][1]).toEqual({$inc:{chargedMicros:-964}});
 });
});
