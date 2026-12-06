import assert from "node:assert/strict";
import test from "node:test";
import {existsSync,readFileSync} from "node:fs";
import {postCommitProtectiveWindow,ProtectiveExitBookMoved,ProtectiveExitPostCommitExpired} from "./ownedProtectiveFinancialIntent";
import {reserveOwnedEmergencyExitProof} from "./ownerFeeEmergencyExitReserve";
import type {inspectOwnedEmergencyExitRead} from "./ownerFeeEmergencyExitRead";
import type {dedicatedSignerFingerprint} from "./commissioning";
import type {EmergencyExitOrder} from "./ownerFeeEmergencyExit";
const OWNER="11111111-1111-4111-8111-111111111111";
const ACCOUNT="owner-execution-2";
const MARKET="KXBTC15M-26OCT161945-45";
const NOW=Date.parse("2026-10-19T19:00:00Z");
const order:EmergencyExitOrder={
  ticker:MARKET,side:"ask",count:"2.00",price:"0.5500",
  client_order_id:"v13p-33333333-3333-4333-8333-333333333333",
  time_in_force:"immediate_or_cancel",post_only:false,reduce_only:true,
  self_trade_prevention_type:"taker_at_cross",
  subaccount:1,exchange_index:2,
};
const lease={holderId:"personal-22222222-2222-4222-8222-222222222222",fencingToken:7};
function h(options:{ready?:boolean;lock?:boolean;insert?:boolean;commitResult?:"rollback"|"unknown"|"missing"|"undefined"|"error";rollbackUnconfirmed?:boolean;onInspect?:()=>Promise<void>;onCheckout?:()=>Promise<void>;onLock?:()=>void;onInsert?:()=>void;onSql?:(sql:string)=>void;setupTags?:string[]}={}){
  let connections=0,inserts=0,commit=0,rollback=0,release=0,checked=0;
  const releaseModes:(Error|boolean|undefined)[]=[];
  const inspect=(async()=>{checked++;await options.onInspect?.();
    return options.ready===false?
      {ok:false as const,reason:"exit_unverified",tradingAuthorized:false as const,
       diagnosticEligible:false,needsIndependentApproval:true as const}:
      {ok:false as const,reason:"emergency_exit_candidate_verified_requires_fenced_dispatch",
       tradingAuthorized:false as const,diagnosticEligible:true,
       verifiedPositionFp:"3.00",verifiedPositionObservedAtMs:NOW-100,
       needsIndependentApproval:true as const};
  }) as typeof inspectOwnedEmergencyExitRead;
  const db={connect:async()=>{connections++;await options.onCheckout?.();return {
    query:async(sql:string,args?:unknown[])=>{
      options.onSql?.(sql);
      if(sql==="BEGIN; SET LOCAL lock_timeout='750ms'; SET LOCAL statement_timeout='5000ms'"){
        return (options.setupTags??["BEGIN","SET","SET"]).map(command=>({command,rows:[]})) as never;
      }
      if(sql==="COMMIT"){
        commit++;
        if(options.commitResult==="error")throw Error("lost_commit_response");
        if(options.commitResult==="unknown")return {rows:[],command:"UNKNOWN"};
        if(options.commitResult==="undefined")return undefined as never;
        if(options.commitResult==="missing")return {rows:[]};
        return {rows:[],command:options.commitResult==="rollback"?"ROLLBACK":"COMMIT"};
      }
      if(sql==="ROLLBACK"){rollback++;return {rows:[],command:options.rollbackUnconfirmed?undefined:"ROLLBACK"};}
      if(sql.startsWith("SELECT id FROM public.v13_production_account"))return {rows:[{id:ACCOUNT}]};
      if(sql.includes("FOR UPDATE OF a,w,pos")){
        options.onLock?.();
        assert.match(sql,/a\.id=\$1::text/);
        assert.match(sql,/i\.account_id=a\.id/);
        assert.match(sql,/pos\.quantity_hundredths >= \$6::bigint/);
        assert.match(sql,/w\.fencing_token=\$8::bigint/);
        assert.match(sql,/g\.manual_kill_switch=false/);
        assert.equal(args?.[0],ACCOUNT);
        return {rows:options.lock===false?[]:[{id:ACCOUNT}]};
      }
      if(sql.includes("INSERT INTO private.strata_emergency_exit_reservations")){
        inserts++;options.onInsert?.();
        assert.match(sql,/ON CONFLICT DO NOTHING/);
        assert.match(sql,/false,'PREPARED'/);
        return {rows:options.insert===false?[]:[{reservation_id:"fake"}]};
      }
      throw Error("unexpected_sql");
    },
    release:(destroy?:Error|boolean)=>{release++;releaseModes.push(destroy);},
  };}};
  const run=(override?:Partial<typeof lease>,stage?:Parameters<typeof reserveOwnedEmergencyExitProof>[7])=>
    reserveOwnedEmergencyExitProof(OWNER,ACCOUNT,{keyId:"key",privateKey:"test"},order,
      {...lease,...override},{inspect,db,signerFingerprint:((()=> "a".repeat(64)) as typeof dedicatedSignerFingerprint),now:()=>NOW},undefined,stage);
  return {run,releaseModes,stats:()=>({connections,inserts,commit,rollback,release,checked})};
}
test("records an advisory-only prepared proof under position and worker locks",async()=>{
  const x=h(),res=await x.run();
  assert.equal(res.ok,false);
  assert.equal(res.tradingAuthorized,false);
  assert.equal(res.reservationPrepared,true);
  assert.equal(res.reason,"emergency_exit_reserved_dispatch_still_disabled");
  assert.deepEqual(x.stats(),{connections:1,inserts:1,commit:1,rollback:0,release:1,checked:1});
});
test("COMMIT command tag ROLLBACK never authorizes a reservation",async()=>{
  const x=h({commitResult:"rollback"});
  assert.deepEqual(await x.run(),{ok:false,reason:"emergency_exit_reservation_unavailable",
    tradingAuthorized:false,reservationPrepared:false});
  assert.deepEqual(x.stats(),{connections:1,inserts:1,commit:1,rollback:0,release:1,checked:1});
  assert.deepEqual(x.releaseModes,[undefined]);
});
for(const commitResult of ["unknown","missing","undefined","error"] as const){
  test(`ambiguous COMMIT (${commitResult}) discards the client without a further SQL command`,async()=>{
    const x=h({commitResult});
    assert.deepEqual(await x.run(),{ok:false,reason:"emergency_exit_reservation_unavailable",
      tradingAuthorized:false,reservationPrepared:false});
    assert.deepEqual(x.stats(),{connections:1,inserts:1,commit:1,rollback:0,release:1,checked:1});
    assert.deepEqual(x.releaseModes,[true]);
  });
}
test("unconfirmed pre-COMMIT cleanup discards the client",async()=>{
  const x=h({lock:false,rollbackUnconfirmed:true});
  assert.equal((await x.run()).reservationPrepared,false);
  assert.equal(x.stats().commit,0);
  assert.equal(x.stats().rollback,1);
  assert.deepEqual(x.releaseModes,[true]);
});
test("never records without independent verified proof or valid lease",async()=>{
  const unverified=h({ready:false});
  assert.equal((await unverified.run()).reservationPrepared,false);
  assert.equal(unverified.stats().connections,0);
  const bad=h();
  assert.equal((await bad.run({fencingToken:-1})).reservationPrepared,false);
  assert.equal(bad.stats().connections,0);
});
test("missing lock or duplicate reservation denies and rolls back",async()=>{
  for(const opts of [{lock:false},{insert:false}]){
    const x=h(opts),res=await x.run();
    assert.equal(res.tradingAuthorized,false);
    assert.equal(res.reservationPrepared,false);
    assert.equal(x.stats().commit,0);
    assert.equal(x.stats().rollback,1);
    assert.equal(x.stats().release,1);
  }
});
test("migration truly enforces private access and one unresolved exit per account-market",()=>{
  const migration="sql/strata_emergency_exit_reservation_private.sql";
  const sql=readFileSync(existsSync(migration)?migration:`../../${migration}`,"utf8");
  assert.match(sql,/CREATE UNIQUE INDEX IF NOT EXISTS strata_emergency_exit_single_unresolved_market/);
  assert.match(sql,/ON private\.strata_emergency_exit_reservations\(execution_account_id,market_ticker\)/);
  assert.match(sql,/WHERE state IN \('PREPARED','DISPATCHED','UNKNOWN'\)/);
  assert.match(sql,/client_order_id text NOT NULL UNIQUE/);
  assert.match(sql,/ALTER TABLE private\.strata_emergency_exit_reservations ENABLE ROW LEVEL SECURITY/);
  assert.match(sql,/REVOKE ALL ON private\.strata_emergency_exit_reservations FROM PUBLIC,anon,authenticated/);
  assert.match(sql,/trading_authorized boolean NOT NULL DEFAULT false CHECK \(trading_authorized=false\)/);
});

