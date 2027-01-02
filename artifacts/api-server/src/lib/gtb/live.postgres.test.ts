import test from "node:test";
import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {Pool} from "pg";
import {GTB_ID,GTB_HASH,GTB_CONSENT,GTB_LEGACY_HASH,GTB_LEGACY_CONSENT,splitSizing,GTB_SPLIT_HASH} from "./identity";
import {unresolvedGtbOrdersSql,consumeGtbPermit,GtbCustody,type Port,type Owner} from "./custody";
import type {Snapshot,Request} from "../v13-production/types";
import {automatic} from "./automatic";
import {createDatabaseUserScopePort} from "../strata/userScopeDatabase";
import {emptyUserExecutionView} from "../strata/userExecutionScope";
import {beginGtb,endGtb,projectGtb,gtbPulse} from "./pulse";
import {createReporter,decision,historyRow,type DecisionTrace} from "./decisions";
import {writeLiveDecisionBatch} from "../v13-production/liveDecisionAnalytics";
import {flat,risk} from "./engine";
import {ownerArmBotBinding} from "../strata/ownerArmBotBinding";
import {verifiedBotChoice} from "../strategies/ownerBotCatalog";
import {createBotRuntimeRouter} from "../strata/botRuntimeRouting";
import {gtbReply} from "./venue";
import {finalReleaseHistory,finalReleaseSnapshot} from "../strata/inAppProtectiveRelease";
import {createGtbSession} from "./session";
import {withOwnerArmFence} from "../strata/ownerArmContext";
import {stopStrikeLiveBrtiSampler} from "../strike/v4/liveBrtiBuffer";
import {closedRuntime} from "../strata/warrenRuntimeBoundary";

const market="KXBTC15M-27JAN011630-30";
const tape=(now:number)=>({market,closeMs:Math.floor(now/900000)*900000+900000,
  bookMs:now,sourceMs:now,yesBid:405000,noBid:405000,yesDepth:1000,noDepth:1000,
  fairYes:500000,uncertainty:10000,adverseYes:0,moveBps:0});
const sha="e".repeat(40),policy="a".repeat(64),feeDigest="d".repeat(64),fingerprint="b".repeat(64);

test("a residual GTB position never bypasses pending entries, open orders or undocumented exits",()=>{
 const old=process.env.STRATA_ECONOMIC_EXIT_FINALITY_ENABLED;
 try{
   delete process.env.STRATA_ECONOMIC_EXIT_FINALITY_ENABLED;
   assert(!unresolvedGtbOrdersSql().includes("strata_has_economic_exit_discharge"));
   process.env.STRATA_ECONOMIC_EXIT_FINALITY_ENABLED="true";
   const sql=unresolvedGtbOrdersSql();
   assert(sql.includes("i.kind IS DISTINCT FROM 'EXIT'"));
   assert(sql.includes("i.exchange_order_id IS NOT NULL AND NOT i.terminal"));
   assert(sql.includes("i.reserved_micros<>0"));
   assert(sql.includes("private.strata_has_economic_exit_discharge(i.account_id,i.client_order_id)"));
   assert(sql.includes("private.strata_has_economic_exit_discharge(x.execution_account_id,x.client_order_id)"));
 }finally{
   if(old===undefined)delete process.env.STRATA_ECONOMIC_EXIT_FINALITY_ENABLED;
   else process.env.STRATA_ECONOMIC_EXIT_FINALITY_ENABLED=old;
 }
});

test("only the documented post-only refusal releases a claim without signed history",async()=>{
 const crossed={error:{code:"invalid_order",message:"invalid order",details:"post only cross"}};
 const result=(status:number,body:unknown)=>gtbReply(Response.json(body,{status}),"gtb-1");
 assert.equal((await result(400,crossed)).kind,"REJECTED");
 for(const [status,body] of [[500,crossed],[409,crossed],[400,{error:{code:"invalid_order"}}],
     [400,{...crossed,order_id:"unknown"}],[400,{...crossed,padding:"a".repeat(4097)}],
     [201,{order_id:"abc",client_order_id:"foreign"}]] as const)
   assert.equal((await result(status,body)).kind,"UNKNOWN");
 assert.deepEqual(await result(201,{order_id:"abc",client_order_id:"gtb-1"}),{kind:"ACK",id:"abc"});
});

