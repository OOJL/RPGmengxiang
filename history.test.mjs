import test from 'node:test';
import assert from 'node:assert/strict';
import {oldRpgBlocks,compactRpgHistory,prepareRpgRequest,addExclusions} from './history.js';
const user={is_user:true,mes:'行动'},narrative={is_user:false,mes:'剧情结算'};
const res=(batch=1,replayed=false,roll=11)=>({ok:true,batch,dice:[{purpose:'智力判定',sides:20,count:1,rolls:[roll]}],replayed});
const card=(id,result,name='rpg_roll')=>({is_system:true,extra:{tool_invocations:[{id,name,result:JSON.stringify(result),error:false}]}});
const pair=(id,result,name='rpg_roll')=>[{role:'assistant',tool_calls:[{id,type:'function',function:{name,arguments:'{}'}}]},{role:'tool',tool_call_id:id,content:JSON.stringify(result)}];
const tools=[{type:'function',function:{name:'rpg_roll'}}];
test('compact only settled old turns, preserve current turn and original transcript',()=>{
 const chat=[user,card('old',res()),narrative,user,card('cur',res())];
 const msgs=[{role:'user',content:'old action'},...pair('old',res()),{role:'assistant',content:'settled'},{role:'user',content:'new action'},...pair('cur',res())];
 const before=JSON.stringify({chat,msgs});
 const r=compactRpgHistory(msgs,oldRpgBlocks(chat));
 assert.equal(r.compacted,1);assert.match(r.messages[1].content,/1D20=11/);assert.equal(r.messages.at(-1).tool_call_id,'cur');
 assert.equal(JSON.stringify({chat,msgs}),before);assert.equal(oldRpgBlocks(chat,1).length,0);
});
test('do not compact unfinished turn, mixed tool group, partial pair, or ambiguous IDs',()=>{
 assert.equal(oldRpgBlocks([user,card('a',res()),user]).length,0);
 const mixed=card('a',res());mixed.extra.tool_invocations.push({id:'b',name:'other',result:'{}'});
 assert.equal(oldRpgBlocks([user,mixed,narrative,user]).length,0);
 const old=oldRpgBlocks([user,card('a',res()),narrative,user]);
 assert.equal(compactRpgHistory(pair('a',res()).slice(0,1),old).compacted,0);
 assert.equal(compactRpgHistory(pair('a',res(1,false,12)),old).compacted,0);
 assert.equal(oldRpgBlocks([user,card('a',res()),narrative,user,card('a',res())]).length,0);
});
test('dedupe exact replay in same turn but not a separate turn',()=>{
 const chat=[user,card('a',res()),card('b',res(1,true)),narrative,user,card('c',res()),narrative,user];
 const msgs=[...pair('a',res()),...pair('b',res(1,true)),...pair('c',res())];
 const r=compactRpgHistory(msgs,oldRpgBlocks(chat));
 assert.equal(r.compacted,3);assert.equal(r.duplicates,1);assert.equal(r.messages.length,2);
});
test('auto, guard repeated live call, preserve new batch and other tools',()=>{
 const first=card('a',res()),repeat=card('b',res(1,true)),newBatch=card('c',res(2,false));
 const a={messages:pair('a',res()),tools,tool_choice:'required'};
 assert.equal(prepareRpgRequest(a,[user,first],{}).auto,true);assert.equal(a.tool_choice,'auto');
 const b={messages:[...pair('a',res()),...pair('b',res(1,true))],tools,tool_choice:'auto'};
 assert.equal(prepareRpgRequest(b,[user,first,repeat],{}).guarded,true);assert.equal(b.tool_choice,undefined);assert.equal(b.tools,undefined);assert.match(b.messages[0].content,/本回合已取得骰点/);
 const c={messages:[...pair('a',res()),...pair('c',res(2,false))],tools,tool_choice:'auto'};
 assert.equal(prepareRpgRequest(c,[user,first,newBatch],{}).guarded,false);assert.equal(c.tool_choice,'auto');
 const d={messages:[...pair('a',res()),...pair('b',res(1,true))],tools:[...tools,{type:'function',function:{name:'other'}}],tool_choice:'required'};
 assert.equal(prepareRpgRequest(d,[user,first,repeat],{}).guarded,true);assert.equal(d.tool_choice,'auto');assert.deepEqual(d.tools,[{type:'function',function:{name:'other'}}]);
 const e={messages:[...pair('a',res()),...pair('b',res(1,true))],tools,tool_choice:'auto'};
 assert.equal(prepareRpgRequest(e,[user,first,repeat],{guardLoop:false}).guarded,false);assert.equal(e.tool_choice,'auto');
 const f={messages:pair('b',res(1,true)),tools,tool_choice:'auto'};
 assert.equal(prepareRpgRequest(f,[user,repeat],{}).guarded,false);
});
test('disabled history setting and explicitly disabled tool choice',()=>{
 const chat=[user,card('a',res()),narrative,user];
 const request={messages:pair('a',res()),tools,tool_choice:'none'};
 assert.equal(prepareRpgRequest(request,chat,{compactHistory:false}).compacted,0);assert.equal(request.tool_choice,'none');
});

