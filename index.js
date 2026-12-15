import {createRollService} from './dice.js';
import {historyPrefs,oldRpgBlocks,prepareRpgRequest} from './history.js';
import {fastEnabled,hiddenCardIndices,privatizeDiceCard,prepareFastRequest} from './fast.js';

const KEY='rpg_dice_v1';
const LEGACY_KEY='rpg_engine_combat_xp_v1';
const context=()=>globalThis.SillyTavern?.getContext?.();
const defaults=c=>({enabled:c?.chatMetadata?.[LEGACY_KEY]?.enabled===true,turns:[]});
const read=(c=context())=>c?.chatMetadata?.[KEY]??defaults(c);
const hasChat=(c=context())=>Boolean(c?.chatMetadata&&(c.chat?.length||c.chatId||c.groupId));
function turnKey(c){const chat=c.chat??[];for(let i=chat.length-1;i>=0;i--){const m=chat[i];if(m.is_user)return JSON.stringify([i,m.send_date??'',m.mes??'']);}return null;}
async function persist(c,data){
  if(context()?.chatMetadata!==c.chatMetadata)throw Error('Chat changed during operation');
  const previous=c.chatMetadata[KEY];c.chatMetadata[KEY]=data;
  try{await c.saveMetadata();}catch(e){if(c.chatMetadata[KEY]===data){if(previous===undefined)delete c.chatMetadata[KEY];else c.chatMetadata[KEY]=previous;}throw e;}
  render();
}
const service=createRollService({context,read,persist,hasChat,turnKey,singleBatch:m=>requestHook&&fastEnabled(m)});
const PROMPT="<RPG dice rules>\n所有需要随机数的游戏机制统一调用rpg_roll；骰子面数与数量依据实际世界书规则。AI负责战斗、属性判定、经验、升级、伤害、吸血、BUFF、装备、状态栏及剧情，插件只生成并记录随机数。\n\n- 默认快速模式：每条玩家消息如需随机判定，只调用一次 rpg_roll，固定 batch=1；同时提交本回合所有预见的骰组（含条件伤害、触发、反击等），按实际条件决定是否生效。仅切换到多阶段模式时才允许后续 batch=2、3 等。\n- 投骰前确定行动、判定用途、目标、骰子面数和数量。每个骰组提交唯一purpose、sides、count；例如第一击命中D20、第一击武器伤害D8、第一击技能伤害D10。\n- 快速模式在投骰前一次声明必要的条件分支骰组，未触发的条件骰作废，禁止用作其他用途。多阶段模式中，确实依赖前序结果的新判定才另开下一批。\n- 必须按purpose及组内顺序使用返回的全部适用骰子。禁止挑选高点数、调换用途、丢弃不利结果、编造骰子、为同一判定改名重投或额外请求备用骰子。未触发条件的预投骰应标记不适用，不得挪作他用。\n- 重生成同一条消息时复用相同批次及用途；插件会返回已有结果。不得通过增加批次、修改用途或更改面数重投已有判定。\n- 装备、技能、道具和经验的骰式统一为静态格式，如8+2d6。调用插件获得两枚D6结果后，由AI按世界书计算8+第一枚+第二枚；不再使用酒馆roll宏。\n- 按原世界书执行全部判定、输出结算结果、剧情和状态栏。快速模式原始骰点仅供AI内部计算，不在正文重复列出骰子数字、工具JSON、骰子卡片或逐项投骰记录；如原有格式要求投骰明细，快速模式只保留行动与最终结果。多阶段模式仍可按原格式展示。\n- 工具报错时先修正调用参数；已有结果必须复用，不得以自编数字代替。\n- 工具返回 ok:true 时立即使用全部适用骰点。replayed:true 表示已有结果。快速模式在收到骰点后必须直接输出正文，不能申请下一批；多阶段模式仅在确实缺少独立新判定时追加批次。\n- 本回合骰点齐全时，结束工具调用，直接输出完整剧情与结算。若工具暂不可用，不得伪造骰点；已有结果仍有效。\n- 快速模式的 [RPG 本回合内部结算数据] 只对本次生成有效，上一回合骰点不进入后续请求。历史剧情、伤害和状态栏照常保留。多阶段模式的 [历史投骰记录] 仅用于回忆。\n- 如果插件因连续重复投骰暂时撤下工具，[本回合已取得骰点] 仍是本回合真实固定骰点，直接用来结算。不得为了获取已经固定的点数再次调用；缺少必要骰点时先结算可确定部分，保留未结算事项。\n</RPG dice rules>\n";
const tool={
  name:'rpg_roll',displayName:'RPG：随机投骰',
  description:'通用随机骰子。每个骰组先确定唯一用途purpose、面数sides、数量count；按指定顺序返回真实随机点数，不计算任何RPG规则。每条玩家消息从batch=1开始，依赖前一步的新判定依次增加batch；相同批次必须复用，禁止对同一用途重投、改名重投、挑选点数或交换用途。已有批次不可修改。ok:true 或 replayed:true 后直接采用结果；骰点齐全就停止调用并输出正文，只有缺少新判定时才能调用下一批。',
  parameters:{type:'object',properties:{
    batch:{type:'integer',description:'本条玩家消息的批次，从1连续递增；重新生成时复用原批次。',minimum:1,maximum:32},
    dice:{type:'array',description:'按实际用途排列的骰组，不得提交备用骰。',minItems:1,maxItems:40,items:{type:'object',properties:{
      purpose:{type:'string',description:'具体行动、目标、判定种类；本条玩家消息内唯一。',maxLength:160},
      sides:{type:'integer',description:'骰子面数，例如20、8、5。',minimum:1,maximum:1000000},
      count:{type:'integer',description:'该用途所需的骰子数量。',minimum:1,maximum:100}
    },required:['purpose','sides','count']}}
  },required:['batch','dice']},
  action:service.roll,
  shouldRegister:()=>hasChat()&&read().enabled,
  stealth:false,formatMessage:()=> 'RPG：随机投骰'
};
let registered=false,panel=null,listeners=false,requestHook=false,privateHook=false;
let lastRequest=null;
async function onRequest(request){
  const c=context();
  if(!hasChat(c)||!read(c).enabled)return;
  try{
    let parseYaml;
    if(typeof window!=='undefined'&&(typeof request?.custom_exclude_body==='string'||request?.chat_completion_source==='custom')){
      try{parseYaml=(await import('../../../../lib.js')).yaml.parse;}catch{}
    }
    if(context()?.chatMetadata!==c.chatMetadata)return;
    const m=read(c),fast=fastEnabled(m);
    const stats=fast?prepareFastRequest(request,c.chat??[],currentBatches(c,m),parseYaml):prepareRpgRequest(request,c.chat??[],m,parseYaml);
    if(stats.fast&&stats.phase==='settling')console.info('[RPG Dice v1.2.0] 快速结算：已转交本轮骰点并撤下 RPG 工具');
    else if(stats.fast&&stats.phase==='fallback')console.warn('[RPG Dice v1.2.0] 已转交骰点；自定义参数或不完整工具对阻止了彻底撤下工具');
    else if(stats.guarded)console.info('[RPG Dice v1.2.0] 多阶段止循环',stats.removed?'已撤下 RPG 工具':'已请求禁止工具调用');
    lastRequest={metadata:c.chatMetadata,turn:turnKey(c),...stats};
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
  if(!hasChat(c)||!m.enabled||!fastEnabled(m)||!requestHook)return;
  try{privatizeDiceCard(c.chat??[],invocations,currentBatches(c,m),renderOtherTools);}
  catch(e){console.warn('[RPG Dice] Private card cleanup skipped:',e);}
}
function renderHistory(c,m){
  const prefs=historyPrefs(m),fast=fastEnabled(m)&&requestHook;
  const blocks=prefs.compactHistory&&m.enabled?oldRpgBlocks(c?.chat??[],prefs.historyKeep):[];
  const hidden=new Set(m.enabled&&fast?hiddenCardIndices(c?.chat??[]):prefs.hideHistory?blocks.map(b=>b.index):[]);
  for(const el of document.querySelectorAll?.('.mes[mesid]')??[]){
    el.classList.toggle('rpg-dice-old',hidden.has(Number(el.getAttribute('mesid'))));
  }
  if(!panel)return;
  panel.fast.checked=fastEnabled(m);panel.fast.disabled=!hasChat(c);panel.legacy.hidden=fastEnabled(m);panel.compact.checked=prefs.compactHistory;panel.keep.value=String(prefs.historyKeep);
  panel.guard.checked=prefs.guardLoop;panel.hide.checked=prefs.hideHistory;
  for(const el of [panel.compact,panel.keep,panel.guard,panel.hide])el.disabled=!hasChat(c);
  const stats=lastRequest?.metadata===c?.chatMetadata&&lastRequest?.turn===turnKey(c)?lastRequest:null;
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
  const called=context();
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
  const c=context(),m=read(c);renderHistory(c,m);if(!panel)return;panel.enabled.checked=m.enabled;panel.enabled.disabled=!hasChat(c);let support='当前API兼容性未确认';
  try{if(typeof c?.isToolCallingSupported==='function')support=c.isToolCallingSupported()?'Function Calling 已支持':'请开启 Function Calling 或检查API';}catch{}
  panel.status.textContent=(registered?'骰子工具已注册':'骰子工具未注册')+' | '+support;
  const batches=c?currentBatches(c,m):[];
  const lines=batches.flatMap(b=>['批次 '+b.batch,...b.dice.map(d=>d.purpose+' | '+d.count+'D'+d.sides+' = ['+d.rolls.join(', ')+']')]);
  panel.summary.textContent=fastEnabled(m)?'':lines.length?lines.join('\n'):'当前玩家消息暂无骰子记录';
  panel.copyCurrent.disabled=!batches.length;panel.copyAll.disabled=!m.turns.length;
}
async function copyText(value){try{await navigator.clipboard.writeText(value);globalThis.toastr?.success?.('已复制');}catch{window.prompt('请复制以下内容',value);}}
function mount(){
  if(document.getElementById('rpg-engine-panel'))return;
  const host=document.querySelector('#extensions_settings2')||document.querySelector('#extensions_settings');if(!host)return;
  const root=make('section',undefined,'rpg-engine-panel inline-drawer');root.id='rpg-engine-panel';
  const head=make('div',undefined,'inline-drawer-toggle inline-drawer-header');head.append(make('b','RPG Dice · 通用随机骰子 v1.2.0'),make('div',undefined,'inline-drawer-icon fa-solid fa-circle-chevron-down down'));
  const body=make('div',undefined,'inline-drawer-content');
  const label=make('label',undefined,'checkbox_label'),enabled=make('input');enabled.type='checkbox';label.append(enabled,make('span','当前聊天启用随机骰子'));
  const status=make('div','','rpg-engine-status'),summary=make('pre','','rpg-engine-summary');
  const copy=make('button','复制世界书规则','menu_button'),copyCurrent=make('button','复制当前投骰记录','menu_button'),copyAll=make('button','复制全部投骰记录','menu_button');
  for(const b of [copy,copyCurrent,copyAll])b.type='button';
  const buttons=make('div',undefined,'rpg-engine-buttons');buttons.append(copy,copyCurrent,copyAll);
  const fast=make('input'),compact=make('input'),guard=make('input'),hide=make('input'),keep=make('select');
  function toggle(input,text){input.type='checkbox';const l=make('label',undefined,'checkbox_label');l.append(input,make('span',text));return l;}
  for(let i=0;i<=10;i++){const option=make('option',i===0?'仅保留当前回合完整工具记录':'额外保留最近 '+i+' 个玩家回合');option.value=String(i);keep.append(option);}
  const historyStatus=make('div','','rpg-engine-status'),legacy=make('div');
  const archiveButtons=make('div',undefined,'rpg-engine-buttons');archiveButtons.append(copyCurrent,copyAll);
  legacy.append(summary,archiveButtons,make('b','多阶段历史骰子记录与止循环'),toggle(compact,'压缩已完成旧回合的工具记录（仅影响 AI 请求）'),keep,
    toggle(guard,'连续重复同一批次时保护正文生成'),toggle(hide,'隐藏可压缩的历史骰子卡片（可恢复显示）'));
  body.append(label,status,toggle(fast,'快速模式（一次批量投骰，仅 AI 可见）'),make('small','默认一次投骰后直接结算。重生成复用内部存档；新回合不再发送旧骰点。'),buttons,legacy,historyStatus);
  fast.addEventListener('change',()=>savePreference('fastMode',fast.checked));
  compact.addEventListener('change',()=>savePreference('compactHistory',compact.checked));
  keep.addEventListener('change',()=>savePreference('historyKeep',Number(keep.value)));
  guard.addEventListener('change',()=>savePreference('guardLoop',guard.checked));
  hide.addEventListener('change',()=>savePreference('hideHistory',hide.checked));
  root.append(head,body);host.append(root);panel={enabled,status,summary,copyCurrent,copyAll,fast,legacy,compact,keep,guard,hide,historyStatus};
  enabled.addEventListener('change',()=>{const called=context(),value=enabled.checked;service.serial(async()=>{try{const c=context();if(!hasChat(c)||c.chatMetadata!==called?.chatMetadata)throw Error('请先打开聊天');await persist(c,{...read(c),enabled:value});}catch(e){globalThis.toastr?.error?.(e.message);render();}});});
  copy.addEventListener('click',()=>copyText(PROMPT));
  copyCurrent.addEventListener('click',()=>{const c=context();if(c)copyText(JSON.stringify(currentBatches(c,read(c)),null,2));});
  copyAll.addEventListener('click',()=>copyText(JSON.stringify(read().turns.map(t=>({message_index:JSON.parse(t.key)[0],batches:t.batches})),null,2)));
  render();
}
function boot(retry=0){
  register();const c=context(),types=c?.eventTypes??c?.event_types;
  if(!requestHook&&c?.eventSource&&types?.CHAT_COMPLETION_SETTINGS_READY){c.eventSource.on(types.CHAT_COMPLETION_SETTINGS_READY,onRequest);requestHook=true;}
  if(!privateHook&&c?.eventSource&&types?.TOOL_CALLS_PERFORMED){c.eventSource.on(types.TOOL_CALLS_PERFORMED,onToolsPerformed);privateHook=true;}
  mount();render();
  if(!listeners&&c?.eventSource&&types){listeners=true;for(const k of ['CHAT_CHANGED','MESSAGE_SENT','MESSAGE_RECEIVED','MESSAGE_UPDATED','MESSAGE_DELETED','TOOL_CALLS_RENDERED','GENERATION_ENDED','SETTINGS_UPDATED','MAIN_API_CHANGED','CHATCOMPLETION_SOURCE_CHANGED','CHATCOMPLETION_MODEL_CHANGED','CONNECTION_PROFILE_LOADED'])if(types[k])c.eventSource.on(types[k],render);}
  if((!registered||!panel||!requestHook)&&retry<20&&typeof window!=='undefined')setTimeout(()=>boot(retry+1),500);
}
if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',()=>boot(),{once:true});else boot();
