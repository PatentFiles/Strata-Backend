import assert from "node:assert/strict";
import test from "node:test";
import { constants, createHash, generateKeyPairSync, randomUUID, verify } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from "jose";
import { pool } from "@workspace/db";
import { evaluateV13Strategy, V13_CHAMPION_PARAMETER_HASH, V13_CHAMPION_PARAMETER_SET } from "@workspace/v13-strategy";
import { computeV13LiveMoneyPolicyHash, type V13ApprovedLiveMoneyPolicy } from "../v13LiveMoneyRisk";
import { ProductionWorker } from "../v13-production/worker";
import { DirectEntrySource } from "../v13-production/directEntrySource";
import { digest, type Request } from "../v13-production/types";
import { openOwnedExecutionSession, type AccountDispatchState } from "./accountProductionSession";
import { dedicatedSignerFingerprint } from "./commissioning";
import { getOwnedProductionKalshiJson, personalAccountSnapshot, readOwnedKalshiFeeds } from "./personalExchangeRead";
import { readAuthenticatedProtectiveExitOutcome } from "./ownerFeeEmergencyExitAuthenticatedRecovery";
import { reconcileUnknownProtectiveExitAfterRestart } from "./ownerFeeEmergencyExitRestartRecovery";
import { reconcileOwnedProtectiveExits } from "./ownerFeeEmergencyExitWorkerRecovery";
import { OWNER_HOLD_TO_SETTLEMENT } from "./ownerHoldToSettlement";
import { verifySupabaseAccessToken } from "./supabaseAuth";

const url = process.env.V13_DISPOSABLE_DATABASE_URL;
assert.ok(url && url === process.env.DATABASE_URL && /^postgresql:\/\/v13_test@127\.0\.0\.1:\d+\/v13_disposable_\d+$/.test(url));
const contained = existsSync("src/lib/v13-production/liveEmergencyPolicy.ts");
const owner = "11111111-1111-4111-8111-111111111111", other = "22222222-2222-4222-8222-222222222222";
const ticker = "KXBTC15M-OFFLINE-HOLD";
const keys = generateKeyPairSync("rsa", { modulusLength: 2048 });
const material = { keyId: "offline-portfolio-read", privateKey: keys.privateKey.export({type:"pkcs8",format:"pem"}).toString() };
const fingerprint = dedicatedSignerFingerprint(material.keyId, material.privateKey)!;
const now = Date.now, sha = "a".repeat(64);
type Side = "YES" | "NO";
const pair = { subaccount: 1, exchange_index: 2 };

async function install() {
  await pool.query(readFileSync("../../lib/db/drizzle/0052_owner_hold_to_settlement.sql", "utf8"));
  await pool.query(`CREATE SCHEMA IF NOT EXISTS private; CREATE SCHEMA IF NOT EXISTS auth;
    CREATE TABLE IF NOT EXISTS auth.users(id uuid PRIMARY KEY);
    DO $$ BEGIN IF NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname='anon') THEN CREATE ROLE anon; END IF;
       IF NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname='authenticated') THEN CREATE ROLE authenticated; END IF; END $$;`);
  await pool.query("INSERT INTO auth.users VALUES($1),($2) ON CONFLICT DO NOTHING", [owner, other]);
  for (const f of ["strata_emergency_exit_reservation_private.sql", "strata_emergency_exit_baseline_private.sql",
       "strata_protective_exit_request_snapshot_private.sql", "strata_protective_exit_reconciliation_private.sql",
       "strata_protective_exit_local_no_send.sql", "strata_protective_exit_fractional_quantity.sql"]) {
    await pool.query(readFileSync(`../../sql/${f}`, "utf8"));
  }
}

