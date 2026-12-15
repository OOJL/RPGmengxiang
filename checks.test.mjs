import test from 'node:test';
import assert from 'node:assert/strict';
import {resolveCheck} from './checks.js';
const args={step:1,scene:'说服',attribute:'charisma',attribute_value:9,base_dc:8};
test('check: d20, half attribute, opponent and condition, equal is success',()=>{
 const r=resolveCheck({}, {...args,opponent_value:5,condition:'advantage'},s=>{assert.equal(s,20);return 4;});
 assert.equal(r.total,8.5);assert.equal(r.dc,8.5);assert.equal(r.success,true);assert.equal(r.difficulty,'普通');
 assert.equal(resolveCheck({}, {...args,opponent_value:5,condition:'disadvantage'},()=>4).success,false);
});
test('check: saved stats authoritative; validates before roll',()=>{
 const r=resolveCheck({player:{stats:{charisma:4}}},args,()=>5);assert.equal(r.attribute_value,4);assert.equal(r.total,7);assert.equal(r.success,false);
 assert.throws(()=>resolveCheck({}, {...args,attribute_value:undefined},()=>{throw Error('unexpected roll');}),/attribute_value/);
 assert.throws(()=>resolveCheck({}, {...args,base_dc:-1},()=>{throw Error('unexpected roll');}),/base_dc/);
 assert.equal(resolveCheck({}, {...args,base_dc:20},()=>20).difficulty,'传奇');
 assert.equal(resolveCheck({}, {...args,base_dc:21},()=>20).difficulty,'不可能');
});
const tools=new Map(),key='rpg_engine_combat_xp_v1';let saves=0;
const mock={chat:[{is_user:true,mes:'谈判',send_date:'1'}],chatMetadata:{[key]:{enabled:true,state:{version:1,player:null,encounter:null},undo:null,cache:null,lastRound:null}},registerFunctionTool(t){tools.set(t.name,t);},async saveMetadata(){saves++;}};
globalThis.SillyTavern={getContext:()=>mock};globalThis.document={readyState:'complete',getElementById:()=>null,querySelector:()=>null};await import('./index.js');
const invoke=async a=>JSON.parse(await tools.get('rpg_check').action(a));
test('adapter: pre-combat checks, replay by step, sequence, chat isolation, undo preserved',async()=>{
 const r=await invoke(args);assert.equal(r.ok,true);assert.equal(saves,1);assert.equal(r.total,4.5+r.roll);assert.equal(mock.chatMetadata[key].state.player,null);assert.equal(mock.chatMetadata[key].undo,null);
 const repeat=await invoke({...args,base_dc:0});assert.equal(repeat.replayed,true);assert.equal(repeat.roll,r.roll);assert.equal(repeat.dc,r.dc);assert.equal(saves,1);
 assert.equal((await invoke({...args,step:3})).ok,false);assert.equal(saves,1);
 assert.equal((await invoke({...args,step:2})).ok,true);assert.equal(saves,2);
 mock.chat.push({is_user:true,mes:'另一次行动',send_date:'2'});assert.equal((await invoke(args)).ok,true);assert.equal(saves,3);
 const old=mock.chatMetadata;mock.chatMetadata={};assert.equal((await invoke(args)).ok,false);mock.chatMetadata=old;
});
