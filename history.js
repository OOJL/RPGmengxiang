// Request-only RPG history compression. Never modifies saved chat or dice metadata.
import {DICE_NOTATION} from './dice.js';
function parseRpgResult(value) {
  try {
    const r=typeof value==='string'?JSON.parse(value):value;
    if(r?.ok!==true||!Number.isInteger(r.batch)||r.batch<1||!Array.isArray(r.dice)||!r.dice.length)return null;
    const dice=r.dice.map(d=>{
      if(typeof d?.purpose!=='string'||!d.purpose.trim()||!Number.isInteger(d.sides)||d.sides<1||
        !Number.isInteger(d.count)||d.count<1||!Array.isArray(d.rolls)||d.rolls.length!==d.count||
        d.rolls.some(n=>!Number.isInteger(n)||n<1||n>d.sides))throw Error('Invalid dice result');
      return {purpose:d.purpose,sides:d.sides,count:d.count,rolls:[...d.rolls]};
    });
    return {batch:r.batch,dice,replayed:r.replayed===true};
  }catch{return null;}
}

function fingerprint(r){return JSON.stringify([r.batch,r.dice]);}

function pureRpgBlock(m){
  const v=m?.extra?.tool_invocations;
  if(!Array.isArray(v)||!v.length||!m.is_system||m.is_user||v.some(i=>i?.name!=='rpg_roll'||i.error||typeof i.id!=='string'||!i.id))return null;
  const records=v.map(i=>({id:i.id,result:parseRpgResult(i.result)}));
  if(records.some(i=>!i.result)||new Set(records.map(i=>i.id)).size!==records.length)return null;
  return records;
}

function historyPrefs(m){
  return {compactHistory:m?.compactHistory!==false,historyKeep:Number.isInteger(m?.historyKeep)?Math.min(10,Math.max(0,m.historyKeep)):0,guardLoop:m?.guardLoop!==false,hideHistory:m?.hideHistory===true};
}

function oldRpgBlocks(chat,keep=0){
  const users=[];
  for(let i=0;i<chat.length;i++)if(chat[i]?.is_user&&!chat[i]?.is_system)users.push(i);
  const cutoff=users[users.length-1-keep];
  if(cutoff===undefined)return [];
  const counts=new Map();
  for(const m of chat)for(const v of (Array.isArray(m?.extra?.tool_invocations)?m.extra.tool_invocations:[]))if(typeof v?.id==='string')counts.set(v.id,(counts.get(v.id)||0)+1);
  let turn=-1,settled=false;
  const out=[];
  for(let i=cutoff-1;i>=0;i--){
    const m=chat[i];
    if(m?.is_user){turn=-1;settled=false;continue;}
    if(m&&!m.is_system&&typeof m.mes==='string'&&m.mes.trim()){settled=true;continue;}
    if(!settled)continue;
    const records=pureRpgBlock(m);
    if(!records||records.some(r=>counts.get(r.id)!==1))continue;
    if(turn<0){turn=i;while(turn>=0&&!chat[turn]?.is_user)turn--;}
    if(turn>=0)out.push({index:i,turn,records});
  }
  return out.reverse();
}

function summarizeResult(r){
  return 'B'+r.batch+' '+r.dice.map(d=>d.purpose.replace(/\s+/g,' ').trim()+': '+d.count+'D'+d.sides+'='+d.rolls.join(',')).join('；');
}

