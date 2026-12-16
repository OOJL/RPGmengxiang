import {createRollService,DICE_NOTATION} from './dice.js';
import {historyPrefs,oldRpgBlocks,prepareRpgRequest} from './history.js';
import {fastEnabled,hiddenCardIndices,privatizeDiceCard,prepareFastRequest} from './fast.js';
import {auxEnabled,normalizeAuxConfig,normalizeAuxUrl,validateAuxConfig,selectAuxContext,requestAuxPlan,hasAuxNoDice,markAuxNoDice,prepareAuxWithoutDice} from './auxiliary.js';
import {JUDGE_SYSTEM,judgeEnabled,parseJudgePlan,getLockedJudgement,lockJudgement,prepareJudgeRequest} from './judge.js';
import {DEFAULT_POOL,poolEnabled,getPoolSpec,parsePoolSpec,formatPoolSpec,poolSize,createPoolBuffer,getLockedPool,needsRandomMigration,lockPool,formatPoolPreview,prepareRandomPoolRequest} from './random-pool.js';
import {inspectAudit,stripAudit,poolAuditId} from './pool-audit.js';

const KEY='rpg_dice_v1';
const LEGACY_KEY='rpg_engine_combat_xp_v1';
const AUX_CONFIG='rpg_dice_aux_v1',AUX_SESSION='rpg_dice_aux_session_v1';
const context=()=>globalThis.SillyTavern?.getContext?.();
const defaults=c=>({enabled:c?.chatMetadata?.[LEGACY_KEY]?.enabled===true,poolMode:true,turns:[]});
const read=(c=context())=>{
  const m=c?.chatMetadata?.[KEY]??defaults(c);
  return typeof m.poolMode==='boolean'?m:{...m,poolMode:poolEnabled(m)};
};
const hasChat=(c=context())=>Boolean(c?.chatMetadata&&(c.chat?.length||c.chatId||c.groupId));
function turnKey(c){const chat=c?.chat??[];for(let i=chat.length-1;i>=0;i--){const m=chat[i];if(m.is_user&&!m.is_system)return JSON.stringify([i,m.send_date??'',m.mes??'']);}return null;}
async function persist(c,data){
  if(context()?.chatMetadata!==c.chatMetadata)throw Error('Chat changed during operation');
  data=typeof data.poolMode==='boolean'?data:{...data,poolMode:poolEnabled(data)};
  const previous=c.chatMetadata[KEY];c.chatMetadata[KEY]=data;
  try{await c.saveMetadata();}catch(e){if(c.chatMetadata[KEY]===data){if(previous===undefined)delete c.chatMetadata[KEY];else c.chatMetadata[KEY]=previous;}throw e;}
  render();
}
const effectiveFast=m=>poolEnabled(m)||auxEnabled(m)||fastEnabled(m);
const poolBuffer=createPoolBuffer();
const poolForTurn=(c,m=read(c))=>getLockedPool(m,turnKey(c));
const effectivePool=(c,m=read(c))=>poolEnabled(m)||poolForTurn(c,m)!==null;
const service=createRollService({context,read,persist,hasChat,turnKey,singleBatch:m=>requestHook&&effectiveFast(m)});
// Materialize the effective default for existing enabled chats so other scripts
// reading chatMetadata directly see the same mode as the plugin UI.
const modeMigrations=new WeakSet();
function ensureSavedMode(c,m){
  if(!hasChat(c)||!m.enabled||typeof c.chatMetadata[KEY]?.poolMode==='boolean')return;
  const owner=c.chatMetadata;
  if(modeMigrations.has(owner))return;
  modeMigrations.add(owner);
  service.serial(async()=>{
    const now=context();
    if(now?.chatMetadata!==owner||!hasChat(now)||!read(now).enabled||typeof owner[KEY]?.poolMode==='boolean')return;
    await persist(now,read(now));
  }).catch(e=>console.warn('[RPG Dice] Default mode migration failed:',e)).finally(()=>modeMigrations.delete(owner));
}
const PROMPT="<RPG dice rules>\n所有需要随机数的游戏机制按当前插件模式取得真实骰点；工具模式调用 rpg_roll，Random 模式顺序使用本回合骰池，独立辅助/裁判模式使用插件转交的固定数据。骰子面数与数量依据实际世界书规则。AI负责剧情和适用的规则结算，独立裁判模式由插件执行公式。\n\n- 骰式严格解释：nDs 表示独立投掷 n 枚 s 面骰，每枚原始骰点是 1 至 s 的整数（含端点）。1D20 = 一次二十面骰，原始点数只能是 1～20；每项规定为 1D20 的命中、属性检定或其他判定只消耗一枚 D20，不得将多枚 D20 求和、取最大或把加成当作原始骰点。2D20 才是两枚 D20，只有世界书明确要求时才使用相应多骰规则。属性修正、难度、最终判定值、伤害与经验属于公式结算，可按实际规则超过20；绝不截断最终值为20。\n\n- 快速工具模式（关闭 Random 后可选）：每条玩家消息如需随机判定，只调用一次 rpg_roll，固定 batch=1；同时提交本回合所有预见的骰组（含条件伤害、触发、反击等），按实际条件决定是否生效。仅切换到多阶段模式时才允许后续 batch=2、3 等。\n- 投骰前确定行动、判定用途、目标、骰子面数和数量。每个骰组提交唯一purpose、sides、count；例如第一击命中D20、第一击武器伤害D20、第一击技能伤害D20。\n- 快速模式在投骰前一次声明必要的条件分支骰组，未触发的条件骰作废，禁止用作其他用途。多阶段模式中，确实依赖前序结果的新判定才另开下一批。\n- 必须按purpose及组内顺序使用返回的全部适用骰子。禁止挑选高点数、调换用途、丢弃不利结果、编造骰子、为同一判定改名重投或额外请求备用骰子。未触发条件的预投骰应标记不适用，不得挪作他用。\n- 重生成同一条消息时复用相同批次及用途；插件会返回已有结果。不得通过增加批次、修改用途或更改面数重投已有判定。\n- 装备、技能、道具和经验的骰式统一为静态格式，如7+1D20。调用插件获得一枚D20结果后，由AI按世界书计算7+该骰点；不再使用酒馆roll宏。\n- 按原世界书执行全部判定、输出结算结果、剧情和状态栏。快速模式原始骰点仅供AI内部计算，不在正文重复列出骰子数字、工具JSON、骰子卡片或逐项投骰记录；如原有格式要求投骰明细，快速模式只保留行动与最终结果。多阶段模式仍可按原格式展示。\n- 工具报错时先修正调用参数；已有结果必须复用，不得以自编数字代替。\n- 工具返回 ok:true 时立即使用全部适用骰点。replayed:true 表示已有结果。快速模式在收到骰点后必须直接输出正文，不能申请下一批；多阶段模式仅在确实缺少独立新判定时追加批次。\n- 本回合骰点齐全时，结束工具调用，直接输出完整剧情与结算。若工具暂不可用，不得伪造骰点；已有结果仍有效。\n- 快速模式的 [RPG 本回合内部结算数据] 只对本次生成有效，上一回合骰点不进入后续请求。历史剧情、伤害和状态栏照常保留。多阶段模式的 [历史投骰记录] 仅用于回忆。\n- 如果插件因连续重复投骰暂时撤下工具，[本回合已取得骰点] 仍是本回合真实固定骰点，直接用来结算。不得为了获取已经固定的点数再次调用；缺少必要骰点时先结算可确定部分，保留未结算事项。\n- 独立辅助判定模式：若收到 [RPG 本回合内部结算数据]，这些骰点已由插件生成并固定，直接按原规则结算，不再调用 rpg_roll。若收到 [RPG 独立辅助判定：本回合无需投骰]，直接输出正文；若辅助判定不可用且没有骰点，不得伪造。独立模式仍遵守快速模式的静默与条件骰规则。\n- 独立裁判模式：收到 [RPG 本回合锁定裁决] 时，以插件提供的最终命中、伤害、效果、HP、经验、资源等裁决为准，直接演绎并同步状态栏。已裁决事项不得改算、改骰或改变结果；条件未成立的事项不生效，待判定事项不虚构。仅输出剧情及最终状态，不显示内部裁判 JSON 或原始骰点。\n- 默认 Random 预投骰池模式：收到 [RPG 本回合 Random 预投骰池] 时，优先使用其取用规则，不再调用 rpg_roll，也不使用 roll 宏。根据原世界书判断随机事项，每种面数从首枚按顺序消耗，禁止选择、跳过、重复、换面数或根据已知骰点改动规则和难度；无判定直接忽略，数量不足保留待判定。条件未触发不消耗相关骰点。剧情和状态栏只显示最终结果，不展示骰池或原始骰点。重生成沿用本回合固定池。\n</RPG dice rules>\n";
const tool={
  name:'rpg_roll',displayName:'RPG：随机投骰',
  description:DICE_NOTATION+' 通用随机骰子。每个骰组先确定唯一用途purpose、面数sides、数量count；按指定顺序返回真实随机点数，不计算任何RPG规则。每条玩家消息从batch=1开始，依赖前一步的新判定依次增加batch；相同批次必须复用，禁止对同一用途重投、改名重投、挑选点数或交换用途。已有批次不可修改。ok:true 或 replayed:true 后直接采用结果；骰点齐全就停止调用并输出正文，只有缺少新判定时才能调用下一批。',
  parameters:{type:'object',properties:{
    batch:{type:'integer',description:'本条玩家消息的批次，从1连续递增；重新生成时复用原批次。',minimum:1,maximum:32},
    dice:{type:'array',description:'按实际用途排列的骰组，不得提交备用骰。',minItems:1,maxItems:40,items:{type:'object',properties:{
      purpose:{type:'string',description:'具体行动、目标、判定种类；本条玩家消息内唯一。',maxLength:160},
      sides:{type:'integer',description:'单枚骰子的面数。例如1D20为sides=20，原始点数1～20。',minimum:1,maximum:1000000},
      count:{type:'integer',description:'骰子数量。例如1D20为count=1；不得把骰池总数量填为单次判定数量。',minimum:1,maximum:100}
    },required:['purpose','sides','count']}}
  },required:['batch','dice']},
  action:args=>{const c=context(),m=read(c);if(effectivePool(c,m))return JSON.stringify({ok:false,error:'Random pool mode uses the fixed pool only. Do not call rpg_roll.'});if(auxEnabled(m)&&(hasAuxNoDice(m,turnKey(c))||getLockedJudgement(m,turnKey(c))))return JSON.stringify({ok:false,error:'Independent planner already fixed this turn.'});return service.roll(args);},
  shouldRegister:()=>{const c=context(),m=read(c);return hasChat(c)&&m.enabled&&!effectivePool(c,m)&&!(requestHook&&auxEnabled(m)&&(currentBatches(c,m).length||hasAuxNoDice(m,turnKey(c))||getLockedJudgement(m,turnKey(c))));},
  stealth:false,formatMessage:()=> 'RPG：随机投骰'
};
let registered=false,panel=null,listeners=false,requestHook=false,privateHook=false;
let lastRequest=null,auxNotice='',auxConfigMemory=normalizeAuxConfig(),sessionCredential=null;
let poolNotice='',poolNoticeOwner=null;
const auxRuns=new WeakMap();
let activeAux=null;
function auxConfig(c=context()){return normalizeAuxConfig(c?.extensionSettings?.[AUX_CONFIG]??auxConfigMemory);}
function credentialFor(config){
  let u;try{u=normalizeAuxUrl(config.url,config.allowHttp);}catch{return '';}
  if(!sessionCredential){try{sessionCredential=JSON.parse(sessionStorage.getItem(AUX_SESSION)||'null');}catch{}}
  return sessionCredential?.url===u&&typeof sessionCredential.key==='string'?sessionCredential.key:'';
}
function rememberCredential(url,key){
  sessionCredential=key?{url,key}:null;
  try{if(sessionCredential)sessionStorage.setItem(AUX_SESSION,JSON.stringify(sessionCredential));else sessionStorage.removeItem(AUX_SESSION);}catch{}
}
function abortAux(){
  if(!activeAux)return;
  const run=activeAux;activeAux=null;run.controller.abort();
  if(auxRuns.get(run.metadata)===run)auxRuns.delete(run.metadata);
}
function resetAux(c=context()){
  abortAux();
  if(c?.chatMetadata)auxRuns.delete(c.chatMetadata);
}
function stillActive(c,key,signal){
  const now=context();
  return !signal.aborted&&now?.chatMetadata===c.chatMetadata&&hasChat(now)&&turnKey(now)===key&&read(now).enabled&&auxEnabled(read(now))&&!effectivePool(now,read(now));
}
function currentAction(c){const m=[...(c.chat??[])].reverse().find(m=>m.is_user&&!m.is_system);return String(m?.mes??'');}
function makeAuxRun(c,request,key){
  const meta=c.chatMetadata,existing=auxRuns.get(meta),judge=judgeEnabled(read(c));
  if(existing?.key===key&&existing.judge===judge)return existing.promise;
  abortAux();
  const run={metadata:meta,key,judge,controller:new AbortController(),promise:null};
  activeAux=run;auxRuns.set(meta,run);
  run.promise=Promise.resolve().then(async()=>{
    const signal=run.controller.signal,cfg=auxConfig(c);
    try{
      const secret=credentialFor(cfg);
      validateAuxConfig(cfg,secret);
      const prompt=selectAuxContext(request.messages,cfg,currentAction(c));
      if(judge)prompt.messages[0]={role:'system',content:JUDGE_SYSTEM};
      lastRequest={metadata:meta,turn:key,aux:true,judge,phase:'aux-planning',contextChars:prompt.contextChars};
      render();
      const plan=await requestAuxPlan({config:cfg,key:secret,messages:prompt.messages,getHeaders:()=>c.getRequestHeaders(),signal,...(judge?{parsePlan:parseJudgePlan}:{})});
      if(!stillActive(c,key,signal)||judgeEnabled(read(c))!==judge)return {kind:'cancelled'};
      if(judge){
        await service.serial(async()=>{
          if(!stillActive(c,key,signal)||!judgeEnabled(read(c)))throw Error('当前裁判回合已改变');
          const m=read(c),next=lockJudgement(m,key,plan.plan);if(next!==m)await persist(c,next);
        });
        if(!stillActive(c,key,signal))return {kind:'cancelled'};
        return {kind:'judged',usage:plan.usage,contextChars:prompt.contextChars,truncated:prompt.truncated};
      }
      if(plan.dice.length){
        const existing=currentBatches(c,read(c));
        if(!existing.length){
          const rolled=JSON.parse(await service.roll({batch:1,dice:plan.dice}));
          if(!rolled.ok)throw Error('真实骰点生成或保存失败');
        }
      }else{
        await service.serial(async()=>{
          if(!stillActive(c,key,signal))throw Error('当前聊天已改变');
          const m=read(c),next=markAuxNoDice(m,key);if(next!==m)await persist(c,next);
        });
      }
      if(!stillActive(c,key,signal))return {kind:'cancelled'};
      return {kind:currentBatches(c,read(c)).length?'rolled':'none',usage:plan.usage,contextChars:prompt.contextChars,truncated:prompt.truncated};
    }catch(e){
      if(!stillActive(c,key,signal))return {kind:'cancelled'};
      return {kind:'failed',error:String(e?.message??'辅助判定失败'),fallback:cfg.fallback};
    }finally{if(activeAux===run)activeAux=null;}
  });
  return run.promise;
}
async function auxiliaryRequest(request,c,parseYaml){
  const key=turnKey(c),m=read(c);
  if(!request||!Array.isArray(request.messages)||!key)return {aux:true,phase:'idle'};
  if(request.json_schema||['quiet','impersonate'].includes(request.type))return prepareAuxWithoutDice(request,parseYaml,'background');
  const locked=getLockedJudgement(m,key);
  if(locked)return {...prepareJudgeRequest(request,locked,parseYaml),source:'cached'};
  const cached=currentBatches(c,m);
  if(cached.length)return {...prepareFastRequest(request,c.chat??[],cached,parseYaml),aux:true,source:'cached'};
  if(hasAuxNoDice(m,key))return {...prepareAuxWithoutDice(request,parseYaml,'none'),source:'cached'};
  if(request.type==='continue')return prepareAuxWithoutDice(request,parseYaml,'background');
  const outcome=await makeAuxRun(c,request,key);
  if(outcome.kind==='cancelled'||context()?.chatMetadata!==c.chatMetadata||turnKey(context())!==key)return {aux:true,phase:'cancelled'};
  if(outcome.kind==='judged'){
    const locked=getLockedJudgement(read(c),key);
    if(locked)return {...prepareJudgeRequest(request,locked,parseYaml),usage:outcome.usage,contextChars:outcome.contextChars,truncated:outcome.truncated};
  }
  if(outcome.kind==='rolled')return {...prepareFastRequest(request,c.chat??[],currentBatches(c,read(c)),parseYaml),aux:true,usage:outcome.usage,contextChars:outcome.contextChars,truncated:outcome.truncated};
  if(outcome.kind==='none')return {...prepareAuxWithoutDice(request,parseYaml,'none'),usage:outcome.usage,contextChars:outcome.contextChars,truncated:outcome.truncated};
  if(outcome.fallback)return {...prepareFastRequest(request,c.chat??[],currentBatches(c,read(c)),parseYaml),aux:true,phase:'aux-fallback',error:outcome.error};
  return {...prepareAuxWithoutDice(request,parseYaml,'failed'),error:outcome.error};
}
// An unassigned next-turn pool stays in memory. Only the claimed pool is persisted.
function prewarmPool(c=context(),m=read(c)){
  // The local preview is available even when injection is disabled.
  if(!hasChat(c)||!poolEnabled(m))return null;
  try{return poolBuffer.prepare(c.chatMetadata,getPoolSpec(m));}
  catch(e){poolNotice='骰池准备失败：'+String(e?.message??'未知错误');poolNoticeOwner=c.chatMetadata;return null;}
}
function activeResponse(c){
  const chat=c?.chat??[];
  for(let i=chat.length-1;i>=0;i--){
    const msg=chat[i];
    if(msg.is_user&&!msg.is_system)break;
    if(!msg.is_user&&!msg.is_system&&typeof msg.mes==='string'&&msg.mes.trim())return {msg,index:i};
  }
  return null;
}
function poolCursor(c,pool,key){
  const msg=activeResponse(c)?.msg,report=msg?.extra?.rpgDiceAudit;
  // Must match the selected swipe/text; an edited or switched message cannot supply a stale cursor.
  if(!report?.ok||report.id!==poolAuditId(key,pool)||report.text!==textStamp(msg.mes))return null;
  return report.offsets;
}
function textStamp(text){
  let h=2166136261;
  for(const ch of String(text??'')){h^=ch.charCodeAt(0);h=Math.imul(h,16777619);}
  return (h>>>0).toString(16);
}
async function randomPoolRequest(request,c,parseYaml){
  const key=turnKey(c),m=read(c);
  if(!request||!Array.isArray(request.messages))return {random:true,phase:'idle'};
  if(!key||request.json_schema||['quiet','impersonate'].includes(request.type))return prepareRandomPoolRequest(request,null,parseYaml,'background');
  try{
    const prior=poolForTurn(c,m),migrate=poolEnabled(m)&&needsRandomMigration(m,key,getPoolSpec(m));
    const continuation=request.type==='continue'||request.type==='append';
    if(prior&&!migrate){
      const offsets=continuation?poolCursor(c,prior,key):{};
      if(continuation&&!offsets)return prepareRandomPoolRequest(request,null,parseYaml,'pool-unavailable',{reason:'当前回复没有通过校验的骰池消费位置，请重新生成当前回复以重新对齐；不能从第1枚重复取用。'});
      return {...prepareRandomPoolRequest(request,prior,parseYaml,'pool',{key,offsets}),source:'cached'};
    }
    // A complete regeneration after selecting Random must never inject an old B1/tool result.
    // Continuation cannot safely replace a partially used source.
    if(continuation)return prepareRandomPoolRequest(request,null,parseYaml,'pool-unavailable',{reason:'当前回合尚无可续用的Random骰池，请重新生成当前回复。'});
    const owner=c.chatMetadata;
    const fixed=await service.serial(async()=>{
      const now=context(),state=read(now);
      if(now?.chatMetadata!==owner||turnKey(now)!==key||!state.enabled||!poolEnabled(state))return null;
      const spec=getPoolSpec(state),existing=poolForTurn(now,state),replaceLegacy=needsRandomMigration(state,key,spec);
      if(existing&&!replaceLegacy)return {pool:existing,migrated:false};
      const next=poolBuffer.prepare(owner,spec);
      const updated=lockPool(state,key,next,{replaceLegacy});
      // Persist before transmission. If saving fails the next pool is not consumed.
      if(updated!==state)await persist(now,updated);
      poolBuffer.consume(owner,next);
      if(context()?.chatMetadata===owner)render();
      return {pool:getLockedPool(updated,key),migrated:replaceLegacy};
    });
    if(context()?.chatMetadata!==owner||turnKey(context())!==key)return {random:true,phase:'cancelled'};
    if(!fixed)return prepareRandomPoolRequest(request,null,parseYaml,'pool-unavailable');
    return {...prepareRandomPoolRequest(request,fixed.pool,parseYaml,'pool',{key}),source:fixed.migrated?'migrated':'new'};
  }catch(e){
    const stats=prepareRandomPoolRequest(request,null,parseYaml,'pool-unavailable');
    return {...stats,error:String(e?.message??'骰池准备失败')};
  }
}
async function onRandomReply(messageId,type){
  const c=context(),key=turnKey(c),stats=lastRequest;
  if(!stats?.pool||stats.metadata!==c?.chatMetadata||stats.turn!==key||!read(c).enabled)return;
  const msg=c.chat?.[Number(messageId)];
  if(!msg||msg.is_user||msg.is_system||!msg.mes?.trim()||type==='first_message')return;
  const active=activeResponse(c);
  if(active?.index!==Number(messageId))return;
  // MESSAGE_RECEIVED may fire more than once for the same reply. Only use one audit per generation.
  const identity=JSON.stringify([Number(messageId),msg.swipe_id??0,msg.gen_finished??'',msg.mes]);
  if(stats.responseIdentity===identity)return;
  const inspected=inspectAudit(msg.mes,stats.pool,stats.poolId,stats.offsets,msg.extra?.reasoning);
  const {clean,...report}=inspected;
  report.text=textStamp(clean);
  msg.extra={...msg.extra,rpgDiceAudit:report};
  if(Array.isArray(msg.swipes)){
    for(let i=0;i<msg.swipes.length;i++){
      if(i===msg.swipe_id||typeof msg.swipes[i]!=='string'||!msg.swipes[i].includes('<!--RPGDICE:'))continue;
      const alt=inspectAudit(msg.swipes[i],stats.pool,stats.poolId,stats.offsets);
      const {clean:altText,...altReport}=alt;altReport.text=textStamp(altText);
      msg.swipes[i]=altText;if(msg.swipe_info?.[i])msg.swipe_info[i].extra={...msg.swipe_info[i].extra,rpgDiceAudit:altReport};
    }
    if(Number.isInteger(msg.swipe_id)&&msg.swipe_info?.[msg.swipe_id])msg.swipe_info[msg.swipe_id].extra={...msg.swipe_info[msg.swipe_id].extra,rpgDiceAudit:report};
  }
  if(clean!==msg.mes){
    msg.mes=clean;
    if(typeof msg.extra.display_text==='string')msg.extra.display_text=stripAudit(msg.extra.display_text);
    if(Array.isArray(msg.swipes)&&Number.isInteger(msg.swipe_id)&&msg.swipe_id>=0){
      msg.swipes[msg.swipe_id]=clean;
      if(msg.swipe_info?.[msg.swipe_id])msg.swipe_info[msg.swipe_id].extra={...msg.swipe_info[msg.swipe_id].extra,rpgDiceAudit:report};
    }
    c.updateMessageBlock?.(Number(messageId),msg);
  }
  stats.responseIdentity=JSON.stringify([Number(messageId),msg.swipe_id??0,msg.gen_finished??'',msg.mes]);
  stats.audit=report;
  if(!report.ok){
    console.warn('[RPG Dice v1.6.2] 骰池校验失败：'+report.errors.join('；'));
    globalThis.toastr?.warning?.('RPG骰池校验未通过：'+report.errors.join('；')+'。请检查后重新生成。');
  }
  render();
}
async function onRequest(request){
  const c=context();
  if(!hasChat(c)||!read(c).enabled)return;
  try{
    let parseYaml;
    if(typeof window!=='undefined'&&(typeof request?.custom_exclude_body==='string'||request?.chat_completion_source==='custom')){
      try{parseYaml=(await import('../../../../lib.js')).yaml.parse;}catch{}
    }
    if(context()?.chatMetadata!==c.chatMetadata)return;
    const m=read(c),key=turnKey(c);
    const stats=effectivePool(c,m)?await randomPoolRequest(request,c,parseYaml):auxEnabled(m)?await auxiliaryRequest(request,c,parseYaml):fastEnabled(m)?prepareFastRequest(request,c.chat??[],currentBatches(c,m),parseYaml):prepareRpgRequest(request,c.chat??[],m,parseYaml);
    if(context()?.chatMetadata!==c.chatMetadata||turnKey(context())!==key||['cancelled','background','idle'].includes(stats.phase))return;
    if(stats.phase==='pool')console.info('[RPG Dice v1.6.2] Random 骰池已注入（'+stats.diceCount+' 枚，无 RPG 工具）');
    else if(stats.phase==='pool-fallback'||stats.phase==='pool-unavailable')console.warn('[RPG Dice v1.6.2] Random 骰池或工具参数受限');
    else if(stats.phase==='settling')console.info('[RPG Dice v1.6.2] 已转交本轮骰点并撤下 RPG 工具');
    else if(stats.phase==='aux-fallback')console.warn('[RPG Dice v1.6.2] 辅助判定失败，使用原快速模式');
    else if(stats.phase==='fallback')console.warn('[RPG Dice v1.6.2] 工具撤下受限');
    lastRequest={metadata:c.chatMetadata,turn:key,...stats};
    render();
  }catch(e){console.warn('[RPG Dice] Request cleanup skipped:',e);}
}
function renderOtherTools(invocations){
  const details=make('details'),title=make('summary','Tool calls: '+invocations.map(i=>i.displayName||i.name).join(', ')),pre=make('pre'),code=make('code');
  code.className='language-json';
  const decode=v=>{try{return typeof v==='string'?JSON.parse(v):v;}catch{return v;}};
  code.textContent=JSON.stringify(invocations.map(i=>({...i,parameters:decode(i.parameters),result:decode(i.result)})),null,2);
  pre.append(code);details.append(title,pre);return details.outerHTML;
}
function onToolsPerformed(invocations){
  const c=context(),m=read(c);
  if(!hasChat(c)||!m.enabled||!effectiveFast(m)||!requestHook)return;
  try{privatizeDiceCard(c.chat??[],invocations,currentBatches(c,m),renderOtherTools);}
  catch(e){console.warn('[RPG Dice] Private card cleanup skipped:',e);}
}
function renderHistory(c,m,preview=null){
  const prefs=historyPrefs(m),random=poolEnabled(m),lockedPool=poolForTurn(c,m)!==null,fast=(effectiveFast(m)||lockedPool)&&requestHook;
  const blocks=prefs.compactHistory&&m.enabled?oldRpgBlocks(c?.chat??[],prefs.historyKeep):[];
  const hidden=new Set(m.enabled&&fast?hiddenCardIndices(c?.chat??[]):prefs.hideHistory?blocks.map(b=>b.index):[]);
  for(const el of document.querySelectorAll?.('.mes[mesid]')??[]){
    el.classList.toggle('rpg-dice-old',hidden.has(Number(el.getAttribute('mesid'))));
  }
  if(!panel)return;
  panel.pool.checked=random;panel.pool.disabled=!hasChat(c);panel.poolBox.hidden=!random;
  panel.judge.checked=m.judgeMode===true;panel.judge.disabled=!hasChat(c)||random||!auxEnabled(m);panel.aux.checked=auxEnabled(m);panel.aux.disabled=!hasChat(c)||random;panel.auxBox.hidden=random||!auxEnabled(m);panel.fast.checked=fastEnabled(m);panel.fast.disabled=!hasChat(c)||random||auxEnabled(m);panel.legacy.hidden=effectiveFast(m)||lockedPool;panel.compact.checked=prefs.compactHistory;panel.keep.value=String(prefs.historyKeep);
  panel.rerollPool.disabled=!hasChat(c)||!random||panel.rerollBusy===true;
  panel.lockedDetails.hidden=!lockedPool;
  if(random){
    try{
      const spec=getPoolSpec(m),formatted=formatPoolSpec(spec);
      if(panel.poolOwner!==c?.chatMetadata||panel.poolSaved!==formatted){panel.poolText.value=formatted;panel.poolOwner=c?.chatMetadata;panel.poolSaved=formatted;}
      panel.poolPreview.textContent=preview?formatPoolPreview(preview):'暂无可用骰池';
      panel.poolStatus.textContent=(poolNoticeOwner===c?.chatMetadata&&poolNotice?poolNotice+' | ':'')+spec.length+' 种 / '+poolSize(spec)+' 枚骰子'+(m.enabled?' · 待下次新玩家行动使用':' · 仅预览，尚未启用注入');
    }catch(e){panel.poolStatus.textContent='骰池配置无效：'+e.message;panel.poolPreview.textContent='暂无可用骰池';}
    try{panel.lockedPreview.textContent=lockedPool?formatPoolPreview(poolForTurn(c,m)):'';}
    catch{panel.lockedPreview.textContent='当前回合骰池存档无效';}
  }else{panel.poolPreview.textContent='';panel.lockedPreview.textContent='';}
  panel.guard.checked=prefs.guardLoop;panel.hide.checked=prefs.hideHistory;
  for(const el of [panel.compact,panel.keep,panel.guard,panel.hide])el.disabled=!hasChat(c);
  const stats=lastRequest?.metadata===c?.chatMetadata&&lastRequest?.turn===turnKey(c)?lastRequest:null;
  if(random||lockedPool){
    let status=!requestHook?'当前酒馆缺少请求接口，Random 未生效':!m.enabled?'请启用当前聊天随机骰子':random?(preview?'Random · 下一回合骰池已提前准备 · 无辅助请求':'Random · 骰池尚未准备成功'):'本回合复用已锁定骰池，下个玩家回合恢复所选模式';
    if(stats?.phase==='pool'||stats?.phase==='pool-fallback'&&stats.pool){
      status='本回合固定骰池已注入：'+stats.diceCount+' 枚 · ID '+stats.poolId+' · 清理旧数据 '+stats.isolated+' 处'+(stats.source==='migrated'?' · 已隔离旧模式':'');
      if(stats.phase==='pool-fallback')status+=' · 自定义工具参数受限';
      status+=stats.audit?(stats.audit.ok?' | 骰点记录校验通过：已用 '+stats.audit.totalUsed+'，剩余 '+stats.audit.remaining:' | ⚠ 校验失败：'+stats.audit.errors.join('；')):' · 等待模型校验记录';
    }
    else if(stats?.phase==='pool-unavailable')status='骰池不可用：'+(stats.error??'保留待判定事项');
    else if(stats?.phase==='pool-fallback')status='已处理骰池，但部分自定义工具参数无法移除';
    else if(lockedPool){
      const msg=activeResponse(c)?.msg,report=msg?.extra?.rpgDiceAudit;
      if(report?.id===poolAuditId(turnKey(c),poolForTurn(c,m))&&report.text===textStamp(msg.mes))status=report.ok?'上次骰点校验：已用 '+report.totalUsed+'，剩余 '+report.remaining:'⚠ 上次骰池校验失败：'+report.errors.join('；');
    }
    panel.historyStatus.textContent=status;panel.copyInjected.disabled=!stats?.injected;return;
  }
  if(auxEnabled(m)){
    const cfg=auxConfig(c),ready=!!(cfg.url&&cfg.model&&credentialFor(cfg));
    panel.auxCredential.textContent=auxNotice||(ready?'辅助密钥：当前标签会话已配置':'辅助密钥：尚未配置');
    let status=!requestHook?'当前酒馆缺少请求接口':!ready?'请保存辅助 URL、模型名与密钥':(judgeEnabled(m)?'独立裁判 · 插件锁定数值结算':'独立辅助判定 · 主模型直接生成正文');
    if(stats?.phase==='aux-planning')status=stats.judge?'辅助裁判正在编译判定公式…':'辅助模型正在规划骰组…';
    else if(stats?.phase==='judge-settled')status='已锁定 '+stats.settled+' 项裁决'+(stats.pending?'，'+stats.pending+' 项待判定':'')+'，主模型正在演绎';
    else if(stats?.phase==='settling')status='已转交本轮 '+stats.diceGroups+' 组骰点，主模型生成正文';
    else if(stats?.phase==='none')status='本轮无需投骰，主模型直接生成正文';
    else if(stats?.phase==='aux-fallback')status='辅助失败，回退原快速模式：'+stats.error;
    else if(stats?.phase==='failed')status='辅助失败，保留待判定事项：'+stats.error;
    else if(stats?.phase==='fallback')status='工具撤下受限，请检查附加参数';
    if(stats?.usage?.input!=null)status+=' | 辅助输入 '+stats.usage.input+' / 输出 '+(stats.usage.output??'?')+' tokens';
    if(stats?.truncated)status+=' | 上下文已按设置精简';
    panel.historyStatus.textContent=status;return;
  }
  if(fastEnabled(m)){
    panel.historyStatus.textContent=!requestHook?'当前酒馆缺少请求接口，快速模式暂未生效':
      '快速模式 · 原始骰点仅内部使用'+(privateHook?' · 聊天卡片已启用清理':' · 卡片仅隐藏')+
      (stats?.phase==='settling'?' | 已转交本回合 '+stats.diceGroups+' 组骰点，等待正文':stats?.phase==='fallback'?' | 已转交骰点，工具撤下受限':stats?.phase==='planning'?' | 等待一次批量投骰':'');
    return;
  }
  panel.historyStatus.textContent=(requestHook?'请求清理接口已接入':'当前酒馆缺少请求清理接口')+' | 可压缩历史工具组 '+blocks.length+
    (stats?' | 上次发送压缩 '+stats.compacted+' 组，去重 '+stats.duplicates+' 组'+(stats.guarded?(stats.removed?'，已撤下 RPG 工具':'，已请求禁止工具调用'):stats.auto?'，已纠正强制工具调用':''):'');
}
function savePreference(key,value){
  const called=context();if(key==='auxMode'||key==='judgeMode'||key==='poolMode')resetAux(called);
  return service.serial(async()=>{
    try{
      const c=context();if(!hasChat(c)||c.chatMetadata!==called?.chatMetadata)throw Error('请先打开聊天');
      await persist(c,{...read(c),[key]:value});
    }catch(e){globalThis.toastr?.error?.(e.message);render();}
  });
}
function register(){if(registered)return;const c=context();if(typeof c?.registerFunctionTool!=='function')return;c.registerFunctionTool(tool);registered=true;}
function make(tag,text,className){const el=document.createElement(tag);if(text!==undefined)el.textContent=text;if(className)el.className=className;return el;}
function currentBatches(c,m){return m.turns.find(t=>t.key===turnKey(c))?.batches??[];}
function render(){
  const c=context(),m=read(c),preview=prewarmPool(c,m);ensureSavedMode(c,m);renderHistory(c,m,preview);if(!panel)return;panel.enabled.checked=m.enabled;panel.enabled.disabled=!hasChat(c);let support='当前API兼容性未确认';
  try{if(typeof c?.isToolCallingSupported==='function')support=c.isToolCallingSupported()?'Function Calling 已支持':'请开启 Function Calling 或检查API';}catch{}
  panel.status.textContent=effectivePool(c,m)?'Random 本地骰池 | 无需 Function Calling':(registered?'骰子工具已注册':'骰子工具未注册')+' | '+support;
  const batches=c?currentBatches(c,m):[];
  const lines=batches.flatMap(b=>['批次 '+b.batch,...b.dice.map(d=>d.purpose+' | '+d.count+'D'+d.sides+' = ['+d.rolls.join(', ')+']')]);
  panel.summary.textContent=effectiveFast(m)||poolForTurn(c,m)!==null?'':lines.length?lines.join('\n'):'当前玩家消息暂无骰子记录';
  panel.copyCurrent.disabled=!batches.length;panel.copyAll.disabled=!m.turns.length;
}
async function copyText(value){try{await navigator.clipboard.writeText(value);globalThis.toastr?.success?.('已复制');}catch{window.prompt('请复制以下内容',value);}}
function mount(){
  if(document.getElementById('rpg-engine-panel'))return;
  const host=document.querySelector('#extensions_settings2')||document.querySelector('#extensions_settings');if(!host)return;
  const root=make('section',undefined,'rpg-engine-panel inline-drawer');root.id='rpg-engine-panel';
  const head=make('div',undefined,'inline-drawer-toggle inline-drawer-header');head.append(make('b','RPG Dice · 通用随机骰子 v1.6.2'),make('div',undefined,'inline-drawer-icon fa-solid fa-circle-chevron-down down'));
  const body=make('div',undefined,'inline-drawer-content');
  const label=make('label',undefined,'checkbox_label'),enabled=make('input');enabled.type='checkbox';label.append(enabled,make('span','当前聊天启用随机骰子'));
  const status=make('div','','rpg-engine-status'),summary=make('pre','','rpg-engine-summary');
  const copy=make('button','复制世界书规则','menu_button'),copyCurrent=make('button','复制当前投骰记录','menu_button'),copyAll=make('button','复制全部投骰记录','menu_button');
  for(const b of [copy,copyCurrent,copyAll])b.type='button';
  const buttons=make('div',undefined,'rpg-engine-buttons');buttons.append(copy,copyCurrent,copyAll);
  const fast=make('input'),aux=make('input'),judge=make('input'),pool=make('input'),compact=make('input'),guard=make('input'),hide=make('input'),keep=make('select');
  function toggle(input,text){input.type='checkbox';const l=make('label',undefined,'checkbox_label');l.append(input,make('span',text));return l;}
  for(let i=0;i<=10;i++){const option=make('option',i===0?'仅保留当前回合完整工具记录':'额外保留最近 '+i+' 个玩家回合');option.value=String(i);keep.append(option);}
  const historyStatus=make('div','','rpg-engine-status'),legacy=make('div');
  const archiveButtons=make('div',undefined,'rpg-engine-buttons');archiveButtons.append(copyCurrent,copyAll);
  legacy.append(summary,archiveButtons,make('b','多阶段历史骰子记录与止循环'),toggle(compact,'压缩已完成旧回合的工具记录（仅影响 AI 请求）'),keep,
    toggle(guard,'连续重复同一批次时保护正文生成'),toggle(hide,'隐藏可压缩的历史骰子卡片（可恢复显示）'));
  const auxBox=make('div',undefined,'rpg-aux-box');
  const cfg=auxConfig(),fields={};
  function field(key,title,type,value,placeholder=''){
    const wrapper=make('label',undefined,'rpg-aux-field'),input=make('input');input.type=type;input.value=String(value??'');input.placeholder=placeholder;
    if(type==='password'){input.autocomplete='off';input.spellcheck=false;}
    wrapper.append(make('span',title),input);auxBox.append(wrapper);fields[key]=input;return input;
  }
  auxBox.append(toggle(judge,'独立裁判模式（插件执行公式并锁定最终结果）'),make('small','关闭裁判模式即恢复独立投骰模式。裁判模式由辅助模型提取规则、输入和公式，插件执行真实随机与确定性结算。每个新行动通常先请求辅助模型一次，再请求主模型一次。选取的剧情和规则将发送给此独立 API。'));
  judge.addEventListener('change',()=>savePreference('judgeMode',judge.checked));
  field('url','API Base URL','text',cfg.url,'https://api.example.com/v1');
  field('key','API Key（当前标签会话）','password','','留空保留本会话密钥');
  field('model','辅助模型名称','text',cfg.model,'例如 gemini-flash / 自定义模型 ID');
  field('recent','最近剧情消息条数','number',cfg.recent);
  field('maxChars','选取上下文字符预算','number',cfg.maxChars);
  field('timeout','辅助请求超时（秒）','number',cfg.timeout);
  field('maxTokens','辅助最大输出 Token','number',cfg.maxTokens);
  const full=make('input'),fallback=make('input'),allowHttp=make('input');full.checked=cfg.fullContext;fallback.checked=cfg.fallback;allowHttp.checked=cfg.allowHttp;
  auxBox.append(toggle(full,'选取全部主模型文本（仍受字符预算限制）'),toggle(fallback,'辅助失败时回退到原快速模式'),toggle(allowHttp,'允许公网 HTTP（密钥及剧情明文传输）'));
  const ruleField=make('label',undefined,'rpg-aux-field'),ruleInput=make('textarea');ruleInput.value=cfg.rules;ruleInput.rows=4;ruleInput.placeholder='可粘贴战斗、非战斗及关键骰子公式，帮助小模型准确规划';
  ruleField.append(make('span','额外判定规则（可选）'),ruleInput);auxBox.append(ruleField);
  const auxCredential=make('div','','rpg-engine-status'),auxButtons=make('div',undefined,'rpg-engine-buttons');
  const saveAux=make('button','保存辅助配置','menu_button'),testAux=make('button','测试辅助连接','menu_button'),forgetAux=make('button','清除本会话密钥','menu_button');
  for(const b of [saveAux,testAux,forgetAux])b.type='button';
  auxButtons.append(saveAux,testAux,forgetAux);auxBox.append(auxButtons,auxCredential);
  function saveAuxForm(){
    const c=context(),old=auxConfig(c);
    const next=normalizeAuxConfig({url:fields.url.value,model:fields.model.value,recent:fields.recent.value,maxChars:fields.maxChars.value,
      timeout:fields.timeout.value,maxTokens:fields.maxTokens.value,fullContext:full.checked,rules:ruleInput.value,fallback:fallback.checked,allowHttp:allowHttp.checked});
    next.url=normalizeAuxUrl(next.url,next.allowHttp);
    if(!next.model)throw Error('请填写辅助模型名称');
    const supplied=fields.key.value.trim(),key=supplied||credentialFor(next);
    if(supplied&&(/[\r\n]/.test(supplied)||supplied.length>16384))throw Error('API Key 格式无效');
    if(c?.extensionSettings){c.extensionSettings[AUX_CONFIG]=next;c.saveSettingsDebounced?.();}
    auxConfigMemory=next;
    if(key)rememberCredential(next.url,key);else if(old.url!==next.url)rememberCredential('','');
    fields.url.value=next.url;fields.key.value='';resetAux(c);
    return {c,config:next,key};
  }
  saveAux.addEventListener('click',()=>{try{const v=saveAuxForm();auxNotice=v.key?'配置已保存，密钥仅保存在当前标签会话':'配置已保存，请补充密钥';render();}catch(e){auxNotice=e.message;render();}});
  testAux.addEventListener('click',async()=>{
    testAux.disabled=true;try{
      const v=saveAuxForm();auxNotice='正在发送测试请求（不携带聊天内容）';render();
      const r=await requestAuxPlan({config:v.config,key:v.key,getHeaders:()=>v.c.getRequestHeaders(),messages:[{role:'system',content:'Return only {"dice":[]}. This is a connection test.'},{role:'user',content:'No dice are needed.'}]});
      if(r.dice.length)throw Error('连接成功，但模型未遵守空骰组格式');
      auxNotice='测试成功：模型返回有效空骰组'+(r.usage.input!=null?' · 输入 '+r.usage.input+' tokens':'');
    }catch(e){auxNotice=e.message;}finally{testAux.disabled=false;render();}
  });
  forgetAux.addEventListener('click',()=>{rememberCredential('','');fields.key.value='';resetAux();auxNotice='已清除本会话辅助密钥';render();});
  const poolBox=make('div',undefined,'rpg-aux-box'),poolText=make('textarea'),poolStatus=make('div','','rpg-engine-status');
  poolText.rows=3;poolText.spellcheck=false;poolText.placeholder='D20=50';
  const poolButtons=make('div',undefined,'rpg-engine-buttons'),savePool=make('button','保存骰池配置','menu_button'),defaultPool=make('button','恢复默认（50枚D20）','menu_button'),rerollPool=make('button','🎲 重新投骰','menu_button');
  for(const b of [savePool,defaultPool,rerollPool])b.type='button';
  poolButtons.append(savePool,defaultPool);
  const poolPreview=make('pre','','rpg-pool-preview'),lockedDetails=make('details'),lockedPreview=make('pre','','rpg-pool-preview'),copyInjected=make('button','复制本轮实际注入骰池','menu_button');
  copyInjected.type='button';copyInjected.disabled=true;copyInjected.addEventListener('click',()=>{const c=context();if(lastRequest?.metadata===c?.chatMetadata&&lastRequest?.turn===turnKey(c)&&lastRequest.injected)copyText(lastRequest.injected);});
  poolPreview.setAttribute('aria-live','polite');
  lockedDetails.append(make('summary','查看当前已锁定骰池（重生成复用）'),lockedPreview);
  const rerollButtons=make('div',undefined,'rpg-engine-buttons');rerollButtons.append(rerollPool);
  poolBox.append(make('b','骰池配置（面数与数量）'),make('small','D20=50 表示提前生成50枚二十面骰，每枚点数1～20。每次1D20判定只取一枚。可自定义其他面数，每行一种，最多500枚。修改配置仅影响尚未绑定的后续回合。'),poolText,poolButtons,make('b','下一回合骰池 · 实际点数'),poolPreview,rerollButtons,make('small','重新投骰立即替换上方预备点数，无API消耗；已发送回合的固定骰点不变。发送新玩家行动后自动生成下一批。'),poolStatus,lockedDetails,copyInjected);
  rerollPool.addEventListener('click',async()=>{
    const called=context();if(!hasChat(called)||panel.rerollBusy)return;
    panel.rerollBusy=true;rerollPool.disabled=true;
    try{
      await service.serial(async()=>{
        const c=context(),m=read(c);
        if(c?.chatMetadata!==called.chatMetadata||!poolEnabled(m))throw Error('聊天或模式已切换');
        const spec=getPoolSpec(m);
        poolBuffer.reroll(c.chatMetadata,spec);
        poolNotice='已重新投骰：'+poolSize(spec)+'枚（使用已保存配置）';poolNoticeOwner=c.chatMetadata;
      });
    }catch(e){poolNotice=String(e?.message??'重新投骰失败');poolNoticeOwner=called.chatMetadata;}
    finally{panel.rerollBusy=false;render();}
  });
  async function savePoolSpec(spec){
    const called=context();if(!hasChat(called))return;
    try{
      await service.serial(async()=>{
        const c=context();if(c?.chatMetadata!==called.chatMetadata)throw Error('聊天已切换');
        await persist(c,{...read(c),poolSpec:spec});
      });
      poolNotice='配置已保存，下一个新回合生效';poolNoticeOwner=called.chatMetadata;
    }catch(e){poolNotice=e.message;poolNoticeOwner=called.chatMetadata;}
    render();
  }
  savePool.addEventListener('click',()=>{try{savePoolSpec(parsePoolSpec(poolText.value));}catch(e){poolNotice=e.message;poolNoticeOwner=context()?.chatMetadata;render();}});
  defaultPool.addEventListener('click',()=>{poolText.value=formatPoolSpec(DEFAULT_POOL);savePoolSpec(parsePoolSpec(poolText.value));});
  body.append(label,status,toggle(pool,'Random 预投骰池（默认，单次主模型请求，无需辅助 AI）'),poolBox,toggle(aux,'独立判定 AI（辅助模型规划，主模型写正文）'),auxBox,toggle(fast,'快速模式（一次批量投骰，仅 AI 可见）'),make('small','Random 优先于其他模式；关闭后恢复原有选择。重生成复用本回合固定结果；新回合不再发送旧骰点。'),buttons,legacy,historyStatus);
  pool.addEventListener('change',()=>savePreference('poolMode',pool.checked));
  aux.addEventListener('change',()=>savePreference('auxMode',aux.checked));
  fast.addEventListener('change',()=>savePreference('fastMode',fast.checked));
  compact.addEventListener('change',()=>savePreference('compactHistory',compact.checked));
  keep.addEventListener('change',()=>savePreference('historyKeep',Number(keep.value)));
  guard.addEventListener('change',()=>savePreference('guardLoop',guard.checked));
  hide.addEventListener('change',()=>savePreference('hideHistory',hide.checked));
  root.append(head,body);host.append(root);panel={enabled,status,summary,copyCurrent,copyAll,fast,aux,judge,pool,poolBox,poolText,poolStatus,poolPreview,rerollPool,lockedDetails,lockedPreview,copyInjected,auxBox,auxCredential,legacy,compact,keep,guard,hide,historyStatus};
  enabled.addEventListener('change',()=>{const called=context(),value=enabled.checked;service.serial(async()=>{try{const c=context();if(!hasChat(c)||c.chatMetadata!==called?.chatMetadata)throw Error('请先打开聊天');await persist(c,{...read(c),enabled:value});}catch(e){globalThis.toastr?.error?.(e.message);render();}});});
  copy.addEventListener('click',()=>copyText(poolEnabled(read())?'当前Random模式只使用本回合带编号的预投骰池作为随机数源。每次独立随机判定按序取用一枚对应骰点；D20专用配置下所有随机判定统一使用1D20，武器与技能伤害分别取骰；旧批次及历史骰点无效。玩家行动后必须按世界书完成仍存活敌人的行动。固定效果与未触发条件不取骰；仅所需骰池实际用尽时保留待判定。按世界书结算、同步状态栏，隐藏内部骰点，按当前请求指令附机器校验注释。':PROMPT));
  copyCurrent.addEventListener('click',()=>{const c=context();if(c)copyText(JSON.stringify(currentBatches(c,read(c)),null,2));});
  copyAll.addEventListener('click',()=>copyText(JSON.stringify(read().turns.map(t=>({message_index:JSON.parse(t.key)[0],batches:t.batches})),null,2)));
  render();
}
function boot(retry=0){
  register();const c=context(),types=c?.eventTypes??c?.event_types;
  if(!requestHook&&c?.eventSource&&types?.CHAT_COMPLETION_SETTINGS_READY){c.eventSource.on(types.CHAT_COMPLETION_SETTINGS_READY,onRequest);requestHook=true;}
  if(!privateHook&&c?.eventSource&&types?.TOOL_CALLS_PERFORMED){c.eventSource.on(types.TOOL_CALLS_PERFORMED,onToolsPerformed);privateHook=true;}
  mount();render();
  if(!listeners&&c?.eventSource&&types){listeners=true;if(types.MESSAGE_RECEIVED)c.eventSource.on(types.MESSAGE_RECEIVED,onRandomReply);for(const k of ['CHAT_CHANGED','GENERATION_STOPPED'])if(types[k])c.eventSource.on(types[k],abortAux);for(const k of ['CHAT_CHANGED','MESSAGE_SENT','MESSAGE_RECEIVED','MESSAGE_UPDATED','MESSAGE_DELETED','TOOL_CALLS_RENDERED','GENERATION_ENDED','SETTINGS_UPDATED','MAIN_API_CHANGED','CHATCOMPLETION_SOURCE_CHANGED','CHATCOMPLETION_MODEL_CHANGED','CONNECTION_PROFILE_LOADED'])if(types[k])c.eventSource.on(types[k],render);}
  if((!registered||!panel||!requestHook)&&retry<20&&typeof window!=='undefined')setTimeout(()=>boot(retry+1),500);
}
if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',()=>boot(),{once:true});else boot();
