import test from 'node:test';
import assert from 'node:assert/strict';
const tools=new Map(),key='rpg_dice_v1',legacy='rpg_engine_combat_xp_v1';
let saves=0;
const old={enabled:true,state:{player:{hp:99}}};
const c={chat:[{is_user:true,mes:'攻击',send_date:'1'}],chatMetadata:{[legacy]:old},registerFunctionTool(t){tools.set(t.name,t)},async saveMetadata(){saves++}};
globalThis.SillyTavern={getContext:()=>c};globalThis.document={readyState:'complete',getElementById:()=>null,querySelector:()=>null};
await import('./index.js');
test('default Random, explicit tool mode, migration, persistence and replay',async()=>{
 assert.deepEqual([...tools.keys()],['rpg_roll']);const t=tools.get('rpg_roll');assert.equal(t.shouldRegister(),false);
 const a={batch:1,dice:[{purpose:'命中',sides:20,count:1}]};
 assert.equal(JSON.parse(await t.action(a)).ok,false);
 assert.equal(c.chatMetadata[key].poolMode,true);
 // Simulate the user explicitly switching away from the default.
 c.chatMetadata[key]={...c.chatMetadata[key],poolMode:false};saves=0;
 assert.equal(t.shouldRegister(),true);const x=JSON.parse(await t.action(a));assert.equal(x.ok,true);assert.equal(saves,1);assert.ok(x.dice[0].rolls[0]>=1&&x.dice[0].rolls[0]<=20);assert.equal(c.chatMetadata[legacy],old);assert.equal(old.state.player.hp,99);
 const replay=JSON.parse(await t.action(a));assert.equal(replay.replayed,true);assert.deepEqual(x.dice,replay.dice);assert.equal(saves,1);
 c.chat.push({is_user:true,mes:'新行动',send_date:'2'});assert.equal(JSON.parse(await t.action(a)).replayed,false);assert.equal(c.chatMetadata[key].turns.length,2);
 c.chatMetadata={};assert.equal(t.shouldRegister(),false);assert.equal(JSON.parse(await t.action(a)).ok,false);
});
