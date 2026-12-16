// Request-only isolation and response audit for Random mode.
// The audit is a model declaration, not a deterministic combat engine.
const AUDIT=/<!--\s*RPGDICE:(.*?)-->/gs;
const CURRENT_HEADER='[RPG 本回合 Random 预投骰池]';
const OLD_MARKERS=/^\s*\[(?:RPG 本回合 Random 预投骰池|RPG 本回合内部结算数据|RPG 本回合锁定裁决|本回合已取得骰点|历史投骰记录|RPG 独立辅助判定[^\]]*)\]/m;
const OLD_RULES=/<RPG dice rules>[\s\S]*?<\/RPG dice rules>/gi;
const OLD_RULE_SIGNATURE=/快速工具模式|独立辅助判定模式|独立裁判模式|第一击武器伤害D8|第一击技能伤害D10/;
const OLD_RAW=/(?:\bB[0-9]+\s+[^\n]*?\b[0-9]+D[0-9]+\s*[=:：]|\b[0-9]+D[0-9]+\s*=\s*\d+|\[RPG 本回合内部结算数据\])/i;
const LEGACY_FAILURE=/^当前 Random 模式没有可安全使用的固定骰池。|^本回合使用快速模式：/m;
export function stripAudit(text){return String(text??'').replace(AUDIT,'').replace(/<!--\s*RPGDICE:[^]*$/,'');}
function cleanText(text,assistant){
 let s=stripAudit(text);
 // Older copied plugin rules contain mutually exclusive mode instructions and outdated examples.
 // Keep the user's actual worldbook, including the new D20-only <RPG dice rules> entry.
 s=s.replace(OLD_RULES,block=>OLD_RULE_SIGNATURE.test(block)?'':block);
 if(assistant){
  s=s.replace(/<(think_nya|thinking|think|analysis)>[\s\S]*?<\/\1>/gi,block=>OLD_RAW.test(block)?'':block);
  s=s.replace(/^\s*B\d+\s+[^\n]*?\b\d+D\d+\s*[=:：][^\n]*$/gmi,'');
 }
 // Synthetic payloads from older RPG modes were sent as separate messages, sometimes merged into a user message.
 // They are always terminal blocks; preserve text before the header, never touch game/status tags.
 const old=OLD_MARKERS.exec(s),fail=LEGACY_FAILURE.exec(s);
 const cut=Math.min(old?.index??s.length,fail?.index??s.length);
 if(cut<s.length){
  const tail=s.slice(cut),next=tail.search(/\n(?=<(?:game|background|summary|投骰|Health judge)>|状态栏(?:\s|$))/i);
  s=s.slice(0,cut).trimEnd()+(next<0?'':tail.slice(next));
 }
 return s;
}
export function isolateRandomMessages(messages){
 let cleaned=0;const result=[];
 const ids=new Set((messages??[]).flatMap(m=>Array.isArray(m?.tool_calls)?m.tool_calls.filter(t=>t?.function?.name==='rpg_roll').map(t=>t.id).filter(Boolean):[]));
 for(const msg of messages??[]){
  if(!msg||typeof msg!=='object'){result.push(msg);continue;}
  if(msg.role==='tool'&&ids.has(msg.tool_call_id)){cleaned++;continue;}
  let content=msg.content;
  const remaining=Array.isArray(msg.tool_calls)?msg.tool_calls.filter(t=>t?.function?.name!=='rpg_roll'):null;
  const removedCalls=remaining&&remaining.length!==msg.tool_calls.length;
  if(removedCalls){cleaned++;if(!remaining.length&&(content==null||content===''))continue;}
  const assistant=msg.role==='assistant';
  if(typeof content==='string')content=cleanText(content,assistant);
  else if(Array.isArray(content))content=content.map(p=>p?.type==='text'&&typeof p.text==='string'?{...p,text:cleanText(p.text,assistant)}:p).filter(p=>p?.type!=='text'||typeof p.text==='string'&&p.text.trim());
  else if(!removedCalls){result.push(msg);continue;}
  const changed=typeof content==='string'?content!==msg.content:JSON.stringify(content)!==JSON.stringify(msg.content);
  if(changed)cleaned++;
  if(changed&&(typeof content==='string'?!content.trim():!content.length)&&!msg.tool_calls?.length&&msg.role!=='tool')continue;
  const copy=changed?{...msg,content}:{...msg};
  if(removedCalls){if(remaining.length)copy.tool_calls=remaining;else delete copy.tool_calls;delete copy.reasoning;delete copy.reasoning_details;delete copy.signature;}
  // Some providers require signed reasoning replay. Never alter signed reasoning or tool protocol.
  if(assistant&&typeof copy.reasoning==='string'&&!copy.signature&&!copy.reasoning_details&&OLD_RAW.test(copy.reasoning)){
   delete copy.reasoning;cleaned++;
  }
  result.push(copy);
 }
 return {messages:result,cleaned};
}
// Stable per turn and pool; the identifier correlates an audit, not a cryptographic proof.
export function poolAuditId(key,pool){
 let h=2166136261;
 for(const ch of JSON.stringify([key,pool])){h^=ch.charCodeAt(0);h=Math.imul(h,16777619);}
 return 'p'+(h>>>0).toString(16).padStart(8,'0');
}
export function normalizeOffsets(pool,offsets={}){
 const out={};
 for(const d of pool.dice){
  const n=offsets[d.sides]??0;
  if(!Number.isInteger(n)||n<0||n>d.count)throw Error('骰池续写位置无效');
  out[d.sides]=n;
 }
 return out;
}
export function auditPrompt(id){
 return '在最终回复BGM标签之前附上一条机器校验注释（不在剧情、思考、状态栏或其他标签中复述骰点）：<!--RPGDICE:{"id":"'+id+'","uses":[],"exhausted":false}-->。uses 是数组，每项格式为 [面数,序号,实际点数]，必须逐项记录本次实际消耗的所有骰点，按事件顺序，每消耗一枚增加对应队列序号；JSON中必须使用实际整数，没有随机判定时 uses 为 []。exhausted 仅在所需队列已全部用完且仍需骰子时为 true。校验注释由插件读取并移除，不属于对玩家显示的原始骰点。禁止省略、伪造校验记录或将未消耗骰点列入 uses。';
}
export function inspectAudit(text,pool,id,offsets={},reasoning=''){
 const source=String(text??''),blocks=[...source.matchAll(AUDIT)];const clean=stripAudit(source);
 const errors=[],start=normalizeOffsets(pool,offsets),next={...start},groups=new Map(pool.dice.map(d=>[d.sides,d]));
 const strict=groups.size===1&&groups.has(20);
 const checkText=clean+'\n'+String(reasoning??'');
 if(strict&&/\b\d+D(?!20\b)\d+\b/i.test(checkText))errors.push('发现非D20骰式');
 if(blocks.length!==1)errors.push(blocks.length?'出现重复骰池校验单':'缺少骰池校验单');
 let parsed=null;
 if(blocks.length===1){
  try{parsed=JSON.parse(blocks[0][1]);}catch{errors.push('骰池校验JSON无效');}
 }
 let exhausted=false,used=0;
 if(parsed){
  if(parsed.id!==id)errors.push('骰池ID不匹配（旧回合或伪造）');
  if(!Array.isArray(parsed.uses)||parsed.uses.length>500||typeof parsed.exhausted!=='boolean')errors.push('骰池校验格式错误');
  else{
   exhausted=parsed.exhausted;
   for(const entry of parsed.uses){
    if(!Array.isArray(entry)||entry.length!==3||!entry.every(Number.isInteger)){errors.push('骰点记录格式错误');break;}
    const [sides,index,value]=entry,group=groups.get(sides);
    if(!group){errors.push('使用不存在的D'+sides);break;}
    if(index!==next[sides]+1||index>group.count){errors.push('D'+sides+'序号错误：重复、跳号或超出容量');break;}
    if(value!==group.rolls[index-1]){errors.push('D'+sides+'#'+index+'点数与固定池不符');break;}
    next[sides]=index;used++;
   }
   if(exhausted&&!pool.dice.some(d=>next[d.sides]===d.count))errors.push('骰池尚未耗尽却报告耗尽');
   if(strict&&next[20]<groups.get(20).count&&/(?:骰池(?:已)?耗尽|骰点(?:已)?耗尽|(?:缺少|没有|未提供)[^。；\n]{0,24}(?:骰点|反击骰)|骰点不足|没有剩余骰点)/.test(checkText))errors.push('回复声称骰点不足，但D20仍有剩余');
  }
 }
 const count=pool.dice.reduce((n,d)=>n+d.count,0),totalUsed=Object.values(next).reduce((n,v)=>n+v,0);
 return {clean,ok:errors.length===0,errors,used,totalUsed,remaining:count-totalUsed,offsets:next,id,exhausted};
}
export {CURRENT_HEADER};