function compactRpgHistory(messages,blocks){
  if(!Array.isArray(messages)||!blocks.length)return {messages,compacted:0,duplicates:0};
  const byId=new Map(blocks.flatMap(b=>b.records.map(r=>[r.id,{block:b,result:r.result}])));
  const counts=new Map();
  for(const m of messages)if(Array.isArray(m?.tool_calls))for(const t of m.tool_calls)counts.set(t.id,(counts.get(t.id)||0)+1);
  const resultCounts=new Map();
  for(const m of messages)if(m?.role==='tool')resultCounts.set(m.tool_call_id,(resultCounts.get(m.tool_call_id)||0)+1);
  const seen=new Set(),out=[];let compacted=0,duplicates=0;
  for(let i=0;i<messages.length;i++){
    const m=messages[i],calls=m?.tool_calls;
    if(m?.role!=='assistant'||!Array.isArray(calls)||!calls.length||!(m.content==null||m.content==='')||
      calls.some(c=>c?.function?.name!=='rpg_roll'||!byId.has(c.id)||counts.get(c.id)!==1||resultCounts.get(c.id)!==1)){
      out.push(m);continue;
    }
    const ids=new Set(calls.map(c=>c.id));
    const first=byId.get(calls[0].id).block;
    if(ids.size!==calls.length||first.records.length!==calls.length||calls.some(c=>byId.get(c.id).block!==first)){out.push(m);continue;}
    let end=i+1;const results=new Map();
    while(end<messages.length&&messages[end]?.role==='tool'){
      const v=messages[end];if(!ids.has(v.tool_call_id)||results.has(v.tool_call_id))break;
      const r=parseRpgResult(v.content);
      if(!r||fingerprint(r)!==fingerprint(byId.get(v.tool_call_id).result))break;
      results.set(v.tool_call_id,r);end++;
    }
    if(results.size!==ids.size){out.push(m);continue;}
    const summaries=[];
    for(const c of calls){
      const r=results.get(c.id),key=JSON.stringify([first.turn,fingerprint(r)]);
      if(seen.has(key)){duplicates++;continue;}
      seen.add(key);summaries.push(summarizeResult(r));
    }
    if(summaries.length)out.push({role:'assistant',content:(first.current?'[本回合已取得骰点] ':'[历史投骰记录] ')+summaries.join('；')});
    i=end-1;compacted++;
  }
  return {messages:out,compacted,duplicates};
}

function liveRpgBlocks(chat) {
  let start=-1;
  for(let i=chat.length-1;i>=0;i--)if(chat[i]?.is_user&&!chat[i]?.is_system){start=i;break;}
  if(start<0)return [];
  const counts=new Map();
  for(const m of chat)for(const v of (Array.isArray(m?.extra?.tool_invocations)?m.extra.tool_invocations:[]))if(typeof v?.id==='string')counts.set(v.id,(counts.get(v.id)||0)+1);
  const out=[];
  for(let i=start+1;i<chat.length;i++){
    const records=pureRpgBlock(chat[i]);
    if(records&&records.every(r=>counts.get(r.id)===1))out.push({index:i,turn:start,records,current:true});
  }
  return out;
}

function currentReplay(chat,messages){
  const blocks=liveRpgBlocks(chat);
  const rpgIds=new Set(messages.flatMap(m=>Array.isArray(m?.tool_calls)?m.tool_calls.filter(c=>c?.function?.name==='rpg_roll').map(c=>c.id):[]));
  const sent=new Map(messages.filter(m=>m?.role==='tool'&&rpgIds.has(m.tool_call_id)).map(m=>[m.tool_call_id,parseRpgResult(m.content)]));
  const ordered=blocks.flatMap(b=>b.records.map(r=>({...r,index:b.index})));
  const latest=ordered.filter(r=>sent.has(r.id)&&sent.get(r.id)&&fingerprint(sent.get(r.id))===fingerprint(r.result)).at(-1);
  if(!latest?.result.replayed)return null;
  const later=chat.slice(latest.index+1);
  // Do not act on a prior finished response or a later unrelated tool invocation.
  if(later.some(m=>m?.is_user||Array.isArray(m?.extra?.tool_invocations)||(!m?.is_system&&typeof m?.mes==='string'&&!['','...'].includes(m.mes.trim()))))return null;
  const prior=ordered.some(r=>r.index<latest.index&&r.id!==latest.id&&fingerprint(r.result)===fingerprint(latest.result));
  return prior?{blocks,latest}:null;
}

