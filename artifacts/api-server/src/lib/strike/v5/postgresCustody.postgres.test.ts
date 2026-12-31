import assert from "node:assert/strict";
import test,{after} from "node:test";
import {randomUUID} from "node:crypto";
import {readFileSync} from "node:fs";
import {pool} from "@workspace/db";
import {feeTermsDigest} from "../../warren-value/v3/fees";
import {digest} from "../../warren-value/v3/spec";
import {FIXED_ID,FIXED_RULE,FIXED_HISTORY,FIXED_HASH} from "./spec";
import {fixedManifest,fixedInput,fixedBytes,fixedReceipt,verifyFixedApproval,publishFixed} from "./fixedRelease";
import {trialRisk,trialBudget} from "./trialRisk";
import {V5_TRIAL_ID,V5_TRIAL_HASH,WARREN_V5_BOT_ID,WARREN_V5_PARAMETER_HASH} from "./spec";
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
 await pool.query("CREATE TABLE IF NOT EXISTS auth.users(id uuid primary key,role text NOT NULL DEFAULT 'STANDARD')");
 await pool.query("CREATE TABLE IF NOT EXISTS private.strata_owner_bot_selection(execution_account_id text primary key,owner_user_id uuid not null,bot_id text not null,bot_fingerprint text not null,policy_hash text not null,release_sha text not null)");
 await pool.query("CREATE TABLE IF NOT EXISTS private.kalshi_account_worker_lease(execution_account_id text primary key,owner_user_id uuid not null,state text not null,arm_requested boolean not null,account_kill boolean not null,fencing_token bigint default 1,heartbeat_at timestamptz not null)");
 await pool.query(`ALTER TABLE public.v13_production_account ADD COLUMN IF NOT EXISTS owner_control_epoch bigint NOT NULL DEFAULT 0;
   CREATE TABLE IF NOT EXISTS private.strata_owner_arm_attempt(
     execution_account_id text,owner_user_id uuid,control_epoch bigint,state text,expires_at timestamptz);
   CREATE TABLE IF NOT EXISTS private.strata_emergency_exit_reservations(
     execution_account_id text,client_order_id text,state text);`);
 // Exercise the production-shaped V4 rule even on older disposable schemas.
 await pool.query(`ALTER TABLE public.v13_production_intent ADD COLUMN IF NOT EXISTS strike_source_id uuid;
   ALTER TABLE public.v13_production_intent DROP CONSTRAINT v13_production_entry_source;
   ALTER TABLE public.v13_production_intent ADD CONSTRAINT v13_production_entry_source CHECK (
    (strike_source_id IS NULL AND ((kind='ENTRY' AND num_nonnulls(evaluation_id,direct_source_id)=1
      AND crossing_key IS NOT NULL AND parent_id IS NULL)
      OR (kind='EXIT' AND parent_id IS NOT NULL AND direct_source_id IS NULL)))
    OR (strike_source_id IS NOT NULL AND kind='ENTRY' AND parent_id IS NULL AND crossing_key IS NOT NULL
      AND evaluation_id IS NULL AND direct_source_id IS NULL AND
      (decision->>'strategyId'='strike-quantitative-v4' AND request->>'action'='BUY'
       AND request->>'timeInForce'='IOC') IS TRUE)) NOT VALID;
   ALTER TABLE private.strata_owner_bot_selection DROP CONSTRAINT IF EXISTS strata_owner_bot_selection_bot_id_check;
   ALTER TABLE private.strata_owner_bot_selection ADD CONSTRAINT strata_owner_bot_selection_bot_id_check
     CHECK(bot_id IN ('v13-champion-2-c52-confirm53','strike-quantitative-v4'))`);

 const path="../../supabase/migrations/20261223131609_warren_v5_owned_intent_source.sql";
 await pool.query(readFileSync(path,"utf8"));
 await pool.query(readFileSync("../../supabase/migrations/20261231183921_strike_v5_live_trial.sql","utf8"));
 await pool.query(readFileSync("../../supabase/migrations/20261231194814_strike_fixed_reversal_ten.sql","utf8"));
 await pool.query("INSERT INTO auth.users(id) VALUES($1),($2)",[owner,foreign]);
 await pool.query("INSERT INTO v13_live_money_policy(id,version,state,champion_selection_review_id,champion_selection_evidence_hash,champion_selected_by,champion_selected_at,capital_limit_cents,max_entry_stake_cents,max_entry_all_in_cents,max_daily_loss_cents,max_total_loss_cents,max_quote_age_ms,max_fee_evidence_age_ms,fee_policy_version,fee_source_url,fee_formula_version,policy_hash,created_by,approved_by,approved_at) VALUES($1,1,'APPROVED','v5-test',$2,$3,now(),10000,500,550,1000,1500,5000,15000,'v5-fee','https://invalid.test','v5',$4,$3,$3,now())",
  [policyId,digest("fee-test"),owner,policyHash]);
 await pool.query("INSERT INTO v13_production_account(id,policy_id,subaccount,exchange_index,key_fingerprint,commissioning_digest,minimum_exit_micros,fee_artifact_digest,cash_precision_verified,commissioned,kill_switch,execution_enabled,cash_micros,initial_cash_micros,reconciled_at,owner_user_id) VALUES($1,$2,1,2,$3,$4,10000,$5,true,true,false,true,100000000,100000000,clock_timestamp(),$6::uuid)",
  [account,policyId,digest("key"),digest("commission"),feeHash,owner]);
 await pool.query("UPDATE v13_live_money_policy SET execution_account_id=$1 WHERE id=$2",[account,policyId]);
 await pool.query("INSERT INTO private.strata_owner_bot_selection(execution_account_id,owner_user_id,bot_id,bot_fingerprint,policy_hash,release_sha) VALUES($1,$2::uuid,$3,$4,$5,$6)",
  [account,owner,WARREN_V5_BOT_ID,WARREN_V5_PARAMETER_HASH,policyHash,releaseSha]);
 await pool.query("INSERT INTO private.kalshi_account_worker_lease(execution_account_id,owner_user_id,state,arm_requested,account_kill,fencing_token,heartbeat_at) VALUES($1,$2::uuid,'owned',true,false,1,$3)",
  [account,owner,new Date(now)]);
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
 await pool.query("UPDATE private.kalshi_account_worker_lease SET state='owned',arm_requested=true,account_kill=false,heartbeat_at=$2 WHERE execution_account_id=$1",[account,new Date(now+1000)]);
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