test('five identical calls, five dice, blank placeholders and custom top_p exclusion',()=>{
 const result={ok:true,batch:1,dice:[{purpose:'命中',sides:20,count:1,rolls:[5]},{purpose:'武器',sides:10,count:1,rolls:[2]},{purpose:'技能',sides:6,count:1,rolls:[2]},{purpose:'击倒',sides:20,count:1,rolls:[10]},{purpose:'反击',sides:20,count:1,rolls:[13]}],replayed:false};
 const chat=[user],messages=[{role:'user',content:'手炮攻击'}];
 for(let i=0;i<5;i++){const r={...result,replayed:i>0};chat.push(card('loop'+i,r),{mes:'...',is_user:false});messages.push(...pair('loop'+i,r));}
 const before=JSON.stringify(chat);
 const request={messages,tools,tool_choice:'required',chat_completion_source:'custom',custom_include_body:'tool_choice: auto',custom_exclude_body:'- top_p'};
 const stats=prepareRpgRequest(request,chat,{});
 assert.equal(stats.removed,true);assert.equal(stats.duplicates,4);assert.equal(request.tools,undefined);
 assert.deepEqual(JSON.parse(request.custom_exclude_body),['top_p','tools','tool_choice']);
 assert.equal(request.messages.length,2);assert.match(request.messages[1].content,/命中: 1D20=5/);assert.match(request.messages[1].content,/反击: 1D20=13/);
 assert.equal(JSON.stringify(chat),before);
});
test('first replay after regeneration and next player turn do not trigger guard',()=>{
 const chat=[user,card('a',res(1,true))];const r={messages:pair('a',res(1,true)),tools,tool_choice:'auto'};
 assert.equal(prepareRpgRequest(r,chat,{}).guarded,false);
 const n={messages:[...pair('a',res()),...pair('b',res(1,true)),{role:'user',content:'next'}],tools,tool_choice:'auto'};
 assert.equal(prepareRpgRequest(n,[user,card('a',res()),card('b',res(1,true)),user],{}).guarded,false);
});
test('unsupported custom YAML preserves request and falls back safely',()=>{
 const r={messages:[...pair('a',res()),...pair('b',res(1,true))],tools,tool_choice:'auto',custom_exclude_body:'{complex: [yes]}'};
 const stats=prepareRpgRequest(r,[user,card('a',res()),card('b',res(1,true))],{});
 assert.equal(stats.removed,false);assert.equal(r.tool_choice,'none');assert.equal(r.custom_exclude_body,'{complex: [yes]}');
 assert.deepEqual(JSON.parse(addExclusions('x',['tools'],()=>({top_p:true}))),['top_p','tools']);
});