test("only an exact GTB selection reaches the independent engine",async()=>{
 const owner=randomUUID();
 const row={bot_id:GTB_ID,bot_fingerprint:GTB_HASH,policy_hash:policy,release_sha:sha};
 assert.equal(verifiedBotChoice([row],owner,policy,sha),GTB_ID);
 assert.throws(()=>verifiedBotChoice([{...row,bot_fingerprint:splitSizing?GTB_LEGACY_HASH:GTB_SPLIT_HASH}],owner,policy,sha));
 assert.throws(()=>verifiedBotChoice([{...row,bot_fingerprint:policy}],owner,policy,sha));
 const c={ok:true,currentBotId:GTB_ID,selectionRevision:2,currentPolicyVerified:true,
   bots:[{id:GTB_ID,parameterHash:GTB_HASH,status:"LIVE_AUTOMATIC"}]};
 assert.equal(ownerArmBotBinding(c).botSpecHash,GTB_HASH);
 assert.throws(()=>ownerArmBotBinding({...c,currentPolicyVerified:false}));
 let entered=0;
 const gt={...closedRuntime(),start:async()=>{entered++;return {ok:true,workerStarted:true,reason:"gtb"};}};
 const router=createBotRuntimeRouter({query:async()=>({rows:[{id:"test-account",bot_id:GTB_ID,position_bots:[]}]})},
   closedRuntime(),closedRuntime(),closedRuntime(),closedRuntime(),closedRuntime(),gt);
 assert.equal((await router.start({accountId:"test-account",userId:owner,action:"START"})).reason,"gtb");
 assert.equal(entered,1);
});

test("independent half-stakes include fees, preserve price limits and round down",()=>{
 const now=Date.UTC(2027,0,1,20,4);
 const t={...tape(now),yesBid:390000,noBid:300000},p=flat(market);
 const budget=(stake:bigint)=>({stake,cash:stake,portfolioRoom:stake,spent:0n,yesPaid:0n,noPaid:0n});
 for(const [cents,y,n] of [[500,6,8],[1500,18,24],[10000,125,161],[743,9,11],[79,0,0]] as const){
   const b=budget(BigInt(cents)*10000n);
   const trace:DecisionTrace={};
   const bids=automatic(t,p,b,now,trace);
   assert.deepEqual(bids.map(q=>[q.side,q.price,q.count]),y?[["YES",390000,y],["NO",300000,n]]:[]);
   if(!y)assert.equal(trace.reason,"gtb_size_below_one");
   assert.deepEqual(bids,automatic(t,p,b,now));
   const bound=risk({...p,pending:bids},b);
   assert(bound.within&&bound.reserve<=b.stake);
 }
 const b=budget(15000000n);
 assert.deepEqual(automatic({...t,yesDepth:2},p,b,now).map(q=>q.count),[2,24]);
 for(const v of [{yesDepth:0},{noDepth:0},{moveBps:6},{bookMs:now-1001},{sourceMs:now-3001}])
   assert.deepEqual(automatic({...t,...v},p,b,now),[]);
 assert.deepEqual(automatic(t,{...p,pending:automatic(t,p,b,now)},b,now),[]);
 for(let j=1;j<=2000;j++){
   const x={...t,yesBid:10000*(j%49+1),noBid:10000*(j%48+1),yesDepth:1+j%19};
   const v={...budget(BigInt(j)*10000n),portfolioRoom:BigInt(j*4500),cash:BigInt(j*8100)};
   const q=automatic(x,p,v,now);
   if(q.length)assert.deepEqual(q.map(r=>r.side),["YES","NO"]);
   for(const r of q)assert(BigInt(r.count*(r.price+r.feeEach))<=BigInt(Math.floor(j/2))*10000n);
   const bound=risk({...p,pending:q},v);
   assert(bound.within&&bound.reserve<=v.stake);
 }
});

