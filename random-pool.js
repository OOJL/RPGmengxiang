import {randomDie,DICE_NOTATION} from './dice.js';
import {prepareAuxWithoutDice} from './auxiliary.js';

const DEFAULT_POOL=Object.freeze([{"sides":2,"count":6},{"sides":3,"count":6},{"sides":4,"count":8},{"sides":5,"count":6},{"sides":6,"count":12},{"sides":8,"count":12},{"sides":10,"count":12},{"sides":12,"count":8},{"sides":20,"count":24},{"sides":100,"count":6}].map(d=>Object.freeze(d)));
const POOL_RULES="以上是程序预先生成、固定且仅限当前玩家回合使用的骰池。按照当前世界书与行动确定是否需要随机判定；不需要则全部忽略。每种面数是独立的顺序队列，第一次使用该面数从第1枚开始，后续依次取用；例如2D6必须取接下来的两枚D6并按规则求和。同一判定只使用一次；禁止挑选、跳过、换序、重用、跨面数借用、根据预见的点数改变判定用途、规则、难度或行动。条件判定仅在世界书规定的条件成立时消耗对应骰点。没有对应面数或数量不足时，将该项保留待判定，禁止自行补骰、换骰、调用rpg_roll或使用旧骰池。已经结算过的事项不重复结算；若正在续写同一回合，从已确定的剩余位置取用，不能确定位置则保留待判定。按实际公式计算并更新剧情和状态栏；不在正文显示骰池、原始骰点、逐项投骰记录或内部数据。本条指令仅覆盖本回合随机数获取方式，其余世界书机制保持不变。";
const POOL_FAIL="当前 Random 模式没有可安全使用的固定骰池。直接结算可确定的行动；必要的随机判定保留待处理，不得编造骰点、使用其他回合骰点或请求投骰工具。";

function poolEnabled(m){return m?.poolMode===true;}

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

function getPoolSpec(m){return validatePoolSpec(m?.poolSpec??DEFAULT_POOL);}

function parsePoolSpec(text){
 const items=String(text??'').trim().split(/[\s,，;；]+/u).filter(Boolean);
 return validatePoolSpec(items.map(item=>{
  const match=/^[dD]?(\d+)[=:：×xX](\d+)$/.exec(item);
  if(!match)throw Error('请输入 D20=24 格式，每种骰子用换行或逗号分隔');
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
 function prepare(owner,spec){
  if(!owner||typeof owner!=='object')throw Error('未打开有效聊天');
  const normalized=validatePoolSpec(spec),signature=JSON.stringify(normalized);
  const current=pending.get(owner);
  if(current?.signature===signature)return current.pool;
  const pool=generatePool(normalized,rng);
  pending.set(owner,{signature,pool});
  return pool;
 }
 function consume(owner,pool){
  if(pending.get(owner)?.pool!==pool)return false;
  pending.delete(owner);return true;
 }
 function clear(owner){if(owner&&typeof owner==='object')pending.delete(owner);}
 return {prepare,consume,clear};
}

function getLockedPool(m,key){
 if(typeof key!=='string'||!key)return null;
 return (Array.isArray(m?.turns)?m.turns:[]).find(t=>t.key===key)?.randomPool??null;
}

function lockPool(m,key,pool){
 if(typeof key!=='string'||!key)throw Error('当前玩家回合无效');
 const turns=Array.isArray(m?.turns)?m.turns:[],old=turns.find(t=>t.key===key);
 if(old?.randomPool!=null){validatePool(old.randomPool);return m;}
 if(old?.batches?.length||old?.judgement||old?.auxNoDice)throw Error('本回合已有其他模式的固定结果，下一回合才使用新骰池');
 const entry={...old,key,batches:[],randomPool:validatePool(pool)};
 return {...m,turns:old?turns.map(t=>t.key===key?entry:t):[...turns,entry]};
}

function randomPoolText(pool){
 const checked=validatePool(pool);
 return '[RPG 本回合 Random 预投骰池]\n'+checked.dice.map(d=>'D'+d.sides+': '+d.rolls.join(',')).join('\n')+'\n'+DICE_NOTATION+'\n骰池配置 D20=24 表示24枚独立D20，不是D24，也不是一次24D20判定。上述每个逗号分隔的数字只是一枚骰子的原始点数。\n'+POOL_RULES;
}

function prepareRandomPoolRequest(request,pool,parseYaml,kind='pool'){
 const stats=prepareAuxWithoutDice(request,parseYaml,'random');
 const result={...stats,aux:false,random:true,phase:stats.phase==='fallback'?'pool-fallback':kind,diceGroups:0,diceCount:0};
 if(!request||!Array.isArray(request.messages))return result;
 // Never inject into quiet/structured requests, impersonation, or a request without a current player turn.
 if(kind==='background'||request.json_schema||['quiet','impersonate'].includes(request.type))return {...result,phase:'background'};
 if(pool){
  const checked=validatePool(pool);
  request.messages=[...request.messages,{role:'user',content:randomPoolText(checked)}];
  result.diceGroups=checked.dice.length;result.diceCount=checked.dice.reduce((n,d)=>n+d.count,0);
 }else{
  request.messages=[...request.messages,{role:'user',content:POOL_FAIL}];
  if(result.phase!=='pool-fallback')result.phase='pool-unavailable';
 }
 // A forced choice specifically naming RPG must not survive when other tools remain.
 if(request.tool_choice?.function?.name==='rpg_roll'){
  if(Array.isArray(request.tools)&&request.tools.some(t=>t?.function?.name!=='rpg_roll'))request.tool_choice='auto';
  else request.tool_choice='none';
 }
 return result;
}
export {DEFAULT_POOL,poolEnabled,validatePoolSpec,getPoolSpec,parsePoolSpec,formatPoolSpec,poolSize,validatePool,generatePool,createPoolBuffer,getLockedPool,lockPool,randomPoolText,prepareRandomPoolRequest};
