import {createRollService} from './dice.js';
import {historyPrefs,oldRpgBlocks,prepareRpgRequest} from './history.js';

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
const service=createRollService({context,read,persist,hasChat,turnKey});
const PROMPT="<RPG dice rules>\n所有需要随机数的游戏机制统一调用rpg_roll；骰子面数与数量依据实际世界书规则。AI负责战斗、属性判定、经验、升级、伤害、吸血、BUFF、装备、状态栏及剧情，插件只生成并记录随机数。\n\n- 每条玩家消息从batch=1开始，后续确有必要的新判定依次使用batch=2、3等。\n- 投骰前确定行动、判定用途、目标、骰子面数和数量。每个骰组提交唯一purpose、sides、count；例如第一击命中D20、第一击武器伤害D8、第一击技能伤害D10。\n- 可以将已确定的多个独立骰组一次提交；依赖前一步结果的判定，可在条件成立后提交下一批。预先声明的条件骰仅在对应条件成立时生效。\n- 必须按purpose及组内顺序使用返回的全部适用骰子。禁止挑选高点数、调换用途、丢弃不利结果、编造骰子、为同一判定改名重投或额外请求备用骰子。未触发条件的预投骰应标记不适用，不得挪作他用。\n- 重生成同一条消息时复用相同批次及用途；插件会返回已有结果。不得通过增加批次、修改用途或更改面数重投已有判定。\n- 装备、技能、道具和经验的骰式统一为静态格式，如8+2d6。调用插件获得两枚D6结果后，由AI按世界书计算8+第一枚+第二枚；不再使用酒馆roll宏。\n- 按原世界书规则和标签输出完整判定、结算结果及状态栏；展示的骰子必须与插件记录一致。\n- 工具报错时先修正调用参数；已有结果必须复用，不得以自编数字代替。\n- 工具返回 ok:true 时，立即读取并使用全部适用骰点。replayed:true 表示原结果已经可用，无须再次调用同一批次。只有确实尚缺、且依赖前序结果的新判定才调用下一批。\n- 本回合骰点齐全时，结束工具调用，直接输出完整剧情与结算。若工具暂不可用，不得伪造骰点；已有结果仍有效。\n- [历史投骰记录] 是已经完成的旧回合摘要，仅用于回忆，不得当作本回合新骰点。\n- 如果插件因连续重复投骰暂时撤下工具，[本回合已取得骰点] 仍是本回合真实固定骰点，直接用来结算。不得为了获取已经固定的点数再次调用；缺少必要骰点时先结算可确定部分，保留未结算事项。\n</RPG dice rules>\n";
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
let registered=false,panel=null,listeners=false,requestHook=false;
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
    const stats=prepareRpgRequest(request,c.chat??[],read(c),parseYaml);
    if(stats.guarded)console.info('[RPG Dice v1.1.1]',stats.removed?'重复批次：已撤下 RPG 工具并保留骰点':'重复批次：已请求禁止工具调用');
    lastRequest={metadata:c.chatMetadata,...stats};
    render();
  }catch(e){console.warn('[RPG Dice] Request cleanup skipped:',e);}
}
function renderHistory(c,m){
  const prefs=historyPrefs(m);
  const blocks=prefs.compactHistory&&m.enabled?oldRpgBlocks(c?.chat??[],prefs.historyKeep):[];
  const hidden=new Set(prefs.hideHistory?blocks.map(b=>b.index):[]);
  for(const el of document.querySelectorAll?.('.mes[mesid]')??[]){
    el.classList.toggle('rpg-dice-old',hidden.has(Number(el.getAttribute('mesid'))));
  }
  if(!panel)return;
  panel.compact.checked=prefs.compactHistory;panel.keep.value=String(prefs.historyKeep);
  panel.guard.checked=prefs.guardLoop;panel.hide.checked=prefs.hideHistory;
  for(const el of [panel.compact,panel.keep,panel.guard,panel.hide])el.disabled=!hasChat(c);
  const stats=lastRequest?.metadata===c?.chatMetadata?lastRequest:null;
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
  panel.summary.textContent=lines.length?lines.join('\n'):'当前玩家消息暂无骰子记录';
  panel.copyCurrent.disabled=!batches.length;panel.copyAll.disabled=!m.turns.length;
}
async function copyText(value){try{await navigator.clipboard.writeText(value);globalThis.toastr?.success?.('已复制');}catch{window.prompt('请复制以下内容',value);}}
function mount(){
  if(document.getElementById('rpg-engine-panel'))return;
  const host=document.querySelector('#extensions_settings2')||document.querySelector('#extensions_settings');if(!host)return;
  const root=make('section',undefined,'rpg-engine-panel inline-drawer');root.id='rpg-engine-panel';
  const head=make('div',undefined,'inline-drawer-toggle inline-drawer-header');head.append(make('b','RPG Dice · 通用随机骰子 v1.1.1'),make('div',undefined,'inline-drawer-icon fa-solid fa-circle-chevron-down down'));
  const body=make('div',undefined,'inline-drawer-content');
  const label=make('label',undefined,'checkbox_label'),enabled=make('input');enabled.type='checkbox';label.append(enabled,make('span','当前聊天启用随机骰子'));
  const status=make('div','','rpg-engine-status'),summary=make('pre','','rpg-engine-summary');
  const copy=make('button','复制世界书规则','menu_button'),copyCurrent=make('button','复制当前投骰记录','menu_button'),copyAll=make('button','复制全部投骰记录','menu_button');
  for(const b of [copy,copyCurrent,copyAll])b.type='button';
  const buttons=make('div',undefined,'rpg-engine-buttons');buttons.append(copy,copyCurrent,copyAll);
  const compact=make('input'),guard=make('input'),hide=make('input'),keep=make('select');
  function toggle(input,text){input.type='checkbox';const l=make('label',undefined,'checkbox_label');l.append(input,make('span',text));return l;}
  for(let i=0;i<=10;i++){const option=make('option',i===0?'仅保留当前回合完整工具记录':'额外保留最近 '+i+' 个玩家回合');option.value=String(i);keep.append(option);}
  const historyStatus=make('div','','rpg-engine-status');
  body.append(label,status,summary,buttons,make('small','每次投骰绑定用途。重生成复用原结果，原始存档不会被删除。'),
    make('b','历史骰子记录与止循环'),toggle(compact,'压缩已完成旧回合的工具记录（仅影响 AI 请求）'),keep,
    toggle(guard,'连续重复同一批次时保护正文生成'),toggle(hide,'隐藏可压缩的历史骰子卡片（可恢复显示）'),historyStatus);
  compact.addEventListener('change',()=>savePreference('compactHistory',compact.checked));
  keep.addEventListener('change',()=>savePreference('historyKeep',Number(keep.value)));
  guard.addEventListener('change',()=>savePreference('guardLoop',guard.checked));
  hide.addEventListener('change',()=>savePreference('hideHistory',hide.checked));
  root.append(head,body);host.append(root);panel={enabled,status,summary,copyCurrent,copyAll,compact,keep,guard,hide,historyStatus};
  enabled.addEventListener('change',()=>{const called=context(),value=enabled.checked;service.serial(async()=>{try{const c=context();if(!hasChat(c)||c.chatMetadata!==called?.chatMetadata)throw Error('请先打开聊天');await persist(c,{...read(c),enabled:value});}catch(e){globalThis.toastr?.error?.(e.message);render();}});});
  copy.addEventListener('click',()=>copyText(PROMPT));
  copyCurrent.addEventListener('click',()=>{const c=context();if(c)copyText(JSON.stringify(currentBatches(c,read(c)),null,2));});
  copyAll.addEventListener('click',()=>copyText(JSON.stringify(read().turns.map(t=>({message_index:JSON.parse(t.key)[0],batches:t.batches})),null,2)));
  render();
}
function boot(retry=0){
  register();const c=context(),types=c?.eventTypes??c?.event_types;
  if(!requestHook&&c?.eventSource&&types?.CHAT_COMPLETION_SETTINGS_READY){c.eventSource.on(types.CHAT_COMPLETION_SETTINGS_READY,onRequest);requestHook=true;}
  mount();render();
  if(!listeners&&c?.eventSource&&types){listeners=true;for(const k of ['CHAT_CHANGED','MESSAGE_SENT','MESSAGE_RECEIVED','MESSAGE_UPDATED','MESSAGE_DELETED','TOOL_CALLS_RENDERED','SETTINGS_UPDATED','MAIN_API_CHANGED','CHATCOMPLETION_SOURCE_CHANGED','CHATCOMPLETION_MODEL_CHANGED','CONNECTION_PROFILE_LOADED'])if(types[k])c.eventSource.on(types[k],render);}
  if((!registered||!panel||!requestHook)&&retry<20&&typeof window!=='undefined')setTimeout(()=>boot(retry+1),500);
}
if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',()=>boot(),{once:true});else boot();