function deferred(){
  let resolve!:()=>void;
  const promise=new Promise<void>(settled=>{resolve=settled;});
  return {promise,resolve};
}

test("post-COMMIT depth and independently signed reserve proof overlap before one reservation",async()=>{
  const depthStarted=deferred(),signedStarted=deferred(),depthDone=deferred(),signedDone=deferred();
  const x=h({onInspect:async()=>{signedStarted.resolve();await signedDone.promise;}});
  let clock=NOW;
  const window=postCommitProtectiveWindow({originalOldestMs:NOW-1200,marketCloseMs:NOW+60000,maxQuoteAgeMs:5000},()=>clock);
  const out=x.run(undefined,{window,verifyDepth:async()=>{depthStarted.resolve();await depthDone.promise;}});
  // This handshake would hang if production tried to complete either read first.
  try{
    await Promise.race([Promise.all([depthStarted.promise,signedStarted.promise]),
      new Promise((_,reject)=>{const timer=setTimeout(()=>reject(Error("proof did not overlap")),250);timer.unref();})]);
    assert.equal(x.stats().connections,0);
    clock+=1300;depthDone.resolve();await Promise.resolve();
    assert.equal(x.stats().connections,0);
    clock=NOW+2700;signedDone.resolve();
    assert.ok(1200+1300+2700>5000,"the same work is too old when serialized");
    assert.equal((await out).reservationPrepared,true);
    assert.deepEqual(x.stats(),{connections:1,inserts:1,commit:1,rollback:0,release:1,checked:1});
  }finally{depthDone.resolve();signedDone.resolve();await out.catch(()=>{});}
});

