import {STATS,randomDie} from './engine.js';
const check=(ok,msg)=>{if(!ok)throw Error(msg);};
const integer=(v,name,min,max)=>{check(Number.isInteger(v)&&v>=min&&v<=max,`${name} must be an integer in [${min},${max}]`);return v;};
const text=(v,name)=>{check(typeof v==='string'&&v.trim()&&v.length<=240,`${name} must be nonempty text (max 240)`);return v.trim();};
export function checkStep(args){return integer(args?.step,'step',1,20);}
export function resolveCheck(state,args,rng=randomDie){
  const step=checkStep(args),scene=text(args.scene,'scene'),attribute=args.attribute;
  check(STATS.includes(attribute),'Unknown attribute');
  const base_dc=integer(args.base_dc,'base_dc',0,10000);
  const stored=state.player?.stats?.[attribute];
  const attribute_value=integer(stored??args.attribute_value,'attribute_value',0,10000);
  const opponent_value=integer(args.opponent_value??0,'opponent_value',0,10000);
  const condition=args.condition??'normal';
  check(['normal','advantage','disadvantage'].includes(condition),'Unknown condition');
  const dc_adjustment=condition==='advantage'?-2:condition==='disadvantage'?2:0;
  const attribute_bonus=attribute_value/2,opponent_bonus=opponent_value/2;
  const dc=base_dc+opponent_bonus+dc_adjustment;
  const difficulty=base_dc<=3?'简单':base_dc<=8?'普通':base_dc<=12?'困难':base_dc<=16?'极度困难':base_dc<=20?'传奇':'不可能';
  const roll=integer(rng(20),'roll',1,20),total=attribute_bonus+roll;
  return {step,scene,attribute,attribute_value,attribute_source:stored===undefined?'provided':'saved',base_dc,difficulty,opponent_value,opponent_bonus,condition,dc_adjustment,dc,attribute_bonus,roll,total,success:total>=dc};
}
