import test from 'node:test';
import assert from 'node:assert/strict';
import {randomDie,rollBatch,createRollService} from './dice.js';

const a={batch:1,dice:[{purpose:'命中',sides:20,count:1},{purpose:'武器',sides:8,count:2}]};
test('secure random rejection sampling',()=>{const values=[4294967295,19];assert.equal(randomDie(20,{getRandomValues:a=>a[0]=values.shift()}),20);assert.equal(values.length,0);});
test('mixed dice, order, exact replay and altered replay',()=>{let n=0;const rng=s=>++n%s+1;const x=rollBatch([],a,rng);assert.deepEqual(x.result.dice.map(d=>d.rolls),[[2],[3,4]]);assert.equal(n,3);assert.equal(rollBatch(x.batches,a,rng).result.replayed,true);assert.equal(rollBatch(x.batches,{...a,dice:[{purpose:'命中',sides:100,count:1}]},rng).result.ok,false);assert.equal(n,3);});
test('invalid and duplicate requests never roll',()=>{const x=rollBatch([],a,()=>1);const rng=()=>{throw Error('unexpected RNG')};assert.throws(()=>rollBatch(x.batches,{batch:2,dice:[a.dice[0]]},rng),/Purpose already/);assert.throws(()=>rollBatch(x.batches,{batch:3,dice:[{purpose:'新',sides:20,count:1}]},rng),/consecutive/);assert.throws(()=>rollBatch([],{batch:1,dice:[{purpose:'新',sides:0,count:1}]},rng),/sides/);assert.throws(()=>rollBatch([],{batch:1,dice:[{purpose:'新',sides:20,count:101}]},rng),/count/);});
test('new batch immutable and bounded',()=>{const x=rollBatch([],a,()=>1);const y=rollBatch(x.batches,{batch:2,dice:[{purpose:'新',sides:25,count:2}]},s=>s);assert.equal(x.batches.length,1);assert.equal(y.batches.length,2);assert.deepEqual(y.result.dice[0].rolls,[25,25]);});
test('service serialization, saved replay and chat isolation',async()=>{let c={chatMetadata:{m:{enabled:true,poolMode:false,turns:[]}},turn:'1'},saves=0;const service=createRollService({context:()=>c,read:c=>c.chatMetadata.m,persist:async(c,m)=>{c.chatMetadata.m=m;saves++},hasChat:c=>!!c.chatMetadata,turnKey:c=>c.turn,rng:s=>s});const call=async a=>JSON.parse(await service.roll(a));assert.equal((await call(a)).ok,true);const b={batch:2,dice:[{purpose:'新',sides:20,count:1}]};const rs=await Promise.all([call(b),call(b)]);assert.equal(rs.filter(x=>x.replayed).length,1);assert.equal(saves,2);c.turn='2';assert.equal((await call(a)).ok,true);c.turn='1';assert.equal((await call(a)).replayed,true);const old=c;c={chatMetadata:{m:{enabled:true,poolMode:false,turns:[]}},turn:'1'};assert.equal((await call(a)).replayed,false);c=old;assert.equal((await call(a)).replayed,true);assert.equal(saves,4);});

test('1D20 maps every face exactly to integers 1 through 20',()=>{
 const faces=Array.from({length:20},(_,i)=>randomDie(20,{getRandomValues:a=>{a[0]=i;}}));
 assert.deepEqual(faces,Array.from({length:20},(_,i)=>i+1));
 const req={batch:1,dice:[{purpose:'1D20属性检定',sides:20,count:1}]};
 let calls=0;const out=rollBatch([],req,()=>{calls++;return 20;});
 assert.equal(calls,1);assert.deepEqual(out.result.dice[0].rolls,[20]);
 for(const bad of [0,21,1.5])assert.throws(()=>rollBatch([],req,()=>bad),/random result/);
});
test('corrupt fixed D20 is rejected without changing or rerolling it',()=>{
 const req={batch:1,dice:[{purpose:'1D20属性检定',sides:20,count:1}]};
 const corrupt=[{batch:1,dice:[{...req.dice[0],rolls:[21]}]}];
 let calls=0;assert.throws(()=>rollBatch(corrupt,req,()=>{calls++;return 1;}),/Stored dice are invalid/);
 assert.equal(calls,0);assert.deepEqual(corrupt[0].dice[0].rolls,[21]);
});
