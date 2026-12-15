import test from 'node:test';
import assert from 'node:assert/strict';
import {auxEnabled,normalizeAuxConfig,normalizeAuxUrl,validateAuxConfig,selectAuxContext,parseAuxPlan,requestAuxPlan,hasAuxNoDice,markAuxNoDice,prepareAuxWithoutDice} from './auxiliary.js';
const config={url:'https://aux.example.test/v1',model:'helper'};
const rpg={type:'function',function:{name:'rpg_roll'}},other={type:'function',function:{name:'world'}};
test('independent mode opt-in and config whitelist',()=>{
 assert.equal(auxEnabled({}),false);assert.equal(auxEnabled({auxMode:true,fastMode:false}),true);
 const c=normalizeAuxConfig({...config,key:'secret',recent:500,maxChars:5});
 assert.equal(c.key,undefined);assert.equal(c.recent,50);assert.equal(c.maxChars,2000);assert.equal(c.fallback,true);
});
test('URL normalization, explicit HTTP and credential validation',()=>{
 assert.equal(normalizeAuxUrl('https://aux.example.test/v1/chat/completions/'),'https://aux.example.test/v1');
 assert.throws(()=>normalizeAuxUrl('http://aux.example.test/v1'),/HTTP/);
 assert.equal(normalizeAuxUrl('http://aux.example.test/v1',true),'http://aux.example.test/v1');
 assert.equal(normalizeAuxUrl('http://127.0.0.1:8000/v1'),'http://127.0.0.1:8000/v1');
 assert.throws(()=>normalizeAuxUrl('https://name:secret@aux.example.test/v1'),/HTTP/);
 assert.throws(()=>validateAuxConfig(config,''),/API Key/);
});
test('JSON planner validates bounds and rejects invented rolls or instructions',()=>{
 assert.deepEqual(parseAuxPlan('{"dice":[]}'),[]);
 const d={purpose:'命中',sides:20,count:1};
 assert.deepEqual(parseAuxPlan('\x60\x60\x60json\n'+JSON.stringify({dice:[d]})+'\n\x60\x60\x60'),[d]);
 assert.throws(()=>parseAuxPlan(JSON.stringify({dice:[{...d,rolls:[20]}]})),/无效字段/);
 assert.throws(()=>parseAuxPlan(JSON.stringify({dice:[{...d,count:101}]})),/不符合/);
 assert.throws(()=>parseAuxPlan(JSON.stringify({dice:[d,d]})),/不符合/);
});
test('selected context sends active rules and recent text without images or old RPG result',()=>{
 const m=[{role:'system',content:'属性公式与世界书'},{role:'user',content:'早期内容'},
 {role:'assistant',tool_calls:[{id:'r1',type:'function',function:{name:'rpg_roll'}}]},{role:'tool',tool_call_id:'r1',content:'旧骰点18'},
 {role:'assistant',content:[{type:'text',text:'当前HP100'},{type:'image_url',image_url:{url:'private-image'}}]},
 {role:'user',content:'攻击'}];
 const p=selectAuxContext(m,{recent:2,maxChars:2000,rules:'命中用D20'},'攻击');
 const data=JSON.parse(p.messages[1].content),s=JSON.stringify(data);
 assert.match(s,/属性公式/);assert.match(s,/HP100/);assert.match(s,/命中用D20/);
 assert.doesNotMatch(s,/旧骰点18|private-image|早期内容/);assert.equal(data.currentAction,'攻击');
});
test('independent request routes via existing ST backend with only request-local authorization',async()=>{
 let body;const r=await requestAuxPlan({config,key:'aux-secret',messages:[{role:'user',content:'test'}],getHeaders:()=>({'Content-Type':'application/json'}),fetchImpl:async(url,options)=>{
 assert.equal(url,'/api/backends/chat-completions/generate');body=JSON.parse(options.body);
 return {ok:true,json:async()=>({choices:[{finish_reason:'stop',message:{content:'{"dice":[]}'}}],usage:{prompt_tokens:40,completion_tokens:5}})};
 }});
 assert.equal(body.custom_url,config.url);assert.equal(body.model,'helper');assert.equal(body.chat_completion_source,'custom');assert.equal(JSON.parse(body.custom_include_headers).Authorization,'Bearer aux-secret');
 assert.equal(body.tools,undefined);assert.equal(body.tool_choice,undefined);assert.doesNotMatch(JSON.stringify(body.messages),/aux-secret/);
 assert.deepEqual(r,{dice:[],usage:{input:40,output:5}});
});
test('provider errors do not expose secrets',async()=>{
 await assert.rejects(requestAuxPlan({config,key:'secret',messages:[],getHeaders:()=>({}),fetchImpl:async()=>{throw Error('secret raw provider error');}}),/^Error: 辅助模型网络或响应格式错误$/);
});
test('no-dice decisions are cached without modifying prior fixed rolls',()=>{
 const m={enabled:true,turns:[{key:'old',batches:[{batch:1,dice:[]}]}]};
 const n=markAuxNoDice(m,'new');assert.equal(hasAuxNoDice(n,'new'),true);assert.equal(m.turns.length,1);
 assert.equal(markAuxNoDice(n,'new'),n);assert.equal(markAuxNoDice(m,'old'),m);
});
test('no dice request removes RPG tool but retains other tools and main dialogue',()=>{
 const r={messages:[{role:'user',content:'闲聊'}],tools:[rpg,other],tool_choice:'required'};
 const s=prepareAuxWithoutDice(r,undefined,'none');
 assert.equal(s.removed,true);assert.deepEqual(r.tools,[other]);assert.equal(r.tool_choice,'auto');assert.match(r.messages.at(-1).content,/无需投骰/);
 assert.equal(r.messages[0].content,'闲聊');
});
test('no dice custom request keeps user exclusions and removes tool fields',()=>{
 const r={messages:[{role:'user',content:'闲聊'}],tools:[rpg],tool_choice:'required',custom_exclude_body:'- top_p'};
 prepareAuxWithoutDice(r,undefined,'none');assert.equal(r.tools,undefined);assert.equal(r.tool_choice,undefined);
 assert.deepEqual(JSON.parse(r.custom_exclude_body),['top_p','tools','tool_choice']);
});
test('background request does not inject RPG instruction',()=>{
 const r={messages:[{role:'user',content:'摘要'}],tools:[rpg]};prepareAuxWithoutDice(r,undefined,'background');assert.equal(r.messages.length,1);assert.equal(r.tools,undefined);
});