async function fixture(subject: string, side: Side, enroll = true) {
  const id = "hold-" + randomUUID(), entry = randomUUID(), evalId = randomUUID();
  const policy: V13ApprovedLiveMoneyPolicy & { executionAccountId: string } = {
    id: "policy-" + id, executionAccountId:id, version:1, supersedesPolicyId:null,state:"APPROVED",
    strategyVersion:"V1.3",strategyParameterSetId:V13_CHAMPION_PARAMETER_SET.id,strategyParameterHash:V13_CHAMPION_PARAMETER_HASH,
    championSelectionReviewId:"offline-review",championSelectionEvidenceHash:sha,championSelectedBy:subject,championSelectedAt:new Date(0),
    capitalLimitCents:2500,maxEntryStakeCents:500,maxEntryAllInCents:600,maxOpenPositions:1,maxDailyLossCents:500,maxTotalLossCents:500,
    maxQuoteAgeMs:5000,maxFeeEvidenceAgeMs:5000,feePolicyVersion:"offline",feeSourceUrl:"https://example.invalid/fee",feeFormulaVersion:"offline",
    requireFullDepth:true,entryTimeInForce:"IOC",entryLimitSource:"SIGNAL_REFERENCE_OFFER",policyHash:null,createdBy:subject,approvedBy:subject,approvedAt:new Date(1),
  };
  policy.policyHash=computeV13LiveMoneyPolicyHash(policy);
  const fields=Object.keys(policy).map(k=>k.replace(/[A-Z]/g,c=>"_"+c.toLowerCase()));
  await pool.query(`INSERT INTO v13_live_money_policy(${fields.join(",")}) VALUES(${fields.map((_,i)=>"$"+(i+1)).join(",")})`,Object.values(policy));
  const binding={name:OWNER_HOLD_TO_SETTLEMENT,ownerId:subject,accountId:id,policyId:policy.id,policyHash:policy.policyHash};
  await pool.query(`INSERT INTO v13_production_account(id,owner_user_id,policy_id,subaccount,exchange_index,key_fingerprint,
    cash_micros,initial_cash_micros,reserved_micros,owner_held_policy)
    VALUES($1,$2,$3,1,2,$4,25000000,25000000,1500000,$5)`, [id,subject,policy.id,fingerprint,enroll?binding:null]);
  const request:Request={market:ticker,side,action:"BUY",contracts:2,limitMicros:500000,timeInForce:"IOC",reduceOnly:false,clientOrderId:"v13p-"+entry};
  const at=now()-2000;
  await pool.query(`INSERT INTO forward_test_evaluations(id,evaluated_at,market_ticker,btc_price,target,signed_buffer,absolute_buffer,
     seconds_remaining,feed_freshness,fresh_cross,crossing_consumed,signal,direction,qualifying_trigger,reason,position_was_open,
     velocity,up_offer,down_offer,btc_provider_age_ms,btc_receive_age_ms,market_age_ms,strategy_parameter_set_id,strategy_parameter_hash)
    VALUES($1,now(),$2,100008,100000,8,8,90,'current',false,false,'EXIT',$3,false,'historical fixture',true,0,.5,.5,0,0,0,$4,$5)`,
    [evalId,ticker,side==="YES"?"UP":"DOWN",V13_CHAMPION_PARAMETER_SET.id,V13_CHAMPION_PARAMETER_HASH]);
  await pool.query(`INSERT INTO v13_production_intent(id,account_id,evaluation_id,crossing_key,kind,market,side,state,request,decision,
    policy_hash,fee_fingerprint,capability_digest,client_order_id,exchange_order_id,reserved_micros,exit_fee_micros,created_at,dispatch_at)
    VALUES($1,$2,$3,$1,'ENTRY',$4,$5,'UNKNOWN',$6,'{}',$7,$8,$9,$10,'offline-entry',1500000,50000,$11,$11)`,
    [entry,id,evalId,ticker,side,request,policy.policyHash,sha,digest({id:entry,request,decision:{},policyHash:policy.policyHash,fee:sha}),request.clientOrderId,new Date(at-1000)]);
  await pool.query("INSERT INTO v13_production_position(id,account_id,market,side) VALUES($1,$2,$3,$4)",[entry,id,ticker,side]);
  let signedCashOverride: string | undefined;
  let settled:Side|null=null, settlementAt=0, failReads=false, wrongShard=false, marketReads=0, attemptedSells=0, wire=0, signedGets=0;
  let recoveryCalls=0;
  let oldExit: Record<string,unknown> | undefined;
  let afterSnapshot: (()=>Promise<void>) | undefined;
  const fetchPortfolio:typeof fetch=async(url,init)=>{
    assert.equal(init?.method,"GET");
    const path=new URL(String(url)).pathname, headers=new Headers(init.headers);
    assert.equal(headers.get("KALSHI-ACCESS-KEY"),material.keyId);
    const bytes=Buffer.from(headers.get("KALSHI-ACCESS-SIGNATURE")!,"base64");
    assert.ok(verify("sha256",Buffer.from(headers.get("KALSHI-ACCESS-TIMESTAMP")+"GET"+path),
      {key:keys.publicKey,padding:constants.RSA_PKCS1_PSS_PADDING,saltLength:32},bytes));
    signedGets++;
    if(failReads)throw Error("synthetic_portfolio_unavailable");
    if(path.endsWith("/balance"))return Response.json({...pair,balance_dollars:signedCashOverride??(settled===side?"26.0000":"24.0000")});
    if(path.includes("/historical/"))return Response.json({orders:[],fills:[],cursor:""});
    if(path.endsWith("/orders"))return Response.json({orders:[{...pair,order_id:"offline-entry",client_order_id:request.clientOrderId,ticker,
      status:"executed",side:side.toLowerCase(),action:"buy",book_side:side==="YES"?"bid":"ask",yes_price_dollars:"0.5000",
      initial_count_fp:"2.00",fill_count_fp:"2.00",remaining_count_fp:"0.00",created_time:new Date(at).toISOString()},...(oldExit?[oldExit]:[])],cursor:""});
    if(path.endsWith("/fills"))return Response.json({fills:[{...pair,trade_id:"offline-fill",order_id:"offline-entry",ticker,count_fp:"2.00",
      yes_price_dollars:"0.5000",no_price_dollars:"0.5000",fee_cost:"0.000000",created_time:new Date(at).toISOString()}],cursor:""});
    if(path.endsWith("/positions"))return Response.json({market_positions:[{...pair,ticker,position_fp:settled?"0.00":side==="YES"?"2.00":"-2.00"}],cursor:""});
    assert.ok(path.endsWith("/settlements"));
    return Response.json({settlements:settled?[{...pair,exchange_index:wrongShard?3:2,ticker,yes_count_fp:side==="YES"?"2.00":"0.00",
      no_count_fp:side==="NO"?"2.00":"0.00",market_result:settled.toLowerCase(),revenue:settled===side?200:0,settled_time:new Date(settlementAt).toISOString()}]:[],cursor:""});
  };
  const feeds=(time:number)=>readOwnedKalshiFeeds(material,time,(creds,path,query)=>getOwnedProductionKalshiJson(creds,path,query,fetchPortfolio));
  function open(jwtSubject=subject,requestedAccount=id,sessionOwner=subject) {
    const state:AccountDispatchState={leaseState:"stopped",armRequested:false,accountKill:true,globalKill:true,fencingToken:0,presentedToken:0,
      workerActuallyScheduled:false,authenticatedUserId:jwtSubject,ownerUserId:sessionOwner,credentialFingerprint:fingerprint,
      presentedFingerprint:fingerprint,uncertainOrderCount:0,duplicateClientOrder:false,liveExecutionEnabled:false,entriesAuthorized:false};
    return openOwnedExecutionSession({pool,ownerUserId:sessionOwner,executionAccountId:requestedAccount,state,material:null,entriesOpen:()=>false,
      timingObserver:()=>{},readMarket:async()=>{marketReads++;throw Error("synthetic_quote_and_fee_unavailable");},
      fetchImpl:async()=>{wire++;throw Error("order_transport_disabled");},
      dispatchProtectiveExit:async()=>{attemptedSells++;throw Error("order_transport_disabled");},
      recoverProtectiveExits:async()=>{
        recoveryCalls++;
        const res=await reconcileOwnedProtectiveExits({ownerId:sessionOwner,accountId:requestedAccount,material},pool,{
          recover:input=>reconcileUnknownProtectiveExitAfterRestart(input,{readOutcome:(scope,receipt)=>
            readAuthenticatedProtectiveExitOutcome(scope,receipt,{db:pool,readFeeds:(_material,at)=>feeds(at)})}),
        });
        if(!res.ok)throw Error(res.reason);
      },
      readSnapshot:async identity=>{
        const read=await feeds(now());if(!read.ok)throw Error(read.reason);
        const requests=await pool.query("SELECT request FROM v13_production_intent WHERE account_id=$1",[requestedAccount]);
        const snap=personalAccountSnapshot(identity,read,requests.rows.map(r=>r.request));
        if(!("orders" in snap))throw Error(snap.reason);
        if (afterSnapshot) {const hook=afterSnapshot;afterSnapshot=undefined;await hook();}
        return snap;
      }});
  }
  async function tick(s:ReturnType<typeof open>){
    if(contained)await assert.rejects(s.worker.tick(),/brti_live_emergency_policy_unset/);
    else await s.worker.tick();
    assert.equal(s.worker.isScheduled(),false);
    assert.equal(s.exchange.submitAttempts,0); assert.equal(s.exchange.fetchCalls,0);
  }
  async function financial(){
    return (await pool.query(`SELECT p.quantity_hundredths::text qty,p.basis_micros::text basis,p.realized_pnl_micros::text pnl,
       a.cash_micros::text cash,a.reserved_micros::text reserve,
       (SELECT count(*)::int FROM v13_production_event WHERE account_id=a.id AND kind='SETTLEMENT') settlements,
       (SELECT count(*)::int FROM v13_production_intent WHERE account_id=a.id AND kind='EXIT') sells,
       (SELECT count(*)::int FROM private.strata_emergency_exit_reservations WHERE execution_account_id=a.id) markers
       FROM v13_production_account a JOIN v13_production_position p ON p.account_id=a.id AND p.id=$2 WHERE a.id=$1`,[id,entry])).rows[0];
  }
  return {id,entry,evalId,policy,binding,request,at,open,tick,financial,feeds,
    reportOldExit:(row:Record<string,unknown>)=>{oldExit=row;},
    afterNextSnapshot:(hook:()=>Promise<void>)=>{afterSnapshot=hook;},
    tally:()=>({marketReads,attemptedSells,wire,signedGets,recoveryCalls}),
    observeCash:(dollars?:string)=>{signedCashOverride=dollars;},
    settle:(result:Side,at=now())=>{settled=result;settlementAt=at;},wrongShard:(v:boolean)=>{wrongShard=v;},failReads:(v:boolean)=>{failReads=v;}};
}

