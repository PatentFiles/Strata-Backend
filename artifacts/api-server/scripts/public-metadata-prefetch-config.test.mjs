import test from "node:test";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {fileURLToPath} from "node:url";
import {runInNewContext} from "node:vm";
import {build} from "esbuild";
import {createHash} from "node:crypto";

const entry=fileURLToPath(new URL("../src/lib/strata/sharedPersonalTradingControls.ts",import.meta.url));
const supervisor=fileURLToPath(new URL("../src/lib/strata/personalExecutionSupervisor.ts",import.meta.url));
const flag="STRATA_PUBLIC_METADATA_PREFETCH_ENABLED";
const finalFlag="STRATA_FINAL_PUBLIC_METADATA_PREFETCH_ENABLED";
const overlapFlag="STRATA_FINAL_ACCOUNT_SNAPSHOT_OVERLAP_ENABLED";
const earlyDirectFlag="STRATA_EARLY_DIRECT_PUBLIC_METADATA_PREFETCH_ENABLED";
const initialMarketFlag="STRATA_OVERLAP_INITIAL_MARKET_READ_ENABLED";
const boundedFlag="STRATA_BOUNDED_HISTORY_READS_ENABLED";
const cooperativeHeldFlag="STRATA_COOPERATIVE_HELD_INCUMBENT_ENABLED";
// Compile the ACTUAL process-wide construction module. Only its DB, supervisor
// factory and HTTP-control-port dependencies are offline stubs. Config parsing
// and option forwarding are real; no worker, DB, provider or socket is started.
const bundled=await build({entryPoints:[entry],bundle:true,write:false,platform:"node",format:"cjs",
  plugins:[{name:"offline-construction-dependencies",setup(b){
    b.onResolve({filter:/warren-runtime\/v1\/strata\/personalExecutionSupervisor$/},()=>({path:'warren-supervisor',namespace:'offline'}));
    b.onResolve({filter:/strike\/v4\/ownerSession$/},()=>({path:'strike-session',namespace:'offline'}));
    // DATA collector is an independently tested, NO-ORDER owner session.
    // This configuration test stubs the owner session factories, not the
    // policy/parser that it is testing; no worker source is imported here.
    b.onResolve({filter:/gtb\/session$/},()=>({path:'gtb-session',namespace:'offline'}));
    b.onResolve({filter:/strike\/v5\/fundedSession$/},()=>({path:'v5-funded-session',namespace:'offline'}));
    b.onResolve({filter:/strike\/v5\/dataOnlyOwnerSession$/},()=>({path:'v5-data-session',namespace:'offline'}));
    b.onResolve({filter:/^(?:@workspace\/db|\.\/personalExecutionSupervisor|\.\/userScopeDatabase)$/},args=>({path:args.path,namespace:"offline"}));
    b.onLoad({filter:/.*/,namespace:"offline"},args=>({loader:"js",contents:
      args.path==="@workspace/db" ? `export const pool=Object.freeze({offlinePool:true});` :
      args.path==="gtb-session" ? `export function createGtbSession(){return Object.freeze({session:true,gtb:true});}` :
      args.path==="strike-session" ? `export function createStrikeOwnerSession(){return Object.freeze({session:true,strike:true});}` :
      args.path==="v5-funded-session" ? `export function createV5FundedSession(){return Object.freeze({session:true,v5Funded:true});}` :
      args.path==="v5-data-session" ? `export function createV5DataOnlyOwnerSession(){return Object.freeze({session:true,noOrders:true,v5DataOnly:true});}` :
      (args.path==="./personalExecutionSupervisor"||args.path==="warren-supervisor") ? `
        export function createProductionPersonalSession(pool,options={}) {
          globalThis.calls.push({kind:"supervisor",pool,options});
          return Object.freeze({session:true});
        }` : `
        export function createDatabaseUserScopePort(pool,options) {
          globalThis.calls.push({kind:"controls",pool,options});
          return Object.freeze({controls:true,session:options.session});
        }`,
    }));
  }}],
});
const source=bundled.outputFiles[0].text;
// Importing the owner registry creates the first-entry query scope. Its
// constructor is inert. Reading or entering a worker scope during process
// configuration is forbidden, even if the caller catches the exception.
function offlineRequire(name,calls){
  if(name==="node:async_hooks"){
    const forbidden=()=>{calls.push({kind:"forbidden-scope"});throw Error("worker_scope_forbidden_in_configuration_test");};
    return Object.freeze({AsyncLocalStorage:class {
      getStore(){return forbidden();}
      run(){return forbidden();}
    }});
  }
  assert.equal(name,"node:crypto");
  return Object.freeze({createHash});
}
test("configuration permits only inert scope construction and policy hashing",()=>{
  const calls=[];
  const scope=new (offlineRequire("node:async_hooks",calls).AsyncLocalStorage)();
  assert.equal(calls.length,0);
  assert.throws(()=>scope.getStore(),/worker_scope_forbidden/);
  assert.throws(()=>scope.run({},()=>assert.fail("unreachable")),/worker_scope_forbidden/);
  assert.equal(calls.length,2);
  assert.throws(()=>offlineRequire("node:net",calls),assert.AssertionError);
  assert.deepEqual(Object.keys(offlineRequire("node:crypto",calls)),["createHash"]);
});
function construct(value,{extra={},throwDiagnostic=false,bootId}={}){
  const calls=[],diagnostics=[],envReads=[];
  const values=Object.freeze({...extra,...(value===undefined?{}:{[flag]:value})});
  const env=new Proxy(values,{get(target,key){envReads.push(key);return target[key];},
    set(){throw Error("environment_mutation_forbidden");}});
  const module={exports:{}};
  const context={module,exports:module.exports,process:{env},calls,
    require(name){
      const allowed=offlineRequire(name,calls);
      return name==="node:crypto"&&bootId?Object.freeze({...allowed,randomUUID:bootId}):allowed;
    },
    console:{warn(...args){diagnostics.push(args);if(throwDiagnostic)throw Error("diagnostic_unavailable");}},
    Date:{now(){throw Error("eligibility_clock_forbidden_in_configuration_test");}},
    performance:{now(){throw Error("clock_forbidden_in_configuration_test");}},
    setTimeout(){throw Error("scheduling_forbidden_in_configuration_test");},
    fetch(){throw Error("network_forbidden_in_configuration_test");}};
  return {run:()=>runInNewContext(source,context,{timeout:1000}),calls,values,module,diagnostics,envReads};
}
function verifySharedConstruction(c,enabled,finalEnabled=false,overlapEnabled=false,boundedEnabled=false,earlyDirectEnabled=false,initialMarketEnabled=false,cooperativeHeldEnabled=false){
  assert.equal(c.calls.length,3);const [session,warren,controls]=c.calls;
  assert.equal(session.options.expectedBotId,'v13-champion-2-c52-confirm53');
  assert.equal(warren.kind,'supervisor');assert.equal(warren.options.expectedBotId,'warren-buffett-delayed-cross-v1');
  for(const key of ['publicMetadataPrefetch','finalPublicMetadataPrefetch','earlyDirectPublicMetadataPrefetch',
    'overlapInitialMarketRead','overlapFinalAccountSnapshot','boundedHistoryReads'])assert.equal(warren.options[key],false);
  assert.notEqual(session,warren);
  assert.equal(session.kind,"supervisor");assert.equal(session.options.publicMetadataPrefetch,enabled);
  assert.deepEqual(Object.keys(session.options),["expectedBotId","overlapFinalAccountSnapshot","boundedHistoryReads","directPrecisionSizing","publicMetadataPrefetch","finalPublicMetadataPrefetch","earlyDirectPublicMetadataPrefetch","overlapInitialMarketRead","bindCooperativeHeldIncumbent"]);
  assert.equal(session.options.earlyDirectPublicMetadataPrefetch,earlyDirectEnabled);
  assert.equal(session.options.overlapInitialMarketRead,initialMarketEnabled);
  assert.equal(session.options.finalPublicMetadataPrefetch,finalEnabled);
  assert.equal(session.options.overlapFinalAccountSnapshot,overlapEnabled);
  assert.equal(session.options.boundedHistoryReads,boundedEnabled);
  assert.equal(typeof session.options.directPrecisionSizing,"function");
  assert.equal(session.options.bindCooperativeHeldIncumbent,cooperativeHeldEnabled);
  assert.equal(controls.kind,"controls");assert.equal(controls.pool,session.pool);
  assert.equal(controls.options.session,c.module.exports.personalTradingSession);
  assert.equal(c.module.exports.personalTradingControls.session,c.module.exports.personalTradingSession);
  assert.deepEqual(c.envReads,[flag,finalFlag,initialMarketFlag,earlyDirectFlag,overlapFlag,boundedFlag,'STRATA_EXECUTION_RUNTIME_ROLE',cooperativeHeldFlag,
   'STRATA_WARREN_PUBLIC_METADATA_PREFETCH_ENABLED','STRATA_WARREN_FINAL_PUBLIC_METADATA_PREFETCH_ENABLED',
   'STRATA_WARREN_EARLY_DIRECT_PUBLIC_METADATA_PREFETCH_ENABLED','STRATA_WARREN_OVERLAP_INITIAL_MARKET_READ_ENABLED',
   'STRATA_WARREN_FINAL_ACCOUNT_SNAPSHOT_OVERLAP_ENABLED','STRATA_WARREN_BOUNDED_HISTORY_READS_ENABLED'],
   "only independent engine settings are read; retired drain settings are never consulted");
}

