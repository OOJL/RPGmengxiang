import test from 'node:test';
import assert from 'node:assert/strict';

const key='rpg_dice_v1',events=new Map(),tools=new Map(),warnings=[];
const player={mes:'用手炮攻击魔像',is_user:true,send_date:'1'};
const turn=JSON.stringify([0,player.send_date,player.mes]);
const prior={key:turn,batches:[{batch:1,dice:[{purpose:'命中',sides:20,count:1,rolls:[18]},{purpose:'武器',sides:10,count:1,rolls:[2]},{purpose:'技能',sides:8,count:1,rolls:[8]}]}]};
const c={chat:[player],chatMetadata:{[key]:{enabled:true,poolMode:true,turns:[prior]}},
 eventSource:{on(name,fn){if(!events.has(name))events.set(name,[]);events.get(name).push(fn)}},
 eventTypes:{CHAT_COMPLETION_SETTINGS_READY:'request',MESSAGE_RECEIVED:'received',CHAT_CHANGED:'chat',GENERATION_ENDED:'ended'},
 registerFunctionTool(t){tools.set(t.name,t)},async saveMetadata(){},updateMessageBlock(){},
};
globalThis.SillyTavern={getContext:()=>c};
globalThis.document={readyState:'complete',getElementById:()=>null,querySelector:()=>null};
globalThis.toastr={warning:(s)=>warnings.push(s)};
await import('./index.js');
async function emit(name,...args){for(const f of events.get(name)??[])await f(...args);}
const request=(type='normal')=>({type,messages:[{role:'user',content:player.mes}],tools:[{type:'function',function:{name:'rpg_roll'}}]});
const getId=req=>/ID=(p[0-9a-f]{8})/.exec(req.messages.at(-1).content)?.[1];
test('actual ST request hook: migrate stale B1, lock 50 D20, strip audit, continue, regenerate, next turn',async()=>{
 assert.equal(tools.get('rpg_roll').shouldRegister(),false);
 const req=request('swipe');
 await emit('request',req);
 const id=getId(req);assert.ok(id);
 assert.equal(req.tools,undefined);assert.match(req.messages.at(-1).content,/共50枚，已用0枚，剩余50枚/);
 const locked=c.chatMetadata[key].turns[0];
 assert.equal(locked.randomPool.dice[0].sides,20);assert.equal(locked.randomPool.dice[0].rolls.length,50);assert.deepEqual(locked.batches,[]);
 assert.deepEqual(locked.retiredMode.batches,prior.batches);
 const faces=locked.randomPool.dice[0].rolls;
 function audit(uses,exhausted=false){return '<!--RPGDICE:'+JSON.stringify({id,uses,exhausted})+'-->';}
 const msg={mes:'<game>完成攻击。</game>'+audit([[20,1,faces[0]],[20,2,faces[1]],[20,3,faces[2]]])+'<BGM>95bega.mp3</BGM>',is_user:false,extra:{},swipe_id:0,swipes:[],swipe_info:[{extra:{}}],gen_finished:1};
 c.chat.push(msg);msg.swipes.push(msg.mes);
 // A background request must not overwrite the primary response's verification context.
 const quiet=request('quiet');await emit('request',quiet);assert.equal(getId(quiet),undefined);
 await emit('received',1,'normal');
 assert.ok(msg.extra.rpgDiceAudit.ok);assert.equal(msg.extra.rpgDiceAudit.remaining,47);
 assert.equal(msg.mes,'<game>完成攻击。</game><BGM>95bega.mp3</BGM>');assert.equal(msg.swipes[0],msg.mes);
 await emit('received',1,'normal');assert.ok(msg.extra.rpgDiceAudit.ok);
 const cont=request('continue');await emit('request',cont);
 assert.equal(getId(cont),id);assert.match(cont.messages.at(-1).content,/已用3枚，剩余47枚/);assert.match(cont.messages.at(-1).content,new RegExp('04='+faces[3]));
 msg.mes+='继续战斗'+audit([[20,4,faces[3]]]);msg.gen_finished=2;await emit('received',1,'continue');
 assert.ok(msg.extra.rpgDiceAudit.ok);assert.equal(msg.extra.rpgDiceAudit.totalUsed,4);
 const regen=request('swipe');await emit('request',regen);assert.equal(getId(regen),id);assert.match(regen.messages.at(-1).content,/已用0枚，剩余50枚/);
 msg.mes='骰池耗尽'+audit([[10,1,2]],true);msg.gen_finished=3;await emit('received',1,'swipe');
 assert.equal(msg.extra.rpgDiceAudit.ok,false);assert.ok(warnings.length);
 const badContinuation=request('continue');await emit('request',badContinuation);
 assert.match(badContinuation.messages.at(-1).content,/没有通过校验/);assert.equal(getId(badContinuation),undefined);
 c.chat.push({mes:'再次攻击',is_user:true,send_date:'2'});
 const newReq=request();await emit('request',newReq);assert.notEqual(getId(newReq),id);assert.equal(c.chatMetadata[key].turns.length,2);
});
