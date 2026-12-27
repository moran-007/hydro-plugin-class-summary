import {describe,it,expect} from 'vitest';
import {completeReport} from '../src/ai-client';
import {normalizePluginConfig,DEFAULT_PLUGIN_CONFIG} from '../src/config';
import {parseAiSettings} from '../src/ai-settings-form';
import {normalizeAiCodeHabit,normalizeAiKnowledgeAssessment} from '../src/report';
import {normalizeAssessment,normalizeEvidenceRatings} from '../src/feedback-assessment';
const settings:any={domainId:'d',provider:'qwen',baseUrl:'https://example.test/v1',model:'qwen-plus',enabled:true,temperature:0.4};
const plain=()=>new Response(JSON.stringify({choices:[{message:{content:'完整正文'},finish_reason:'stop'}],usage:{prompt_tokens:12,completion_tokens:20}}),{headers:{'content-type':'application/json'}});
describe('optional output limit',()=>{
 it('defaults off and preserves values above the previous product ceiling',()=>{
  expect(DEFAULT_PLUGIN_CONFIG.maxAiOutputTokens).toBe(0);
  expect(normalizePluginConfig({maxAiOutputTokens:0}).maxAiOutputTokens).toBe(0);
  expect(normalizePluginConfig({maxAiOutputTokens:1000000}).maxAiOutputTokens).toBe(1000000);
 });
 it.each([0,undefined])('omits max_tokens entirely when disabled (%s)',async maxOutputTokens=>{
  let sent:any;
  await completeReport({settings,apiKey:'test',prompt:{system:'建议约300字',user:'事实'},timeoutMs:1000,maxOutputTokens,
   fetchImpl:async(_url,init)=>{sent=JSON.parse(String(init?.body));return plain();}});
  expect(sent).not.toHaveProperty('max_tokens');expect(sent.messages[0].content).toContain('300字');
 });
 it.each([1,1000000])('forwards the configured limit without clamping (%s)',async maxOutputTokens=>{
  let sent:any;await completeReport({settings,apiKey:'test',prompt:{system:'规则',user:'事实'},timeoutMs:1000,maxOutputTokens,
   fetchImpl:async(_url,init)=>{sent=JSON.parse(String(init?.body));return plain();}});
  expect(sent.max_tokens).toBe(maxOutputTokens);
 });
 it('saves explicit off or any positive integer from the AI settings form',()=>{
  const form:any={provider:'disabled',fallback_provider:'disabled',outputTokenLimitConfigured:'1',outputTokenLimit:'1000000'};
  expect(parseAiSettings(n=>form[n],'d',2,null,DEFAULT_PLUGIN_CONFIG).maxOutputTokens).toBe(0);
  form.outputTokenLimitEnabled='1';
  expect(parseAiSettings(n=>form[n],'d',2,null,DEFAULT_PLUGIN_CONFIG).maxOutputTokens).toBe(1000000);
  form.outputTokenLimit='1.5';expect(()=>parseAiSettings(n=>form[n],'d',2,null,DEFAULT_PLUGIN_CONFIG)).toThrow('整数');
 });
 it('retains complete valid text instead of cutting it at fixed character counts',()=>{
  const habit='变量命名清晰且保持一致的缩进。'.repeat(40)+'代码备注完整。';
  const knowledge='本堂循环结构的退出条件与题意相符。'.repeat(40)+'区间端点使用正确。';
  expect(normalizeAiCodeHabit(habit,true)).toBe(habit.slice(0,-1));
  expect(normalizeAiKnowledgeAssessment(knowledge,true)).toBe(knowledge.slice(0,-1));
  const input:any={codeSamples:[{rid:'r',pid:1}],knowledgeContext:{syllabusId:'s',outlineTopics:[{name:'循环'}]}};
  expect(normalizeAssessment({text:habit,rids:['r']},input)?.text).toBe(habit);
  expect(normalizeEvidenceRatings([{topic:'循环',score:3,reason:knowledge,rids:['r']}],input,'knowledge')[0].reason).toBe(knowledge);
 });
 it('receives a complete thinking stream, including split UTF-8 and a usage-only final event',async()=>{
  const content='完整的总结正文。'.repeat(2000);let sent:any;
  const events=[{model:'qwen-plus',choices:[{delta:{reasoning_content:'推理过程不作为正文'},index:0}]},
   {choices:[{index:0,delta:{content:content.slice(0,8)}}]}, {choices:[{index:0,delta:{content:content.slice(8)},finish_reason:'stop'}]},
   {choices:[],usage:{prompt_tokens:123,completion_tokens:23456,completion_tokens_details:{reasoning_tokens:20000}}}];
  const bytes=new TextEncoder().encode(events.map(e=>'data: '+JSON.stringify(e)+'\r\n\r\n').join('')+'data: [DONE]\n\n');
  const response=new Response(new ReadableStream({start(controller){for(let i=0;i<bytes.length;i+=127)controller.enqueue(bytes.slice(i,i+127));controller.close();}}),{headers:{'content-type':'text/event-stream'}});
  const result=await completeReport({settings:{...settings,thinkingEnabled:true},apiKey:'test',prompt:{system:'规则',user:'事实'},timeoutMs:1000,maxOutputTokens:0,
   fetchImpl:async(_url,init)=>{sent=JSON.parse(String(init?.body));return response;}});
  expect(sent).toMatchObject({enable_thinking:true,stream:true,stream_options:{include_usage:true}});expect(sent).not.toHaveProperty('max_tokens');
  expect(result.content).toBe(content);expect(result.content).not.toContain('推理过程');expect(result.completionTokens).toBe(23456);
 });
 it('distinguishes a provider-side truncation after the plugin limit is disabled',async()=>{
  await expect(completeReport({settings,apiKey:'test',prompt:{system:'',user:''},timeoutMs:1000,maxOutputTokens:0,
   fetchImpl:async()=>new Response(JSON.stringify({choices:[{finish_reason:'length',message:{content:'未完整'}}]}),{headers:{'content-type':'application/json'}})})).rejects.toThrow('本次未设置输出 Token 上限');
 });
 it('rejects an incomplete stream without accepting its partial text',async()=>{
  await expect(completeReport({settings:{...settings,thinkingEnabled:true},apiKey:'test',prompt:{system:'',user:''},timeoutMs:1000,maxOutputTokens:0,
   fetchImpl:async()=>new Response('data: '+JSON.stringify({choices:[{delta:{content:'半份正文'}}]})+'\n\n',{headers:{'content-type':'text/event-stream'}})})).rejects.toThrow('提前中断');
 });
 it('keeps usage from a final streaming truncation so failed output is still accounted for',async()=>{
  const text=[{choices:[{delta:{content:'半份正文'},finish_reason:'length'}]}, {choices:[],usage:{prompt_tokens:50,completion_tokens:6000}}].map(e=>'data: '+JSON.stringify(e)+'\n\n').join('')+'data: [DONE]\n\n';
  let error:any;try{await completeReport({settings:{...settings,thinkingEnabled:true},apiKey:'test',prompt:{system:'',user:''},timeoutMs:1000,maxOutputTokens:0,
   fetchImpl:async()=>new Response(text,{headers:{'content-type':'text/event-stream'}})});}catch(e){error=e;}
  expect(error?.billedUsage).toMatchObject({promptTokens:50,completionTokens:6000});expect(error.message).toContain('本次未设置输出 Token 上限');
 });
 it('keeps an explicit setting when an old settings form lacks the new controls',()=>{
  const old:any={provider:'disabled',fallback_provider:'disabled'};
  expect(parseAiSettings(n=>old[n],'d',2,{maxOutputTokens:0} as any,DEFAULT_PLUGIN_CONFIG).maxOutputTokens).toBe(0);
  expect(parseAiSettings(n=>old[n],'d',2,{maxOutputTokens:123456} as any,DEFAULT_PLUGIN_CONFIG).maxOutputTokens).toBe(123456);
 });
 it.each(['deepseek-flash','glm-5.2'])('honors thinking on a named custom compatible model (%s)',async model=>{
  let sent:any;await completeReport({settings:{...settings,provider:'custom',model,thinkingEnabled:true},apiKey:'test',prompt:{system:'',user:''},timeoutMs:1000,maxOutputTokens:0,
   fetchImpl:async(_url,init)=>{sent=JSON.parse(String(init?.body));return plain();}});
  expect(sent).toMatchObject({thinking:{type:'enabled'},stream:true});expect(sent).not.toHaveProperty('max_tokens');
 });
});
