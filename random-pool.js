import {randomDie,DICE_NOTATION,poolEnabled} from './dice.js';
import {prepareAuxWithoutDice} from './auxiliary.js';
import {CURRENT_HEADER,isolateRandomMessages,poolAuditId,normalizeOffsets,auditPrompt} from './pool-audit.js';

const DEFAULT_POOL=Object.freeze([{sides:20,count:50}].map(d=>Object.freeze(d)));
// Recognize only the exact previous factory preset; preserve all other custom configurations.
const LEGACY_DEFAULT_POOL=Object.freeze([[2,6],[3,6],[4,8],[5,6],[6,12],[8,12],[10,12],[12,8],[20,24],[100,6]].map(([sides,count])=>Object.freeze({sides,count})));
const POOL_RULES="当前请求的编号骰池是唯一有效随机数源。旧B批次、历史投骰记录、历史思考中的骰点、既往工具数据一律无效。按实际事件顺序取下一枚；条件未成立、固定效果和未命中的伤害不取骰。攻击命中、实际生效的武器伤害及技能伤害各自独立取骰，不重复或跳过。玩家行动结束后，所有仍存活且能行动的敌人按世界书完成其回合；普通敌人1次非攻击动作+2次攻击、精英/BOSS 1次非攻击动作+3次攻击（仅在世界书规定这些次数时适用）。只在需要的队列实际用完时保留随机事项，禁止提前停止、编造、换面数、借旧骰或申请工具。数值与叙事由世界书决定，所有最终数值按公式计算并同步状态栏。";
const POOL_FAIL="当前 Random 模式没有可安全使用的固定骰池。直接结算可确定的行动；必要的随机判定保留待处理，不得编造骰点、使用其他回合骰点或请求投骰工具。";

function validatePoolSpec(spec){
 if(!Array.isArray(spec)||spec.length<1||spec.length>40)throw Error('骰池必须包含1–40种骰子');
 const seen=new Set();let total=0;
 const normalized=spec.map(d=>{
  if(!d||!Number.isInteger(d.sides)||d.sides<2||d.sides>1000000||!Number.isInteger(d.count)||d.count<1||d.count>200)throw Error('骰子面数须为2–1000000，每种数量1–200');
  if(seen.has(d.sides))throw Error('同一面数不可重复配置：D'+d.sides);
  seen.add(d.sides);total+=d.count;
  return {sides:d.sides,count:d.count};
 });
 if(total>500)throw Error('每回合骰池最多500枚骰子');
 return normalized.sort((a,b)=>a.sides-b.sides);
}

function getPoolSpec(m){
 const spec=validatePoolSpec(m?.poolSpec??DEFAULT_POOL);
 return JSON.stringify(spec)===JSON.stringify(LEGACY_DEFAULT_POOL)?validatePoolSpec(DEFAULT_POOL):spec;
}

function parsePoolSpec(text){
 const items=String(text??'').trim().split(/[\s,，;；]+/u).filter(Boolean);
 return validatePoolSpec(items.map(item=>{
  const match=/^[dD]?(\d+)[=:：×xX](\d+)$/.exec(item);
  if(!match)throw Error('请输入 D20=50 格式，每种骰子用换行或逗号分隔');
  return {sides:Number(match[1]),count:Number(match[2])};
 }));
}

function formatPoolSpec(spec){return validatePoolSpec(spec).map(d=>'D'+d.sides+'='+d.count).join('\n');}

function poolSize(spec){return validatePoolSpec(spec).reduce((n,d)=>n+d.count,0);}

function validatePool(pool){
 if(!pool||pool.version!==1||!Array.isArray(pool.dice))throw Error('已锁定骰池格式无效');
 const spec=validatePoolSpec(pool.dice);
 const bySides=new Map(pool.dice.map(d=>[d.sides,d]));
 return {version:1,dice:spec.map(d=>{
  const group=bySides.get(d.sides);
  if(!Array.isArray(group.rolls)||group.rolls.length!==d.count||group.rolls.some(n=>!Number.isInteger(n)||n<1||n>d.sides))throw Error('已锁定骰池点数无效');
  return {...d,rolls:[...group.rolls]};
 })};
}

function generatePool(spec,rng=randomDie){
 const dice=validatePoolSpec(spec).map(d=>({...d,rolls:Array.from({length:d.count},()=>rng(d.sides))}));
 return validatePool({version:1,dice});
}

function createPoolBuffer(rng=randomDie){
 const pending=new WeakMap();
 function prepare(owner,spec,force=false){
  if(!owner||typeof owner!=='object')throw Error('未打开有效聊天');
  const normalized=validatePoolSpec(spec),signature=JSON.stringify(normalized);
  const current=pending.get(owner);
  if(!force&&current?.signature===signature)return current.pool;
  // Generate first; an entropy failure leaves the existing unclaimed pool intact.
  const pool=generatePool(normalized,rng);
  pending.set(owner,{signature,pool});
  return pool;
 }
 function reroll(owner,spec){return prepare(owner,spec,true);}
 function consume(owner,pool){
  if(pending.get(owner)?.pool!==pool)return false;
  pending.delete(owner);return true;
 }
 function clear(owner){if(owner&&typeof owner==='object')pending.delete(owner);}
 return {prepare,reroll,consume,clear};
}

function getLockedPool(m,key){
 if(typeof key!=='string'||!key)return null;
 return (Array.isArray(m?.turns)?m.turns:[]).find(t=>t.key===key)?.randomPool??null;
}

