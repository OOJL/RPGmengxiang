import test from 'node:test';
import assert from 'node:assert/strict';
import {generatePool,lockPool,needsRandomMigration,getLockedPool,prepareRandomPoolRequest} from './random-pool.js';
import {inspectAudit,poolAuditId,isolateRandomMessages} from './pool-audit.js';

const faces=[19,10,14,4,16,1,11,8,14,19,...Array(40).fill(12)];
const d20={version:1,dice:[{sides:20,count:50,rolls:faces}]};
const id=poolAuditId('one',d20);
const tag=(uses,exhausted=false,pid=id)=>'<!--RPGDICE:'+JSON.stringify({id:pid,uses,exhausted})+'-->';
test('full numbered D20 pool and one actual injection, repeat request sanitizes old duplicate',()=>{
 const req={messages:[{role:'user',content:'攻击'},{role:'assistant',content:'[RPG 本回合内部结算数据]\nB1 命中1D20=18；武器1D10=2；技能1D8=8'},{role:'assistant',content:'<think_nya>B1 命中1D20=18 武器1D10=2</think_nya><game>历史剧情</game>'}]};
 const r=prepareRandomPoolRequest(req,d20,null,'pool',{key:'one'});
 assert.equal(r.diceCount,50);assert.equal(r.poolId,id);assert.equal(r.isolated,2);
 assert.match(r.injected,/D20（共50枚，已用0枚，剩余50枚）：01=19, 02=10, 03=14/);
 assert.match(r.injected,/50=12/);assert.match(r.injected,/D20唯一模式/);
 assert.equal(req.messages[1].content,'<game>历史剧情</game>');
 assert.equal(req.messages.some(m=>m.content.includes('B1 命中')),false);
 prepareRandomPoolRequest(req,d20,null,'pool',{key:'one'});
 assert.equal(req.messages.filter(m=>m.content.startsWith('[RPG 本回合 Random 预投骰池]')).length,1);
});
test('old copied plugin rules removed, current D20 world rules retained',()=>{
 const old='<RPG dice rules>快速工具模式 武器伤害D8，技能伤害D10</RPG dice rules>';
 const modern='<RPG dice rules>所有机制采用1D20</RPG dice rules>';
 const src=[{role:'system',content:'世界观\n'+old+'\n'+modern},{role:'assistant',content:'历史场景',reasoning:'B1 命中1D20=18'}];
 const out=isolateRandomMessages(src);
 assert.equal(out.cleaned,2);assert.equal(out.messages[0].content,'世界观\n\n'+modern);assert.equal(out.messages[1].reasoning,undefined);
 assert.ok(src[0].content.includes('D8'));assert.ok(src[1].reasoning);
});
test('partial RPG tool pair removed without losing unrelated tool calls',()=>{
 const req={messages:[{role:'assistant',content:null,tool_calls:[{id:'old',type:'function',function:{name:'rpg_roll'}},{id:'world',type:'function',function:{name:'world'}}]},{role:'tool',tool_call_id:'world',content:'world result'},{role:'user',content:'攻击'}],tools:[{type:'function',function:{name:'rpg_roll'}},{type:'function',function:{name:'world'}}]};
 prepareRandomPoolRequest(req,d20);
 assert.deepEqual(req.messages[0].tool_calls.map(t=>t.id),['world']);
 assert.equal(req.messages[1].content,'world result');assert.deepEqual(req.tools.map(t=>t.function.name),['world']);
});
test('legacy B1 is retired when Random explicitly binds current regenerated turn',()=>{
 const prior={turns:[{key:'old',batches:[{batch:1,dice:[{purpose:'武器',sides:10,count:1,rolls:[2]}]}]}]};
 const spec=[{sides:20,count:50}];assert.equal(needsRandomMigration(prior,'old',spec),true);
 const next=lockPool(prior,'old',d20,{replaceLegacy:true});
 assert.deepEqual(getLockedPool(next,'old'),d20);assert.deepEqual(next.turns[0].batches,[]);
 assert.deepEqual(next.turns[0].retiredMode.batches,prior.turns[0].batches);
 assert.equal(needsRandomMigration(next,'old',spec),false);assert.equal(lockPool(next,'old',d20,{replaceLegacy:true}),next);
});
test('old mixed pool cannot be used in D20-only current turn',()=>{
 const old=generatePool([{sides:8,count:1},{sides:20,count:24}],()=>2);
 const state=lockPool({turns:[]},'one',old);
 assert.equal(needsRandomMigration(state,'one',[{sides:20,count:50}]),true);
 const changed=lockPool(state,'one',d20,{replaceLegacy:true});
 assert.deepEqual(getLockedPool(changed,'one'),d20);
 const custom=lockPool({turns:[]},'custom',old);
 assert.equal(needsRandomMigration(custom,'custom',[{sides:8,count:1},{sides:20,count:24}]),false);
});
test('Dream City example: 3 independent D20 faces, 47 remain, audit stripped',()=>{
 const hit=faces[0]+10-5,base=12+7+faces[1]+10+faces[2],damage=Math.floor(base*1.5)-7;
 assert.equal(hit,24);assert.equal(damage,72);
 const text='<game>命中24，实际伤害72，HP78/150</game>'+tag([[20,1,19],[20,2,10],[20,3,14]])+'<BGM>song.mp3</BGM>';
 const r=inspectAudit(text,d20,id);
 assert.equal(r.ok,true);assert.equal(r.used,3);assert.equal(r.remaining,47);assert.equal(r.offsets[20],3);
 assert.equal(r.clean,'<game>命中24，实际伤害72，HP78/150</game><BGM>song.mp3</BGM>');
});
test('reject wrong side, mismatched points, skip, reuse, old ID, premature exhaustion, omitted audit',()=>{
 for(const [text,part] of [
  [tag([[10,1,2]]),'不存在的D10'],
  [tag([[20,1,18]]),'点数与固定池不符'],
  [tag([[20,2,10]]),'序号错误'],
  [tag([[20,1,19],[20,1,19]]),'序号错误'],
  [tag([],false,'old'),'ID不匹配'],
  [tag([[20,1,19]],true),'尚未耗尽'],
  ['<thinking>本回合缺少魔像反击骰点</thinking>'+tag([[20,1,19]]),'仍有剩余'],
  ['<think_nya>武器1D10=2</think_nya>'+tag([[20,1,19]]),'非D20骰式'],
  ['游戏正文','缺少骰池校验单'],
 ]){
  const r=inspectAudit(text,d20,id);assert.equal(r.ok,false);assert.ok(r.errors.some(x=>x.includes(part)),r.errors.join(';'));
 }
});
test('no randomness and genuine exhaustion both work; continuation starts at #04',()=>{
 assert.equal(inspectAudit('散步'+tag([]),d20,id).ok,true);
 const full=inspectAudit(tag(faces.map((v,i)=>[20,i+1,v]),true),d20,id);
 assert.equal(full.ok,true);assert.equal(full.remaining,0);
 const req={type:'continue',messages:[{role:'user',content:'续写'}]};
 const r=prepareRandomPoolRequest(req,d20,null,'pool',{key:'one',offsets:{20:3}});
 assert.match(r.injected,/已用3枚，剩余47枚）：04=4, 05=16/);
 assert.equal(r.injected.includes('01=19'),false);
 assert.equal(inspectAudit(tag([[20,4,4]]),d20,id,{20:3}).ok,true);
 assert.equal(inspectAudit(tag([[20,1,19]]),d20,id,{20:3}).ok,false);
});