test("depth failure, missing signed proof and expiry refuse every reservation write",async()=>{
  const mk=(now:()=>number)=>postCommitProtectiveWindow({originalOldestMs:NOW,marketCloseMs:NOW+60000,maxQuoteAgeMs:5000},now);
  const x=h();
  await assert.rejects(x.run(undefined,{window:mk(()=>NOW),verifyDepth:async()=>{throw new ProtectiveExitBookMoved();}}),ProtectiveExitBookMoved);
  assert.equal(x.stats().connections,0);
  const y=h({ready:false});
  assert.equal((await y.run(undefined,{window:mk(()=>NOW),verifyDepth:async()=>{}})).reservationPrepared,false);
  assert.equal(y.stats().connections,0);
  let clock=NOW;
  const z=h({onLock:()=>{clock=NOW+5001;}});
  await assert.rejects(z.run(undefined,{window:mk(()=>clock),verifyDepth:async()=>{}}),ProtectiveExitPostCommitExpired);
  assert.deepEqual(z.stats(),{connections:1,inserts:0,commit:0,rollback:1,release:1,checked:1});
});

test("expired checkout releases its late client exactly once with no SQL",async()=>{
  const started=deferred(),finish=deferred();
  const x=h({onCheckout:async()=>{started.resolve();await finish.promise;}});
  const window=postCommitProtectiveWindow({originalOldestMs:NOW-4700,marketCloseMs:NOW+60000,maxQuoteAgeMs:5000},()=>NOW);
  const out=x.run(undefined,{window,verifyDepth:async()=>{}});
  await started.promise;
  const keeper=setTimeout(()=>{},500);
  try{await assert.rejects(out,ProtectiveExitPostCommitExpired);}
  finally{clearTimeout(keeper);finish.resolve();}
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(x.stats(),{connections:1,inserts:0,commit:0,rollback:0,release:1,checked:1});
});

test("elapsed clock keeps the original limit when wall time moves backwards",()=>{
  let wall=NOW+3000,elapsed=100;
  const w=postCommitProtectiveWindow({originalOldestMs:NOW,marketCloseMs:NOW+60000,maxQuoteAgeMs:5000},()=>wall,()=>elapsed);
  assert.equal(w.remaining(),2001);
  wall=NOW+1000;elapsed=1600;
  assert.equal(w.remaining(),501,"wall rollback must not replenish held source time");
  elapsed=2101;
  assert.throws(()=>w.check(),ProtectiveExitPostCommitExpired);
});

