import test from 'node:test';
import assert from 'node:assert/strict';
import {createBotRuntimeRouter} from './botRuntimeRouting';
import {ownedRuntimeBot,CHAMPION_RUNTIME_BOT as C,WARREN_RUNTIME_BOT as W,STRIKE_RUNTIME_BOT as S,V5_DATA_RUNTIME_BOT as D} from './ownedRuntimeScope';
import type {PersonalSessionControl} from './personalExecutionSupervisor';
const owner='10000000-0000-4000-8000-000000000001',other='20000000-0000-4000-8000-000000000002',account='account-a';
const input={userId:owner,accountId:account,action:'START' as const};
const db=(rows:Record<string,unknown>[])=>({query:async(sql:string,params?:unknown[])=>{
 assert.match(sql,/a.owner_user_id=\$2::uuid/);assert.match(sql,/LEFT JOIN public.v13_production_intent/);
 assert.deepEqual(params,[account,owner]);assert.doesNotMatch(sql,/\b(INSERT|UPDATE|DELETE)\b/);return {rows};
}});
function engine(){
 const calls:string[]=[];let running=false;
 const api:PersonalSessionControl={isScheduled:(u,a)=>u===owner&&a===account&&running,
  start:async()=>{calls.push('start');running=true;return {ok:true,reason:'test_started',workerStarted:true};},
  stop:async i=>{calls.push(i.action??'STOP');running=false;return {workerStopped:true,managingExposure:false};},
  stopOwner:async u=>{calls.push('stopOwner:'+u);if(u===owner)running=false;return {workerStopped:true};},
  quiesce:async()=>{calls.push('quiesce');running=false;return {stopped:true,managingExposure:false};},
  retireSettledStoppedTask:()=>{calls.push('retire');running=false;return true;}};
 return {api,calls};
}
test('saved STRIKE selection routes to the upgraded Warren engine; Champion stays Champion',async()=>{
 for(const bot of [C,S,null]){const c=engine(),w=engine(),s=engine();const router=createBotRuntimeRouter(db([{id:account,bot_id:bot,position_bots:[]}]),c.api,w.api,s.api);
  assert.equal((await router.start(input)).ok,true);assert.equal(c.calls.length,bot===S?0:1);assert.equal(s.calls.length,bot===S?1:0);assert.equal(w.calls.length,0);
 }
});
test('legacy delayed-cross never starts and never falls back to Champion or STRIKE',async()=>{
 const c=engine(),w=engine(),s=engine();const router=createBotRuntimeRouter(db([{id:account,bot_id:W,position_bots:[]}]),c.api,w.api,s.api);
 assert.deepEqual(await router.start(input),{ok:false,reason:'warren_strike_upgrade_required',workerStarted:false});
 assert.equal(c.calls.length+w.calls.length+s.calls.length,0);
});
test('missing STRIKE engine fails closed instead of using legacy Warren',async()=>{
 const c=engine(),w=engine();const router=createBotRuntimeRouter(db([{id:account,bot_id:S,position_bots:[]}]),c.api,w.api);
 assert.equal((await router.start(input)).reason,'strike_engine_unavailable');assert.equal(w.calls.length,0);
});
test('missing, foreign, ambiguous, unknown and mixed-position routing fail before either engine',async()=>{
 for(const rows of [[],[{id:'foreign',bot_id:S,position_bots:[]}],
  [{id:account,bot_id:S,position_bots:[]},{id:account,bot_id:S,position_bots:[]}],
  [{id:account,bot_id:'unknown',position_bots:[]}],[{id:account,bot_id:S,position_bots:[C]}],
  [{id:account,bot_id:S,position_bots:[null]}],[{id:account,bot_id:S,position_bots:[S,C]}],
  [{id:account,bot_id:S,position_bots:'[]'}]]){
  const c=engine(),w=engine(),s=engine(),router=createBotRuntimeRouter(db(rows),c.api,w.api,s.api);
  assert.equal((await router.start(input)).ok,false);assert.equal(c.calls.length+w.calls.length+s.calls.length,0);
 }
 await assert.rejects(ownedRuntimeBot(db([]),'invalid',account),/owner_scope_invalid/);
});
test('STOP during a pending route prevents a worker from being constructed',async()=>{
 let deliver!:(r:{rows:Record<string,unknown>[]})=>void;
 const blocked={query:()=>new Promise<{rows:Record<string,unknown>[]}>(r=>{deliver=r;})};
 const c=engine(),w=engine(),s=engine(),router=createBotRuntimeRouter(blocked,c.api,w.api,s.api),start=router.start(input);
 assert.equal((await router.start(input)).reason,'bot_runtime_start_in_progress');
 await router.stop({userId:owner,accountId:account});deliver({rows:[{id:account,bot_id:S,position_bots:[]}]});
 assert.equal((await start).reason,'bot_runtime_start_cancelled');assert.equal(c.calls.length+w.calls.length+s.calls.length,0);
});
test('foreign STOP does not cancel another owner pending route',async()=>{
 let deliver!:(r:{rows:Record<string,unknown>[]})=>void;
 const c=engine(),w=engine(),s=engine(),router=createBotRuntimeRouter({query:()=>new Promise(r=>{deliver=r;})},c.api,w.api,s.api);
 const start=router.start(input);assert.equal((await router.stop({userId:other,accountId:account})).workerStopped,false);
 deliver({rows:[{id:account,bot_id:S,position_bots:[]}]});assert.equal((await start).ok,true);assert.deepEqual(s.calls,['start']);
});
test('STOP and settlement retirement use actual worker, not changed selection',async()=>{
 const row={id:account,bot_id:S as string,position_bots:[]};const c=engine(),w=engine(),s=engine(),router=createBotRuntimeRouter(db([row]),c.api,w.api,s.api);
 await router.start(input);row.bot_id=C;
 assert.equal((await router.start(input)).reason,'bot_runtime_other_engine_active');
 assert.equal(router.retireSettledStoppedTask?.(owner,account,1),true);assert.deepEqual(s.calls,['start','retire']);assert.equal(c.calls.length,0);
 row.bot_id=S;await router.start(input);row.bot_id='invalid';await router.stop({userId:owner,accountId:account,action:'KILL'});
 assert.equal(s.calls.at(-1),'KILL');assert.equal(c.calls.length,0);
});
test('shutdown is permanent and database failure never routes to a fallback bot',async()=>{
 const c=engine(),w=engine(),s=engine(),router=createBotRuntimeRouter({query:async()=>{throw Error('private database detail');}},c.api,w.api,s.api);
 assert.deepEqual(await router.start(input),{ok:false,reason:'bot_runtime_routing_unavailable',workerStarted:false});
 await router.quiesce?.();assert.equal((await router.start(input)).reason,'bot_runtime_shutting_down');
 assert.deepEqual(c.calls,['quiesce']);assert.deepEqual(w.calls,['quiesce']);assert.deepEqual(s.calls,['quiesce']);
});
test('owner STOP barrier waits for every engine even when one control fails',async()=>{
 const c=engine(),w=engine(),s=engine();let release!:()=>void;c.api.stopOwner=async()=>{throw Error('synthetic_failure');};
 w.api.stopOwner=()=>new Promise(r=>{release=()=>r({workerStopped:true});});
 const router=createBotRuntimeRouter(db([{id:account,bot_id:S,position_bots:[]}]),c.api,w.api,s.api),stop=router.stopOwner(owner);
 assert.equal((await router.start(input)).reason,'bot_runtime_owner_stopping');release();assert.equal((await stop).workerStopped,false);
 assert.equal((await router.start(input)).ok,true);
});

