import test from 'node:test';
import assert from 'node:assert/strict';
import {prepareFastRequest,stripRpgPairs,hiddenCardIndices,privatizeDiceCard} from './fast.js';
import {createRollService} from './dice.js';
const user={is_user:true,mes:'攻击'},narrative={is_user:false,mes:'剧情'};
const batch={batch:1,dice:[{purpose:'命中',sides:20,count:1,rolls:[18]},{purpose:'伤害',sides:8,count:1,rolls:[8]}]};
const result=JSON.stringify({ok:true,...batch,replayed:false});
const rpg={type:'function',function:{name:'rpg_roll',description:'dice',parameters:{type:'object',properties:{batch:{minimum:1,maximum:32}}}}};
const other={type:'function',function:{name:'world'}};
const call=(id,name='rpg_roll')=>({id,type:'function',function:{name,arguments:'{}'}});
const tool=(id,content=result)=>({role:'tool',tool_call_id:id,content});
const pair=(id)=>[{role:'assistant',tool_calls:[call(id)]},tool(id)];
const card=(id)=>({is_system:true,mes:'raw JSON',extra:{tool_invocations:[{id,name:'rpg_roll',parameters:'{}',result,error:false}]}});
test('first request permits one batch and does not force a roll',()=>{
 const req={messages:[{role:'user',content:'攻击'}],tools:[rpg],tool_choice:'required'};
 const s=prepareFastRequest(req,[user],[]);
 assert.equal(s.phase,'planning');assert.equal(req.tool_choice,'auto');assert.equal(req.tools[0].function.parameters.properties.batch.maximum,1);
 assert.equal(rpg.function.parameters.properties.batch.maximum,32);
});
test('first successful roll goes directly to text with no tool calls, preserves exclusions',()=>{
 const req={messages:[{role:'user',content:'攻击'},...pair('now')],tools:[rpg],tool_choice:'required',custom_include_body:'tool_choice: auto',custom_exclude_body:'- top_p'};
 const s=prepareFastRequest(req,[user,card('now')],[batch]);
 assert.equal(s.phase,'settling');assert.equal(req.tools,undefined);assert.equal(req.tool_choice,undefined);
 assert.deepEqual(JSON.parse(req.custom_exclude_body),['top_p','tools','tool_choice']);
 assert.equal(req.messages.length,2);assert.match(req.messages[1].content,/命中: 1D20=18/);assert.match(req.messages[1].content,/伤害: 1D8=8/);
});
test('prior dice absent even if both old and current pairs exist; narrative retained',()=>{
 const req={messages:[...pair('old'),{role:'assistant',content:'剧情'},{role:'user',content:'新行动'}],tools:[rpg]};
 prepareFastRequest(req,[user,card('old'),narrative,user],[]);
 assert.equal(req.messages.some(m=>m.role==='tool'),false);assert.equal(req.messages[0].content,'剧情');assert.equal(req.messages.some(m=>String(m.content).includes('1D20=18')),false);
});
test('mixing dice and world tool preserves the other call and result',()=>{
 const msgs=[{role:'assistant',tool_calls:[call('dice'),call('world','world')]},tool('dice'),tool('world','世界信息')];
 const req={messages:msgs,tools:[rpg,other],tool_choice:'required'};
 const s=prepareFastRequest(req,[user,card('dice')],[batch]);
 assert.equal(s.removed,true);assert.deepEqual(req.tools,[other]);assert.equal(req.tool_choice,'auto');
 assert.deepEqual(req.messages[0].tool_calls,[call('world','world')]);assert.equal(req.messages[1].content,'世界信息');assert.match(req.messages[2].content,/1D20=18/);
 assert.equal(msgs[0].tool_calls.length,2);
});
test('incomplete pairs remain intact; unsuccessful current result can be corrected',()=>{
 const incomplete=[{role:'assistant',tool_calls:[call('a')]}];assert.equal(stripRpgPairs(incomplete).unresolved,true);
 const req={messages:pair('a'),tools:[rpg]};prepareFastRequest(req,[user,card('a')],[]);
 assert.equal(req.messages.some(m=>m.role==='tool'),true);
});
test('verified new tool card reduced to hidden placeholder before saving; ledger still injects result',()=>{
 const c=card('x'),chat=[user,c],inv=c.extra.tool_invocations;
 assert.equal(privatizeDiceCard(chat,inv,[batch]),1);assert.equal(chat.length,2);assert.equal(c.extra.tool_invocations,undefined);
 assert.equal(c.mes,'RPG：内部判定已完成');assert.deepEqual(hiddenCardIndices(chat),[1]);assert.equal(inv[0].result,result);
 const req={messages:[{role:'user',content:'攻击'}],tools:[rpg]};
 assert.equal(prepareFastRequest(req,chat,[batch]).removed,true);assert.match(req.messages.at(-1).content,/1D20=18/);
});
test('mixed stored card retains other tool; mismatch is never redacted',()=>{
 const c=card('x');c.extra.tool_invocations.push({id:'world',name:'world',result:'世界'});const inv=c.extra.tool_invocations;
 assert.equal(privatizeDiceCard([user,c],inv,[batch],v=>v[0].result),1);assert.equal(c.mes,'世界');assert.equal(c.extra.tool_invocations[0].name,'world');assert.deepEqual(hiddenCardIndices([user,c]),[]);
 const wrong=card('bad');assert.equal(privatizeDiceCard([user,wrong],wrong.extra.tool_invocations,[{...batch,dice:[{purpose:'命中',sides:20,count:1,rolls:[2]}]}]),0);
});
test('quiet request never injects current dice',()=>{
 const req={type:'quiet',messages:[{role:'user',content:'摘要'}],tools:[]};prepareFastRequest(req,[user],[batch]);assert.equal(req.messages.length,1);
});
test('fast service cannot roll a second batch, but existing first batch stays fixed',async()=>{
 const c={chatMetadata:{m:{enabled:true,poolMode:false,turns:[]}},turn:'one'};let draws=0;
 const service=createRollService({context:()=>c,read:c=>c.chatMetadata.m,persist:async(c,m)=>{c.chatMetadata.m=m},hasChat:()=>true,turnKey:c=>c.turn,rng:()=>++draws,singleBatch:()=>true});
 const a={batch:1,dice:[{purpose:'命中',sides:20,count:1}]};
 assert.equal(JSON.parse(await service.roll(a)).ok,true);
 assert.equal(JSON.parse(await service.roll({batch:2,dice:[{purpose:'新',sides:20,count:1}]})).ok,false);
 assert.equal(JSON.parse(await service.roll(a)).replayed,true);assert.equal(draws,1);
});
