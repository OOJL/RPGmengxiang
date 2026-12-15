import {parseRpgResult,addExclusions} from './history.js';
import {DICE_NOTATION} from './dice.js';

const FAST_PLAN="本回合使用快速模式：如果需要随机判定，仅一次调用 rpg_roll，batch=1。预先确定用途、面数及数量，将命中、条件成立才生效的伤害/效果、反击、奖励等本回合可预见的必要骰组一并提交。不得为同一用途准备多个备选结果；未触发条件的骰点作废，不得挪用。无须投骰时直接输出正文。收到骰点后直接结算，不再申请骰子。";
const FAST_SETTLE="以下为插件已经固定、仅供本次生成使用的真实骰点。按用途和顺序执行原世界书全部适用规则；条件未成立的骰点作废。直接输出剧情、最终判定和状态栏，不展示原始骰点、工具JSON或逐项投骰记录。确实缺少必要骰点时保留该事项待判定，不得编造、重投或将其他骰点挪用。";

function isRpgTool(t){return t?.type==='function'&&t.function?.name==='rpg_roll';}

function fastEnabled(m){return m?.fastMode!==false;}

function lastUserIndex(chat){for(let i=chat.length-1;i>=0;i--)if(chat[i]?.is_user&&!chat[i]?.is_system)return i;return -1;}

function currentRpgIds(chat){
  const start=lastUserIndex(chat);
  return new Set(chat.slice(start+1).flatMap(m=>Array.isArray(m?.extra?.tool_invocations)?m.extra.tool_invocations.filter(v=>v?.name==='rpg_roll').map(v=>v.id):[]));
}

function validatedBatches(batches){
  if(!Array.isArray(batches)||!batches.length)return [];
  const parsed=batches.map(b=>parseRpgResult({ok:true,...b}));
  if(parsed.some((b,i)=>!b||b.batch!==i+1))return [];
  return parsed;
}

function sameBatch(a,b){return JSON.stringify([a.batch,a.dice])===JSON.stringify([b.batch,b.dice]);}

function hiddenCardIndices(chat){
  const out=[];
  chat.forEach((m,i)=>{
    const v=m?.extra?.tool_invocations;
    if(m?.is_system&&!m.is_user&&(m.extra?.rpgDicePrivate===true||Array.isArray(v)&&v.length>0&&v.every(t=>t?.name==='rpg_roll')))out.push(i);
  });
  return out;
}

function privatizeDiceCard(chat,invocations,batches,renderOther){
  const m=chat.at(-1),saved=m?.extra?.tool_invocations,valid=validatedBatches(batches);
  if(!m?.is_system||m.is_user||!Array.isArray(saved)||!Array.isArray(invocations)||!valid.length||
    saved.length!==invocations.length||!saved.every((t,i)=>t.id===invocations[i]?.id&&t.name===invocations[i]?.name))return 0;
  const keep=saved.filter(t=>{
    if(t.name!=='rpg_roll'||t.error)return true;
    const result=parseRpgResult(t.result);
    return !result||!valid.some(b=>sameBatch(b,result));
  });
  if(keep.length===saved.length)return 0;
  const extra={...m.extra};
  let content;
  if(keep.length){
    if(typeof renderOther!=='function')return 0;
    content=renderOther(keep);
    extra.tool_invocations=keep;
  }else{
    content='RPG：内部判定已完成';
    delete extra.tool_invocations;
    extra.rpgDicePrivate=true;
  }
  // Leave a tiny system placeholder so user-message indices and anti-reroll keys never shift.
  m.extra=extra;
  m.mes=content;
  return saved.length-keep.length;
}