test("retired drain settings cannot freeze construction or create a scheduler",()=>{
  for(const value of [undefined,"true","false","1","invalid",true,null]){
    let boots=0;
    const c=construct(undefined,{extra:{STRATA_SHARED_DRAIN_ENABLED:value},bootId:()=>{boots++;return "must-not-run";}});
    c.run();verifySharedConstruction(c,false);
    assert.equal(boots,0,"retired scheduler boot must never be created");
    assert.equal(c.envReads.includes("STRATA_SHARED_DRAIN_ENABLED"),false);
    assert.equal(c.calls.length,3);
    assert.deepEqual(c.diagnostics,[]);
  }
});

test("unset and exact false retain OFF at the actual shared supervisor construction",()=>{
  for(const value of [undefined,"false"]){
    const c=construct(value);c.run();verifySharedConstruction(c,false);
    assert.equal(c.diagnostics.length,0);assert.equal(c.values[flag],value);
  }
});

test("exact true opts the same supervisor into its existing reviewed public-only coordinator",async()=>{
  const c=construct("true");c.run();verifySharedConstruction(c,true);assert.equal(c.diagnostics.length,0);
  // A direct producer has its own committed-source hook. Paper wakes never populate it.
  const text=await readFile(supervisor,"utf8");
  assert.match(text,/if\(\(apiSource\|\|durableSource\)\&\&options\.publicMetadataPrefetch===true\)\{/);
  assert.match(text,/prefetchDirectPublicMetadata=hint=>directSource\.ownsCommittedMetadata\(hint\)\?startPublic\(hint\):null/);
  assert.match(text,/else session\.executor\.prefetchCommittedPublicMetadata=startPublic/);
  assert.match(text,/const attempt=processCommittedPublicMetadata\.start\(metadataScope\(\),hint\)/);
});

test("malformed values are explicitly diagnosed but keep supervisor/recovery construction available with OFF",()=>{
  for(const value of ["","TRUE","False"," true","true ","1","0","yes","on","null",true,false,1,0,null]){
    const c=construct(value);c.run();verifySharedConstruction(c,false);
    assert.equal(c.diagnostics.length,1);
    assert.deepEqual(JSON.parse(JSON.stringify(c.diagnostics)),[
      ["strata_public_metadata_prefetch_config_invalid",{enabled:false}],
    ]);
    assert.equal(c.values[flag],value);
  }
});

test("invalid-content diagnostics are bounded, sanitized, and cannot disable recovery if reporting fails",()=>{
  for(const value of ["secret="+"x".repeat(100000),{toString(){throw Error("never_coerce");}}]){
    const c=construct(value,{throwDiagnostic:true});c.run();verifySharedConstruction(c,false);
    assert.equal(c.diagnostics.length,1);
    const diagnostic=JSON.stringify(c.diagnostics);assert.ok(diagnostic.length<100);assert.ok(!diagnostic.includes("secret="));
  }
});

test("other execution flags cannot opt in and are neither read nor changed",()=>{
  for(const value of [undefined,"false","true"]){
    const extra={LIVE_EXECUTION_ENABLED:"true",V13_PRODUCTION_EXECUTION_ENABLED:"true",
      STRATA_AUTOMATIC_WITHDRAWALS_ENABLED:"true",STRATA_BOGUS_PREFETCH_ENABLED:"true"};
    const c=construct(value,{extra});c.run();verifySharedConstruction(c,value==="true");
    for(const [name,setting] of Object.entries(extra))assert.equal(c.values[name],setting);
  }
});

// The prior PREPARE rollout flag cannot silently expand to final/wire phases.
test("final phases require their own exact true and do not enable PREPARE",()=>{
  for(const prepare of [undefined,"false","true"]){
    for(const final of [undefined,"false","true","TRUE"," true","true "]){
      const c=construct(prepare,{extra:final===undefined?{}:{[finalFlag]:final}});c.run();
      verifySharedConstruction(c,prepare==="true",final==="true");
      assert.equal(c.diagnostics.length,[undefined,"false","true"].includes(final)?0:1);
      if(c.diagnostics.length)assert.deepEqual(JSON.parse(JSON.stringify(c.diagnostics)),[["strata_final_public_metadata_prefetch_config_invalid",{enabled:false}]]);
      assert.equal(c.values[finalFlag],final);
    }
  }
});

// All four flags remain independent. Enabling an optimization is not authority.
test("all four exact-true rollout flags are independently forwarded",()=>{
  for(const prepare of [false,true])for(const final of [false,true])
  for(const overlap of [false,true])for(const bounded of [false,true]){
    const c=construct(String(prepare),{extra:{[finalFlag]:String(final),[overlapFlag]:String(overlap),[boundedFlag]:String(bounded)}});
    c.run();verifySharedConstruction(c,prepare,final,overlap,bounded);
    assert.equal(c.diagnostics.length,0);
  }
});
test("new flags default off and invalid values cannot enable either optimization",()=>{
  const labels={ [overlapFlag]:"strata_final_account_snapshot_overlap_config_invalid",[boundedFlag]:"strata_bounded_history_reads_config_invalid" };
  for(const tested of [overlapFlag,boundedFlag]){
    for(const value of [undefined,"false","","TRUE"," true","true ","1",true,false,1,null,{toString(){throw Error("never_coerce");}}]){
      const other=tested===overlapFlag?boundedFlag:overlapFlag;
      const c=construct("true",{extra:{[finalFlag]:"true",[other]:"true",...(value===undefined?{}:{[tested]:value})},throwDiagnostic:true});
      c.run();verifySharedConstruction(c,true,true,other===overlapFlag,other===boundedFlag);
      const valid=value===undefined||value==="false";
      assert.deepEqual(JSON.parse(JSON.stringify(c.diagnostics)),valid?[]:[[labels[tested],{enabled:false}]]);
    }
  }
});

test("same-feed rollout flags require exact true and are independent",()=>{
  for(const early of [undefined,"false","true","TRUE"," true",true,null]){
    for(const initial of [undefined,"false","true","TRUE"," true",true,null]){
      const c=construct(undefined,{extra:{[earlyDirectFlag]:early,[initialMarketFlag]:initial}});
      c.run();verifySharedConstruction(c,false,false,false,false,early==="true",initial==="true");
    }
  }
});

test("cooperative held incumbent binding requires its own exact true",()=>{
  for(const otherEnabled of [false,true]){
    const otherFlags={[finalFlag]:String(otherEnabled),[overlapFlag]:String(otherEnabled),
      [boundedFlag]:String(otherEnabled),[earlyDirectFlag]:String(otherEnabled),[initialMarketFlag]:String(otherEnabled)};
    for(const value of [undefined,"false","true","","TRUE"," true","true ","1","on",true,false,1,null]){
      const extra={...otherFlags,...(value===undefined?{}:{[cooperativeHeldFlag]:value})};
      const c=construct(String(otherEnabled),{extra});c.run();
      verifySharedConstruction(c,otherEnabled,otherEnabled,otherEnabled,otherEnabled,otherEnabled,otherEnabled,value==="true");
      assert.deepEqual(c.diagnostics,[]);
      assert.equal(c.values[cooperativeHeldFlag],value);
    }
  }
});


// Construction must stay inert even if the platform release is configured.
// Selection happens only when the worker supplies its authenticated scope.
// The offline pool has no query method, so absent registry access fails
// closed rather than inferring reviewed authority or opening a socket.
test("Direct precision remains independently deferred and refuses unverified scope",async()=>{
  const sha="a".repeat(40);
  const scope={ownerId:"11111111-1111-4111-8111-111111111111",accountId:"fixture-account",releaseSha:sha};
  for(const extra of [
    {},
    {NODE_ENV:"production",STRATA_DIRECT_PRECISION_ENABLED:"false",STRATA_DIRECT_PRECISION_RELEASE_SHA:sha,RAILWAY_GIT_COMMIT_SHA:sha},
    {NODE_ENV:"production",STRATA_DIRECT_PRECISION_ENABLED:"true",STRATA_DIRECT_PRECISION_RELEASE_SHA:"b".repeat(40),RAILWAY_GIT_COMMIT_SHA:sha},
    {NODE_ENV:"production",STRATA_DIRECT_PRECISION_ENABLED:"true",STRATA_DIRECT_PRECISION_RELEASE_SHA:sha,RAILWAY_GIT_COMMIT_SHA:sha}
  ]){
    const c=construct(undefined,{extra});c.run();verifySharedConstruction(c,false);
    assert.equal(await c.calls[0].options.directPrecisionSizing(scope),false);
    assert.equal(c.calls.length,3);
    assert.equal(c.diagnostics.length,0);
  }
});
