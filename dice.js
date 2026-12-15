// Pure random dice tool. No RPG rules, network requests or game-state changes.
function requireThat(ok,message){if(!ok)throw new Error(message);}

function integer(value,name,min,max){requireThat(Number.isInteger(value)&&value>=min&&value<=max,`${name} must be an integer in [${min}, ${max}]`);return value;}

export const DICE_NOTATION="骰式严格解释：nDs 表示独立投掷 n 枚 s 面骰，每枚原始骰点是 1 至 s 的整数（含端点）。1D20 = 一次二十面骰，原始点数只能是 1～20；每项规定为 1D20 的命中、属性检定或其他判定只消耗一枚 D20，不得将多枚 D20 求和、取最大或把加成当作原始骰点。2D20 才是两枚 D20，只有世界书明确要求时才使用相应多骰规则。属性修正、难度、最终判定值、伤害与经验属于公式结算，可按实际规则超过20；绝不截断最终值为20。";

// Explicit Random choices take priority. Respect explicit legacy auxiliary/multi-stage modes.
export function poolEnabled(m){
  if(typeof m?.poolMode==='boolean')return m.poolMode;
  return m?.auxMode!==true&&m?.fastMode!==false;
}

export function randomDie(sides,entropy=globalThis.crypto){
  integer(sides,'sides',1,1000000);
  requireThat(typeof entropy?.getRandomValues==='function','Secure random source is unavailable');
  const value=new Uint32Array(1);
  const limit=Math.floor(4294967296/sides)*sides;
  do{entropy.getRandomValues(value);}while(value[0]>=limit);
  return value[0]%sides+1;
}

export function normalizeRequest(args){
  const batch=integer(args?.batch,'batch',1,32);
  requireThat(Array.isArray(args.dice)&&args.dice.length>=1&&args.dice.length<=40,'dice must contain 1-40 groups');
  const seen=new Set();
  const dice=args.dice.map((item,i)=>{
    requireThat(typeof item?.purpose==='string','Every dice group needs a purpose');
    const purpose=item.purpose.trim();
    requireThat(purpose.length>0&&purpose.length<=160,'purpose must contain 1-160 characters');
    requireThat(!seen.has(purpose),`Duplicate purpose: ${purpose}`);
    seen.add(purpose);
    return {purpose,sides:integer(item.sides,`dice[${i}].sides`,1,1000000),count:integer(item.count,`dice[${i}].count`,1,100)};
  });
  requireThat(dice.reduce((n,d)=>n+d.count,0)<=200,'At most 200 dice per batch');
  return {batch,dice};
}

export function rollBatch(batches,args,rng=randomDie){
  const req=normalizeRequest(args);
  const old=batches.find(b=>b.batch===req.batch);
  if(old){
    const previous=old.dice.map(({purpose,sides,count})=>({purpose,sides,count}));
    if(JSON.stringify(previous)!==JSON.stringify(req.dice)){
      return {changed:false,batches,result:{ok:false,error:'This batch is already fixed. Replay the original purposes, sides and counts; no new dice were rolled.',original:old}};
    }
    // Corrupt or out-of-range stored faces must never be silently replayed or rerolled.
    requireThat(old.dice.every(d=>Array.isArray(d.rolls)&&d.rolls.length===d.count&&d.rolls.every(n=>Number.isInteger(n)&&n>=1&&n<=d.sides)),'Stored dice are invalid: each face must be an integer from 1 to sides');
    return {changed:false,batches,result:{ok:true,...old,replayed:true}};
  }
  requireThat(req.batch===batches.length+1,'Start at batch 1 and use consecutive batch numbers');
  const used=new Set(batches.flatMap(b=>b.dice.map(d=>d.purpose)));
  for(const d of req.dice)requireThat(!used.has(d.purpose),`Purpose already rolled in this message: ${d.purpose}`);
  const total=batches.flatMap(b=>b.dice).reduce((n,d)=>n+d.count,0)+req.dice.reduce((n,d)=>n+d.count,0);
  requireThat(total<=500,'At most 500 dice per user message');
  const dice=req.dice.map(d=>({...d,rolls:Array.from({length:d.count},()=>integer(rng(d.sides),'random result',1,d.sides))}));
  const record={batch:req.batch,dice};
  return {changed:true,batches:[...batches,record],result:{ok:true,...record,replayed:false}};
}

export function createRollService({context,read,persist,hasChat,turnKey,rng=randomDie,singleBatch=()=>false}){
  let tail=Promise.resolve();
  function serial(fn){const p=tail.then(fn,fn);tail=p.catch(()=>{});return p;}
  function roll(args){
    const called=context(),calledTurn=called?turnKey(called):null;
    return serial(async()=>{
      try{
        const c=context();
        requireThat(c&&c.chatMetadata===called?.chatMetadata&&hasChat(c),'No active chat / chat changed');
        const m=read(c);
        requireThat(m.enabled,'Enable RPG Dice for this chat first');
        const key=turnKey(c);
        requireThat(key!==null&&key===calledTurn,'Player message changed before rolling dice');
        const existing=m.turns.find(t=>t.key===key);
        requireThat(!poolEnabled(m)&&existing?.randomPool==null,'Random pool mode has locked its own dice; no tool rolls are allowed');
        if(singleBatch(m,c)&&args?.batch!==1){
          return JSON.stringify({ok:false,error:'Fast mode accepts only batch 1. Use the already fixed dice; do not invent missing results.',original:existing?.batches??[]});
        }
        const outcome=rollBatch(existing?.batches??[],args,rng);
        if(!outcome.changed)return JSON.stringify(outcome.result);
        const entry={key,batches:outcome.batches};
        const turns=existing?m.turns.map(t=>t.key===key?entry:t):[...m.turns,entry];
        await persist(c,{...m,turns});
        return JSON.stringify(outcome.result);
      }catch(e){return JSON.stringify({ok:false,error:e instanceof Error?e.message:String(e)});}
    });
  }
  return {roll,serial};
}
