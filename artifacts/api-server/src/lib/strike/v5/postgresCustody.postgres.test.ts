import assert from "node:assert/strict";
import test,{after} from "node:test";
import {randomUUID} from "node:crypto";
import {readFileSync} from "node:fs";
import {pool} from "@workspace/db";
import {feeTermsDigest} from "../../warren-value/v3/fees";
import {digest} from "../../warren-value/v3/spec";
import {WARREN_V5_BOT_ID,WARREN_V5_PARAMETER_HASH} from "./spec";
import {PostgresV5Custody} from "./postgresCustody";
import {assessV5ReleaseQualification} from "./qualification";
import type {V5Input} from "./opportunity";

const url=process.env.V13_DISPOSABLE_DATABASE_URL;
assert.ok(url&&url===process.env.DATABASE_URL&&
  /^postgresql:\/\/v13_test@127\.0\.0\.1:\d+\/v13_disposable_\d+$/.test(url),
  "V5_REQUIRES_DISPOSABLE_LOCAL_CLUSTER_NO_LIVE_DATABASE");
after(()=>pool.end());
const owner=randomUUID(),foreign=randomUUID(),account="v5-native-account",policyId="v5-native-policy";
const policyHash="a".repeat(64),feeHash="b".repeat(64),modelHash="c".repeat(64);
const releaseSha="d".repeat(40);
const ticker="KXBTC15M-26DEC231215-15";
const now=Math.floor(Date.now()/1000)*1000;
const close=now+300_000;
const score={markets:100,brier:0.08,logLoss:0.21,expectedCalibrationError:0.02};
const calibration={
 version:"WARREN_V5_CALIBRATION_1" as const,method:"PLATT_LOGISTIC" as const,
 inputDigest:modelHash,trainedThroughMs:now-2_000_000,evaluatedThroughMs:now-500_000,
 sampleCounts:{train:300,validation:100,test:100},intercept:0,slope:1,
 validation:{raw:score,calibrated:score},holdout:{raw:score,calibrated:score},
 admittedForOpportunityScreening:true,refusal:null,
};
const mockReport={
 version:"WARREN_V5_RELEASE_QUALIFICATION_1" as const,admitted:true,
 reason:"DISPOSABLE_SYNTHETIC_TEST_ONLY",independentMarketCount:500,
 reconciledCompletedMarkets:120,actualWinRate:0.65,lower95WinRate:0.565,
 exceeds85PercentWith95PercentConfidence:false,
 realizedNetMicros:"1000000",actualTotalFeesMicros:"50000",
 evidenceDigest:digest("NOT_A_REAL_RELEASE"),
};
function decision(maker=true):V5Input{
 const feeBody={
  version:"WV3_FEE_EVIDENCE" as const,market:ticker,
  accountBinding:digest({accountId:account,ownerId:owner}),
  verifiedAtMs:now-100,validUntilMs:now+4_000,scheduleDigest:feeHash,
  marketMetadataDigest:digest("book-terms"),precision:"DIRECT_0_0001" as const,
  makerRatePpm:0,takerRatePpm:70_000,settlementFeeMicrosPerHundredth:"0",
 };
 return {
  market:ticker,nowMs:now,closeMs:close,sourceObservedAtMs:now-200,
  bookObservedAtMs:now-100,tickMicros:10_000,quoteSequence:1,
  rawYesProbability:0.7,modelUncertainty:0.02,calibration,
  fees:{...feeBody,termsDigest:feeTermsDigest(feeBody)},
  accountBinding:feeBody.accountBinding,
  yes:{bidMicros:400000,askMicros:420000,bidDepthContracts:5,askDepthContracts:5},
  no:{bidMicros:580000,askMicros:600000,bidDepthContracts:5,askDepthContracts:5},
  cashMicros:"100000000",reservedMicros:"0",
  stakeLimitMicros:"5000000",allocationRemainingMicros:"5000000",
  exchangeRemainingContracts:100,tradesInMarket:0,lastSubmittedAtMs:null,
  held:null,activeMaker:null,unresolvedOrder:false,kill:false,stop:false,
  taker:{verified:!maker,observedAtMs:now-100,fillProbabilityPpm:900000,
    adverseMicrosPerContract:1000,latencyMicrosPerContract:1000,nonFillCostMicrosPerOrder:0},
  maker:{verified:maker,observedAtMs:now-100,fillProbabilityPpm:750000,
    adverseMicrosPerContract:1000,latencyMicrosPerContract:1000,nonFillCostMicrosPerOrder:0},
 };
}
async function setup() {
 await pool.query("CREATE SCHEMA IF NOT EXISTS private; CREATE SCHEMA IF NOT EXISTS auth;");
 await pool.query("DO $$ BEGIN CREATE ROLE anon NOLOGIN; EXCEPTION WHEN duplicate_object THEN NULL; END $$; DO $$ BEGIN CREATE ROLE authenticated NOLOGIN; EXCEPTION WHEN duplicate_object THEN NULL; END $$; DO $$ BEGIN CREATE ROLE strata_api_runtime NOLOGIN NOBYPASSRLS; EXCEPTION WHEN duplicate_object THEN NULL; END $$;");
 await pool.query("GRANT USAGE ON SCHEMA private TO strata_api_runtime");
 await pool.query("CREATE TABLE IF NOT EXISTS auth.users(id uuid primary key)");
 await pool.query("CREATE TABLE IF NOT EXISTS private.strata_owner_bot_selection(execution_account_id text primary key,owner_user_id uuid not null,bot_id text not null,bot_fingerprint text not null,policy_hash text not null,release_sha text not null)");
 await pool.query("CREATE TABLE IF NOT EXISTS private.kalshi_account_worker_lease(execution_account_id text primary key,owner_user_id uuid not null,state text not null,arm_requested boolean not null,account_kill boolean not null,fencing_token bigint default 1,heartbeat_at timestamptz not null)");
 // Apply the *new migration* only on the runner-created ephemeral PG17 cluster.
 const path="../../supabase/migrations/20261223131609_warren_v5_owned_intent_source.sql";
 await pool.query(readFileSync(path,"utf8"));
 await pool.query("INSERT INTO auth.users(id) VALUES($1),($2)",[owner,foreign]);
 await pool.query("INSERT INTO v13_live_money_policy(id,version,state,champion_selection_review_id,champion_selection_evidence_hash,champion_selected_by,champion_selected_at,capital_limit_cents,max_entry_stake_cents,max_entry_all_in_cents,max_daily_loss_cents,max_total_loss_cents,max_quote_age_ms,max_fee_evidence_age_ms,fee_policy_version,fee_source_url,fee_formula_version,policy_hash,created_by,approved_by,approved_at) VALUES($1,1,'APPROVED','v5-test',$2,$3,now(),10000,500,550,1000,1500,5000,15000,'v5-fee','https://invalid.test','v5',$4,$3,$3,now())",
  [policyId,digest("fee-test"),owner,policyHash]);
 await pool.query("INSERT INTO v13_production_account(id,policy_id,subaccount,exchange_index,key_fingerprint,commissioning_digest,minimum_exit_micros,fee_artifact_digest,cash_precision_verified,commissioned,kill_switch,execution_enabled,cash_micros,initial_cash_micros,reconciled_at,owner_user_id) VALUES($1,$2,1,2,$3,$4,10000,$5,true,true,false,true,100000000,100000000,clock_timestamp(),$6::uuid)",
  [account,policyId,digest("key"),digest("commission"),feeHash,owner]);
 await pool.query("UPDATE v13_live_money_policy SET execution_account_id=$1 WHERE id=$2",[account,policyId]);
 await pool.query("INSERT INTO private.strata_owner_bot_selection(execution_account_id,owner_user_id,bot_id,bot_fingerprint,policy_hash,release_sha) VALUES($1,$2::uuid,$3,$4,$5,$6)",
  [account,owner,WARREN_V5_BOT_ID,WARREN_V5_PARAMETER_HASH,policyHash,releaseSha]);
 await pool.query("INSERT INTO private.kalshi_account_worker_lease(execution_account_id,owner_user_id,state,arm_requested,account_kill,fencing_token,heartbeat_at) VALUES($1,$2::uuid,'owned',true,false,1,clock_timestamp())",
  [account,owner]);
 await pool.query("INSERT INTO private.strata_warren_v5_model_release(id,execution_account_id,owner_user_id,bot_parameter_hash,release_sha,calibration_input_digest,calibration_artifact,qualification_report,qualification_digest,model_evidence_observed_at,expires_at,admitted) VALUES($1,$2,$3::uuid,$4,$5,$6,$7::jsonb,$8::jsonb,$9,$10,clock_timestamp()+interval '1 hour',true)",
  [randomUUID(),account,owner,WARREN_V5_PARAMETER_HASH,releaseSha,modelHash,
   JSON.stringify(calibration),JSON.stringify(mockReport),mockReport.evidenceDigest,
   new Date(now-100_000)]);
}
test("native disposable PG: V5 GTC reserves the SAME authoritative account and intent, not paper data",async()=>{
 await setup();
 const custody=new PostgresV5Custody(pool,owner,account,policyHash,releaseSha,()=>now);
 const sourceBefore=(await pool.query("SELECT count(*)::int n FROM private.strata_warren_v5_live_source")).rows[0].n;
 const prepared=await custody.prepare(decision(true));
 assert.equal(prepared.stage,"PREPARED");
 assert.equal(prepared.request.timeInForce,"GTC");
 assert.equal(prepared.request.postOnly,true);
 assert.match(prepared.clientOrderId,/^v13p-[a-f0-9-]{36}$/);
 const state=(await pool.query("SELECT cash_micros::text,reserved_micros::text FROM v13_production_account WHERE id=$1",[account])).rows[0];
 const intent=(await pool.query("SELECT v5_source_id,reserved_micros::text,request,decision FROM v13_production_intent WHERE id=$1",[prepared.id])).rows[0];
 assert.equal(state.cash_micros,"100000000");
 assert.equal(state.reserved_micros,prepared.reservedMicros);
 assert.equal(intent.reserved_micros,state.reserved_micros);
 assert.equal(intent.request.timeInForce,"GTC");
 assert.equal(intent.decision.strategyId,WARREN_V5_BOT_ID);
 assert.ok(intent.v5_source_id);
 assert.equal((await pool.query("SELECT count(*)::int n FROM private.strata_warren_v5_live_source")).rows[0].n,sourceBefore+1);
 const held=(await pool.query("SELECT count(*)::int n FROM v13_production_position WHERE account_id=$1",[account])).rows[0].n;
 assert.equal(held,1);
 await assert.rejects(custody.prepare(decision(true)),/prior_order_or_position|duplicate_order/);
 const claimed=await custody.claimSubmit(prepared.id);
 assert.equal(claimed.claimed,true);
 await assert.rejects(custody.claimSubmit(prepared.id),/already_claimed/);
 const unknown=await custody.recordSubmitOutcome(prepared.id,{acknowledgedOrderId:"exch-111",reason:"ACK"});
 assert.equal(unknown.reservationReleased,false);
 const after=(await pool.query("SELECT reserved_micros::text FROM v13_production_account WHERE id=$1",[account])).rows[0];
 assert.equal(after.reserved_micros,prepared.reservedMicros);
});
test("native disposable PG: foreign owner cannot prepare or claim or cancel V5 order",async()=>{
 const other=new PostgresV5Custody(pool,foreign,account,policyHash,releaseSha,()=>now);
 await assert.rejects(other.prepare(decision()),/stale_or_unowned_entry|account_authority/);
 const id=(await pool.query("SELECT id FROM v13_production_intent WHERE account_id=$1 LIMIT 1",[account])).rows[0].id;
 await assert.rejects(other.claimSubmit(id),/account_authority/);
 await assert.rejects(other.claimCancel(id),/cancel_account_scope_invalid/);
});
test("native disposable PG: runtime cannot forge a profitable V5 model release",async()=>{
 const client=await pool.connect();
 try {
  await client.query("SET ROLE strata_api_runtime");
  await assert.rejects(client.query("UPDATE private.strata_warren_v5_model_release SET admitted=true"),{code:"42501"});
  await assert.rejects(client.query("UPDATE private.strata_warren_v5_live_source SET outcome='YES'"),{code:"42501"});
  await assert.rejects(client.query("INSERT INTO private.strata_warren_v5_live_source(outcome) VALUES('YES')"),{code:"42501"});
 } finally { await client.query("RESET ROLE");client.release(); }
});
test("native disposable PG: STOP/KILL retains account cash and permits one protective GTC cancellation",async()=>{
 const original=(await pool.query("SELECT id FROM v13_production_intent WHERE account_id=$1 LIMIT 1",[account])).rows[0].id;
 await pool.query("UPDATE v13_production_account SET execution_enabled=false,kill_switch=true,blocked_reason='v5_owner_stopped' WHERE id=$1",[account]);
 await pool.query("UPDATE private.kalshi_account_worker_lease SET state='killed',arm_requested=false,account_kill=true WHERE execution_account_id=$1",[account]);
 const custody=new PostgresV5Custody(pool,owner,account,policyHash,releaseSha,()=>now);
 const cancel=await custody.claimCancel(original);
 assert.equal(cancel.orderId,"exch-111");
 await assert.rejects(custody.claimCancel(original),/not_claimable/);
 const after=(await pool.query("SELECT a.cash_micros::text AS cash,a.reserved_micros::text AS reserve,i.cancel_attempted FROM v13_production_account a JOIN v13_production_intent i ON i.account_id=a.id WHERE a.id=$1",[account])).rows[0];
 assert.equal(after.cash,"100000000");
 assert.equal(after.cancel_attempted,true);
 assert.ok(BigInt(after.reserve)>0n);
});
test("native disposable PG: complete terminal zero-fill signed history releases V13 reserve once",async()=>{
 const intent=(await pool.query("SELECT id,request,reserved_micros::text FROM v13_production_intent WHERE account_id=$1 LIMIT 1",[account])).rows[0];
 // Owner STOP must not prevent clearing real exchange evidence and risk.
 const accountRow=(await pool.query("SELECT key_fingerprint FROM v13_production_account WHERE id=$1",[account])).rows[0];
 const received=now+5_000;
 const exchange={
  identity:{subaccount:1,exchangeIndex:2,keyFingerprint:accountRow.key_fingerprint},
  observedAtMs:received,authenticated:true,complete:true,historyFromMs:0,
  cashMicros:"100000000",cashExact:true,unexplainedCashActivity:false,
  orders:[{orderId:"exch-111",request:intent.request,filledHundredths:"0",terminal:true}],
  fills:[],settlements:[],positions:[],
 };
 const custody=new PostgresV5Custody(pool,owner,account,policyHash,releaseSha,()=>received);
 const receipt=await custody.reconcile(exchange);
 assert.ok(receipt.observationId);
 const check=(await pool.query("SELECT a.cash_micros::text AS cash,a.reserved_micros::text AS reserve,i.terminal,i.reserved_micros::text AS intent_reserve FROM v13_production_account a JOIN v13_production_intent i ON i.account_id=a.id WHERE a.id=$1",[account])).rows[0];
 assert.equal(check.cash,"100000000");
 assert.equal(check.reserve,"0");
 assert.equal(check.intent_reserve,"0");
 assert.equal(check.terminal,true);
});
test("native disposable PG: maker partial fill, cancel and settlement conserve cash and holdings",async()=>{
 // The first market was a verified terminal zero fill. New market starts flat.
 await pool.query("UPDATE v13_production_account SET execution_enabled=true,kill_switch=false,blocked_reason=NULL,reconciled_at=clock_timestamp() WHERE id=$1",[account]);
 await pool.query("UPDATE private.kalshi_account_worker_lease SET state='owned',arm_requested=true,account_kill=false,heartbeat_at=clock_timestamp() WHERE execution_account_id=$1",[account]);
 let current=now+1_000;
 const custody=new PostgresV5Custody(pool,owner,account,policyHash,releaseSha,()=>current);
 const x=decision(true);
 x.market="KXBTC15M-26DEC231230-30";
 const {termsDigest:_ignored,...originalFee}=x.fees;
 const feeBody={...originalFee,market:x.market,verifiedAtMs:now-100,validUntilMs:now+5_000};
 x.fees={...feeBody,termsDigest:feeTermsDigest(feeBody)};
 const prepared=await custody.prepare(x);
 await custody.claimSubmit(prepared.id);
 await custody.recordSubmitOutcome(prepared.id,{acknowledgedOrderId:"exch-222",reason:"ACK"});
 const original=(await pool.query("SELECT request FROM v13_production_intent WHERE account_id=$1 AND id<>$2",[account,prepared.id])).rows[0].request;
 const originalOrder={orderId:"exch-111",request:original,terminal:true,filledHundredths:"0"};
 const gross=BigInt(prepared.request.limitMicros);
 const currentCash=String(100000000n-gross);
 const fill={id:"v5-fill-001",orderId:"exch-222",clientOrderId:prepared.clientOrderId,
  market:x.market,side:"YES" as const,action:"BUY" as const,
  quantityHundredths:"100",priceMicros:prepared.request.limitMicros,
  grossMicros:String(gross),feeMicros:"0",occurredAtMs:now+1_300};
 const fresh=(terminal:boolean,at:number)=>({
  identity:{subaccount:1,exchangeIndex:2,keyFingerprint:digest("key")},
  observedAtMs:at,authenticated:true,complete:true,historyFromMs:0,
  cashMicros:currentCash,cashExact:true,unexplainedCashActivity:false,
  orders:[originalOrder,{orderId:"exch-222",request:prepared.request,
    filledHundredths:"100",terminal}],
  fills:[fill],settlements:[],
  positions:[{market:x.market,side:"YES" as const,quantityHundredths:"100"}],
 });
 current=now+2_000;
 const first=await custody.reconcile(fresh(false,current));
 assert.ok(first.observationId);
 const partial=(await pool.query("SELECT a.cash_micros::text AS cash,a.reserved_micros::text AS reserved,i.reserved_micros::text AS held,i.filled_hundredths::text AS qty,p.quantity_hundredths::text AS position FROM v13_production_account a JOIN v13_production_intent i ON i.account_id=a.id JOIN v13_production_position p ON p.id=i.id WHERE a.id=$1 AND i.id=$2",[account,prepared.id])).rows[0];
 assert.equal(partial.cash,currentCash);
 assert.equal(partial.qty,"100");
 assert.equal(partial.position,"100");
 assert.equal(partial.reserved,partial.held);
 assert.ok(BigInt(partial.reserved)>0n);
 current=now+3_000;
 await custody.reconcile(fresh(true,current));
 const after=(await pool.query("SELECT reserved_micros::text AS held,terminal FROM v13_production_intent WHERE id=$1",[prepared.id])).rows[0];
 assert.equal(after.terminal,true);
 assert.ok(BigInt(after.held)<=BigInt(partial.held));
 current=now+301_000;
 const done={...fresh(true,current),
   cashMicros:String(BigInt(currentCash)+1000000n),positions:[],
   settlements:[{id:"v5-settle-001",market:x.market,side:"YES" as const,
    result:"YES" as const,quantityHundredths:"100",payoutMicros:"1000000",
    feeMicros:"0",occurredAtMs:now+300_000}]};
 await custody.reconcile(done);
 const final=(await pool.query("SELECT cash_micros::text AS cash,reserved_micros::text AS reserved FROM v13_production_account WHERE id=$1",[account])).rows[0];
 assert.equal(final.cash,String(BigInt(currentCash)+1000000n));
 assert.equal(final.reserved,"0");
 const position=(await pool.query("SELECT quantity_hundredths::text AS qty,basis_micros::text AS basis,realized_pnl_micros::text AS profit FROM v13_production_position WHERE id=$1",[prepared.id])).rows[0];
 assert.equal(position.qty,"0");
 assert.equal(position.basis,"0");
 assert.equal(position.profit,String(1000000n-gross));
 const events=(await pool.query("SELECT kind FROM v13_production_event WHERE intent_id=$1 ORDER BY kind",[prepared.id])).rows;
 assert.deepEqual(events.map((e:any)=>e.kind),["FILL","SETTLEMENT"]);
});