function addExclusions(raw,keys,parseYaml){
  let parsed;
  const source=typeof raw==='string'?raw.trim():'';
  if(!source)parsed=[];
  else if(typeof parseYaml==='function'){
    try{parsed=parseYaml(source);}catch{return null;}
  }else{
    try{parsed=JSON.parse(source);}catch{
      const lines=source.split(/\r?\n/).map(s=>s.trim()).filter(s=>s&&!s.startsWith('#'));
      if(lines.every(s=>/^-\s+[A-Za-z_][\w.-]*\s*(?:#.*)?$/.test(s)))parsed=lines.map(s=>s.replace(/^-\s+/,'').split(/\s+#/)[0].trim());
      else if(/^[A-Za-z_][\w.-]*$/.test(source))parsed=source;
      else return null;
    }
  }
  const current=Array.isArray(parsed)?parsed:typeof parsed==='string'?[parsed]:parsed&&typeof parsed==='object'?Object.keys(parsed):parsed==null?[]:null;
  if(!current||current.some(k=>typeof k!=='string'))return null;
  return JSON.stringify([...new Set([...current,...keys])]);
}

function prepareRpgRequest(request,chat,prefs,parseYaml){
  const empty={compacted:0,duplicates:0,guarded:false,auto:false,removed:false};
  if(!request||!Array.isArray(request.messages))return empty;
  const p=historyPrefs(prefs);
  const generation=!request.json_schema&&!['quiet','impersonate','continue'].includes(request.type);
  const tools=Array.isArray(request.tools)?request.tools:[];
  const hasRpg=tools.some(t=>t?.type==='function'&&t.function?.name==='rpg_roll');
  const others=tools.filter(t=>!(t?.type==='function'&&t.function?.name==='rpg_roll'));
  const onlyRpg=hasRpg&&!others.length;
  const old=p.compactHistory?oldRpgBlocks(chat,p.historyKeep):[];
  let result=compactRpgHistory(request.messages,old);
  let guarded=false,auto=false,removed=false;
  const replay=generation&&p.guardLoop?currentReplay(chat,result.messages):null;
  if(replay){
    const live=compactRpgHistory(result.messages,replay.blocks);
    const liveIds=new Set(replay.blocks.flatMap(b=>b.records.map(r=>r.id)));
    const remaining=live.messages.some(m=>Array.isArray(m?.tool_calls)&&m.tool_calls.some(t=>liveIds.has(t.id))||m?.role==='tool'&&liveIds.has(m.tool_call_id));
    // Convert complete current RPG pairs into ordinary text before withdrawing its definition.
    // If a pair is incomplete, keep protocol intact and use the weaker none strategy.
    const isCustom=request.chat_completion_source==='custom'||typeof request.custom_include_body==='string'||typeof request.custom_exclude_body==='string';
    const noTools=!others.length;
    const exclude=isCustom&&noTools?addExclusions(request.custom_exclude_body,['tools','tool_choice'],parseYaml):'';
    if(live.compacted&&!remaining&&exclude!==null){
      result={messages:live.messages,compacted:result.compacted+live.compacted,duplicates:result.duplicates+live.duplicates};
      if(noTools){
        delete request.tools;
        delete request.tool_choice;
        if(isCustom)request.custom_exclude_body=exclude;
      }else{
        request.tools=others;
        if(request.tool_choice==='required'||request.tool_choice?.function?.name==='rpg_roll')request.tool_choice='auto';
      }
      // Keep the instruction close to the current results, but do not add a new user turn to the saved chat.
      const lastLive=result.messages.findLastIndex(m=>m?.role==='assistant'&&typeof m.content==='string'&&m.content.startsWith('[本回合已取得骰点]'));
      if(lastLive>=0)result.messages[lastLive]={...result.messages[lastLive],content:result.messages[lastLive].content+'\n'+DICE_NOTATION+'\n本回合上述骰点已固定。直接按世界书结算并输出剧情及状态栏；若有尚未取得的必要骰点，先输出可确定部分并保留未结算事项，不得编造或重投。'};
      guarded=true;removed=true;
    }else if(onlyRpg){
      request.tool_choice='none';guarded=true;
    }
  }
  if(!guarded&&generation&&onlyRpg&&(request.tool_choice==='required'||request.tool_choice?.function?.name==='rpg_roll')){
    request.tool_choice='auto';auto=true;
  }
  if(result.compacted)request.messages=result.messages;
  return {compacted:result.compacted,duplicates:result.duplicates,guarded,auto,removed};
}
export {parseRpgResult,historyPrefs,oldRpgBlocks,compactRpgHistory,liveRpgBlocks,currentReplay,addExclusions,prepareRpgRequest};