for(const variant of [false,true,"fixed","fixed-second"] as const)test("disposable PG: "+(typeof variant==="string"?variant+" live rule":variant?"live trial without prior trades":"full release")+" one-second IOC consumes one claim and retains uncertainty",async()=>{
 const trial=variant==="fixed-second"?"fixed":variant;
 const fixed=trial==="fixed";
 const bot=fixed?FIXED_ID:trial?V5_TRIAL_ID:WARREN_V5_BOT_ID,hash=fixed?FIXED_HASH:trial?V5_TRIAL_HASH:WARREN_V5_PARAMETER_HASH;
 const {generateKeyPairSync,sign}=await import("node:crypto");
 const {manifestBytes}=await import("./modelRelease");
 const {REBOUND}=await import("./confirmedRebound");
 const account=fixed?variant+"-owner":trial?"trial-owner":"v5-wire-account",owner=randomUUID(),foreign=randomUUID(),policyId=fixed?variant+"-policy":trial?"trial-policy":"v5-wire-policy";
 const policyHash=digest([account,"wirePolicy"]);
 await pool.query("INSERT INTO auth.users(id) VALUES($1),($2)",[owner,foreign]);
 await pool.query("INSERT INTO v13_live_money_policy(id,version,state,champion_selection_review_id,champion_selection_evidence_hash,champion_selected_by,champion_selected_at,capital_limit_cents,max_entry_stake_cents,max_entry_all_in_cents,max_daily_loss_cents,max_total_loss_cents,max_quote_age_ms,max_fee_evidence_age_ms,fee_policy_version,fee_source_url,fee_formula_version,policy_hash,created_by,approved_by,approved_at) VALUES($1,1,'APPROVED','v5-test',$2,$3,now(),10000,500,550,1000,1500,5000,15000,'v5-fee','https://invalid.test','v5',$4,$3,$3,now())",
  [policyId,digest("fee-test"),owner,policyHash]);
 await pool.query("INSERT INTO v13_production_account(id,policy_id,subaccount,exchange_index,key_fingerprint,commissioning_digest,minimum_exit_micros,fee_artifact_digest,cash_precision_verified,commissioned,kill_switch,execution_enabled,cash_micros,initial_cash_micros,reconciled_at,owner_user_id) VALUES($1,$2,1,2,$3,$4,10000,$5,true,true,false,true,100000000,100000000,clock_timestamp(),$6::uuid)",
  [account,policyId,digest([account,"wire-key"]),digest([account,"wire-commission"]),feeHash,owner]);
 await pool.query("UPDATE v13_live_money_policy SET execution_account_id=$1 WHERE id=$2",[account,policyId]);
 await pool.query("INSERT INTO private.strata_owner_bot_selection(execution_account_id,owner_user_id,bot_id,bot_fingerprint,policy_hash,release_sha) VALUES($1,$2::uuid,$3,$4,$5,$6)",
  [account,owner,bot,hash,policyHash,releaseSha]);
 await pool.query("INSERT INTO private.kalshi_account_worker_lease(execution_account_id,owner_user_id,state,arm_requested,account_kill,fencing_token,heartbeat_at) VALUES($1,$2::uuid,'owned',true,false,1,$3)",
  [account,owner,new Date(now)]);
 await pool.query("INSERT INTO private.strata_warren_v5_model_release(id,execution_account_id,owner_user_id,bot_parameter_hash,release_sha,calibration_input_digest,calibration_artifact,qualification_report,qualification_digest,model_evidence_observed_at,expires_at,admitted) VALUES($1,$2,$3::uuid,$4,$5,$6,$7::jsonb,$8::jsonb,$9,$10,clock_timestamp()+interval '1 hour',true)",
  [randomUUID(),account,owner,hash,releaseSha,modelHash,
   JSON.stringify(calibration),JSON.stringify(mockReport),mockReport.evidenceDigest,
   new Date(now-100_000)]);
 const oldEnv=process.env;
 const pair=generateKeyPairSync("ed25519");
 const clock=Math.ceil((Math.max(now,FIXED_HISTORY.last*1000)+900_000)/900_000)*900_000-58_800;
 // This process is hard-pinned to the runner's ephemeral loopback cluster.
 // No credentials or network transport. Exercise exactly the production proofs.
 const custody=new PostgresV5Custody(pool,owner,account,policyHash,releaseSha,()=>clock,trial);
 const initial=await custody.ledger.readAccount();
 const trueReport=trial?{...mockReport,admitted:false,reconciledCompletedMarkets:0,
   actualWinRate:null,lower95WinRate:null,realizedNetMicros:"0",reason:"V5_INSUFFICIENT_ACTUAL_CLOSED_FILLED_MARKETS"}:{...mockReport,reason:"V5_RELEASE_EVIDENCE_QUALIFIED"};
 const taker={...decision(false).taker,observedAtMs:clock-1000};
 const manifest={accountId:account,ownerId:owner,policyHash,releaseSha,feeScheduleDigest:feeHash,rule:REBOUND.id,
   ...(trial?{mode:"LIVE_TRIAL" as const}:{}),parameterHash:hash,calibrationDigest:digest(calibration),
   reportDigest:digest(trueReport),evidenceDigest:digest("disposable-only"),taker,
   evidenceMs:clock-1000,issuedMs:clock-500,expiresMs:clock+3600000};
 const sig=sign(null,manifestBytes(manifest),pair.privateKey).toString("base64");
 const current=(await pool.query("SELECT * FROM private.strata_warren_v5_model_release WHERE execution_account_id=$1",[account])).rows[0];
 const lease=(await pool.query("SELECT * FROM private.kalshi_account_worker_lease WHERE execution_account_id=$1",[account])).rows[0];
 try{
  process.env={...oldEnv,NODE_ENV:"production",RAILWAY_GIT_COMMIT_SHA:releaseSha,
    STRATA_STRIKE_V4_LIVE_ENABLED:"true",STRATA_STRIKE_V5_LIVE_ENABLED:"true",
    STRATA_V5_REVIEW_PUBLIC_KEY:pair.publicKey.export({type:"spki",format:"der"}).toString("base64")};
  await pool.query(`UPDATE private.strata_warren_v5_model_release SET signed_manifest=$2,reviewer_signature=$3,
    authorized_at=$4,expires_at=$5,model_evidence_observed_at=$6,qualification_report=$7 WHERE id=$1`,
    [current.id,manifest,sig,new Date(manifest.issuedMs),new Date(manifest.expiresMs),new Date(manifest.evidenceMs),trueReport]);
  if(fixed){
    assert.equal(FIXED_HASH,"f3616bfac63e1bc4c0eeea6c7f2e7c1a7c7aeed18e6d6da6ee2544e506579f83");
    assert.equal(fixedInput,"50c18f7ac046b7d4dad1d8dd6de2e3e1a5516a7b6056ea805c35f841f0ee944e");
    const fm=fixedManifest({accountId:account,ownerId:owner,policyHash,releaseSha,feeScheduleDigest:feeHash,
      issuedMs:clock-500,expiresMs:clock+3600000});
    const proof=sign(null,fixedBytes(fm),pair.privateKey).toString("base64");
    await pool.query(`UPDATE private.strata_warren_v5_model_release SET signed_manifest=$2,reviewer_signature=$3,
      calibration_artifact=$4,calibration_input_digest=$5,qualification_report=$6,qualification_digest=$5,
      model_evidence_observed_at=$7 WHERE id=$1`,
      [current.id,fm,proof,{kind:"FIXED_RULE_NO_CALIBRATION",inputDigest:fixedInput,rule:FIXED_RULE},fixedInput,
       FIXED_HISTORY,new Date(FIXED_HISTORY.last*1000)]);
    const row=(await pool.query("SELECT * FROM private.strata_warren_v5_model_release WHERE id=$1",[current.id])).rows[0];
    assert.ok(fixedReceipt(row,fm,clock));
    assert.equal(fixedReceipt(row,{...fm,ownerId:foreign},clock),null);
    assert.equal(fixedReceipt({...row,qualification_report:{}},fm,clock),null);
    assert.equal(fixedReceipt({...row,reviewer_signature:sig},fm,clock),null);
    assert.equal(fixedReceipt(row,fm,fm.expiresMs),null);
    // Production publish path with a disposable key and disabled account. Roll back all writes.
    if(Date.now()>=FIXED_HISTORY.last*1000+5000){
      const tx=await pool.connect();
      try{
        await tx.query("BEGIN");
        const t={...fm,issuedMs:Date.now()-1000,expiresMs:Date.now()+60_000};
        const signed=sign(null,fixedBytes(fixedManifest(t)),pair.privateKey).toString("base64");
        await assert.rejects(publishFixed(tx,t,proof),/signature/);
        await assert.rejects(publishFixed(tx,t,signed),/stopped_account/);
        const publicKey=process.env.STRATA_V5_REVIEW_PUBLIC_KEY;
        try{
          delete process.env.STRATA_V5_REVIEW_PUBLIC_KEY;
          assert.throws(()=>verifyFixedApproval(t,signed),/reviewer_public_key_required/);
          process.env.STRATA_V5_REVIEW_PUBLIC_KEY=generateKeyPairSync("ed25519").publicKey
            .export({type:"spki",format:"der"}).toString("base64");
          assert.throws(()=>verifyFixedApproval(t,signed),/signature/);
        }finally{process.env.STRATA_V5_REVIEW_PUBLIC_KEY=publicKey;}
        assert.equal(verifyFixedApproval(t,signed).m.accountId,account);
        assert.throws(()=>verifyFixedApproval({...t,ownerId:foreign},signed),/signature/);
        assert.throws(()=>verifyFixedApproval({...t,releaseSha:"1".repeat(40)},signed),/signature/);
        // Refuse an owned worker even with a closed execution setting.
        await tx.query("UPDATE v13_production_account SET execution_enabled=false,kill_switch=true WHERE id=$1",[account]);
        await assert.rejects(publishFixed(tx,t,signed),/stopped_account/);
        await tx.query("UPDATE private.kalshi_account_worker_lease SET state='released',arm_requested=false WHERE execution_account_id=$1",[account]);
        await tx.query("SAVEPOINT disabled");
        assert.ok(await publishFixed(tx,t,signed));
        await tx.query("ROLLBACK TO disabled");
        await tx.query("UPDATE v13_production_account SET execution_enabled=true,kill_switch=false WHERE id=$1",[account]);
        // An enabled, already selected fixed bot cannot inherit this approval.
        await assert.rejects(publishFixed(tx,t,signed),/stopped_account/);
        await tx.query("UPDATE private.strata_owner_bot_selection SET bot_id='strike-quantitative-v4' WHERE execution_account_id=$1",[account]);
        for(const stmt of [
          "UPDATE private.kalshi_account_worker_lease SET arm_requested=true WHERE execution_account_id=$1",
          "UPDATE private.kalshi_account_worker_lease SET account_kill=true WHERE execution_account_id=$1",
          "UPDATE v13_production_account SET reserved_micros=1 WHERE id=$1",
          "UPDATE v13_production_account SET fee_artifact_digest=repeat('1',64) WHERE id=$1",
          "INSERT INTO private.strata_owner_arm_attempt(execution_account_id,owner_user_id,control_epoch,state,expires_at) SELECT id,owner_user_id,owner_control_epoch,'READY',now()+interval '1 hour' FROM v13_production_account WHERE id=$1",
          "INSERT INTO private.strata_emergency_exit_reservations(execution_account_id,client_order_id,state) VALUES($1,'unknown','UNKNOWN')",
        ]){
          await tx.query("SAVEPOINT refused_state");
          await tx.query(stmt,[account]);
          await assert.rejects(publishFixed(tx,t,signed),/stopped_account/);
          await tx.query("ROLLBACK TO refused_state");
        }
        const snapshot=async()=> (await tx.query(`SELECT to_jsonb(a) account,to_jsonb(w) lease,to_jsonb(s) selection
          FROM v13_production_account a JOIN private.kalshi_account_worker_lease w ON w.execution_account_id=a.id
          JOIN private.strata_owner_bot_selection s ON s.execution_account_id=a.id WHERE a.id=$1`,[account])).rows[0];
        const before=await snapshot();
        // Even a valid signature must not authorize a changed policy.
        await tx.query("SAVEPOINT stale_policy");
        await tx.query("UPDATE private.strata_owner_bot_selection SET policy_hash=repeat('0',64) WHERE execution_account_id=$1",[account]);
        await assert.rejects(publishFixed(tx,t,signed),/stopped_account/);
        await tx.query("ROLLBACK TO stale_policy");
        const published=await publishFixed(tx,t,signed);
        const confirmed=(await tx.query("SELECT * FROM private.strata_warren_v5_model_release WHERE id=$1",[published])).rows[0];
        assert.ok(fixedReceipt(confirmed,t,Date.now()));
        assert.equal(fixedReceipt(confirmed,{...t,ownerId:foreign},Date.now()),null);
        assert.deepEqual(await snapshot(),before);
      }finally{await tx.query("ROLLBACK");tx.release();}
    }
  }
  await pool.query("UPDATE private.kalshi_account_worker_lease SET heartbeat_at=$2 WHERE execution_account_id=$1",[account,new Date(clock)]);
  await pool.query("UPDATE v13_production_account SET reconciled_at=$2,evidence_digest=$3 WHERE id=$1",
    [account,new Date(clock),digest("disposable-signed-reconciliation")]);
  const create=(market:string)=>{
    const x=decision(false),boundary=clock-1200;
    const {termsDigest:_,...base}=x.fees;
    const body={...base,accountBinding:digest({accountId:account,ownerId:owner}),market,verifiedAtMs:clock-100,validUntilMs:clock+950};
    const bar={endMs:boundary,closeAsk:60000,lowAsk:15000,lowTrade:14000,volumeHundredths:500};
    const input={...x,market,taker,accountBinding:body.accountBinding,cashMicros:String(initial.cash_micros),fees:{...body,termsDigest:feeTermsDigest(body)},
      nowMs:clock,sourceObservedAtMs:clock-200,bookObservedAtMs:clock-100,closeMs:boundary+60000,
      tickMicros:1000,yes:{...x.yes,askDepthContracts:fixed?50:5,bidMicros:54000,askMicros:62000},no:{...x.no,bidMicros:938000,askMicros:946000},
      reversal:{publishedMs:boundary+500,bars:{ticker:market,closeMs:boundary+60000,
        previous:{...bar,endMs:boundary-60000},recovery:bar},book:{ticker:market,requestedMs:boundary+1000,
          receivedMs:clock-100,yesBidMicros:54000,yesAskMicros:62000,yesAskDepthHundredths:fixed?5000:500}}};
    if(!fixed)return input;
    const {calibration:_cal,maker:_maker,taker:_taker,...raw}=input;
    return {...raw,fixedHash:FIXED_HASH,rawYesProbability:0.01};
  };
  let writes=0,refused=false;
  const exchange={mode:"LIVE",identity:{keyFingerprint:initial.key_fingerprint,subaccount:1,exchangeIndex:2},
    async submit(r:{action:string;side:string;timeInForce:string;contracts:number},check:()=>Promise<void>){
      assert.deepEqual([r.action,r.side,r.timeInForce],["BUY","YES","IOC"]);
      if(fixed)assert.equal(r.contracts,10);
      refused=true;
      await check();
      writes++;
      throw Error("response_lost");
    }} as Parameters<PostgresV5Custody["executeReversal"]>[1];
  if(trial){
   const risk=await trialRisk(pool,account,owner);
   assert.equal(risk.remainingMicros,"15000000");
   assert.equal(trialBudget("500000000",risk),"15000000");
   assert.equal(trialBudget("2000000",risk),"2000000");
   await assert.rejects(trialRisk(pool,account,foreign),/ledger_incomplete/);
  }
  const first=create("KXBTC15M-26DEC231315-15");
  if(fixed && "fixedHash" in first){
    const {planV5}=await import("./opportunity");
    const exact=planV5(first);
    assert.equal(exact.action,"BUY_IOC");
    if(exact.action==="BUY_IOC"){
      assert.equal(exact.quantityContracts,10);
      assert.equal(exact.expectedNetMicros,null);
      assert.equal(exact.pYes,null);
    }
    assert.notEqual(planV5({...first,allocationRemainingMicros:"1"}).action,"BUY_IOC");
    assert.notEqual(planV5({...first,nowMs:first.closeMs-58000}).action,"BUY_IOC");
    assert.notEqual(planV5({...first,tradesInMarket:1}).action,"BUY_IOC");
    assert.notEqual(planV5({...first,unresolvedOrder:true}).action,"BUY_IOC");
  }
  const blocked=await custody.executeReversal(first,exchange,Number(lease.fencing_token),()=>refused);
  assert.equal(blocked.submitted,false);
  assert.equal(writes,0);
  assert.equal(String((await custody.ledger.readAccount()).reserved_micros),"0");
  await assert.rejects(custody.executeReversal(first,exchange,Number(lease.fencing_token),()=>false));
  if(fixed){
    for(const tamper of [{contracts:11},{contracts:1.1},{side:"NO"},{limitMicros:101000},{timeInForce:"GTC"}])
      await assert.rejects(pool.query("UPDATE public.v13_production_intent SET request=request||$2::jsonb WHERE account_id=$1",[account,tamper]),/violates check constraint/);
    await assert.rejects(pool.query("UPDATE public.v13_production_intent SET decision=decision-'parameterHash' WHERE account_id=$1",[account]),/violates check constraint/);
  }
  const second=create("KXBTC15M-26DEC231330-30");
  if(trial){
   // Inject an older settled loss on the disposable ledger only. The next
   // order is refused before any wire call, including after reconstruction.
   const old=(await pool.query("SELECT id FROM v13_production_position WHERE account_id=$1",[account])).rows[0].id;
   await pool.query("UPDATE v13_production_position SET realized_pnl_micros=-14999999 WHERE id=$1",[old]);
   const restart=new PostgresV5Custody(pool,owner,account,policyHash,releaseSha,()=>clock,trial);
   assert.equal((await trialRisk(pool,account,owner)).remainingMicros,"1");
   await assert.rejects(restart.prepare(second),/budget_exceeded/);
   assert.equal(writes,0);
   await pool.query("UPDATE v13_production_position SET realized_pnl_micros=0 WHERE id=$1",[old]);
  }
  const unknown=await custody.executeReversal(second,exchange,Number(lease.fencing_token),()=>false);
  assert.equal(unknown.needsReconciliation,true);
  assert.equal(writes,1);
  await assert.rejects(custody.executeReversal(second,exchange,Number(lease.fencing_token),()=>false));
  assert.equal(writes,1);
  assert.ok(BigInt((await custody.ledger.readAccount()).reserved_micros)>0n);
  if(trial){
   const risk=await trialRisk(pool,account,owner);
   assert.equal(risk.exposureMicros,String((await custody.ledger.readAccount()).reserved_micros));
   assert.equal(BigInt(risk.remainingMicros)+BigInt(risk.exposureMicros),15000000n);
   assert.equal(risk.completed,0);
   const ids=(await pool.query("SELECT id FROM v13_production_position WHERE account_id=$1 ORDER BY id",[account])).rows;
   const tx=await pool.connect();
   try{
    await tx.query("BEGIN");
    await tx.query("UPDATE v13_production_position SET realized_pnl_micros=90000000 WHERE id=$1",[ids[0].id]);
    await tx.query("UPDATE v13_production_position SET realized_pnl_micros=-14000000,basis_micros=1000000,quantity_hundredths=2000 WHERE id=$1",[ids[1].id]);
    const exhausted=await trialRisk(tx,account,owner);
    assert.equal(exhausted.lossMicros,"14000000");
    assert.equal(exhausted.remainingMicros,"0");
    assert.equal(exhausted.overLimit,true);
   }finally{await tx.query("ROLLBACK");tx.release();}
  }
 }finally{process.env=oldEnv;}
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

test("the installed entry constraint retains V4, Champion, direct and exit routes and excludes mixed V5 sources",async()=>{
 const {expr}=(await pool.query(`SELECT pg_get_expr(conbin,conrelid) expr FROM pg_constraint
   WHERE conrelid='public.v13_production_intent'::regclass AND conname='v13_production_entry_source'`)).rows[0];
 const id=randomUUID();
 const check=async(strategy:string,ids:(string|null)[],kind="ENTRY")=>{
  const actual=await pool.query(`SELECT (${expr}) IS TRUE ok FROM
    (SELECT $1::text kind,$2::text parent_id,'key'::text crossing_key,$3::text evaluation_id,
     $4::text direct_source_id,$5::uuid strike_source_id,$6::uuid v5_source_id,
     $7::jsonb decision,$8::jsonb request,'market'::text market,'YES'::text side,0::bigint reserved_micros) AS candidate`,
    [kind,kind==="EXIT"?id:null,...ids,{strategyId:strategy,sourceId:id},{market:"market",action:"BUY",timeInForce:"IOC"}]);
  return actual.rows[0].ok;
 };
 assert.equal(await check("strike-quantitative-v4",[null,null,id,null]),true);
 assert.equal(await check("v13-champion-2-c52-confirm53",[id,null,null,null]),true);
 assert.equal(await check("legacy",[null,id,null,null]),true);
 assert.equal(await check("legacy",[null,null,null,null],"EXIT"),true);
 assert.equal(await check(WARREN_V5_BOT_ID,[null,null,null,id]),true);
 // A valid source id alone cannot authorize a trial. The receipt, side, and bounded request are mandatory.
 assert.equal(await check(V5_TRIAL_ID,[null,null,null,id]),false);
 assert.equal(await check(V5_TRIAL_ID,[null,null,id,null]),false);
 assert.equal(await check(WARREN_V5_BOT_ID,[null,null,id,id]),false);
 assert.equal(await check(WARREN_V5_BOT_ID,[id,null,null,id]),false);
 assert.equal(await check(WARREN_V5_BOT_ID,[id,null,null,null]),false);
 assert.equal(await check(WARREN_V5_BOT_ID,[null,null,null,id],"EXIT"),false);
});

test("only stale V5 leases are claimed for recovery and never for another buy",async()=>{
 const {claimRecoveryOnly}=await import("./reversalRecovery");
 await pool.query(`ALTER TABLE private.kalshi_account_worker_lease
   ADD COLUMN IF NOT EXISTS acquired_at timestamptz, ADD COLUMN IF NOT EXISTS holder_id text;
   UPDATE private.kalshi_account_worker_lease SET holder_id='another-engine',heartbeat_at=now()-interval '2 minutes'`);
 assert.equal((await claimRecoveryOnly(pool)).length,0);
 await pool.query("UPDATE private.kalshi_account_worker_lease SET holder_id='v5-disposable',heartbeat_at=now() WHERE execution_account_id=$1",[account]);
 assert.equal((await claimRecoveryOnly(pool)).length,0);
 await pool.query("UPDATE private.kalshi_account_worker_lease SET heartbeat_at=now()-interval '1 minute' WHERE execution_account_id=$1",[account]);
 const claimed=await claimRecoveryOnly(pool);
 assert.equal(claimed.length,1);
 assert.equal(claimed[0]?.accountId,account);
 assert.equal(claimed[0]?.stopping,true);
 const lease=(await pool.query("SELECT arm_requested FROM private.kalshi_account_worker_lease WHERE execution_account_id=$1",[account])).rows[0];
 assert.equal(lease.arm_requested,false);
 assert.equal((await claimRecoveryOnly(pool)).length,0);
});

test("independent release publisher requires every matching original observation and verified settlement",async()=>{
 const {generateKeyPairSync,sign}=await import("node:crypto");
 const {manifestBytes,verifiedRelease}=await import("./modelRelease");
 const {REBOUND}=await import("./confirmedRebound");
 const {buildRelease,publishReviewedRelease}=await import("./releasePublisher");
 const pair=generateKeyPairSync("ed25519"),prior=process.env.STRATA_V5_REVIEW_PUBLIC_KEY;
 const issued=Date.now()-1000;
 const closed=Math.floor(issued/900000)*900000-900000;
 const window=(i:number)=>{
   const closeMs=closed-(499-i)*900000;
   return {ticker:"KXBTC15M-REHEARSAL-"+i,closeMs,observedAtMs:closeMs-58900};
 };
 const review={ownerId:owner,accountId:account,policyHash,releaseSha,feeScheduleDigest:feeHash,
   evidenceMs:issued-100,issuedMs:issued,expiresMs:issued+60000,
   taker:{...decision(false).taker,observedAtMs:issued-1000},
   samples:Array.from({length:400},(_,i)=>({...window(i),actualYes:i%2===0,rawYesProbability:.5,
    observationDigest:digest(["observation",i]),outcomeReceiptDigest:digest(["outcome",i])})),
   trades:Array.from({length:100},(_,i)=>({...window(400+i),rule:REBOUND.id,accountId:account,
    ownerId:owner,source:"SIGNED_KALSHI_FILL_AND_SETTLEMENT_V1" as const,filledContracts:1,
    closedWin:i<70,realizedNetMicros:i<70?"920000":"-80000",actualTotalFeesMicros:"4000",
    cashLedgerDigest:digest(["ledger",i]),settlementReceiptDigest:digest(["receipt",i])}))};
 const {manifest}=buildRelease(review);
 const signature=sign(null,manifestBytes(manifest),pair.privateKey).toString("base64");
 const tx=await pool.connect();
 try {
   process.env.STRATA_V5_REVIEW_PUBLIC_KEY=pair.publicKey.export({type:"spki",format:"der"}).toString("base64");
   await tx.query("BEGIN");
   await tx.query("UPDATE v13_production_account SET execution_enabled=false WHERE id=$1",[account]);
   await assert.rejects(publishReviewedRelease(tx,review,signature),/publish_owner_policy_or_clock_changed/);
   await tx.query(`INSERT INTO private.strata_warren_v5_live_source
      (id,execution_account_id,owner_user_id,market_ticker,observed_at,market_close_at,
      score_horizon_seconds,raw_yes_probability_ppm,model_uncertainty_ppm,yes_ask_micros,
      no_ask_micros,evidence_digest,original_evidence,outcome,outcome_verified_at,outcome_receipt_digest)
     SELECT gen_random_uuid(),$1,$2,x.ticker,to_timestamp(x."observedAtMs"/1000.0),to_timestamp(x."closeMs"/1000.0),
      59,500000,1000,500000,510000,x."observationDigest",'{"strategy_version":"5.0.0-data"}',
      CASE WHEN x."actualYes" THEN 'YES' ELSE 'NO' END,to_timestamp(x."closeMs"/1000.0+2),x."outcomeReceiptDigest"
     FROM jsonb_to_recordset($3::jsonb) AS x(ticker text,"observedAtMs" bigint,"closeMs" bigint,
       "observationDigest" text,"outcomeReceiptDigest" text,"actualYes" boolean)`,
     [account,owner,JSON.stringify(review.samples)]);
   const id=await publishReviewedRelease(tx,review,signature);
   const actual=(await tx.query("SELECT * FROM private.strata_warren_v5_model_release WHERE id=$1",[id])).rows[0];
   assert.ok(verifiedRelease(actual,review,Date.now()));
   assert.equal(verifiedRelease(actual,{...review,ownerId:foreign},Date.now()),null);
 }finally{
   await tx.query("ROLLBACK");tx.release();
   if(prior===undefined)delete process.env.STRATA_V5_REVIEW_PUBLIC_KEY;else process.env.STRATA_V5_REVIEW_PUBLIC_KEY=prior;
 }
});