test("reservation INSERT that returns after the original cutoff rolls back, never commits",async()=>{
  let wall=NOW;
  const x=h({onInsert:()=>{wall=NOW+5001;}});
  const window=postCommitProtectiveWindow({originalOldestMs:NOW,marketCloseMs:NOW+60000,maxQuoteAgeMs:5000},()=>wall);
  await assert.rejects(x.run(undefined,{window,verifyDepth:async()=>{}}),ProtectiveExitPostCommitExpired);
  assert.deepEqual(x.stats(),{connections:1,inserts:1,commit:0,rollback:1,release:1,checked:1});
});

test("definitive moved depth cancels a noncooperative signed peer and keeps its typed reason",async()=>{
  const signedStarted=deferred(),signedLate=deferred();
  const x=h({onInspect:async()=>{signedStarted.resolve();await signedLate.promise;}});
  const window=postCommitProtectiveWindow({originalOldestMs:NOW,marketCloseMs:NOW+60000,maxQuoteAgeMs:5000},()=>NOW);
  const first=new ProtectiveExitBookMoved();
  const outcome=x.run(undefined,{window,verifyDepth:async()=>{await signedStarted.promise;throw first;}});
  try{
    await assert.rejects(outcome,error=>error===first);
    assert.equal(window.signal.aborted,true);
    assert.equal(window.signal.reason,first);
    assert.equal(x.stats().connections,0);
  }finally{signedLate.resolve();}
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(x.stats().commit,0);
});

test("early integrity refusal never masks a later moved book; preserve the serial recoverable type",async()=>{
  const depthStarted=deferred(),depthLate=deferred(),inspectReturned=deferred();
  const x=h({ready:false,onInspect:async()=>{await depthStarted.promise;inspectReturned.resolve();}});
  const window=postCommitProtectiveWindow({originalOldestMs:NOW,marketCloseMs:NOW+60000,maxQuoteAgeMs:5000},()=>NOW);
  const moved=new ProtectiveExitBookMoved();
  const outcome=x.run(undefined,{window,verifyDepth:async()=>{depthStarted.resolve();await depthLate.promise;throw moved;}});
  await inspectReturned.promise;
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(window.signal.aborted,false,"advisory cannot preempt this bounded depth verdict");
  depthLate.resolve();
  await assert.rejects(outcome,error=>error===moved);
  assert.equal(window.signal.reason,moved);
  assert.equal(x.stats().connections,0);
});

const reserveNativeUrl=process.env.V13_DISPOSABLE_DATABASE_URL;
test("native pg confirms aborted COMMIT and lost acknowledgement cannot produce a prepared receipt",
  {skip:!reserveNativeUrl},async()=>{
  const url=new URL(reserveNativeUrl!);
  // The full driver deliberately uses its own fixed loopback database.
  // Only the disposable runner can opt in to its v13_ci identity.
  const isolatedSingle=/^\/v13_disposable_\d+$/.test(url.pathname);
  const isolatedFull=url.hostname==="127.0.0.1"&&url.port==="5432"&&url.pathname==="/v13_ci"&&
    url.username==="postgres"&&process.env.V13_FULL_DISPOSABLE_DATABASE_URL===reserveNativeUrl;
  assert.ok(["127.0.0.1","[::1]"].includes(url.hostname)&&process.env.DATABASE_URL===reserveNativeUrl&&
    (isolatedSingle||isolatedFull),"isolated fixture database required");
  const {Pool}=await import("pg");
  const nativePool=new Pool({connectionString:reserveNativeUrl,max:1});
  try{
    for(const abortClassic of [true,false]){
      const native=await nativePool.connect();
      let released=false;
      try{
        await native.query("CREATE TEMP TABLE strata_fixture_reserve_commit (id uuid primary key)");
        let actualTag="",visibleAfterCommit=-1,commits=0,rollbacks=0,discarded=false;
        const temporaryDB={connect:async()=>({
          async query(sql:string,args?:unknown[]){
            if(sql.startsWith("SELECT id")||sql.includes("FOR UPDATE OF a,w,pos"))return {rows:[{id:ACCOUNT}]};
            if(sql.startsWith("INSERT INTO private.strata_emergency_exit_reservations")){
              const inserted=await native.query("INSERT INTO strata_fixture_reserve_commit VALUES ($1::uuid) RETURNING id",[args?.[0]]);
              if(abortClassic)await assert.rejects(native.query("SELECT 1/0"),{code:"22012"});
              return inserted;
            }
            if(sql==="COMMIT"){
              commits++;
              const result=await native.query(sql);
              actualTag=result.command;
              visibleAfterCommit=(await native.query("SELECT id FROM strata_fixture_reserve_commit")).rows.length;
              await native.query("DROP TABLE strata_fixture_reserve_commit");
              if(!abortClassic)throw new Error("synthetic loss of an applied COMMIT response");
              return result;
            }
            if(sql==="ROLLBACK")rollbacks++;
            return native.query(sql);
          },
          release(destroy?:Error|boolean){discarded=destroy===true;released=true;native.release(destroy);},
        })};
        const inspect=(async()=>({ok:false,reason:"emergency_exit_candidate_verified_requires_fenced_dispatch",
          tradingAuthorized:false,diagnosticEligible:true,verifiedPositionFp:"3.00",
          verifiedPositionObservedAtMs:NOW-100,needsIndependentApproval:true})) as typeof inspectOwnedEmergencyExitRead;
        const result=await reserveOwnedEmergencyExitProof(OWNER,ACCOUNT,{keyId:"key",privateKey:"test"},order,
          lease,{inspect,db:temporaryDB,signerFingerprint:()=>"a".repeat(64),now:()=>NOW});
        assert.deepEqual(result,{ok:false,reason:"emergency_exit_reservation_unavailable",tradingAuthorized:false,reservationPrepared:false});
        assert.equal(actualTag,abortClassic?"ROLLBACK":"COMMIT");
        assert.equal(visibleAfterCommit,abortClassic?0:1);
        assert.equal(commits,1);
        assert.equal(rollbacks,0);
        assert.equal(discarded,!abortClassic);
      }finally{if(!released)native.release(true);}
    }
  }finally{await nativePool.end();}
});