test('independent V5 original-live-data selection routes only to data collector',async()=>{
 const c=engine(),w=engine(),s=engine(),d=engine();
 const router=createBotRuntimeRouter(db([{id:account,bot_id:D,position_bots:[]}]),
   c.api,w.api,s.api,d.api);
 assert.equal((await router.start(input)).ok,true);
 assert.deepEqual(d.calls,['start']);
 assert.equal(c.calls.length+w.calls.length+s.calls.length,0);
 assert.equal(router.isScheduled(owner,account),true);
 assert.equal((await router.stop({userId:owner,accountId:account,action:'STOP'})).workerStopped,true);
 assert.deepEqual(d.calls,['start','STOP']);
 assert.equal(c.calls.length+w.calls.length+s.calls.length,0);
});
test('missing DATA engine fails closed, never trades through V4',async()=>{
 const c=engine(),w=engine(),s=engine();
 const router=createBotRuntimeRouter(db([{id:account,bot_id:D,position_bots:[]}]),c.api,w.api,s.api);
 const result=await router.start(input);
 assert.equal(result.ok,false);
 assert.equal(c.calls.length+w.calls.length+s.calls.length,0);
});
for(const bot of ["strike-quantitative-v5","strike-quantitative-v5-trial","strike-fixed-reversal-ten"])test(bot+' dispatches only to V5, never to V5 data, V4 or Champion',async()=>{
 const [c,w,s,d,v]=[engine(),engine(),engine(),engine(),engine()] as const;
 const scope=db([{id:account,bot_id:bot,position_bots:[]}]);
 assert.equal((await createBotRuntimeRouter(scope,c.api,w.api,s.api,d.api).start(input)).ok,false);
 const router=createBotRuntimeRouter(scope,c.api,w.api,s.api,d.api,v.api);
 assert.equal((await router.start(input)).workerStarted,true);
 await router.stop({...input,action:"STOP"});
 assert.deepEqual(v.calls,["start","STOP"]);
 for(const e of [c,w,s,d])assert.equal(e.calls.length,0);
});
