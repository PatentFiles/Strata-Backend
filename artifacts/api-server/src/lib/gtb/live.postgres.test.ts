import test from "node:test";
import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {Pool} from "pg";
import {GTB_ID,GTB_HASH,GTB_CONSENT} from "./identity";
import {unresolvedGtbOrdersSql,consumeGtbPermit,GtbCustody,type Port,type Owner} from "./custody";
import type {Snapshot,Request} from "../v13-production/types";
import {automatic} from "./automatic";
import {flat,risk} from "./engine";
import {ownerArmBotBinding} from "../strata/ownerArmBotBinding";
import {verifiedBotChoice} from "../strategies/ownerBotCatalog";
import {createBotRuntimeRouter} from "../strata/botRuntimeRouting";
import {gtbReply} from "./venue";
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

test("auto sizes down for thinner edges, never rounds a fractional gap up or recycles the stake",()=>{
 const now=Date.UTC(2027,0,1,20,4);
 const t=tape(now),p=flat(market),b={cash:15000000n,stake:15000000n,portfolioRoom:15000000n,spent:0n};
 const sizes=new Set<number>();
 for(let j=1;j<=1000;j++){
   const v={...t,yesBid:10000*(j%49+1),noBid:10000*(j%48+1),yesDepth:1+j%19};
   const q=automatic(v,p,b,now);
   if(q.length){assert.equal(q[0]!.count,q[1]!.count);sizes.add(q[0]!.count);}
   const r=risk({...p,pending:q},b);assert(r.within&&r.reserve<=b.stake);
 }
 assert(sizes.size>2);
 const gap={...p,yes100:290,netCost:1200000n};
 assert.deepEqual(automatic(t,gap,{...b,spent:gap.netCost},now).map(x=>[x.side,x.count]),[["NO",2]]);
 assert.equal(automatic(t,{...p,netCost:b.stake,yes100:2000,no100:2000},{...b,spent:b.stake},now).length,0);
 assert.equal(automatic({...t,bookMs:now-1001},p,b,now).length,0);
});

// Disposable loopback database only. The test never constructs a live signer.
test("atomic pair, racing starts, lost acknowledgement, netting, settlement and replay",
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
      sends++;if(wire.side==="YES")throw Error("timeout");return {kind:"ACK",id:"order-NO"};},
    cancel:async()=>{cancels++;}};
  const c=new GtbCustody(db,ctx,()=>false);
  const meta={at:now,feeType:"quadratic" as const,multiplier:1 as const,priceGrid:"tapered_deci_cent",market};
  const obs={tape:tape(now),brti:49000,strike:49000,observedSamples:0};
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
  await restarted.reconcile(snapshot);
  await restarted.reconcile(snapshot);
  assert.equal((await q(unresolvedGtbOrdersSql(),[accountId])).rowCount,0);
  const settled={...snapshot,positions:[],cashMicros:"50799800",settlements:[{market,id:"event-"+market,
    side:"YES" as const,result:"YES" as const,feeMicros:"0",occurredAtMs:now,payoutMicros:"1000000",quantityHundredths:"100"}]};
  await restarted.reconcile(settled);await restarted.reconcile(settled);
  const a=await c.ledger.readAccount();
  assert.equal(a.cash_micros,"50799800");assert.equal(a.reserved_micros,"0");assert.equal(a.blocked_reason,null);
  assert.equal((await q("SELECT count(*) n FROM public.v13_production_event WHERE account_id=$1",[accountId])).rows[0].n,"3");
 }finally{
  Date.now=orig;
  if(prior===undefined)delete process.env.RAILWAY_GIT_COMMIT_SHA;else process.env.RAILWAY_GIT_COMMIT_SHA=prior;
  await db.end();
 }
});
