import test from 'node:test';
import assert from 'node:assert/strict';
import {DEFAULT_POOL,poolEnabled,getPoolSpec,parsePoolSpec,formatPoolSpec,poolSize,validatePoolSpec,validatePool,generatePool,createPoolBuffer,getLockedPool,lockPool,formatPoolPreview,randomPoolText,prepareRandomPoolRequest} from './random-pool.js';
import {createRollService} from './dice.js';
const spec=[{sides:6,count:2},{sides:20,count:1}];
const sample={version:1,dice:[{sides:6,count:2,rolls:[1,6]},{sides:20,count:1,rolls:[18]}]};
const rpg={type:'function',function:{name:'rpg_roll'}},other={type:'function',function:{name:'world'}};
test('Random is the default; explicit preferences and configurable dice are retained',()=>{
 assert.equal(poolEnabled({}),true);assert.equal(poolEnabled(undefined),true);
 assert.equal(poolEnabled({poolMode:true}),true);assert.equal(poolEnabled({poolMode:false}),false);
 assert.equal(poolEnabled({auxMode:true}),false);assert.equal(poolEnabled({fastMode:false}),false);
 assert.equal(poolEnabled({fastMode:true,auxMode:false}),true);
 assert.equal(poolEnabled({poolMode:true,auxMode:true,fastMode:false}),true);
 assert.equal(poolEnabled({poolMode:false,fastMode:true}),false);
 assert.equal(poolSize(DEFAULT_POOL),50);assert.deepEqual(getPoolSpec({}),[{sides:20,count:50}]);
 assert.deepEqual(parsePoolSpec('D20=1, d6:2'),spec);
 assert.deepEqual(parsePoolSpec(formatPoolSpec(DEFAULT_POOL)),getPoolSpec({}));
 for(const s of ['D6=0','D6=201','D1=1','D6=2,D6=3','D2=200,D3=200,D4=101','abc'])assert.throws(()=>parsePoolSpec(s));
});
test('random dice remain in range with exact counts, corrupt saved values rejected',()=>{
 const p=generatePool(spec,s=>s);
 assert.deepEqual(p.dice.map(x=>x.rolls),[[6,6],[20]]);
 assert.throws(()=>generatePool(spec,s=>s+1));
 assert.throws(()=>validatePool({...sample,dice:[{sides:6,count:2,rolls:[1]}]}));
 const actual=generatePool(DEFAULT_POOL);assert.equal(actual.dice.reduce((n,d)=>n+d.rolls.length,0),50);
});
test('prewarm only once per chat/config, claim advances to distinct next pool',()=>{
 let draws=0;const b=createPoolBuffer(s=>1+(draws++%s)),chat={},otherChat={};
 const p=b.prepare(chat,spec);assert.equal(draws,3);assert.equal(b.prepare(chat,spec),p);assert.equal(draws,3);
 const q=b.prepare(otherChat,spec);assert.notEqual(p,q);assert.equal(draws,6);
 assert.equal(b.consume(chat,q),false);assert.equal(b.consume(chat,p),true);
 const next=b.prepare(chat,spec);assert.notEqual(next,p);assert.equal(draws,9);assert.equal(b.prepare(otherChat,spec),q);
});
test('changing pending config replaces only unassigned pool',()=>{
 const b=createPoolBuffer(s=>s),owner={};const p=b.prepare(owner,spec);
 const state=lockPool({turns:[]},'one',p);const newer=b.prepare(owner,[{sides:8,count:5}]);
 assert.notEqual(newer,p);assert.deepEqual(getLockedPool(state,'one'),p);
 assert.equal(b.consume(owner,p),false);
});
test('persistent turn lock remains unchanged on regeneration and new turn is separate',()=>{
 const m={turns:[]},one=lockPool(m,'one',sample);
 assert.equal(m.turns.length,0);assert.deepEqual(getLockedPool(one,'one'),sample);
 const otherPool=generatePool(spec,s=>s);
 assert.equal(lockPool(one,'one',otherPool),one);
 const two=lockPool(one,'two',otherPool);assert.deepEqual(getLockedPool(two,'one'),sample);assert.deepEqual(getLockedPool(two,'two'),otherPool);
 assert.equal(getLockedPool(two,'unknown'),null);
});
test('prior mode fixed results cannot be replaced with new pool',()=>{
 for(const entry of [{batches:[{batch:1,dice:[]}]},{judgement:{version:1}},{auxNoDice:true}]){
  assert.throws(()=>lockPool({turns:[{key:'old',...entry}]},'old',sample),/已有其他模式/);
 }
});
test('one normal request receives only current pool, other tools preserved',()=>{
 const req={messages:[{role:'user',content:'攻击'}],tools:[rpg,other],tool_choice:'required'};
 const result=prepareRandomPoolRequest(req,sample);
 assert.equal(result.phase,'pool');assert.equal(result.diceCount,3);assert.deepEqual(req.tools,[other]);assert.equal(req.tool_choice,'auto');
 assert.match(req.messages.at(-1).content,/D6（共2枚，已用0枚，剩余2枚）：01=1, 02=6/);assert.match(req.messages.at(-1).content,/D20（共1枚，已用0枚，剩余1枚）：01=18/);
 assert.equal(req.messages[0].content,'攻击');
});
test('no function calling required, custom exclusions preserved',()=>{
 const req={messages:[{role:'user',content:'散步'}],custom_include_body:'tool_choice: auto',custom_exclude_body:'- top_p'};
 const result=prepareRandomPoolRequest(req,sample);
 assert.equal(result.phase,'pool');assert.equal(req.tools,undefined);assert.equal(req.tool_choice,undefined);
 assert.deepEqual(JSON.parse(req.custom_exclude_body),['top_p','tools','tool_choice']);
 assert.equal(req.messages.length,2);
});
test('historical dice tool pair is stripped without deleting narrative',()=>{
 const req={messages:[{role:'assistant',tool_calls:[{id:'x',type:'function',function:{name:'rpg_roll'}}]},{role:'tool',tool_call_id:'x',content:'OLD_DICE'},{role:'assistant',content:'历史剧情'},{role:'user',content:'新行动'}]};
 prepareRandomPoolRequest(req,sample);
 assert.equal(req.messages[0].content,'历史剧情');assert.equal(req.messages.some(m=>m.role==='tool'||String(m.content).includes('OLD_DICE')),false);
});
test('background requests do not receive pool or random instructions',()=>{
 for(const type of ['quiet','impersonate']){
  const req={type,messages:[{role:'user',content:'摘要'}],tools:[rpg]};prepareRandomPoolRequest(req,sample);
  assert.equal(req.messages.length,1);assert.equal(req.tools,undefined);
 }
 const req={json_schema:{},messages:[],tools:[rpg]};prepareRandomPoolRequest(req,sample);assert.equal(req.messages.length,0);
});
test('unavailable pool does not enable RPG tools or invent dice',()=>{
 const req={messages:[{role:'user',content:'攻击'}],tools:[rpg]};
 const stats=prepareRandomPoolRequest(req,null);assert.equal(stats.phase,'pool-unavailable');assert.equal(req.tools,undefined);assert.match(req.messages.at(-1).content,/不得编造骰点/);
});
test('roll service blocks stale tool calls in Random mode and on locked turn after mode switch',async()=>{
 const c={chatMetadata:{m:{enabled:true,turns:[]}},turn:'one'};let draws=0;
 const service=createRollService({context:()=>c,read:c=>c.chatMetadata.m,persist:async(c,m)=>{c.chatMetadata.m=m},hasChat:()=>true,turnKey:c=>c.turn,rng:()=>++draws});
 const args={batch:1,dice:[{purpose:'命中',sides:20,count:1}]};
 assert.equal(JSON.parse(await service.roll(args)).ok,false);
 c.chatMetadata.m=lockPool({...c.chatMetadata.m,poolMode:false},'one',sample);
 assert.equal(JSON.parse(await service.roll(args)).ok,false);assert.equal(draws,0);
 c.turn='two';assert.equal(JSON.parse(await service.roll(args)).ok,true);assert.equal(draws,1);
});