test("a restart cannot recycle payouts, overbuy an unmatched fraction or borrow the other half",()=>{
 const now=Date.UTC(2027,0,1,20,4),t=tape(now);
 const b={cash:50000000n,stake:15000000n,portfolioRoom:15000000n,
   yesPaid:7100000n,noPaid:7000000n,spent:14100000n};
 const p={...flat(market),yes100:2090,no100:1800,netCost:b.spent};
 assert.deepEqual(automatic(t,p,b,now).map(q=>[q.side,q.count]),[["NO",1]]);
 assert.deepEqual(automatic(t,{...p,yes100:1801},b,now),[]);
 assert.deepEqual(automatic(t,{...p,yes100:1800},b,now),[]);
 assert.deepEqual(automatic(t,p,{...b,noPaid:0n},now),[]);
 const e={...b,yesPaid:6500000n,noPaid:7500000n,spent:14000000n};
 assert.deepEqual(automatic(t,{...p,netCost:e.spent},e,now),[]);
 assert.deepEqual(automatic(t,{...p,yes100:1800,no100:2090,netCost:e.spent},e,now)
   .map(q=>[q.side,q.count]),[["YES",2]]);
});

test("GTB status ignores STRIKE, isolates leases, expires stalled cycles and retries only History",async()=>{
 const ownerId=randomUUID(),accountId=randomUUID(),holder="gtb-local",fence="12";
 const o:Owner={accountId,ownerId,holder,fence,selection:randomUUID(),policy,fingerprint,feeDigest,sha,stake:5000000n};
 const v={...emptyUserExecutionView(ownerId),workerRunning:true,workerArmRequested:true,
   workerHeartbeatAt:new Date(50000).toISOString(),lastStrikeEvaluationAt:new Date(0).toISOString()};
 const batches:string[][]=[];
 const report=createReporter(async rows=>{
   batches.push(rows.map(r=>r.id));
   if(batches.length===1)throw Error("offline");
   return rows.length;
 });
 const read=(now:number,token=fence)=>projectGtb(v,accountId,ownerId,holder,token,now);
 beginGtb(o);
 try{
   assert.equal(projectGtb(v,accountId,randomUUID(),holder,fence,50000),false);
   assert(read(50000));assert.equal(v.workerPhase,"SCHEDULED");assert.equal(v.lastStrikeEvaluationAt,null);
   report(o,{reason:"gtb_size_below_one"},false,50001);
   await new Promise<void>(done=>setImmediate(done));
   assert(read(50002));assert.equal(v.workerPhase,"EVALUATING");assert.equal(v.workerCycleCount,1);
   assert.match(v.gtbActivity!.detail!,/whole contract/);assert.equal(v.gtbActivity?.historyDelayed,true);
   report(o,{reason:"gtb_market_data"},false,51000);
   await new Promise<void>(done=>setImmediate(done));
   assert(read(51001));assert.equal(v.workerPhase,"AWAITING_MARKET_DATA");
   assert.equal(v.gtbActivity?.historyDelayed,false);
   assert.equal(batches[0]![0],batches[1]![0]);assert.equal(batches[1]!.length,2);
   assert(read(51002,"13"));assert.equal(v.workerPhase,"STALE");assert.equal(v.gtbActivity?.detail,null);
   assert(read(75000));assert.equal(v.workerPhase,"STALE");
   v.workerHeartbeatAt=new Date(77000).toISOString();
   assert(read(77000));assert.equal(v.workerPhase,"STALE");
   report(o,{reason:"gtb_signed_review_pending"},true,78000);
   assert(read(78001));assert.equal(v.workerPhase,"ERROR");
   assert.equal(decision({replies:["UNKNOWN","ACK"]}).reason,"gtb_uncertain");
   assert.equal(decision({replies:["ACK","ACK"]}).outcome,"QUALIFIED");
   assert.equal(decision({replies:["REJECTED"]}).outcome,"BLOCKED");
   endGtb({...o,fence:"11"});assert(gtbPulse(o));
 }finally{endGtb(o);}
 assert.equal(read(78002),false);
});