test("native disposable PG: import one ORIGINAL live observation per market with no fills or lookahead",async()=>{
 const {appendOriginalV5Observations,readOriginalV5Observations}=
   await import("./originalObservationImport");
 await pool.query("CREATE TABLE IF NOT EXISTS private.strata_live_decision_log_v1 (id uuid primary key, execution_account_id text not null,owner_user_id uuid not null,observed_at timestamptz not null,recorded_at timestamptz not null,market_ticker text not null,strategy_version text not null,stage text not null,outcome text not null,reason_code text not null,facts jsonb not null)");
 const m1="KXBTC15M-26DEC231215-15",m2="KXBTC15M-26DEC231230-30";
 async function insert(m:string,probability:number,remainingMs:number,outcome:string) {
   const at=now-135_000;
   const facts={marketTicker:m,strategyVersion:"4.1.0",remainingMs,
     yesProbability:probability,modelUncertainty:0.04,
     executableYesPriceMicros:520_000,executableNoPriceMicros:490_000};
   await pool.query("INSERT INTO private.strata_live_decision_log_v1 (id,execution_account_id,owner_user_id,observed_at,recorded_at,market_ticker,strategy_version,stage,outcome,reason_code,facts) VALUES($1,$2,$3::uuid,$4,$5,$6,'4.1.0','OBSERVATION',$7,'no_net_edge_or_size',$8)",
    [randomUUID(),account,owner,new Date(at),new Date(at+800),m,outcome,JSON.stringify(facts)]);
 }
 await insert(m1,.53,120_000,"BLOCKED");
 await insert(m1,.99,118_000,"PASS");
 await insert(m2,.43,120_000,"PASS");
 const samples=await readOriginalV5Observations(pool,account,owner,{
   fromMs:now-300_000,throughMs:now});
 assert.equal(samples.length,2);
 assert.ok(samples.every(s=>s.source==="OWNER_V4_1_IMMUTABLE_LIVE_DECISION"));
 assert.equal(samples.find(s=>s.market===m1)?.probabilityPpm,530_000,
   "one fixed horizon sample is picked BEFORE seeing the outcome");
 const before=(await pool.query("SELECT count(*)::int n FROM v13_production_event WHERE account_id=$1",[account])).rows[0].n;
 const saved=await appendOriginalV5Observations(pool,account,owner,samples);
 assert.equal(saved.appended,2);
 assert.equal(saved.ordersSubmitted,0);
 assert.equal(saved.executionAuthority,"NONE");
 const replay=await appendOriginalV5Observations(pool,account,owner,samples);
 assert.equal(replay.appended,0,"immutable idempotent source import");
 assert.equal((await pool.query("SELECT count(*)::int n FROM v13_production_event WHERE account_id=$1",[account])).rows[0].n,before);
 const bad=samples.map((s,i)=>i? s : {...s,probabilityPpm:1000000,
   original:{...s.original,facts:{...s.original.facts,yesProbability:1}}});
 await assert.rejects(appendOriginalV5Observations(pool,account,owner,bad),/source_original_evidence_changed/);
 await assert.rejects(appendOriginalV5Observations(pool,account,foreign,samples),
   /v5_source_account_owner_mismatch/);
});

