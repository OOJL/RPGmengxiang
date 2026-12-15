import test from 'node:test';
import assert from 'node:assert/strict';
import {parseJudgePlan,normalizeJudgePlan,settleJudgePlan,lockJudgement,getLockedJudgement,prepareJudgeRequest,judgeEnabled} from './judge.js';
const ref=id=>({ref:id}),op=(op,...args)=>({op,args});
const step=(id,label,expr,output=true,when)=>({id,label,expr,output,...(when===undefined?{}:{when})});
const plan={dice:[{purpose:'攻击命中',sides:20,count:1},{purpose:'武器伤害',sides:8,count:2}],inputs:[{id:'dc',label:'难度',value:14},{id:'stat',label:'属性',value:4},{id:'hp',label:'敌方HP',value:30}],steps:[
 step('hit','命中',op('gte',op('add',ref('d1'),ref('stat')),ref('dc'))),
 step('damage','最终伤害',op('add',ref('d2'),2),true,ref('hit')),
 step('remaining','敌方剩余HP',op('max',0,op('sub',ref('hp'),op('if',ref('hit'),ref('damage'),0))))
],pending:[]};
const batches=(hit)=>[{batch:1,dice:plan.dice.map((d,i)=>({...d,rolls:i===0?[hit]:[2,5]}))}];
test('four modes, judge opt-in only',()=>{assert.equal(judgeEnabled({}),false);assert.equal(judgeEnabled({auxMode:true}),false);assert.equal(judgeEnabled({auxMode:false,judgeMode:true}),false);assert.equal(judgeEnabled({auxMode:true,judgeMode:true}),true);});
test('successful hit, group sum, damage and HP lock',()=>{const r=settleJudgePlan(plan,batches(18));assert.deepEqual(r.outputs.map(x=>x.value),[true,9,21]);assert.deepEqual(r.pending,[]);});
test('miss skips conditional damage, lazy if leaves HP unchanged',()=>{const r=settleJudgePlan(plan,batches(5));assert.equal(r.outputs[0].value,false);assert.equal(r.outputs[1].status,'skipped');assert.equal(r.outputs[2].value,30);assert.deepEqual(r.pending,[]);});
test('strict plan rejects unknown operators, future refs, invented dice values, unused dice and duplicate IDs',()=>{
 assert.throws(()=>normalizeJudgePlan({...plan,steps:[step('x','bad',op('eval',1))]}),/裁判方案/);
 assert.throws(()=>normalizeJudgePlan({...plan,steps:[step('x','bad',ref('future'))]}),/裁判方案/);
 assert.throws(()=>normalizeJudgePlan({...plan,dice:[{...plan.dice[0],rolls:[20]}]}),/裁判方案/);
 assert.throws(()=>normalizeJudgePlan({...plan,steps:[step('x','hit',ref('d1'))]}),/骰组/);
 assert.throws(()=>normalizeJudgePlan({...plan,inputs:[...plan.inputs,plan.inputs[0]]}),/输入/);
});
test('safe numeric failure is pending while independent outputs resolve',()=>{
 const p={dice:[],inputs:[],steps:[step('bad','无效',op('div',10,0)),step('ok','资源',op('clamp',op('floor',8.9),0,6)),step('dependent','依赖',ref('bad'))],pending:[]};
 const r=settleJudgePlan(p,[]);assert.deepEqual(r.outputs.map(x=>x.status),['pending','resolved','pending']);assert.equal(r.outputs[1].value,6);assert.equal(r.pending.length,2);
});
test('no dice deterministic changes, skip short circuit and single-die refs',()=>{
 const p={dice:[],inputs:[],steps:[step('a','计算',op('round',op('div',1,3),2)),step('b','条件',op('or',true,op('gt',op('div',1,0),0)))],pending:[]};
 assert.deepEqual(settleJudgePlan(p,[]).outputs.map(x=>x.value),[.33,true]);
 const q={dice:[{purpose:'多骰',sides:6,count:2}],inputs:[],steps:[step('a','数值',op('sub',ref('d1'),ref('d1_1')))],pending:[]};
 assert.equal(settleJudgePlan(q,[{batch:1,dice:[{...q.dice[0],rolls:[3,4]}]}]).outputs[0].value,4);
});
test('locked turn persists rolls and final results, no reroll on regeneration',()=>{
 let draws=0;const m={turns:[]};const n=lockJudgement(m,'turn',plan,s=>{draws++;return s;});
 assert.equal(draws,3);assert.equal(n.turns[0].batches[0].dice[0].rolls[0],20);assert.equal(getLockedJudgement(n,'turn').outputs[0].value,true);
 assert.equal(lockJudgement(n,'turn',plan,()=>{throw Error('reroll');}),n);assert.equal(m.turns.length,0);
 assert.throws(()=>lockJudgement({turns:[{key:'old',batches:batches(5)}]},'old',plan),/已有固定/);
});
test('main request receives only final outcomes, removes RPG while preserving other tools',()=>{
 const r=settleJudgePlan(plan,batches(18)),rpg={type:'function',function:{name:'rpg_roll'}},other={type:'function',function:{name:'world'}};
 const request={messages:[{role:'user',content:'攻击'}],tools:[rpg,other],tool_choice:'required'};
 const stats=prepareJudgeRequest(request,r);
 assert.equal(stats.phase,'judge-settled');assert.equal(stats.settled,3);assert.deepEqual(request.tools,[other]);assert.equal(request.tool_choice,'auto');
 assert.match(request.messages.at(-1).content,/最终伤害/);assert.match(request.messages.at(-1).content,/"结果":9/);
 assert.doesNotMatch(request.messages.at(-1).content,/d1|rolls|攻击命中|武器伤害|"inputs"|"steps"/);
});
test('no other tools custom exclusions preserved, parser accepts fenced JSON',()=>{
 const r=settleJudgePlan(parseJudgePlan('\x60\x60\x60json\n'+JSON.stringify(plan)+'\n\x60\x60\x60'),batches(18));
 const req={messages:[],tools:[{type:'function',function:{name:'rpg_roll'}}],custom_exclude_body:'- top_p'};
 prepareJudgeRequest(req,r);assert.equal(req.tools,undefined);assert.deepEqual(JSON.parse(req.custom_exclude_body),['top_p','tools','tool_choice']);
});
test('invalid fixed rolls cannot produce outcomes',()=>{assert.throws(()=>settleJudgePlan(plan,batches(21)),/固定骰组/);});
