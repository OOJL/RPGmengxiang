// Pure local RPG engine. No network, eval, or external dependencies.
export const VERSION = 1;
export const STATS = ['strength','intelligence','charisma','agility','ac','constitution'];
const NEED = [0,25,40,55,65,70,90,100,125,160,200];
const XP = ['', '1+1d3','1+1d5','1+1d8','1+1d12','2+1d16','2+1d20','2+1d25','5+1d30','10+1d35','15+1d40'];
export const clone = x => JSON.parse(JSON.stringify(x));
export const xpNeed = level => NEED[Math.min(level,10)];
const fail = msg => { throw new Error(msg); };
const check = (x,msg) => { if(!x) fail(msg); };
const num = (x, name, min=0, max=100000000) => {check(typeof x==='number' && Number.isFinite(x) && x>=min && x<=max, `${name} must be a number in [${min},${max}]`); return x;};
const int = (x,name,min=0,max=1000000) => {num(x,name,min,max);check(Number.isInteger(x),`${name} must be integer`);return x;};
const str = (x,name,max=120) => {check(typeof x==='string' && x.trim().length>0 && x.length<=max,`${name} must be nonempty text (max ${max})`);return x.trim();};
const array = (x,name,max=100) => {check(Array.isArray(x)&&x.length<=max,`${name} must be an array (max ${max})`);return x;};
const obj = (x,name) => {check(x && typeof x==='object' && !Array.isArray(x),`${name} must be an object`);return x;};
const roundNum = x => Math.round(x*1000000)/1000000;
export function randomDie(sides){
  int(sides,'dice sides',1,1000000);
  // Rejection sampling, no modulo bias.
  const a = new Uint32Array(1), limit = Math.floor(4294967296/sides)*sides;
  do { globalThis.crypto.getRandomValues(a); } while(a[0]>=limit);
  return a[0]%sides+1;
}
function die(sides,rng){return int(rng(sides),'random roll',1,sides);}
export function parseDice(expr){
  const s=typeof expr==='number'?String(expr):String(expr??'0').replace(/\s+/g,'').toLowerCase();
  check(s.length<=120 && /^\d+(?:d\d+)?(?:\+\d+(?:d\d+)?)*$/.test(s),`Invalid dice expression: ${s}. Use e.g. 8+1d10 or 0.`);
  const terms=s.split('+').map(t=>{if(!t.includes('d'))return {fixed:int(Number(t),'fixed damage',0,1000000)};const [count,sides]=t.split('d').map(Number);return {count:int(count,'dice count',1,100),sides:int(sides,'dice sides',1,1000000)};});
  check(terms.reduce((a,t)=>a+(t.count||0),0)<=100,'Too many dice in expression');
  return terms;
}
export function rollDice(expr,rng=randomDie){const terms=parseDice(expr), dice=[];let total=0;for(const t of terms){if('fixed'in t)total+=t.fixed;else for(let i=0;i<t.count;i++){const value=die(t.sides,rng);dice.push({sides:t.sides,value});total+=value;}}return {expression:String(expr??'0'),dice,total};}
export function injury(hp,max){const p=hp/max*100;return {hp,max_hp:max,percent:roundNum(p),injury:hp<=0?'死亡':p<=10?'重伤':p<=40?'中等伤势':p<=75?'轻伤':'无明显伤势'};}
function stats(raw){obj(raw,'stats');const out={};for(const k of STATS)out[k]=int(raw[k],k,0,10000);return out;}
function damageSpec(raw={}){
  obj(raw,'attack');const damage_type=raw.damage_type??'physical';check(['physical','magic','curse'].includes(damage_type),'damage_type must be physical, magic or curse');
  const weapon=String(raw.weapon??'0'),skill=String(raw.skill??'0');parseDice(weapon);parseDice(skill);
  const effects=raw.effects===undefined?[]:array(raw.effects,'effects',20).map(x=>str(x,'effect',200));
  return {label:raw.label===undefined?'攻击':str(raw.label,'label'),damage_type,weapon,skill,bonus:num(raw.bonus??0,'bonus',-1000000,1000000),multiplier:num(raw.multiplier??1,'multiplier',0,100),effects};
}
function actor(raw,side,id){
  obj(raw,'actor');const level=int(raw.level??1,'level',1,10000),max_hp=num(raw.max_hp,'max_hp',1),hp=num(raw.hp??max_hp,'hp',-100000000,max_hp);
  const a={id,name:str(raw.name,'name'),side,level,stats:stats(raw.stats),hp,max_hp,shield:num(raw.shield??0,'shield'),reduction:num(raw.reduction??0,'reduction'),defeated:false};
  if(side==='enemy'){
    a.rank=raw.rank??'normal';check(['normal','elite','boss'].includes(a.rank),'Invalid enemy rank');
    a.xp_expression=level<=10?XP[level]:str(raw.xp_expression,'xp_expression required for enemies above level 10');parseDice(a.xp_expression);
    a.rewarded=false;
    if(a.rank!=='normal'){check(raw.counter,'Elite/BOSS requires a counter attack definition');a.counter=damageSpec(raw.counter);}
  }
  return a;
}
export function normalizePlayer(raw){
  const p=actor(raw,'player','player');p.xp=int(raw.xp??0,'xp',0,xpNeed(p.level)-1);p.unspent=int(raw.unspent??0,'unspent',0,100000);
  if(raw.add_start_hp===true){check(p.level===1 && p.xp===0,'Opening HP bonus only for new level-1 player');p.hp+=50;p.max_hp+=50;}
  return p;
}
export function fresh(){return {version:VERSION,player:null,encounter:null};}
export function inspect(state){return {player:state.player?{...clone(state.player),xp_need:xpNeed(state.player.level)}:null,encounter:state.encounter?clone(state.encounter):null};}
const alive=a=>a.hp>0&&!a.defeated;
function actors(s){return [s.player,...s.encounter.allies,...s.encounter.enemies];}
function getActor(s,id){const a=actors(s).find(x=>x.id===id);check(a,`Unknown actor: ${id}`);return a;}
function active(s,id){check(s.player&&s.encounter,'No encounter. Call rpg_begin first.');check(s.encounter.id===id,'Wrong encounter_id');check(s.encounter.status==='active','Encounter has ended');}
export function begin(state,args){
  const s=clone(state);obj(args,'args');const id=str(args.encounter_id,'encounter_id');
  if(s.encounter?.id===id)return {state:s,result:{replayed:true,...inspect(s)}};
  check(!s.encounter||s.encounter.status!=='active','Active encounter exists; finish or retreat before starting another');
  if(!s.player){check(args.player,'First encounter requires player stats');s.player=normalizePlayer(args.player);}
  check(alive(s.player),'Player is dead. Restore a saved state before fighting.');
  const es=array(args.enemies,'enemies',24);check(es.length>0,'At least one enemy required');const allies=array(args.allies??[],'allies',12);
  const ids=new Set(['player']);function make(r,side){obj(r,'actor');const aid=str(r.id,'actor id',60);check(!ids.has(aid),'Duplicate actor id '+aid);ids.add(aid);const a=actor(r,side,aid);check(alive(a),'New encounter actors must be alive');return a;}
  s.encounter={id,status:'active',round:0,allies:allies.map(x=>make(x,'ally')),enemies:es.map(x=>make(x,'enemy'))};
  return {state:s,result:inspect(s)};
}
export function skillGrade(value){return value>=20?'顶尖':value>=18?'军用':value>=15?'大师':value>=12?'精品':value>=8?'普通':null;}
function skillType(p,rng){const list=[['physical',p.stats.strength],['magic',p.stats.intelligence],['curse',p.stats.charisma]],max=Math.max(...list.map(x=>x[1])),tied=list.filter(x=>x[1]===max).map(x=>x[0]);if(tied.length===1)return {type:tied[0],tie_rolls:[]};const rolls=[],limit=Math.floor(20/tied.length)*tied.length;let r;do{r=die(20,rng);rolls.push(r);}while(r>limit&&rolls.length<100);check(r<=limit,'Tie roll did not resolve');return {type:tied[Math.floor((r-1)/(limit/tied.length))],tie_rolls:rolls};}
export function award(p,enemy,outcome,rng=randomDie){
  check(['kill','defeat'].includes(outcome),'Invalid XP outcome');const base=rollDice(enemy.xp_expression,rng);const diff=enemy.level-p.level;
  const amount=Math.floor(outcome==='defeat'?base.total*.4:diff>0?base.total+diff:base.total*Math.max(0,1+diff*.25));
  const old={level:p.level,xp:p.xp};p.xp+=amount;const upgrades=[];
  while(p.xp>=xpNeed(p.level)){
    check(upgrades.length<10000,'Excessive number of level ups');const required=xpNeed(p.level);p.xp-=required;p.level++;p.unspent++;if(p.hp>0)p.hp=p.max_hp;
    const roll=die(20,rng),bonus=Math.max(0,Math.min(4,p.level-6)),grade=skillGrade(roll+bonus);
    upgrades.push({level:p.level,required,xp_remaining:p.xp,attribute_points:1,hp:p.hp,skill_roll:roll,bonus,final:roll+bonus,grade,...(grade?skillType(p,rng):{type:null,tie_rolls:[]})});
  }
  return {enemy:enemy.id,outcome,base,difference:diff,awarded:amount,old,new:{level:p.level,xp:p.xp,need:xpNeed(p.level),unspent:p.unspent},upgrades};
}
function normalizeAction(raw,s){
  obj(raw,'action');const a=getActor(s,str(raw.actor,'actor'));check(alive(a),'Cannot plan action for dead/defeated actor '+a.id);
  const kind=raw.kind??'attack';check(['attack','heal','shield','move','skip'].includes(kind),'Unknown action kind');
  if(kind==='move'||kind==='skip')return {actor:a.id,kind,label:str(raw.label,'action reason/description',200)};
  const ids=array(raw.targets??[],'targets',24).map(x=>str(x,'target id',60));check(ids.length>0,'Action requires targets');check(new Set(ids).size===ids.length,'Duplicate target');
  for(const id of ids){const t=getActor(s,id);check(alive(t),'Target not alive at round start');check(kind==='attack'?(a.side==='enemy')!==(t.side==='enemy'):(a.side==='enemy')===(t.side==='enemy'),'Target must belong to correct side');}
  if(kind==='attack')return {actor:a.id,kind,targets:ids,...damageSpec(raw)};
  const amount=String(raw.amount??'0');parseDice(amount);return {actor:a.id,kind,targets:ids,label:raw.label??kind,amount};
}
function attack(s,a,t,spec,events,rng,isCounter=false){
  const d20=die(20,rng),hit=d20+a.stats.agility-t.stats.ac,outcome=hit>=18?'critical':hit>=12?'hit':'miss';
  const event={kind:isCounter?'counter_attack':'attack',actor:a.id,target:t.id,label:spec.label,damage_type:spec.damage_type,roll:d20,agility:a.stats.agility,ac:t.stats.ac,hit,outcome,effects:spec.effects};events.push(event);
  if(outcome==='miss')return;
  // Original RPG rule: counter interrupts the timeline, not the already launched attack.
  if(!isCounter&&t.side==='enemy'&&t.rank!=='normal'&&alive(t)){
    const roll=die(20,rng),success=roll>15;events.push({kind:'counter_check',actor:t.id,target:a.id,roll,success});if(success)attack(s,t,a,t.counter,events,rng,true);
  }
  const stat=spec.damage_type==='physical'?'strength':spec.damage_type==='magic'?'intelligence':'charisma';
  const weapon=rollDice(spec.weapon,rng),skill=rollDice(spec.skill,rng);const base=Math.max(0,a.stats[stat]+weapon.total+skill.total+spec.bonus);
  const beforeArmor=roundNum(base*(outcome==='critical'?1.5:1)*spec.multiplier),afterArmor=roundNum(Math.max(0,beforeArmor-t.reduction));const absorbed=Math.min(t.shield,afterArmor),damage=roundNum(afterArmor-absorbed),old_hp=t.hp,old_shield=t.shield;
  t.shield=roundNum(t.shield-absorbed);t.hp=roundNum(t.hp-damage);
  const detail={stat,stat_value:a.stats[stat],weapon,skill,bonus:spec.bonus,base,multiplier:spec.multiplier,before_armor:beforeArmor,reduction:t.reduction,shield_absorbed:absorbed,old_shield,new_shield:t.shield,damage,old_hp,new_hp:t.hp,health:injury(t.hp,t.max_hp)};
  // Separate result event keeps counter events in correct chronological order.
  events.push({kind:'damage',actor:a.id,target:t.id,counter:isCounter,...detail});
  if(t.side==='enemy'&&t.hp<=0&&!t.rewarded){t.rewarded=true;events.push({kind:'xp',...award(s.player,t,'kill',rng)});}
}
function conclude(s){if(s.player.hp<=0)s.encounter.status='player_dead';else if(s.encounter.enemies.every(a=>!alive(a)))s.encounter.status='won';}
export function resolveRound(state,args,rng=randomDie){
  const s=clone(state);active(s,args.encounter_id);const n=int(args.round,'round',1,1000000);check(n===s.encounter.round+1,`Expected round ${s.encounter.round+1}`);
  const all=actors(s);const plans=array(args.actions,'actions',100).map(x=>normalizeAction(x,s));const groups=new Map(all.map(a=>[a.id,[]]));for(const a of plans)groups.get(a.actor).push(a);
  for(const a of all.filter(alive)){
    const plan=groups.get(a.id);check(plan.length,`Missing action plan for ${a.id}. Use skip with a concrete reason if unable to act.`);
    if(plan.some(x=>x.kind==='skip'))check(plan.length===1,'Skip must be the only action for '+a.id);
    if(a.side==='enemy'){const attacks=plan.filter(x=>x.kind==='attack').length,other=plan.filter(x=>!['attack','skip'].includes(x.kind)).length;check(attacks<=(a.rank==='normal'?2:3)&&other<=1,`Enemy action limit exceeded: ${a.id}`);}
  }
  const initiative=all.filter(alive).sort((a,b)=>b.stats.agility-a.stats.agility).map(a=>a.id),events=[];
  for(const id of initiative){const a=getActor(s,id);if(!alive(a)||s.player.hp<=0||s.encounter.enemies.every(x=>!alive(x)))continue;events.push({kind:'turn',actor:id});
    for(const p of groups.get(id)){if(!alive(a)||s.player.hp<=0)break;
      if(p.kind==='skip'||p.kind==='move'){events.push({kind:p.kind,actor:id,label:p.label});continue;}
      for(const tid of p.targets){if(!alive(a)||s.player.hp<=0)break;const t=getActor(s,tid);if(!alive(t)){events.push({kind:'skipped_target',actor:id,target:tid,reason:'already dead or defeated'});continue;}
        if(p.kind==='attack')attack(s,a,t,p,events,rng);
        else {const roll=rollDice(p.amount,rng),old=p.kind==='heal'?t.hp:t.shield;if(p.kind==='heal')t.hp=Math.min(t.max_hp,t.hp+roll.total);else t.shield=roundNum(t.shield+roll.total);events.push({kind:p.kind,actor:id,target:tid,label:p.label,roll,old,value:p.kind==='heal'?t.hp:t.shield,health:injury(t.hp,t.max_hp)});}
      }
    }
  }
  s.encounter.round=n;conclude(s);return {state:s,result:{encounter_id:s.encounter.id,round:n,initiative,events,status:s.encounter.status,...inspect(s)}};
}
export function finish(state,args,rng=randomDie){const s=clone(state);active(s,args.encounter_id);const ids=array(args.defeated??[],'defeated',24);check(ids.length||args.retreat===true,'Specify defeated enemies or retreat');check(new Set(ids).size===ids.length,'Duplicate defeated id');for(const id of ids){const e=getActor(s,id);check(e.side==='enemy'&&alive(e)&&!e.rewarded,'Enemy must be alive and unrewarded: '+id);}const events=[];for(const id of ids){const e=getActor(s,id);e.defeated=true;e.rewarded=true;events.push({kind:'xp',...award(s.player,e,'defeat',rng)});}conclude(s);if(args.retreat===true&&s.encounter.status==='active')s.encounter.status='retreated';return {state:s,result:{events,...inspect(s)}};}
export function allocate(state,args){const s=clone(state);check(s.player,'Initialize player first');const p=s.player,stat=args.stat;check(STATS.includes(stat),'Unknown stat');const points=int(args.points,'points',1,p.unspent);p.stats[stat]+=points;p.unspent-=points;if(stat==='constitution'){p.max_hp+=points*5;if(p.hp>0)p.hp+=points*5;}return {state:s,result:inspect(s)};}

export function syncPlayer(state,args){const s=clone(state);check(s.player,'Initialize player first');check(!s.encounter||s.encounter.status!=='active','Use only outside active combat');str(args.reason,'reason',300);const p=s.player;check(p.hp>0,'Cannot revive via sync');if(args.stats!==undefined)p.stats=stats(args.stats);if(args.max_hp!==undefined)p.max_hp=num(args.max_hp,'max_hp',1);if(args.hp!==undefined)p.hp=num(args.hp,'hp',0,p.max_hp);else p.hp=Math.min(p.hp,p.max_hp);if(args.shield!==undefined)p.shield=num(args.shield,'shield');if(args.reduction!==undefined)p.reduction=num(args.reduction,'reduction');return {state:s,result:inspect(s)};}
