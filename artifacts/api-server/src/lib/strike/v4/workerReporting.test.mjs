import assert from "node:assert/strict";
import test from "node:test";
import {readFileSync} from "node:fs";
import {createRequire} from "node:module";
import {compileFunction} from "node:vm";

const ts=createRequire(import.meta.url)("typescript/lib/typescript.js");
const env={NODE_ENV:"test",STRATA_STRIKE_V4_ISOLATED_EXECUTION:"true",STRATA_STRIKE_V4_MEMORY_CUSTODY:"true"};

// Run the actual scheduler and account selector with no host network, exchange,
// database or process configuration. Only completed synthetic reports count.
function load(name, deps={}, warnings=[]) {
  const source=readFileSync(new URL(name+".ts",import.meta.url),"utf8");
  const {outputText}=ts.transpileModule(source,{compilerOptions:{
    target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}});
  const exports={};
  compileFunction(outputText,["exports","require","process","console","fetch"],{filename:name})(
    exports,id=>deps[id]??{}, {env}, {warn:(...args)=>warnings.push(args)},
    ()=>assert.fail("Unexpected network call"));
  return exports;
}

const account={ownerId:"owner",accountId:"account",policyHash:"test"};
function worker(runStrikePostgresCycle=()=>assert.fail("Unexpected dispatch")) {
  const w=load("./worker",{
    "./activation":load("./activation"),
    "./engine":{evaluate:()=>({intent:{action:"BUY",side:"YES",centicontracts:100},
      observation:{reason:"entry"},estimate:{market:"test"}})},
    "./liveBrtiBuffer":{noteStrikeMarketContext:()=>{}},
    "./postgresRuntime":{runStrikePostgresCycle},
    "./strikeLiveDecision":{...load("./strikeWorkerMonitor"),
      persistStrikeLiveDecision:async()=>{}, heartbeatStrikeLease:async()=>{}},
  });
  assert.equal(w.startStrikeWorker("test",env).started,true);
  return w;
}

test("loop totals reported submissions across cycles, including unknown acknowledgments",async()=>{
  const reports=[
    {ordersSubmitted:1,reason:"RECONCILED",submitted:true,reconciled:true},
    {ordersSubmitted:0,reason:"FINAL_CHECK_REFUSED",submitted:false,reconciled:false},
    {ordersSubmitted:1,reason:"ACK_UNKNOWN",submitted:true,reconciled:false},
  ];
  const w=worker(async()=>reports.shift());
  const result=await w.runStrikeWorkerLoop({
    now:()=>10,accounts:async()=>[account],
    custody:()=>({holder:"test",fence:1,held:async()=>null,unresolved:async()=>null,
      ledger:{readAccount:async()=>({cash_micros:"1000000",reserved_micros:"0",execution_enabled:true})}}),
    observe:async()=>({ok:true,snapshot:{risk:{stakeLimit:"0"},market:{settlement:{}}}}),
  },{env,maxCycles:3,intervalMs:0});
  assert.equal(reports.length,0);
  assert.equal(result.cycles,3);
  assert.equal(result.ordersSubmitted,2);
  assert.equal(result.incompleteCycles,0);
  assert.equal(w.strikeWorkerState().lastReason,"ACK_UNKNOWN");
});

test("selection failures stay distinct from empty schedules and never dispatch",async()=>{
  const w=worker(),warnings=[];
  let reads=0,scheduled=[],fail=false;
  const host=load("./productionHost",{
    "./ownerSession":{strikeScheduledAccounts:()=>scheduled},
    "@workspace/db":{pool:{query:async()=>{
      reads++;
      if(fail)throw Error("synthetic-private-diagnostic");
      return {rows:[]};
    }}},
  },warnings).createProductionStrikeHost(env);
  assert.equal((await w.runStrikeWorkerCycle(host,env)).reason,"NO_SELECTED_ACCOUNT");
  assert.equal(reads,0);
  scheduled=[account];
  assert.equal((await w.runStrikeWorkerCycle(host,env)).reason,"NO_SELECTED_ACCOUNT");
  fail=true;
  const result=await w.runStrikeWorkerLoop(host,{env,maxCycles:2,intervalMs:0});
  assert.equal(w.strikeWorkerState().lastReason,"STRIKE_ACCOUNT_LOOKUP_FAILED");
  assert.equal(reads,3);
  assert.equal(result.ordersSubmitted,0);
  assert.deepEqual(warnings,[["STRIKE_ACCOUNT_LOOKUP_FAILED"]]);
  fail=false;
  assert.equal((await w.runStrikeWorkerCycle(host,env)).reason,"NO_SELECTED_ACCOUNT");
  assert.equal(reads,4);
});

test("unexpected cycle failures are marked incomplete and the next cycle still runs",async()=>{
  const w=worker();
  let attempts=0;
  const result=await w.runStrikeWorkerLoop({accounts:async()=>{
    if(++attempts===1)throw Error("synthetic cycle failure");
    return [];
  }},{env,maxCycles:2,intervalMs:0});
  assert.equal(result.cycles,2);
  assert.equal(result.ordersSubmitted,0);
  assert.equal(result.incompleteCycles,1);
  assert.equal(w.strikeWorkerState().lastReason,"NO_SELECTED_ACCOUNT");
});

test("disabled authorization never enters a cycle",async()=>{
  const w=worker();
  const result=await w.runStrikeWorkerLoop({accounts:()=>assert.fail("Unexpected lookup")},
    {env:{NODE_ENV:"test"},maxCycles:1});
  assert.equal(result.cycles,0);
  assert.equal(result.ordersSubmitted,0);
});

test("unconfirmed worker heartbeats warn once without leaking database errors or stopping the cycle",async()=>{
  for(const mode of ["ok","no lease","disconnected"]){
    const warnings=[];
    const monitor=load("./strikeLiveDecision",{"node:crypto":createRequire(import.meta.url)("node:crypto")},warnings);
    const db={query:async()=>{
      if(mode==="disconnected")throw Error("private connection details");
      return {rowCount:mode==="ok"?1:0};
    }};
    for(let n=0;n<2;n++)await monitor.heartbeatStrikeLease(db,"owner","account");
    assert.deepEqual(warnings,mode==="ok"?[]:[["strike_lease_heartbeat_unconfirmed"]]);
  }
});
