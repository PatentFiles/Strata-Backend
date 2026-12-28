import test from "node:test";
import assert from "node:assert/strict";
import {createRequire} from "node:module";
import {readFileSync} from "node:fs";
import {compileFunction} from "node:vm";

const ts=createRequire(import.meta.url)("typescript/lib/typescript.js");
function load(name,env,deps={}) {
  const code=ts.transpileModule(readFileSync(new URL(name+".ts",import.meta.url),"utf8"),{
    compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
  const exports={};
  compileFunction(code,["exports","require","process"],{filename:name})(
    exports,id=>deps[id]??{}, {env});
  return exports;
}

const input={userId:"test-owner",accountId:"test-account",action:"START"};
function fixture({deferSecondRead=false,fail,exposure=false,deferGrant=false,grantRows=1,failedStops=0}={}) {
  const env={NODE_ENV:"test",STRATA_STRIKE_V4_ISOLATED_EXECUTION:"true",STRATA_STRIKE_V4_MEMORY_CUSTODY:"true"};
  const row={bot_id:"strike",execution_enabled:true,kill_switch:false,blocked_reason:null,cash_micros:"20000000",
    reserved_micros:"0",max_entry_stake_cents:2000,max_entry_all_in_cents:2000,policy_id:"first",policy_hash:"first"};
  const loading=Promise.withResolvers(),hostReady=Promise.withResolvers(),checking=Promise.withResolvers(),checked=Promise.withResolvers();
  const claiming=Promise.withResolvers(),granted=Promise.withResolvers(),actions=[];
  const control={},idle=Promise.withResolvers(),stopWait=Promise.withResolvers(),recovery=Promise.withResolvers();
  const counts={reads:0,leases:0,hostLoads:0,loops:0,disarms:0};
  let running=false;
  const worker={
    startStrikeWorker(){if(control.deactivate)return {started:false,reason:"disabled"};running=true;return {started:true};},
    stopStrikeWorker(){running=false;if(!control.delayIdle)idle.resolve();},
    strikeWorkerState:()=>({running}),
    runStrikeWorkerLoop(){counts.loops++;return idle.promise;},
  };
  const api=load("./ownerSession",env,{
    "./activation":load("./activation",env),
    "./stakeBudget":load("./stakeBudget",env),
    "../../strategies/warrenStrikeIdentity":{STRIKE_WARREN_BOT:"strike"},
    "../../strata/personalExecutionSupervisor":{async disarmWorkerLease(_pool,_owner,_account,action){
      actions.push(action);counts.disarms++;
      return {entriesBlocked:counts.disarms>failedStops,managingExposure:exposure&&action!=="KILL"};
    }},
    get "./productionHost"(){
      counts.hostLoads++;loading.resolve();
      if(fail==="host")throw Error("synthetic module unavailable");
      return hostReady.promise;
    },
    get "./worker"(){
      if(control.delayWorker){const gate=control.delayWorker;control.delayWorker=null;stopWait.resolve();return gate.promise.then(()=>worker);}
      if(fail==="worker")throw Error("synthetic worker unavailable");
      return worker;
    },
  });
  const pool={async query(sql){
    if(sql.startsWith("SELECT a.id, a.owner_user_id")){await recovery.promise;return {rows:[{id:input.accountId,owner_user_id:input.userId}]};}
    if(sql.startsWith("SELECT s.bot_id")){
      counts.reads++;
      if(deferSecondRead&&counts.reads===2){checking.resolve();await checked.promise;}
      return {rows:[{...row}]};
    }
    if(sql.startsWith("UPDATE private.kalshi_account_worker_lease")){
      counts.leases++;
      if(deferGrant){claiming.resolve();await granted.promise;}
      return {rowCount:grantRows};
    }
    assert.fail("Unexpected query");
  }};
  const session=api.createStrikeOwnerSession(pool,env);
  const release=()=>hostReady.resolve({createProductionStrikeHost(){
    if(fail==="factory")throw Error("synthetic host creation failure");
    return {now:Date.now,accounts:async()=>[],custody(){},observe(){},settle(){}};
  }});
  return {session,api,env,counts,row,release,actions,control,idle,stopWait:stopWait.promise,running:()=>running,
    recovery,recover:()=>api.recoverStartedStrikeSessions(pool,env),claiming:claiming.promise,granted,loading:loading.promise,checking:checking.promise,checked};
}

function assertIdle(f){
  assert.equal(f.counts.leases,0);
  assert.equal(f.counts.loops,0);
  assert.equal(f.counts.disarms,0);
  assert.equal(f.session.isScheduled(input.userId,input.accountId),false);
}

test("ineligible actions and accounts never load the host",async()=>{
  const f=fixture();
  f.release();
  assert.equal((await f.session.start({...input,action:"ARM"})).ok,false);
  f.row.kill_switch=true;
  assert.equal((await f.session.start(input)).ok,false);
  f.row.kill_switch=false;
  f.env.STRATA_STRIKE_V4_ISOLATED_EXECUTION="false";
  assert.equal((await f.session.start(input)).ok,false);
  assert.equal(f.counts.hostLoads,0);
  assertIdle(f);
});

for(const fail of ["host","worker","factory"])test(fail+" unavailable refuses before leasing or scheduling",async()=>{
  const f=fixture({fail});
  f.release();
  const result=await f.session.start(input);
  assert.deepEqual(result,{ok:false,reason:"STRIKE_WORKER_UNAVAILABLE",workerStarted:false});
  assertIdle(f);
});

for(const action of ["STOP","KILL","stopOwner","quiesce"])test(action+" cancels the pending import",async()=>{
  const f=fixture();
  const pending=f.session.start(input);
  await f.loading;
  assertIdle(f);
  if(action==="quiesce")await f.session.quiesce();
  else if(action==="stopOwner")await f.session.stopOwner(input.userId);
  else await f.session.stop({...input,action});
  f.release();
  assert.equal((await pending).ok,false);
  assertIdle(f);
});

for(const [name,change] of [
  ["selection",f=>{f.row.bot_id="another";}],
  ["cash",f=>{f.row.cash_micros="100";}],
  ["kill",f=>{f.row.kill_switch=true;}],
  ["policy",f=>{f.row.policy_id="new";}],
  ["activation",f=>{f.env.STRATA_STRIKE_V4_ISOLATED_EXECUTION="false";}],
])test(name+" changes during loading block the original START",async()=>{
  const f=fixture();
  const pending=f.session.start(input);
  await f.loading;
  change(f);
  f.release();
  assert.equal((await pending).ok,false);
  assertIdle(f);
});

test("STOP while rechecking eligibility cannot be overwritten by the stale response",async()=>{
  const f=fixture({deferSecondRead:true});
  f.release();
  const pending=f.session.start(input);
  await Promise.race([f.checking,pending.then(()=>assert.fail("Eligibility was not rechecked"))]);
  await f.session.stop({...input,action:"STOP"});
  f.checked.resolve();
  assert.equal((await pending).ok,false);
  assertIdle(f);
});

test("concurrent START is refused and a different owner's stop does not cancel the first",async()=>{
  const f=fixture({exposure:true});
  const first=f.session.start(input);
  await f.loading;
  const duplicate=f.session.start(input);
  await f.session.stopOwner("another-owner");
  f.release();
  assert.equal((await duplicate).ok,false);
  assert.equal((await first).ok,true);
  assert.equal(f.counts.reads,2);
  assert.equal(f.counts.leases,1);
  assert.equal(f.counts.loops,1);
  assert.equal(f.session.isScheduled(input.userId,input.accountId),true);
  assert.deepEqual(await f.session.stop({...input,action:"STOP"}),{workerStopped:true,managingExposure:true});
  assert.equal(f.counts.disarms,1);
  assert.equal(f.api.strikeEntriesBlocked(input.accountId),true);
  await f.session.stop({...input,action:"KILL"});
  assert.equal(f.counts.disarms,2);
  assert.equal(f.session.isScheduled(input.userId,input.accountId),false);
});

for(const action of ["STOP","KILL","stopOwner","quiesce"])test(action+" waits for a pending lease and fences it before acknowledging",async()=>{
  const f=fixture({deferGrant:true});
  f.release();
  const pending=f.session.start(input);
  await f.claiming;
  let acknowledged=false;
  const stop=(action==="quiesce"?f.session.quiesce():action==="stopOwner"?f.session.stopOwner(input.userId):
    f.session.stop({...input,action})).then(r=>{acknowledged=true;return r;});
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(acknowledged,false);
  assert.equal(f.counts.disarms,0);
  assert.equal(f.api.strikeScheduledAccounts().length,0);
  f.granted.resolve();
  assert.equal((await pending).ok,false);
  const outcome=await stop;
  assert.equal(outcome.workerStopped??outcome.stopped,true);
  assert.deepEqual(f.actions,[action==="KILL"?"KILL":"STOP"]);
  assert.equal(f.counts.loops,0);
  assert.equal(f.session.isScheduled(input.userId,input.accountId),false);
});

test("a refused grant needs no lease release",async()=>{
  const f=fixture({deferGrant:true,grantRows:0});
  f.release();
  const pending=f.session.start(input);
  await f.claiming;
  const stop=f.session.stop({...input,action:"STOP"});
  f.granted.resolve();
  assert.equal((await pending).ok,false);
  assert.equal((await stop).workerStopped,true);
  assert.equal(f.counts.disarms,0);
  assert.equal(f.counts.loops,0);
});

test("a canceled grant with exposure retains only blocked-entry management",async()=>{
  const f=fixture({deferGrant:true,exposure:true});
  f.release();
  const pending=f.session.start(input);
  await f.claiming;
  const stop=f.session.stop({...input,action:"STOP"});
  f.granted.resolve();
  assert.equal((await pending).ok,false);
  assert.deepEqual(await stop,{workerStopped:true,managingExposure:true});
  assert.equal(f.api.strikeEntriesBlocked(input.accountId),true);
  assert.equal(f.api.strikeScheduledAccounts().length,1);
  assert.equal(f.counts.loops,1);
  await f.session.stop({...input,action:"KILL"});
  assert.equal(f.api.strikeScheduledAccounts().length,0);
});

test("unverified disarm keeps a fenced account discoverable for retry without scheduling",async()=>{
  const f=fixture({deferGrant:true,failedStops:1});
  f.release();
  const pending=f.session.start(input);
  await f.claiming;
  const stop=f.session.stop({...input,action:"STOP"});
  f.granted.resolve();
  assert.equal((await pending).ok,false);
  assert.equal((await stop).workerStopped,false);
  assert.equal(f.api.strikeEntriesBlocked(input.accountId),true);
  assert.equal(f.api.strikeScheduledAccounts().length,0);
  assert.equal(f.counts.loops,0);
  assert.equal((await f.session.start(input)).ok,false);
  assert.equal((await f.session.stop({...input,action:"STOP"})).workerStopped,true);
  assert.equal(f.counts.disarms,2);
  assert.equal(f.session.isScheduled(input.userId,input.accountId),false);
});

test("drain closes existing local entry gates before waiting",async()=>{
  const f=fixture();
  f.release();
  assert.equal((await f.session.start(input)).ok,true);
  const drain=f.session.quiesce();
  assert.equal(f.api.strikeEntriesBlocked(input.accountId),true);
  assert.equal((await drain).stopped,true);
  assert.equal(f.counts.disarms,0);
});

test("a delayed stop import cannot shut down another owner's newly started loop",async()=>{
  const f=fixture();
  f.release();
  assert.equal((await f.session.start(input)).ok,true);
  const gate=Promise.withResolvers();
  f.control.delayWorker=gate;
  const stop=f.session.stop({...input,action:"STOP"});
  await f.stopWait;
  const second=await f.session.start({...input,userId:"second",accountId:"another"});
  assert.equal(second.ok,true);
  gate.resolve();
  await stop;
  assert.equal(f.running(),true);
});

for(const action of ["STOP","stopOwner","quiesce"])test(action+" wins over a delayed startup recovery read",async()=>{
  const f=fixture();
  f.release();
  const restored=f.recover();
  const stop=action==="quiesce"?f.session.quiesce():action==="stopOwner"?
    f.session.stopOwner(input.userId):f.session.stop({...input,action});
  f.recovery.resolve();
  await stop;
  assert.equal((await restored).resumed,0);
  assert.equal(f.api.strikeScheduledAccounts().length,0);
  assert.equal(f.counts.loops,0);
  assert.equal(f.counts.disarms,action==="quiesce"?0:1);
});

test("a stale recovery response cannot replace a held session or reopen entries",async()=>{
  const f=fixture({exposure:true});
  f.release();
  const restored=f.recover();
  f.recovery.resolve();
  assert.equal((await restored).resumed,1);
  assert.equal((await f.session.stop({...input,action:"STOP"})).managingExposure,true);
  assert.equal((await f.recover()).resumed,0);
  assert.equal(f.api.strikeEntriesBlocked(input.accountId),true);
  assert.equal((await f.session.start(input)).ok,false);
  assert.equal(f.counts.leases,0);
});

for(const failure of ["ambiguous","workerGone"])test(failure+" grant is safely disarmed without a new worker",async()=>{
  const f=fixture({deferGrant:true});
  f.release();
  const pending=f.session.start(input);
  await f.claiming;
  if(failure==="workerGone")f.control.deactivate=true;
  if(failure==="ambiguous")f.granted.reject(Error("synthetic lost reply"));
  else f.granted.resolve();
  assert.equal((await pending).ok,false);
  assert.deepEqual(f.actions,["STOP"]);
  assert.equal(f.api.strikeScheduledAccounts().length,0);
  assert.equal(f.counts.loops,0);
});

for(const exposure of [false,true])test("drain retains "+(exposure?"held exposure":"an unverified STOP"),async()=>{
  const f=fixture({exposure,failedStops:exposure?0:1});
  f.release();
  assert.equal((await f.session.start(input)).ok,true);
  const stop=await f.session.stop({...input,action:"STOP"});
  assert.equal(stop.workerStopped,exposure);
  const result=await f.session.quiesce();
  assert.deepEqual(result,{stopped:false,managingExposure:exposure});
  assert.equal(f.api.strikeEntriesBlocked(input.accountId),true);
  assert.equal(f.running(),true);
});

test("drain awaits the last worker cycle before reporting stopped",async()=>{
  const f=fixture();
  f.release();
  await f.session.start(input);
  f.control.delayIdle=true;
  let stopped=false;
  const ending=f.session.quiesce().then(result=>{stopped=true;return result;});
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(f.running(),false);
  assert.equal(f.api.strikeEntriesBlocked(input.accountId),true);
  assert.equal(stopped,false);
  f.idle.resolve();
  assert.equal((await ending).stopped,true);
  assert.equal((await f.session.start(input)).ok,false);
});

for(const action of ["STOP","KILL"])test("the owner router forwards "+action+" before STRIKE startup recovery completes",async()=>{
  const f=fixture();
  f.release();
  const {createBotRuntimeRouter}=load("../../strata/botRuntimeRouting",f.env,{
    "./ownedRuntimeScope":load("../../strata/ownedRuntimeScope",f.env),
  });
  const inert={isScheduled:()=>false,stop:()=>assert.fail("Unrelated engine invoked")};
  const router=createBotRuntimeRouter({},inert,inert,f.session,inert);
  const recovery=f.recover();
  let resolved=false;
  const stop=router.stop({...input,action}).then(value=>{resolved=true;return value;});
  await new Promise(resolve=>setImmediate(resolve));
  f.recovery.resolve();
  const early=resolved;
  const [outcome,restored]=await Promise.all([stop,recovery]);
  assert.equal(early,false);
  assert.equal(outcome.workerStopped,true);
  assert.equal(restored.resumed,0);
  assert.deepEqual(f.actions,[action]);
  assert.equal(f.counts.loops,0);
  assert.equal(f.session.hasPendingRecovery(),false);
});