test('D20=24 is a queue of 24 individual D20 faces, never a D24',()=>{
 let count=0;const pool=generatePool(parsePoolSpec('D20=24'),s=>{assert.equal(s,20);return 1+(count++%20);});
 assert.equal(count,24);assert.equal(pool.dice[0].rolls.length,24);
 assert.ok(pool.dice[0].rolls.every(n=>Number.isInteger(n)&&n>=1&&n<=20));
 assert.throws(()=>validatePool({version:1,dice:[{sides:20,count:1,rolls:[21]}]}));
 const text=randomPoolText(pool);assert.match(text,/1D20 = 一次二十面骰/);assert.match(text,/队列长度不是骰子面数/);
 assert.match(text,/绝不截断最终值为20/);
});

test('only exact old factory preset migrates to D20=50; custom config and locked results survive',()=>{
 const legacy=[[2,6],[3,6],[4,8],[5,6],[6,12],[8,12],[10,12],[12,8],[20,24],[100,6]].map(([sides,count])=>({sides,count}));
 const old=lockPool({poolSpec:legacy,turns:[]},'old',sample);
 assert.deepEqual(getPoolSpec(old),[{sides:20,count:50}]);
 assert.deepEqual(getLockedPool(old,'old'),sample);
 assert.deepEqual(getPoolSpec({poolSpec:[{sides:20,count:24}]}),[{sides:20,count:24}]);
 assert.deepEqual(getPoolSpec({poolSpec:spec}),spec);
});
test('manual reroll replaces the preview only; the exact new preview is claimed',()=>{
 let draws=0;const buffer=createPoolBuffer(s=>1+(draws++%s)),owner={};
 const first=buffer.prepare(owner,spec);
 const oldState=lockPool({turns:[]},'old',first);
 const fresh=buffer.reroll(owner,spec);
 assert.notEqual(first,fresh);assert.notDeepEqual(first,fresh);assert.equal(draws,6);
 assert.equal(buffer.prepare(owner,spec),fresh);assert.equal(draws,6);
 const state=lockPool(oldState,'new',fresh);
 const req={messages:[{role:'user',content:'攻击'}]};prepareRandomPoolRequest(req,getLockedPool(state,'new'));
 for(const d of fresh.dice)assert.ok(req.messages.at(-1).content.includes(d.rolls.map((v,i)=>String(i+1).padStart(2,'0')+'='+v).join(', ')));
 assert.equal(buffer.consume(owner,first),false);assert.equal(buffer.consume(owner,fresh),true);
 const next=buffer.prepare(owner,spec);assert.notEqual(next,fresh);assert.equal(draws,9);
 assert.deepEqual(getLockedPool(state,'old'),first);
 assert.equal(lockPool(state,'new',next),state);
});
test('reroll entropy failure does not overwrite the previous unclaimed pool',()=>{
 let fail=false;const b=createPoolBuffer(s=>{if(fail)throw Error('entropy');return s;}),owner={};
 const p=b.prepare(owner,spec);fail=true;
 assert.throws(()=>b.reroll(owner,spec),/entropy/);assert.equal(b.prepare(owner,spec),p);
});
