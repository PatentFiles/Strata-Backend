import test from 'node:test';
import assert from 'node:assert/strict';
import {createBotRuntimeRouter} from './botRuntimeRouting';
import {ownedRuntimeBot,CHAMPION_RUNTIME_BOT as C,WARREN_RUNTIME_BOT as W} from './ownedRuntimeScope';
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
test('only the immutable saved owner selection routes a start; historical default stays Champion',async()=>{
 for(const bot of [C,W,null]){const c=engine(),w=engine();const router=createBotRuntimeRouter(db([{id:account,bot_id:bot,position_bots:[]}]),c.api,w.api);
  assert.equal((await router.start(input)).ok,true);assert.equal(c.calls.length,bot===W?0:1);assert.equal(w.calls.length,bot===W?1:0);
 }
});
test('missing, foreign, ambiguous, unknown and mixed-position routing fail before either engine',async()=>{
 for(const rows of [[],[{id:'foreign',bot_id:W,position_bots:[]}],
  [{id:account,bot_id:W,position_bots:[]},{id:account,bot_id:W,position_bots:[]}],
  [{id:account,bot_id:'unknown',position_bots:[]}],[{id:account,bot_id:W,position_bots:[C]}],
  [{id:account,bot_id:W,position_bots:[null]}],[{id:account,bot_id:W,position_bots:[W,C]}],
  [{id:account,bot_id:W,position_bots:'[]'}]]){
  const c=engine(),w=engine(),router=createBotRuntimeRouter(db(rows),c.api,w.api);
  assert.equal((await router.start(input)).ok,false);assert.equal(c.calls.length+w.calls.length,0);
 }
 await assert.rejects(ownedRuntimeBot(db([]),'invalid',account),/owner_scope_invalid/);
});
test('STOP during a pending route prevents a worker from being constructed',async()=>{
 let deliver!:(r:{rows:Record<string,unknown>[]})=>void;
 const blocked={query:()=>new Promise<{rows:Record<string,unknown>[]}>(r=>{deliver=r;})};
 const c=engine(),w=engine(),router=createBotRuntimeRouter(blocked,c.api,w.api),start=router.start(input);
 assert.equal((await router.start(input)).reason,'bot_runtime_start_in_progress');
 await router.stop({userId:owner,accountId:account});deliver({rows:[{id:account,bot_id:W,position_bots:[]}]});
 assert.equal((await start).reason,'bot_runtime_start_cancelled');assert.equal(c.calls.length+w.calls.length,0);
});
test('foreign STOP does not cancel another owner pending route',async()=>{
 let deliver!:(r:{rows:Record<string,unknown>[]})=>void;
 const c=engine(),w=engine(),router=createBotRuntimeRouter({query:()=>new Promise(r=>{deliver=r;})},c.api,w.api);
 const start=router.start(input);assert.equal((await router.stop({userId:other,accountId:account})).workerStopped,false);
 deliver({rows:[{id:account,bot_id:W,position_bots:[]}]});assert.equal((await start).ok,true);assert.deepEqual(w.calls,['start']);
});
test('STOP and settlement retirement use actual worker, not changed selection',async()=>{
 const row={id:account,bot_id:W as string,position_bots:[]};const c=engine(),w=engine(),router=createBotRuntimeRouter(db([row]),c.api,w.api);
 await router.start(input);row.bot_id=C;
 assert.equal((await router.start(input)).reason,'bot_runtime_other_engine_active');
 assert.equal(router.retireSettledStoppedTask?.(owner,account,1),true);assert.deepEqual(w.calls,['start','retire']);assert.equal(c.calls.length,0);
 row.bot_id=W;await router.start(input);row.bot_id='invalid';await router.stop({userId:owner,accountId:account,action:'KILL'});
 assert.equal(w.calls.at(-1),'KILL');assert.equal(c.calls.length,0);
});
test('shutdown is permanent and database failure never routes to a fallback bot',async()=>{
 const c=engine(),w=engine(),router=createBotRuntimeRouter({query:async()=>{throw Error('private database detail');}},c.api,w.api);
 assert.deepEqual(await router.start(input),{ok:false,reason:'bot_runtime_routing_unavailable',workerStarted:false});
 await router.quiesce?.();assert.equal((await router.start(input)).reason,'bot_runtime_shutting_down');
 assert.deepEqual(c.calls,['quiesce']);assert.deepEqual(w.calls,['quiesce']);
});
test('owner STOP barrier waits for both engines even when one control fails',async()=>{
 const c=engine(),w=engine();let release!:()=>void;c.api.stopOwner=async()=>{throw Error('synthetic_failure');};
 w.api.stopOwner=()=>new Promise(r=>{release=()=>r({workerStopped:true});});
 const router=createBotRuntimeRouter(db([{id:account,bot_id:W,position_bots:[]}]),c.api,w.api),stop=router.stopOwner(owner);
 assert.equal((await router.start(input)).reason,'bot_runtime_owner_stopping');release();assert.equal((await stop).workerStopped,false);
 assert.equal((await router.start(input)).ok,true);
});
