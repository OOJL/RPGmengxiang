import {fresh,clone,inspect,begin,resolveRound,finish,allocate,syncPlayer,normalizePlayer,STATS,xpNeed} from './engine.js';
import {checkStep,resolveCheck} from './checks.js';
const KEY='rpg_engine_combat_xp_v1';
const context=()=>globalThis.SillyTavern?.getContext?.();
const defaults=()=>({enabled:false,state:fresh(),undo:null,cache:null,lastRound:null,checkCache:null});
const read=(c=context())=>c?.chatMetadata?.[KEY]??defaults();
const hasChat=(c=context())=>Boolean(c?.chatMetadata && (c.chat?.length || c.chatId || c.groupId));
function turnKey(c){const chat=c.chat??[];for(let i=chat.length-1;i>=0;i--){const m=chat[i];if(m.is_user)return JSON.stringify([i,m.send_date??'',m.mes??'']);}return 'no-user-turn';}
function briefError(e){return {ok:false,error:e instanceof Error?e.message:String(e)};}
let tail=Promise.resolve();
function serial(fn){const promise=tail.then(fn,fn);tail=promise.catch(()=>{});return promise;}
async function persist(c,data){if(context()?.chatMetadata!==c.chatMetadata)throw Error('Chat changed during operation. Retry in the active chat.');const previous=c.chatMetadata[KEY];c.chatMetadata[KEY]=data;try{await c.saveMetadata();}catch(e){if(c.chatMetadata[KEY]===data){if(previous===undefined)delete c.chatMetadata[KEY];else c.chatMetadata[KEY]=previous;}throw e;}render();}
function execute(name,args,operation){const called=context();return serial(async()=>{try{
  const c=context();if(!c||c.chatMetadata!==called?.chatMetadata||!hasChat(c))throw Error('No active chat / chat changed');const m=read(c);if(!m.enabled)throw Error('Enable RPG Engine for this chat first');
  const key=turnKey(c),sig=JSON.stringify(args);if(m.cache?.turn===key&&m.cache.entries?.some(x=>x.name===name&&x.sig===sig)){const hit=m.cache.entries.find(x=>x.name===name&&x.sig===sig);return JSON.stringify({...hit.result,replayed:true});}
  if(name==='rpg_round'&&m.lastRound?.turn===key){return JSON.stringify({...m.lastRound.result,replayed:true,note:'This user message already resolved one round. Reuse this result; do not roll again.'});}
  const {state,result}=operation(m.state,args);const payload={ok:true,...result};
  if(result.replayed){return JSON.stringify(payload);}
  const next=clone(m);next.undo={state:clone(m.state),cache:clone(m.cache),lastRound:clone(m.lastRound)};next.state=state;
  if(next.cache?.turn!==key)next.cache={turn:key,entries:[]};next.cache.entries.push({name,sig,result:payload});if(next.cache.entries.length>12)next.cache.entries.shift();
  if(name==='rpg_round')next.lastRound={turn:key,result:payload};
  await persist(c,next);return JSON.stringify(payload);
}catch(e){return JSON.stringify(briefError(e));}});}
function executeCheck(args){const called=context();return serial(async()=>{try{
  const c=context();if(!c||c.chatMetadata!==called?.chatMetadata||!hasChat(c))throw Error('No active chat / chat changed');const m=read(c);if(!m.enabled)throw Error('Enable RPG Engine for this chat first');
  const key=turnKey(c),step=checkStep(args);const entries=m.checkCache?.turn===key?m.checkCache.entries:[];
  const existing=entries.find(x=>x.step===step);if(existing)return JSON.stringify({...existing,replayed:true,note:'This step was already rolled. Reuse the original result.'});
  if(step!==entries.length+1)throw Error('Use consecutive check steps starting at 1 for each user message');
  const payload={ok:true,...resolveCheck(m.state,args)};const next=clone(m);next.checkCache={turn:key,entries:[...entries,payload]};
  await persist(c,next);return JSON.stringify(payload);
}catch(e){return JSON.stringify(briefError(e));}});}
const string=(description)=>({type:'string',description});
const integer=(description)=>({type:'integer',description});
const number=(description)=>({type:'number',description});
const bool=(description)=>({type:'boolean',description});
const arr=(items,description)=>({type:'array',items,description});
const object=(properties,required=[],description)=>({type:'object',properties,required,...(description?{description}:{})});
const statSchema=object(Object.fromEntries(STATS.map(s=>[s,integer(s)])),STATS,'六维属性：实际已含种族、装备加成的数值');
const damageFields={label:string('攻击/技能名称'),damage_type:{type:'string',enum:['physical','magic','curse'],description:'物理/魔法/咒术'},weapon:string('静态武器伤害表达式，如 8+1d12；无为 0'),skill:string('静态技能伤害表达式，如 5+1d5；无为 0'),bonus:number('特效造成的固定伤害增减，默认0'),multiplier:number('属性克制等额外伤害倍率，默认1'),effects:arr(string('特效名称和持续时间'),'特效描述；只有显式数值、治疗、护盾自动结算')};
const commonActor={name:string('角色名'),level:integer('等级'),stats:statSchema,hp:number('当前HP，省略视为满血'),max_hp:number('实际最大HP'),shield:number('当前护盾，默认0'),reduction:number('固定减伤，默认0')};
const playerSchema=object({...commonActor,xp:integer('当前等级内经验，默认0'),unspent:integer('未分配属性点，默认0'),add_start_hp:bool('仅全新1级角色且传入HP尚未包含开局50点奖励时设true；默认false')},['name','level','stats','max_hp']);
const allySchema=object({id:string('唯一短ID，不得为player'),...commonActor},['id','name','level','stats','max_hp']);
const enemySchema=object({id:string('唯一短ID'),...commonActor,rank:{type:'string',enum:['normal','elite','boss'],description:'普通/精英/BOSS'},xp_expression:string('仅11级以上敌人必填：基础经验骰式，如 15+1d40'),counter:object(damageFields,['label','damage_type'],'精英/BOSS必填：实际反击技能及武器骰式，触发时自动攻击当前攻击者')},['id','name','level','stats','max_hp','rank']);
const actionSchema=object({actor:string('行动者ID，玩家为 player'),kind:{type:'string',enum:['attack','heal','shield','move','skip'],description:'攻击/治疗/护盾/非攻击动作/因控制等原因跳过整回合'},targets:arr(string('目标ID'),'攻击/治疗/护盾必填；范围技能列出所有目标'),...damageFields,amount:string('治疗或护盾的静态骰式，如 5+1d8；其他动作不用')},['actor','kind','label']);
const rules=[
  {name:'rpg_check',displayName:'RPG：非战斗属性判定',description:'关键非战斗行动时调用。AI先确定属性、基础DC、有利/不利条件及对抗属性；社交对抗必须传入目标对应属性值。存档玩家属性优先，首次战斗前可传入角色卡实际属性。工具执行D20和完整计算。每条玩家消息从step=1开始，后续不同判定递增；依赖前一步结果时等返回后再决定是否继续。重生成必须复用同一步骤，不得换编号重投。根据真实结果输出<投骰>及剧情。',parameters:object({step:integer('本条玩家消息内的判定编号，从1起连续递增；重试使用原编号，最多20'),scene:string('关键行动描述'),attribute:{type:'string',enum:STATS,description:'判定使用的属性'},attribute_value:integer('仅尚无玩家存档时必填，角色卡实际属性值；已有存档自动读取'),base_dc:integer('基础DC，未加对方属性及优势劣势'),opponent_value:integer('对抗目标对应属性值；社交对抗必填，无对抗时省略或0'),condition:{type:'string',enum:['normal','advantage','disadvantage'],description:'普通/优势DC-2/劣势DC+2，同时存在则normal'}},['step','scene','attribute','base_dc']),action:a=>executeCheck(a)},
  {name:'rpg_inspect',displayName:'RPG：查询存档',description:'查询当前聊天的权威玩家与战斗状态。忘记数值、等级、经验、敌人ID或回合号时使用；不要自行猜测。',parameters:object({}),action:async()=>JSON.stringify({ok:true,...inspect(read().state)})},
  {name:'rpg_begin',displayName:'RPG：初始化战斗',description:'新战斗开始前调用。首次调用从角色卡/状态栏提供玩家实际数值（不要重复添加种族或开局HP奖励）。已有玩家存档时省略player并沿用存档。填写敌人真实属性、护盾、减伤及精英/BOSS反击技能。成功后调用rpg_round。',parameters:object({encounter_id:string('本场战斗唯一ID，新战斗使用新ID'),player:playerSchema,enemies:arr(enemySchema,'敌人列表'),allies:arr(allySchema,'可选友军列表')},['encounter_id','enemies']),action:a=>execute('rpg_begin',a,begin)},
  {name:'rpg_round',displayName:'RPG：结算完整回合',description:'每条玩家消息最多一次，按实际玩家行动和NPC决策提交整轮动作，所有存活且未败退角色都必须有计划，不能行动者用skip并写明原因。玩家无攻击次数限制，普通敌人最多2攻击+1动作，精英/BOSS最多3攻击+1动作。引擎按敏捷顺序自动投骰、反击、结算伤害、治疗、护盾、击杀经验及升级。技能和装备使用静态骰式，不要预先投骰。以返回事件顺序、HP和XP为准写剧情；绝不重复结算。',parameters:object({encounter_id:string('当前战斗ID'),round:integer('当前存档round+1，从1开始'),actions:arr(actionSchema,'完整行动计划：同角色内的动作按数组顺序执行；敌人计划由你决定')},['encounter_id','round','actions']),action:a=>execute('rpg_round',a,resolveRound)},
  {name:'rpg_finish',displayName:'RPG：非致死击败/撤退',description:'仅在剧情已经实际发生投降、制服、逃离等情况时调用。击杀经验已由rpg_round自动结算，不要再奖励。非致死击败标记相应敌人并给40%经验；玩家撤退可关闭战斗。',parameters:object({encounter_id:string('当前战斗ID'),defeated:arr(string('非致死击败的存活敌人ID'),'仅确已击败者；可为空'),retreat:bool('玩家确实撤退时设true')},['encounter_id']),action:a=>execute('rpg_finish',a,finish)},
  {name:'rpg_allocate',displayName:'RPG：分配属性点',description:'玩家明确选择分配升级属性点时调用。体质每点增加5最大HP和当前HP；不得擅自替玩家分配。',parameters:object({stat:{type:'string',enum:STATS,description:'分配的属性'},points:integer('分配点数')},['stat','points']),action:a=>execute('rpg_allocate',a,allocate)},
  {name:'rpg_sync_player',displayName:'RPG：同步战外变化',description:'仅在非战斗期间实际发生休息、医疗、装备变化或剧情永久属性变化后调用。只传实际变化字段；等级经验和待分配点不能用此工具改动。不要用它绕过战斗结算。',parameters:object({reason:string('已经发生的变化及原因'),stats:statSchema,hp:number('实际当前HP'),max_hp:number('实际最大HP'),shield:number('实际护盾'),reduction:number('实际固定减伤')},['reason']),action:a=>execute('rpg_sync_player',a,syncPlayer)}
];
const PROMPT=`<RPG engine>\n战斗及经验由 RPG Engine 工具结算。首次战斗 rpg_begin，之后每条玩家消息用 rpg_round 提交完整行动计划（玩家实际行动和所有存活NPC行动），不自行投骰或计算数值。武器、技能、治疗、护盾使用静态骰式，如8+1d10。工具返回事件顺序、HP、护盾、等级、经验和技能品级/类型为准，据此描写剧情。非致死击败或撤退用 rpg_finish；玩家明确分配属性点用 rpg_allocate；战外实际状态变化用 rpg_sync_player；状态不明先 rpg_inspect。升级技能依原装备技能设定生成完整技能；复杂BUFF及控制效果按世界书处理，明确数值作为工具参数。工具报错时修正参数，不得编造成功结果。\n按原格式展示结果：攻击使用<投骰>...</投骰>，包含命中计算、伤害、特效和HP变化；反击判定使用<特殊反击判定>...</特殊反击判定>；每次伤害后输出<Health judge>当前生命值、最大生命值、生命值百分比、伤势等级</Health judge>；经验使用<经验值_更新>获得经验、原经验值、现经验值</经验值_更新>；升级使用<升级>经验计算、等级、技能投骰及类型、获得技能、属性点、恢复生命值、溢出经验、当前经验</升级>。每次回复更新原有状态栏。所有展示数值必须与工具一致。不得重复结算。\n</RPG engine>`;
let registered=false, panel=null;
function register(){if(registered)return;const c=context();if(typeof c?.registerFunctionTool!=='function')return;for(const r of rules)c.registerFunctionTool({...r,shouldRegister:()=>hasChat()&&read().enabled,stealth:false,formatMessage:()=>r.displayName});registered=true;}
function make(tag,text,className){const e=document.createElement(tag);if(text!==undefined)e.textContent=text;if(className)e.className=className;return e;}
function render(){if(!panel)return;const c=context(),m=read(c),p=m.state.player,e=m.state.encounter;panel.enabled.checked=m.enabled;panel.enabled.disabled=!hasChat(c);panel.undo.disabled=!m.undo||!hasChat(c);panel.reset.disabled=!hasChat(c);let support='当前 API 未确认';try{support=typeof c?.isToolCallingSupported==='function'?(c.isToolCallingSupported()?'Function Calling 已启用/支持':'请开启 Function Calling 或检查 API 兼容性'):'当前酒馆版本缺少工具检测接口';}catch{}panel.status.textContent=`${registered?'工具已注册':'工具注册不可用'} | ${support}`;panel.summary.textContent=p?`${p.name} | Lv.${p.level} | XP ${p.xp}/${xpNeed(p.level)} | HP ${p.hp}/${p.max_hp} | 护盾 ${p.shield} | 待分配 ${p.unspent}\n${e?`战斗 ${e.id} | 第${e.round}轮 | ${e.status}\n${e.enemies.map(x=>`${x.name}: ${x.hp}/${x.max_hp}${x.defeated?' (击败)':''}`).join(' · ')}`:'暂无战斗'}`:'尚未建立玩家存档；首次战斗由 AI 初始化。';}
function mount(){if(document.getElementById('rpg-engine-panel'))return;const host=document.querySelector('#extensions_settings2')||document.querySelector('#extensions_settings');if(!host)return;
 const root=make('section',undefined,'rpg-engine-panel inline-drawer');root.id='rpg-engine-panel';const head=make('div',undefined,'inline-drawer-toggle inline-drawer-header');head.append(make('b','RPG Engine · 战斗、经验与属性判定 v0.2'),make('div',undefined,'inline-drawer-icon fa-solid fa-circle-chevron-down down'));const body=make('div',undefined,'inline-drawer-content');const label=make('label',undefined,'checkbox_label');const enabled=make('input');enabled.type='checkbox';label.append(enabled,make('span','当前聊天启用 RPG Engine（默认关闭）'));const status=make('div','', 'rpg-engine-status'),summary=make('pre','', 'rpg-engine-summary');const copy=make('button','复制替代规则','menu_button'),undo=make('button','撤销最近一次结算','menu_button'),reset=make('button','清空本聊天 RPG 存档','menu_button'),copyState=make('button','复制存档 JSON','menu_button');for(const b of [copy,undo,reset,copyState])b.type='button';const buttons=make('div',undefined,'rpg-engine-buttons');buttons.append(copy,undo,reset,copyState);const hint=make('small','启用后，首次请 AI 从角色状态栏初始化战斗。重生成同一条消息会复用战斗回合与非战斗判定结果；战斗状态可手动撤销。');body.append(label,status,summary,buttons,hint);root.append(head,body);host.append(root);panel={enabled,status,summary,undo,reset};
 const uiAction=fn=>{const called=context();return serial(async()=>{try{const c=context();if(!hasChat(c)||c.chatMetadata!==called?.chatMetadata)throw Error('请先打开聊天');await fn(c,clone(read(c)));}catch(e){globalThis.toastr?.error?.(e.message);render();}});};
 enabled.addEventListener('change',()=>{const value=enabled.checked;uiAction(async(c,m)=>{m.enabled=value;await persist(c,m);});});
 undo.addEventListener('click',()=>{if(!confirm('撤销最近一次 RPG 状态变更？已生成的正文不会自动删除。'))return;uiAction(async(c,m)=>{if(!m.undo)return;const previous=m.undo;m.state=previous.state;m.cache=previous.cache;m.lastRound=previous.lastRound;m.undo=null;await persist(c,m);});});
 reset.addEventListener('click',()=>{if(!confirm('清空当前聊天的 RPG 玩家与战斗存档？不会删除聊天文本。'))return;uiAction(async(c,m)=>{const next=defaults();next.enabled=m.enabled;await persist(c,next);});});
 async function copyText(t){try{await navigator.clipboard.writeText(t);globalThis.toastr?.success?.('已复制');}catch{window.prompt('请复制以下内容',t);}}
 copy.addEventListener('click',()=>copyText(PROMPT));copyState.addEventListener('click',()=>copyText(JSON.stringify(read().state,null,2)));render();
}
let listeners=false;
function boot(retry=0){register();mount();render();const c=context(),types=c?.eventTypes??c?.event_types;if(!listeners&&c?.eventSource&&types){listeners=true;for(const k of ['CHAT_CHANGED','SETTINGS_UPDATED','MAIN_API_CHANGED','CHATCOMPLETION_SOURCE_CHANGED','CHATCOMPLETION_MODEL_CHANGED','CONNECTION_PROFILE_LOADED'])if(types[k])c.eventSource.on(types[k],render);}if((!registered||!panel)&&retry<20&&typeof window!=='undefined')setTimeout(()=>boot(retry+1),500);}
if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',()=>boot(),{once:true});else boot();