test("native disposable PG: changed worker fence rejects an old V5 prepared order before any POST",async()=>{
 const custody=new PostgresV5Custody(pool,owner,account,policyHash,releaseSha,()=>now+1_000);
 const x=decision(true);
 x.market="KXBTC15M-26DEC231245-45";
 const {termsDigest:_prior,...body}=x.fees;
 const fee={...body,market:x.market,verifiedAtMs:now-100,validUntilMs:now+5_000};
 x.fees={...fee,termsDigest:feeTermsDigest(fee)};
 const prepared=await custody.prepare(x);
 await pool.query("UPDATE private.kalshi_account_worker_lease SET fencing_token=fencing_token+1 WHERE execution_account_id=$1",[account]);
 await assert.rejects(custody.claimSubmit(prepared.id),/v5_submit_already_claimed_or_unowned/);
 const retained=(await pool.query("SELECT state,terminal,reserved_micros::text AS reserve FROM v13_production_intent WHERE id=$1",[prepared.id])).rows[0];
 assert.equal(retained.state,"PREPARED");
 assert.equal(retained.terminal,false);
 assert.ok(BigInt(retained.reserve)>0n);
 const attempts=(await pool.query("SELECT count(*)::int AS attempts FROM v13_production_observation WHERE account_id=$1 AND kind='V5_SUBMISSION_CLAIMED' AND payload->>'intentId'=$2",[account,prepared.id])).rows[0];
 assert.equal(attempts.attempts,0);
});