test("one 100ms setup hop preserves the original budget and lock ordering",async()=>{
  let wall=NOW+4800;
  const trace:string[]=[];
  const x=h({onSql:sql=>{
    if(sql.startsWith("BEGIN")){trace.push("setup");wall+=100;}
    if(sql.startsWith("SELECT id FROM public.v13_production_account"))trace.push("account");
    if(sql.includes("FOR UPDATE OF a,w,pos"))trace.push("live-position");
    if(sql.startsWith("INSERT"))trace.push("insert");
    if(sql==="COMMIT")trace.push("commit");
  }});
  const window=postCommitProtectiveWindow({originalOldestMs:NOW,marketCloseMs:NOW+60000,maxQuoteAgeMs:5000},()=>wall);
  assert.equal((await x.run(undefined,{window,verifyDepth:async()=>{}})).reservationPrepared,true);
  assert.equal(wall,NOW+4900);
  assert.ok(4800+3*100>5000,"three setup hops alone would consume the budget");
  assert.deepEqual(trace,["setup","account","live-position","insert","commit"]);
});

test("setup crossing 5s rolls back before acquiring any lock",async()=>{
  // Start with room to reach BEGIN. The fixture crosses the original
  // five-second boundary inside BEGIN, independent of host scheduling.
  let wall=NOW+4000;
  const trace:string[]=[];
  const x=h({onSql:sql=>{trace.push(sql);if(sql.startsWith("BEGIN"))wall=NOW+5001;}});
  const window=postCommitProtectiveWindow({originalOldestMs:NOW,marketCloseMs:NOW+60000,maxQuoteAgeMs:5000},()=>wall,()=>wall-NOW);
  await assert.rejects(x.run(undefined,{window,verifyDepth:async()=>{}}),ProtectiveExitPostCommitExpired);
  assert.equal(trace.length,2);
  assert.match(trace[0]!,/^BEGIN/);
  assert.equal(trace[1],"ROLLBACK");
  assert.equal(x.stats().inserts,0);
  assert.equal(x.stats().commit,0);
});

test("wrong or incomplete transaction setup tags never reach row locks or INSERT",async()=>{
  for(const setupTags of [["BEGIN","SET"],["BEGIN","SET","ROLLBACK"],["BEGIN","SET","SET","COMMIT"]]){
    const trace:string[]=[];
    const x=h({setupTags,onSql:sql=>trace.push(sql)});
    const result=await x.run();
    assert.equal(result.reservationPrepared,false);
    assert.equal(result.tradingAuthorized,false);
    assert.equal(trace.length,2);
    assert.equal(trace[1],"ROLLBACK");
    assert.equal(x.stats().inserts,0);
    assert.equal(x.stats().commit,0);
  }
});