test("owner-scoped hold-to-settlement on the worker and signed ledger",async t=>{
 try {
  await install();
  const tokenKeys=await generateKeyPair("RS256"), wrongKeys=await generateKeyPair("RS256"), issuer="https://offline.example.invalid";
  const jwks=createLocalJWKSet({keys:[{...await exportJWK(tokenKeys.publicKey),alg:"RS256",use:"sig"}]});
  const jwt=(sub:string,aal="aal2",signer=tokenKeys.privateKey)=>new SignJWT({aal}).setProtectedHeader({alg:"RS256"}).setSubject(sub)
    .setIssuer(issuer+"/auth/v1").setAudience("authenticated").setExpirationTime("5m").sign(signer);
  const identify=(token:string)=>verifySupabaseAccessToken(token,{supabaseUrl:issuer,keys:jwks});
  const authenticated=(await identify(await jwt(owner))).subject,foreign=(await identify(await jwt(other))).subject;
  // Settlement endpoint visibility is independent of the chosen exit policy.
  for (const enroll of [true,false]) {
  await t.test((enroll?"HOLD":"standard exit policy")+": settlement visibility skew rolls back, reconciles once, and reaches the next same-worker entry evaluation",async()=>{
    const f=await fixture(authenticated,"YES",enroll),session=f.open();
    let observations=0,entryOpen=true;
    const open=now()-10000;
    session.executor.bindIndependentLiveSource(DirectEntrySource.isolatedSimulation({accountId:f.id,ownerId:authenticated},{
      btc:async()=>{observations++;const at=new Date(now());return {price:100010,providerAt:at,receivedAt:at};},
      market:async()=>({ticker:"KXBTC15M-OFFLINE-NEXT",target:100000,startsAt:new Date(open),endsAt:new Date(open+900000),
        yesBid:.49,yesAsk:.50,noBid:.49,noAsk:.50,yesPrice:.50,noPrice:.50,result:null,status:"active",fetchedAt:new Date(now())}),
      book:async()=>{throw Error("book_not_needed_for_non_crossing");},
    },now));
    // Real evaluation with synthetic noncrossing quotes; transports remain disabled.
    const worker=new ProductionWorker(session.executor,2500,()=>{},()=>entryOpen);
    if(enroll)await worker.tick();else await session.executor.reconcile();
    assert.equal(observations,0);
    const before=await f.financial();
    f.settle("YES");f.observeCash("24.0000");
    for(let i=0;i<2;i++){
      await assert.rejects(worker.tick(),/production_settlement_cash_visibility_pending/);
      assert.deepEqual(await f.financial(),before);
    }
    assert.equal((await session.executor.ledger.readAccount()).blocked_reason,null);
    assert.equal(observations,0);
    f.observeCash();
    await worker.tick();const after=await f.financial();
    assert.deepEqual(after,{qty:"0",basis:"0",pnl:"1000000",cash:"26000000",reserve:"0",settlements:1,sells:0,markers:0});
    assert.equal(observations,1);
    await worker.tick();assert.deepEqual(await f.financial(),after);
    assert.equal(observations,2);
    entryOpen=false;
    await worker.tick();assert.equal(observations,2);
    assert.deepEqual(await f.financial(),after);
    assert.equal(session.exchange.submitAttempts,0);assert.equal(f.tally().wire,0);
  });
  await pool.query("TRUNCATE v13_production_account,v13_live_money_policy,forward_test_evaluations CASCADE");
  }
  for (const enroll of [true,false]) {
  for(const [caseName,cash,age] of [["unexplained mismatch","24.0100",0],["expired skew","24.0000",8100],["future settlement","24.0000",-10000],["existing freeze","24.0000",0]] as const){
    await t.test((enroll?"HOLD":"standard exit policy")+": "+caseName+" freezes without accounting writes",async()=>{
      const f=await fixture(authenticated,"YES",enroll),s=f.open();
      await s.executor.reconcile();const before=await f.financial();
      if(caseName==="existing freeze")await s.executor.ledger.freeze("production_external_cash_mismatch");
      f.settle("YES",now()-age);f.observeCash(cash);
      await assert.rejects(s.worker.tick(),/production_external_cash_mismatch/);
      assert.deepEqual(await f.financial(),before);
      assert.equal((await s.executor.ledger.readAccount()).blocked_reason,"production_external_cash_mismatch");
      assert.equal(s.exchange.submitAttempts,0);assert.equal(f.tally().wire,0);
    });
    await pool.query("TRUNCATE v13_production_account,v13_live_money_policy,forward_test_evaluations CASCADE");
  }
  }
  await t.test("historical EXIT only defers with verified economic discharge",async()=>{
    // Stub only the independent SQL canonical predicate. This fixture
    // exercises the already validated receipt through the real ledger; the
    // separate economicDischargeFullCycle suite verifies the native predicate.
    await pool.query(`CREATE TABLE private.strata_economic_exit_discharge(
      execution_account_id text, request_id uuid, owner_user_id uuid, exit_intent_id uuid,
      entry_intent_id uuid, reservation_id uuid, settlement_event_id text, settlement_digest text,
      booking_request_id uuid, booking_digest text, client_order_id text, exit_request jsonb,
      exit_capability_digest text, payload jsonb, payload_digest text);
      CREATE FUNCTION private.strata_has_economic_exit_discharge(a text,c text) RETURNS boolean
      LANGUAGE sql AS 'SELECT EXISTS(SELECT FROM private.strata_economic_exit_discharge WHERE execution_account_id=a AND client_order_id=c)';`);
    const beforeFlag=process.env.STRATA_ECONOMIC_EXIT_FINALITY_ENABLED;
    process.env.STRATA_ECONOMIC_EXIT_FINALITY_ENABLED="true";
    try {
      for(const verified of [false,true]){
        const f=await fixture(authenticated,"YES"),s=f.open();
        await s.executor.reconcile();
        const oldMarket="KXBTC15M-OFFLINE-OLD",oldEvaluation=randomUUID(),parentId=randomUUID(),exitId=randomUUID(),reservationId=randomUUID(),
          bookingRequestId=randomUUID(),requestId=randomUUID(),clientId="v13p-"+exitId;
        const oldBuy={...f.request,market:oldMarket,clientOrderId:"v13p-"+parentId},oldExit={...oldBuy,clientOrderId:clientId,action:"SELL",reduceOnly:true};
        await pool.query(`INSERT INTO forward_test_evaluations(id,evaluated_at,market_ticker,btc_price,target,signed_buffer,absolute_buffer,
          seconds_remaining,feed_freshness,fresh_cross,crossing_consumed,signal,direction,qualifying_trigger,reason,position_was_open,
          velocity,up_offer,down_offer,btc_provider_age_ms,btc_receive_age_ms,market_age_ms,strategy_parameter_set_id,strategy_parameter_hash)
          SELECT $1,evaluated_at,$2,btc_price,target,signed_buffer,absolute_buffer,seconds_remaining,feed_freshness,
            fresh_cross,crossing_consumed,signal,direction,qualifying_trigger,reason,position_was_open,
            velocity,up_offer,down_offer,btc_provider_age_ms,btc_receive_age_ms,market_age_ms,strategy_parameter_set_id,strategy_parameter_hash
          FROM forward_test_evaluations WHERE id=$3`,[oldEvaluation,oldMarket,f.evalId]);
        await pool.query(`INSERT INTO v13_production_intent(id,account_id,evaluation_id,crossing_key,kind,market,side,state,request,
          decision,policy_hash,fee_fingerprint,capability_digest,client_order_id,terminal,reserved_micros,exit_fee_micros)
          VALUES($1,$2,$8,$1,'ENTRY',$3,'YES','BLOCKED',$4,'{}',$5,$6,$6,$7,true,0,0)`,
          [parentId,f.id,oldMarket,oldBuy,f.policy.policyHash,sha,oldBuy.clientOrderId,oldEvaluation]);
        await pool.query("INSERT INTO v13_production_position(id,account_id,market,side) VALUES($1,$2,$3,'YES')",[parentId,f.id,oldMarket]);
        await pool.query(`INSERT INTO v13_production_intent(id,account_id,parent_id,kind,market,side,state,request,
          decision,policy_hash,fee_fingerprint,capability_digest,client_order_id,dispatch_at,reserved_micros,exit_fee_micros)
          VALUES($1,$2,$3,'EXIT',$4,'YES','UNKNOWN',$5,'{}',$6,$7,$7,$8,now(),0,0)`,
          [exitId,f.id,parentId,oldMarket,oldExit,f.policy.policyHash,sha,clientId]);
        if(verified){
          const payload={accountId:f.id,ownerId:authenticated,exitId,parentId,reservationId,
            settlementEventId:"fixture-old-settlement",settlementDigest:sha,bookingRequestId,bookingDigest:sha,
            exitRequest:oldExit,exitCapabilityDigest:sha,transportOutcome:"UNKNOWN",tradingAuthorized:false};
          await pool.query(`INSERT INTO private.strata_economic_exit_discharge VALUES
            ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)`,
            [f.id,requestId,authenticated,exitId,parentId,reservationId,payload.settlementEventId,sha,
             bookingRequestId,sha,clientId,oldExit,sha,payload,digest(payload)]);
        }
        const before=await f.financial();f.settle("YES");f.observeCash("24.0000");
        await assert.rejects(s.executor.reconcile(),verified?/production_settlement_cash_visibility_pending/:/production_external_cash_mismatch/);
        assert.deepEqual(await f.financial(),before);
        assert.equal((await s.executor.ledger.readAccount()).blocked_reason,verified?null:"production_external_cash_mismatch");
        assert.equal(s.exchange.submitAttempts,0);assert.equal(f.tally().wire,0);
        await pool.query("TRUNCATE v13_production_account,v13_live_money_policy,forward_test_evaluations,private.strata_economic_exit_discharge CASCADE");
      }
    } finally {
      if(beforeFlag===undefined)delete process.env.STRATA_ECONOMIC_EXIT_FINALITY_ENABLED;
      else process.env.STRATA_ECONOMIC_EXIT_FINALITY_ENABLED=beforeFlag;
    }
  });
  for(const side of ["YES","NO"] as const){
   await t.test(side+" recross, momentum, signed settlement, repeat after restart",async()=>{
    const f=await fixture(authenticated,side);const session=f.open();
    const unavailable=async()=>{throw Error("synthetic_public_feed_outage");};
    const independent=DirectEntrySource.isolatedSimulation({accountId:f.id,ownerId:authenticated},{btc:unavailable,market:unavailable},now);
    session.executor.bindIndependentLiveSource(independent);
    const heldCapture=t.mock.method(independent,"captureHeld",unavailable);
    const polarity=side==="YES"?1:-1;
    for(const [name,buffer,velocity] of [["Wrong-side recross",-10*polarity,polarity],["Momentum invalidated",10*polarity,-polarity]] as const){
      const btcPrice=100000+buffer;
      const raw=evaluateV13Strategy({marketTicker:ticker,btcPrice,target:100000,previousBuffer:null,velocity,upOffer:.5,downOffer:.5,
        freshness:"current",position:{status:"open",direction:side==="YES"?"up":"down"}});
      assert.equal(raw.signal,"EXIT");assert.equal(raw.positionExitReason,name);
      await pool.query("UPDATE forward_test_evaluations SET btc_price=$2,signed_buffer=$3,absolute_buffer=abs($3),velocity=$4,evaluated_at=now() WHERE id=$1",
        [f.evalId,btcPrice,buffer,velocity]);
      await f.tick(session);
      const trace=await session.executor.reconcile({origin:"normal",allowEarlyTechnicalLeaseReuse:false});
      assert.equal(trace?.holdOwnedPositionToSettlement,true);
      assert.deepEqual(await f.financial(),{qty:"200",basis:"1000000",pnl:"0",cash:"24000000",reserve:"50000",settlements:0,sells:0,markers:0});
    }
    assert.equal(heldCapture.mock.callCount(),0);
    const before=await f.financial();f.failReads(true);await assert.rejects(f.open().worker.tick());f.failReads(false);
    assert.deepEqual(await f.financial(),before);
    // One winning YES and one losing NO fixture cover both economic outcomes.
    f.settle("YES");f.wrongShard(true);await assert.rejects(f.open().worker.tick(),/account_target_pair_mismatch/);
    assert.deepEqual(await f.financial(),before);f.wrongShard(false);
    await f.tick(f.open());
    const settled=await f.financial();
    assert.deepEqual(settled,{qty:"0",basis:"0",pnl:side==="YES"?"1000000":"-1000000",cash:side==="YES"?"26000000":"24000000",reserve:"0",settlements:1,sells:0,markers:0});
    await f.tick(f.open());assert.deepEqual(await f.financial(),settled);
    const controls=await pool.query("SELECT kill_switch,execution_enabled FROM v13_production_account WHERE id=$1",[f.id]);
    assert.deepEqual(controls.rows,[{kill_switch:true,execution_enabled:false}]);
    assert.equal(session.exchange.state.armRequested,false);assert.equal(session.exchange.state.entriesAuthorized,false);
    assert.equal(session.exchange.state.accountKill,true);assert.equal(session.exchange.state.globalKill,true);
    const n=f.tally();assert.ok(n.signedGets>=42);assert.ok(n.recoveryCalls>=5);
    assert.equal(n.marketReads,0);assert.equal(n.attemptedSells,0);assert.equal(n.wire,0);
   });
   // Isolate the next case while preserving the account pair uniqueness rule.
   await pool.query("TRUNCATE v13_production_account,v13_live_money_policy,forward_test_evaluations CASCADE");
  }
  await t.test("AAL2 signature, owner, account, current approved policy and immutable no-send selection",async()=>{
    const a=await fixture(authenticated,"YES"), b=await fixture(foreign,"NO",false);
    await assert.rejects(identify(await jwt(owner,"aal1")),/aal/);await assert.rejects(identify(await jwt(owner,"aal2",wrongKeys.privateKey)));
    await a.tick(a.open());const before=await a.financial(),reads=a.tally().signedGets;
    assert.throws(()=>a.open(foreign),/foreign_execution_account/);
    const wrongSigner=a.open();wrongSigner.exchange.state.credentialFingerprint="f".repeat(64);
    await assert.rejects(wrongSigner.worker.tick(),/credential_fingerprint_mismatch/);
    await assert.rejects(b.open(foreign,a.id,foreign).worker.tick(),/owner_held_policy_scope_changed/);
    assert.equal(a.tally().signedGets,reads);assert.equal(b.tally().signedGets,0);
    const unselected=(await b.open().executor.reconcile({origin:"normal",allowEarlyTechnicalLeaseReuse:false}));
    assert.equal(unselected?.holdOwnedPositionToSettlement,undefined);
    const control=b.open(), unavailable=async()=>{throw Error("synthetic_public_feed_outage");};
    const source=DirectEntrySource.isolatedSimulation({accountId:b.id,ownerId:foreign},{btc:unavailable,market:unavailable},now);
    const probe=t.mock.method(source,"captureHeld",unavailable);control.executor.bindIndependentLiveSource(source);
    await assert.rejects(control.worker.tick(),contained?/brti_live_emergency_policy_unset/:/synthetic_public_feed_outage/);
    assert.equal(probe.mock.callCount(),contained?0:1);
    assert.deepEqual(await b.financial(),{qty:"200",basis:"1000000",pnl:"0",cash:"24000000",reserve:"50000",settlements:0,sells:0,markers:0});
    await pool.query("UPDATE v13_production_account SET kill_switch=false WHERE id=$1",[b.id]);
    await assert.rejects(pool.query("UPDATE v13_production_account SET owner_held_policy=$2 WHERE id=$1",[b.id,b.binding]),/requires_disabled_account/);
    await pool.query("UPDATE v13_production_account SET kill_switch=true WHERE id=$1",[b.id]);
    for(const replacement of [{...b.binding,ownerId:authenticated},{...b.binding,accountId:a.id},{...b.binding,policyId:a.policy.id},
         {...b.binding,policyHash:"f".repeat(64)},{...b.binding,name:"SELL"}]){
      await assert.rejects(pool.query("UPDATE v13_production_account SET owner_held_policy=$2 WHERE id=$1",[b.id,replacement]),/owner_held_policy_scope_changed/);
    }
    await assert.rejects(pool.query("UPDATE v13_production_account SET owner_held_policy=NULL WHERE id=$1",[a.id]),/owner_held_policy_immutable/);
    const preScope=await pool.query("SELECT revision,blocked_reason FROM v13_production_account WHERE id=$1",[a.id]);
    a.afterNextSnapshot(async()=>{await pool.query("UPDATE v13_live_money_policy SET max_quote_age_ms=4800 WHERE id=$1",[a.policy.id]);});
    await assert.rejects(a.open().worker.tick(),/owner_held_policy_scope_changed/);
    assert.deepEqual((await pool.query("SELECT revision,blocked_reason FROM v13_production_account WHERE id=$1",[a.id])).rows,preScope.rows);
    const afterRaceReads=a.tally().signedGets;assert.equal(afterRaceReads,reads+7);
    await assert.rejects(a.open().worker.tick(),/production_policy_revoked_changed_or_ambiguous|owner_held_policy_scope_changed/);
    assert.deepEqual(await a.financial(),before);
    assert.equal(a.tally().signedGets,afterRaceReads);assert.equal(a.tally().wire,0);assert.equal(b.tally().wire,0);
  });
  await pool.query("TRUNCATE v13_production_account,v13_live_money_policy,forward_test_evaluations CASCADE");
  await t.test("restarted unresolved old sell is attributed without a new intent, reservation or POST",async()=>{
    const f=await fixture(authenticated,"NO");await f.tick(f.open());const id=randomUUID(),reservation=randomUUID(),clientId="v13p-"+id;
    const body={ticker,client_order_id:clientId,side:"bid",count:"2.00",price:"0.5000",time_in_force:"immediate_or_cancel",self_trade_prevention_type:"taker_at_cross",post_only:false,reduce_only:true,...pair};
    const request={...f.request,clientOrderId:clientId,action:"SELL",reduceOnly:true};
    await pool.query(`INSERT INTO v13_production_intent(id,account_id,parent_id,kind,market,side,state,request,decision,policy_hash,
      fee_fingerprint,capability_digest,client_order_id,reserved_micros,exit_fee_micros,dispatch_at) VALUES($1,$2,$3,'EXIT',$4,'NO','DISPATCHED',$5,'{}',$6,$7,$7,$8,0,0,now())`,
      [id,f.id,f.entry,ticker,request,f.policy.policyHash,sha,clientId]);
    const raw=JSON.stringify(body),hash=createHash("sha256").update(raw).digest("hex");
    await pool.query(`INSERT INTO private.strata_emergency_exit_reservations(reservation_id,owner_user_id,execution_account_id,market_ticker,
     client_order_id,reducing_side,quantity_hundredths,order_digest,worker_fencing_token,worker_holder_id,initial_position_fp,position_observed_at_ms,order_request_json)
     VALUES($1,$2,$3,$4,$5,'NO',200,$6,3,'offline-retired','-2.00',$7,$8)`,[reservation,owner,f.id,ticker,clientId,hash,now()-800,raw]);
    await pool.query("UPDATE private.strata_emergency_exit_reservations SET state='UNKNOWN' WHERE reservation_id=$1",[reservation]);
    const before=await f.financial(),reads=f.tally().signedGets;
    for(let i=0;i<2;i++)await assert.rejects(f.open().worker.tick(),/unproven|unresolved|unknown|reconciliation|recovery|signed|verified|missing|not_found/);
    assert.ok(f.tally().signedGets>=reads+14);
    assert.deepEqual(await f.financial(),before);assert.equal(before.sells,1);assert.equal(before.markers,1);assert.equal(before.qty,"200");
    const durable=await pool.query(`SELECT r.state AS marker,i.state AS intent,i.client_order_id AS id FROM private.strata_emergency_exit_reservations r
      JOIN v13_production_intent i ON i.account_id=r.execution_account_id AND i.client_order_id=r.client_order_id WHERE r.reservation_id=$1`,[reservation]);
    assert.deepEqual(durable.rows,[{marker:"UNKNOWN",intent:"DISPATCHED",id:clientId}]);
    f.reportOldExit({...pair,order_id:"old-exit",client_order_id:clientId,ticker,side:"no",action:"sell",book_side:"bid",
      subaccount_number:1,yes_price_dollars:"0.5000",initial_count_fp:"2.00",fill_count_fp:"0.00",remaining_count_fp:"0.00",
      created_time:new Date().toISOString(),status:"canceled",reduce_only:true});
    await f.tick(f.open());
    assert.equal((await pool.query("SELECT state FROM private.strata_emergency_exit_reservations WHERE reservation_id=$1",[reservation])).rows[0].state,"RECONCILED");
    assert.equal((await pool.query("SELECT state FROM v13_production_intent WHERE id=$1",[id])).rows[0].state,"TERMINAL");
    assert.deepEqual(await f.financial(),before);
    f.settle("NO");await f.tick(f.open());await f.tick(f.open());
    assert.deepEqual(await f.financial(),{qty:"0",basis:"0",pnl:"1000000",cash:"26000000",reserve:"0",settlements:1,sells:1,markers:1});
    assert.equal((await pool.query("SELECT count(*)::int n FROM private.strata_protective_exit_reconciliations WHERE reservation_id=$1",[reservation])).rows[0].n,1);
    assert.equal(f.tally().attemptedSells,0);assert.equal(f.tally().wire,0);
  });
 } finally {await pool.end();}
});