function stripRpgPairs(messages,keepIds=new Set()){
  const counts=new Map(),results=new Map();
  for(const m of messages){
    if(Array.isArray(m?.tool_calls))for(const t of m.tool_calls)counts.set(t.id,(counts.get(t.id)||0)+1);
    if(m?.role==='tool')results.set(m.tool_call_id,(results.get(m.tool_call_id)||0)+1);
  }
  const out=[];let removed=0;
  for(let i=0;i<messages.length;i++){
    const m=messages[i],calls=m?.tool_calls;
    if(m?.role!=='assistant'||!Array.isArray(calls)||!calls.length){out.push(m);continue;}
    const drop=calls.filter(t=>isRpgTool(t)&&!keepIds.has(t.id));
    if(!drop.length){out.push(m);continue;}
    const ids=new Set(calls.map(t=>t.id));
    if(ids.size!==calls.length||calls.some(t=>typeof t.id!=='string'||!t.id||counts.get(t.id)!==1||results.get(t.id)!==1)){out.push(m);continue;}
    const end=i+1+calls.length,group=messages.slice(i+1,end);
    if(group.length!==calls.length||group.some(t=>t?.role!=='tool'||!ids.has(t.tool_call_id))||
      new Set(group.map(t=>t.tool_call_id)).size!==calls.length){out.push(m);continue;}
    const dropped=new Set(drop.map(t=>t.id)),remaining=calls.filter(t=>!dropped.has(t.id));
    if(remaining.length)out.push({...m,tool_calls:remaining});
    else if(m.content!=null&&m.content!==''){
      const copy={...m};delete copy.tool_calls;delete copy.reasoning;delete copy.reasoning_details;delete copy.signature;
      out.push(copy);
    }
    out.push(...group.filter(t=>!dropped.has(t.tool_call_id)));
    i=end-1;removed+=drop.length;
  }
  const unresolved=out.some(m=>Array.isArray(m?.tool_calls)&&m.tool_calls.some(t=>isRpgTool(t)&&!keepIds.has(t.id)));
  return {messages:out,removed,unresolved};
}

function fastToolDefinition(t){
  const parameters=t.function.parameters??{},properties=parameters.properties??{};
  return {...t,function:{...t.function,description:FAST_PLAN+' '+DICE_NOTATION+' '+t.function.description,parameters:{...parameters,properties:{...properties,batch:{...properties.batch,minimum:1,maximum:1,description:'快速模式固定 batch=1。'}}}}};
}

function fastResults(batches){
  return '[RPG 本回合内部结算数据]\n'+batches.map(b=>'B'+b.batch+' '+b.dice.map(d=>d.purpose.replace(/\s+/g,' ').trim()+': '+d.count+'D'+d.sides+'='+d.rolls.join(',')).join('；')).join('\n')+'\n'+DICE_NOTATION+'\n'+FAST_SETTLE;
}

function prepareFastRequest(request,chat,batches,parseYaml){
  const stats={fast:true,compacted:0,duplicates:0,guarded:false,auto:false,removed:false,phase:'idle',diceGroups:0};
  if(!request||!Array.isArray(request.messages))return stats;
  const current=validatedBatches(batches),hasCurrent=current.length>0;
  const gameplay=!request.json_schema&&!['quiet','impersonate'].includes(request.type);
  const keep=hasCurrent?new Set():currentRpgIds(chat);
  const scrub=stripRpgPairs(request.messages,keep);
  if(scrub.removed)request.messages=scrub.messages;
  stats.compacted=scrub.removed;
  const tools=Array.isArray(request.tools)?request.tools:[],hasRpg=tools.some(isRpgTool);
  const others=tools.filter(t=>!isRpgTool(t));
  if(!gameplay)return stats;
  if(!hasCurrent){
    if(hasRpg&&request.type!=='continue'){
      request.tools=tools.map(t=>isRpgTool(t)?fastToolDefinition(t):t);
      if(request.tool_choice==='required'||request.tool_choice?.function?.name==='rpg_roll'){request.tool_choice='auto';stats.auto=true;}
      request.messages=[...request.messages,{role:'user',content:FAST_PLAN}];
      stats.phase='planning';
    }
    return stats;
  }
  stats.diceGroups=current.reduce((n,b)=>n+b.dice.length,0);
  // The ledger, rather than a provider's tool-message translation, is the source of current dice.
  request.messages=[...request.messages,{role:'user',content:fastResults(current)}];
  stats.phase='settling';
  const isCustom=request.chat_completion_source==='custom'||typeof request.custom_include_body==='string'||typeof request.custom_exclude_body==='string';
  const exclude=isCustom&&!others.length?addExclusions(request.custom_exclude_body,['tools','tool_choice'],parseYaml):'';
  if(scrub.unresolved||exclude===null){
    // Do not corrupt an incomplete tool exchange or a user's custom YAML.
    if(hasRpg&&!others.length)request.tool_choice='none';
    stats.phase='fallback';return stats;
  }
  if(others.length){
    request.tools=others;
    if(request.tool_choice==='required'||request.tool_choice?.function?.name==='rpg_roll')request.tool_choice='auto';
  }else{
    delete request.tools;delete request.tool_choice;
    if(isCustom)request.custom_exclude_body=exclude;
  }
  stats.removed=true;stats.guarded=true;
  return stats;
}
export {fastEnabled,hiddenCardIndices,privatizeDiceCard,stripRpgPairs,prepareFastRequest};