// Disposable loopback database only. The test never constructs a live signer.
for(const scenario of ["netted","canceled","refused",...(splitSizing?["split"]:[])])
test("atomic pair, racing starts, lost acknowledgement and ARM history replay - "+scenario,
 {skip:process.env.GTB_LOCAL_POSTGRES_TEST!=="1"},async()=>{
 const db=new Pool({host:"127.0.0.1",port:55921,user:"gtb_local",database:"gtb_automatic_local",
   ssl:false,max:5,connectionTimeoutMillis:2000});
 const prior=process.env.RAILWAY_GIT_COMMIT_SHA;process.env.RAILWAY_GIT_COMMIT_SHA=sha;
 const orig=Date.now; const now=Date.UTC(2027,0,1,20,4,0);
 Date.now=()=>now;
 const ownerId=randomUUID(),accountId="test-"+randomUUID(),selection=randomUUID(),pid=randomUUID();
 const ctx:Owner={accountId,ownerId,selection,policy,fingerprint,feeDigest,holder:"gtb-local",fence:"11",sha,stake:50000000n};
 const q=db.query.bind(db);
 try{
  assert.equal((await q("SELECT current_database() db")).rows[0].db,"gtb_automatic_local");
  await q(`INSERT INTO public.v13_live_money_policy(id,version,created_by,approved_by,policy_hash,state,execution_account_id,
    max_entry_stake_cents,max_entry_all_in_cents,max_daily_loss_cents,max_total_loss_cents,capital_limit_cents,
    max_quote_age_ms,max_fee_evidence_age_ms,fee_formula_version) VALUES($1,1,$2,$2,$3,'APPROVED',$4,5000,5000,5000,5000,5000,1000,15000,'standard-quadratic-0.07-v1')`,
    [pid,ownerId,policy,accountId]);
  await q("INSERT INTO public.strata_configured_stake(execution_account_id,risk_preset_id,configured_stake_cents,risk_capital_cents) VALUES($1,'strata-cash-all-in-no-loss-v1',5000,5000)",[accountId]);
  await q(`INSERT INTO public.v13_production_account(id,policy_id,subaccount,exchange_index,key_fingerprint,owner_user_id,
    cash_micros,initial_cash_micros,commissioned,cash_precision_verified,execution_enabled,kill_switch,reconciled_at,fee_artifact_digest)
    VALUES($1,$2,1,2,$3,$4,50000000,50000000,true,true,true,false,$5,$6)`,[accountId,pid,fingerprint,ownerId,new Date(now),feeDigest]);
  await q(`INSERT INTO private.strata_owner_bot_selection(execution_account_id,owner_user_id,bot_id,bot_fingerprint,policy_hash,release_sha,request_id)
    VALUES($1,$2,$3,$4,$5,$6,$7)`,[accountId,ownerId,GTB_ID,GTB_HASH,policy,sha,selection]);
  await q(`INSERT INTO private.strata_gtb_selection(request_id,account_id,owner_id,policy_hash,release_sha,selection_revision,parameter_hash,consent)
    VALUES($1,$2,$3,$4,$5,1,$6,$7)`,[selection,accountId,ownerId,policy,sha,GTB_HASH,GTB_CONSENT]);
  await q(`INSERT INTO private.kalshi_account_worker_lease(execution_account_id,owner_user_id,financial_account_id,provider_connection_id,
    holder_id,fencing_token,state,heartbeat_at,arm_requested,credential_fingerprint,vault_secret_id)
    VALUES($1,$2,$2,$2,'gtb-local',11,'owned',clock_timestamp(),true,$3,$2)`,[accountId,ownerId,fingerprint]);
  await q(`CREATE TABLE IF NOT EXISTS private.strata_live_decision_log_v1(
    id uuid PRIMARY KEY,execution_account_id text not null,owner_user_id uuid not null,observed_at timestamptz not null,
    release_commit_sha text not null,stage text not null,outcome text not null,reason_code text not null,
    reason_detail text,market_ticker text,direction text,signal text,direct_source_id text,policy_hash text,
    policy_revision integer,configured_stake_cents integer,allocation_preset text,strategy_version text,
    strategy_parameter_hash text,facts jsonb not null,recorded_at timestamptz default clock_timestamp())`);
  const note={reason:"gtb_size_below_one",pricedAtMs:now,observation:{tape:tape(now),brti:49999,strike:50000,observedSamples:121}};
  const row=historyRow({...ctx,stake:5000000n},note,decision(note),now);
  assert.equal(await writeLiveDecisionBatch(db,[row]),1);
  assert.equal(await writeLiveDecisionBatch(db,[row]),0);
  assert.equal(await writeLiveDecisionBatch(db,[{...row,id:randomUUID(),owner_user_id:randomUUID()}]),0);
  const observations=(await q("SELECT * FROM private.strata_live_decision_log_v1 WHERE execution_account_id=$1",[accountId])).rows;
  assert.equal(observations[0].strategy_version,splitSizing?"2.0.0":"1.1.0");
  assert.equal(observations[0].facts.allocation,splitSizing?"equal_cash_50_50":"automatic");
  assert.equal(observations.length,1);assert.equal(observations[0].facts.botId,GTB_ID);
  const observed=observations[0].facts,frame=note.observation.tape;
  assert.deepEqual([observed.yesDepth,observed.noDepth,observed.adverseYesMicros,observed.closeMs,observed.pricedAtMs,observed.observedSamples],
    [frame.yesDepth,frame.noDepth,frame.adverseYes,frame.closeMs,now,121]);
  assert.equal(observations[0].market_ticker,market);assert.equal(observations[0].configured_stake_cents,500);
  assert.equal(observations[0].outcome,"PASS");assert.equal(observations[0].stage,"OBSERVATION");
  const requestId=randomUUID();
  await q(`INSERT INTO private.strata_owner_arm_attempt VALUES($1,$2,$3,0,$4,'STARTING',
    clock_timestamp()+interval '1 minute',$5,$6,$7,5000)`,[requestId,ownerId,accountId,sha,fingerprint,feeDigest,policy]);
  await q("UPDATE private.kalshi_account_worker_lease SET state='released',arm_requested=false,released_at=now() WHERE execution_account_id=$1",[accountId]);
  const session=createGtbSession(db),start={accountId,userId:ownerId,action:"START" as const};
  const fence={accountId,ownerId,epoch:"0",requestId,phase:"STARTING" as const,sha};
  const originalFetch=globalThis.fetch;
  globalThis.fetch=async()=>{throw Error("offline fixture");};
  try{
    assert.equal((await session.start(start)).ok,false);
    assert.equal((await withOwnerArmFence({...fence,epoch:"1"},()=>session.start(start))).ok,false);
    const started=await withOwnerArmFence(fence,()=>session.start(start));
    assert.equal(started.workerStarted,true,started.reason);
    assert.equal(session.isScheduled?.(ownerId,accountId),true);
    // Exercise the same settings projection as the dashboard. Only the
    // unneeded joins to the display schema are left out of this fixture.
    const port=createDatabaseUserScopePort({async query(sql,params){
      if(sql.includes("information_schema.columns"))return {rows:[{ready:true}]};
      assert(sql.includes("AS worker_holder")&&sql.includes("AS worker_fence"));
      return q(`SELECT execution_account_id id,owner_user_id,to_jsonb(w)->>'holder_id' worker_holder,to_jsonb(w)->>'fencing_token' worker_fence,
        arm_requested worker_arm_requested,state worker_lease_state,NULL blocked_reason,500 configured_stake_cents,
        $2::timestamptz worker_heartbeat_at FROM private.kalshi_account_worker_lease w
        WHERE owner_user_id=$1 AND execution_account_id=$3`,[params?.[0],new Date(now),accountId]);
    }},{session});
    const settings=await port.settings(ownerId);
    assert.equal(settings.workerPhase,"SCHEDULED");assert.equal(settings.workerCycleCount,0);
    assert.equal(settings.configuredStakeCents,500);assert.equal(settings.lastStrikeEvaluationAt,null);
    assert(settings.gtbActivity);assert(!("workerHolder" in settings));assert(!("workerFence" in settings));
    const stopped=await session.stop({accountId,userId:ownerId,action:"STOP"});
    assert.equal(stopped.workerStopped,true);
    assert.equal(session.isScheduled?.(ownerId,accountId),false);
  }finally{
    await session.quiesce?.();
    stopStrikeLiveBrtiSampler();
    globalThis.fetch=originalFetch;
  }
  const newLease=(await q(`UPDATE private.kalshi_account_worker_lease SET state='owned',arm_requested=true,
    released_at=null,holder_id='gtb-local',heartbeat_at=clock_timestamp(),fencing_token=fencing_token+1
    WHERE execution_account_id=$1 AND state='released' RETURNING fencing_token`,[accountId])).rows[0];
  ctx.fence=String(newLease.fencing_token);
  let sends=0,cancels=0;
  const port:Port={fingerprint,snapshot:async()=>{throw Error("no transport");},
    post:async (wire,expiry)=>{
      assert.throws(()=>consumeGtbPermit(port,{...wire},expiry),/gtb_missing_dispatch_permit/);
      consumeGtbPermit(port,wire,expiry);
      assert.throws(()=>consumeGtbPermit(port,wire,expiry),/gtb_missing_dispatch_permit/);
      sends++;
      if(scenario==="refused"&&wire.side==="YES")return {kind:"REJECTED"};
      if(wire.side==="YES")throw Error("timeout");return {kind:"ACK",id:"order-NO"};},
    cancel:async()=>{cancels++;}};
  const c=new GtbCustody(db,ctx,()=>false);
  const meta={at:now,feeType:"quadratic" as const,multiplier:1 as const,priceGrid:"tapered_deci_cent",market};
  const obs={tape:scenario==="split"?{...tape(now),yesBid:390000,noBid:300000}:tape(now),
    brti:49000,strike:49000,observedSamples:0};
  if(scenario==="split"){
    await assert.rejects(q("UPDATE private.strata_gtb_selection SET consent=$2 WHERE request_id=$1",
      [selection,GTB_LEGACY_CONSENT]),/gtb_sizing_consent_v2/);
    await q("UPDATE private.strata_gtb_selection SET parameter_hash=$2,consent=$3 WHERE request_id=$1",
      [selection,GTB_LEGACY_HASH,GTB_LEGACY_CONSENT]);
    await q("UPDATE private.strata_owner_bot_selection SET bot_fingerprint=$2 WHERE request_id=$1",
      [selection,GTB_LEGACY_HASH]);
    await assert.rejects(c.submit(obs,meta,port),/gtb_owner_selection_or_budget_changed/);
    await q("UPDATE private.strata_gtb_selection SET parameter_hash=$2,consent=$3 WHERE request_id=$1",
      [selection,GTB_HASH,GTB_CONSENT]);
    await q("UPDATE private.strata_owner_bot_selection SET bot_fingerprint=$2 WHERE request_id=$1",[selection,GTB_HASH]);
  }
  await assert.rejects(new GtbCustody(db,{...ctx,ownerId:randomUUID()},()=>false).submit(obs,meta,port));
  await assert.rejects(new GtbCustody(db,{...ctx,fence:"10"},()=>false).submit(obs,meta,port));
  await assert.rejects(new GtbCustody(db,ctx,()=>true).submit(obs,meta,port));
  await q("UPDATE public.live_execution_config SET manual_kill_switch=true");
  try{await assert.rejects(c.submit(obs,meta,port),/gtb_global_stop/);}
  finally{await q("UPDATE public.live_execution_config SET manual_kill_switch=false");}
  assert.equal(sends,0);
  const races=await Promise.all(Array.from({length:5},()=>c.submit(obs,meta,port)));
  assert.equal(races.reduce((a,b)=>a+b,0),2);assert.equal(sends,2);
  assert.equal((await q(unresolvedGtbOrdersSql(),[accountId])).rowCount,1);
  const restarted=new GtbCustody(db,ctx,()=>false);
  assert.equal(await restarted.submit(obs,meta,port),0);assert.equal(sends,2);
  const evidence=(await q("SELECT evidence FROM private.strata_gtb_source WHERE account_id=$1",[accountId])).rows;
  assert.equal(evidence.length,2);
  for(const {evidence:v} of evidence){
    assert.equal(v.budget.yesPaid,"0");assert.equal(v.budget.noPaid,"0");
    assert.deepEqual(v.orders.map((x:{count:number})=>x.count),scenario==="split"?[62,80]:splitSizing?[60,60]:[4,4]);
  }
  const stored=(await q("SELECT request FROM public.v13_production_intent WHERE account_id=$1 ORDER BY side DESC",[accountId])).rows;
  const orders=stored.map(({request}:{request:Request})=>({orderId:"order-"+request.side,request,terminal:true,
    filledHundredths:request.side==="YES"?"200":"100"}));
  assert.equal(orders.length,2);assert(Number(orders[0]!.request.contracts)>=2);
  await restarted.cancel(port);await restarted.cancel(port);assert.equal(cancels,1);
  const snapshot:Snapshot={identity:{subaccount:1,exchangeIndex:2,keyFingerprint:fingerprint},observedAtMs:now,
   complete:true,authenticated:true,historyFromMs:0,cashExact:true,unexplainedCashActivity:false,orders,
   positions:[{market,side:"YES",quantityHundredths:"100"}],settlements:[],
   fills:orders.map(o=>({id:"fill-"+o.request.side,orderId:o.orderId,market,side:o.request.side,action:"BUY",
     clientOrderId:o.request.clientOrderId,quantityHundredths:o.filledHundredths,priceMicros:400000,
     grossMicros:String(Number(o.filledHundredths)*4000),feeMicros:"100",occurredAtMs:now-1})),
   cashMicros:"49799800"};
  async function verifyRenewal(signed:Snapshot){
    const first=await finalReleaseHistory(db,accountId,ownerId,false);
    assert.equal(first.mode,"retained");
    finalReleaseSnapshot(first,signed);
    const client=await db.connect();
    try{
      await client.query("BEGIN");
      const locked=await finalReleaseHistory(client,accountId,ownerId,true);
      assert.equal(locked.reconciliationDigest,first.reconciliationDigest);
      finalReleaseSnapshot(locked,signed);
      // Simulate a changed source in the disposable DB. A valid signed order
      // alone must not override a broken original authorization.
      await client.query(`UPDATE private.strata_gtb_source
        SET evidence=jsonb_set(evidence,'{expiresMs}','0') WHERE account_id=$1`,[accountId]);
      await assert.rejects(finalReleaseHistory(client,accountId,ownerId,true),/owner_renewal_reconciled_history_unverified/);
    }finally{await client.query("ROLLBACK");client.release();}
    await assert.rejects(finalReleaseHistory(db,accountId,randomUUID(),false));
    const wrong=structuredClone(signed);wrong.orders[0]!.orderId="unrelated";
    assert.throws(()=>finalReleaseSnapshot(first,wrong));
    const changed=structuredClone(signed);changed.orders[0]!.request.limitMicros+=10000;
    assert.throws(()=>finalReleaseSnapshot(first,changed));
    const missing=structuredClone(signed);missing.orders.pop();
    assert.throws(()=>finalReleaseSnapshot(first,missing));
    const open=structuredClone(signed);open.orders[0]!.terminal=false;
    assert.throws(()=>finalReleaseSnapshot(first,open));
    const duplicate=structuredClone(signed);duplicate.orders.push(duplicate.orders[0]!);
    assert.throws(()=>finalReleaseSnapshot(first,duplicate));
    const incomplete=structuredClone(signed);incomplete.complete=false;
    assert.throws(()=>finalReleaseSnapshot(first,incomplete));
    assert.equal(sends,2);
  }
  if(scenario==="split"){
    // The full $50 example buys 62 YES at 39 cents and 80 NO at 30 cents.
    // After $62 returns, a new worker still has only $0.8199 on YES.
    const filled=orders.map(o=>{
      assert(typeof o.request.contracts==="number");
      return {...o,filledHundredths:String(o.request.contracts*100)};
    });
    const actual:Snapshot={...snapshot,orders:filled,positions:[{market,side:"NO",quantityHundredths:"1800"}],
      fills:snapshot.fills.map((f,i)=>({...f,quantityHundredths:filled[i]!.filledHundredths,
        priceMicros:filled[i]!.request.limitMicros,grossMicros:f.side==="YES"?"24180000":"24000000"})),
      cashMicros:"63819800"};
    await restarted.reconcile(actual);await restarted.reconcile(actual);
    const renewed=new GtbCustody(db,ctx,()=>false);
    const trace:DecisionTrace={};
    assert.equal(await renewed.submit(obs,meta,port,trace),1);
    assert.equal(trace.yesPaidMicros,"24180100");assert.equal(trace.noPaidMicros,"24000100");
    assert.equal(trace.yesContracts,2);assert.equal(trace.noContracts,undefined);
    assert.equal(trace.proposedMicros,"800000");
    assert.equal((await renewed.ledger.readAccount()).reserved_micros,"800000");
    assert.equal(await renewed.submit(obs,meta,port),0);
    assert.equal(sends,3);
    return;
  }
  if(scenario!=="netted"){
    const empty={...snapshot,positions:[],fills:[],cashMicros:"50000000",
      orders:orders.filter(o=>scenario==="canceled"||o.request.side==="NO").map(o=>({...o,filledHundredths:"0"}))};
    await assert.rejects(finalReleaseHistory(db,accountId,ownerId,false));
    await restarted.reconcile(empty);
    await verifyRenewal(empty);
    assert.equal((await c.ledger.readAccount()).reserved_micros,"0");
    if(scenario==="refused"){
      const history=await finalReleaseHistory(db,accountId,ownerId,false);
      assert.throws(()=>finalReleaseSnapshot(history,{...empty,orders:orders.map(o=>({...o,filledHundredths:"0"}))}));
    }
    return;
  }
  await restarted.reconcile(snapshot);
  await restarted.reconcile(snapshot);
  assert.equal((await q(unresolvedGtbOrdersSql(),[accountId])).rowCount,0);
  const settled={...snapshot,positions:[],cashMicros:"50799800",settlements:[{market,id:"event-"+market,
    side:"YES" as const,result:"YES" as const,feeMicros:"0",occurredAtMs:now,payoutMicros:"1000000",quantityHundredths:"100"}]};
  await restarted.reconcile(settled);await restarted.reconcile(settled);
  await verifyRenewal(settled);
  const a=await c.ledger.readAccount();
  assert.equal(a.cash_micros,"50799800");assert.equal(a.reserved_micros,"0");assert.equal(a.blocked_reason,null);
  assert.equal((await q("SELECT count(*) n FROM public.v13_production_event WHERE account_id=$1",[accountId])).rows[0].n,"3");
 }finally{
  Date.now=orig;
  if(prior===undefined)delete process.env.RAILWAY_GIT_COMMIT_SHA;else process.env.RAILWAY_GIT_COMMIT_SHA=prior;
  await db.end();
 }
});