function needsRandomMigration(m,key,spec){
 const entry=(Array.isArray(m?.turns)?m.turns:[]).find(t=>t.key===key);
 if(!entry)return false;
 if(entry.randomPool!=null){
  const old=validatePool(entry.randomPool);
  return spec.length===1&&spec[0].sides===20&&old.dice.some(d=>d.sides!==20);
 }
 return Boolean(entry.batches?.length||entry.judgement||entry.auxNoDice);
}
function lockPool(m,key,pool,{replaceLegacy=false}={}){
 if(typeof key!=='string'||!key)throw Error('当前玩家回合无效');
 const turns=Array.isArray(m?.turns)?m.turns:[],old=turns.find(t=>t.key===key);
 const checked=validatePool(pool);
 const migrate=replaceLegacy&&needsRandomMigration(m,key,checked.dice);
 if(old?.randomPool!=null&&!migrate){validatePool(old.randomPool);return m;}
 if(!migrate&&(old?.batches?.length||old?.judgement||old?.auxNoDice))throw Error('本回合已有其他模式的固定结果，下一回合才使用新骰池');
 const entry={...old,key,batches:[],randomPool:checked};
 if(migrate){
  // Keep prior bookkeeping in the current entry without making it a live random source.
  entry.retiredMode={batches:old?.batches??[],judgement:old?.judgement??null,auxNoDice:old?.auxNoDice??false,randomPool:old?.randomPool??null};
  delete entry.judgement;delete entry.auxNoDice;
 }
 return {...m,turns:old?turns.map(t=>t.key===key?entry:t):[...turns,entry]};
}

function formatPoolPreview(pool){
 const checked=validatePool(pool);
 return checked.dice.map(d=>'D'+d.sides+': '+d.rolls.join(', ')).join('\n');
}
function randomPoolText(pool,{id=poolAuditId('',pool),offsets={}}={}){
 const checked=validatePool(pool),start=normalizeOffsets(checked,offsets);
 const d20=checked.dice.length===1&&checked.dice[0].sides===20;
 const lines=checked.dice.map(d=>{
  const n=start[d.sides],numbered=d.rolls.slice(n).map((v,i)=>String(i+n+1).padStart(2,'0')+'='+v).join(', ');
  return 'D'+d.sides+'（共'+d.count+'枚，已用'+n+'枚，剩余'+(d.count-n)+'枚）：'+(numbered||'已耗尽');
 });
 const header=CURRENT_HEADER+' v1.6.2 | ID='+id+' | '+checked.dice.reduce((n,d)=>n+d.count,0)+'枚';
 const strict=d20?'【D20唯一模式】一切随机判定（命中、武器伤害、技能伤害、反击、效果、经验等）必须使用本队列的1D20。不允许使用其他面数；凡旧示例或旧记录与当前D20配置冲突均忽略。不存在其他面数不足的情况；仅剩余D20=0且确实需要新骰点才算耗尽。':'【自定义多面数模式】严格按世界书要求的面数分别按序号取用；不能跨队列借骰。';
 return [header,strict,...lines,DICE_NOTATION,'每项“序号=点数”表示一枚骰子，队列长度不是骰子面数。'+POOL_RULES,auditPrompt(id)].join('\n');
}
function prepareRandomPoolRequest(request,pool,parseYaml,kind='pool',options={}){
 const stats=prepareAuxWithoutDice(request,parseYaml,'random');
 const result={...stats,aux:false,random:true,phase:stats.phase==='fallback'?'pool-fallback':kind,diceGroups:0,diceCount:0,isolated:0};
 if(!request||!Array.isArray(request.messages))return result;
 const scrub=isolateRandomMessages(request.messages);request.messages=scrub.messages;result.isolated=scrub.cleaned;
 // Even if a malformed legacy tool pair forced the generic fallback, Random never exposes RPG rolls.
 if(Array.isArray(request.tools)){
  const others=request.tools.filter(t=>t?.function?.name!=='rpg_roll');
  if(others.length!==request.tools.length){
   if(others.length){request.tools=others;if(request.tool_choice==='required'||request.tool_choice?.function?.name==='rpg_roll')request.tool_choice='auto';}
   else{delete request.tools;delete request.tool_choice;}
  }
 }
 if(kind==='background'||request.json_schema||['quiet','impersonate'].includes(request.type))return {...result,phase:'background'};
 if(pool){
  const checked=validatePool(pool),id=options.id??poolAuditId(options.key??'',checked),offsets=normalizeOffsets(checked,options.offsets);
  const injected=randomPoolText(checked,{id,offsets});
  request.messages=[...request.messages,{role:'user',content:injected}];
  result.diceGroups=checked.dice.length;result.diceCount=checked.dice.reduce((n,d)=>n+d.count,0);
  result.poolId=id;result.offsets=offsets;result.pool=checked;result.injected=injected;
 }else{
  const fail=POOL_FAIL+(options.reason?' '+options.reason:'');
  request.messages=[...request.messages,{role:'user',content:fail}];
  if(result.phase!=='pool-fallback')result.phase='pool-unavailable';
  if(options.reason)result.error=options.reason;
 }
 if(request.tool_choice?.function?.name==='rpg_roll'){
  if(Array.isArray(request.tools)&&request.tools.some(t=>t?.function?.name!=='rpg_roll'))request.tool_choice='auto';
  else request.tool_choice='none';
 }
 return result;
}
export {DEFAULT_POOL,poolEnabled,validatePoolSpec,getPoolSpec,parsePoolSpec,formatPoolSpec,poolSize,validatePool,generatePool,createPoolBuffer,getLockedPool,needsRandomMigration,lockPool,formatPoolPreview,randomPoolText,prepareRandomPoolRequest};
