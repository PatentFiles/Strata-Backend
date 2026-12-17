import {WARREN_PROFILES,experimentDigest,type WarrenExperiment} from '../warren-runtime/v1/experiments/profiles';
import assert from 'node:assert/strict';
import test,{after} from 'node:test';
import {createHash,randomUUID} from 'node:crypto';
import {pool} from '@workspace/db';
import {DirectEntrySource,type DirectSourceReadRefusal} from '../warren-runtime/v1/v13-production/directEntrySource';
import {ProductionExecutor} from '../warren-runtime/v1/v13-production/executor';
import {ProductionLedger} from '../warren-runtime/v1/v13-production/ledger';
import {PublicFeedThrottleError} from '../warren-runtime/v1/forwardFeedReadScope';
import {normalizeLiveDecision} from '../warren-runtime/v1/v13-production/liveDecisionAnalytics';
import {warrenQuoteAudit,type WarrenCandidate,type WarrenDecision} from '../warren-runtime/v1/strategies/warrenBuffett';
import type {Exchange} from '../warren-runtime/v1/v13-production/types';
import {computeV13LiveMoneyPolicyHash,type V13ApprovedLiveMoneyPolicy} from '../warren-runtime/v1/v13LiveMoneyRisk';
import {V13_CHAMPION_PARAMETER_HASH,V13_CHAMPION_PARAMETER_SET} from '../warren-runtime/v1/base-strategy/index';
assert.equal(process.env.NODE_ENV,'test');
assert.match(process.env.DATABASE_URL??'',/^postgresql:\/\/v13_test@127\.0\.0\.1:\d+\/v13_disposable_\d+$/);
after(()=>pool.end());
const bot='warren-buffett-delayed-cross-v1';

async function fixture(){
 // Each case owns this newly created, loopback-only database. Never relax the
 // real legacy single-account indexes just to create competing test fixtures.
 await pool.query('TRUNCATE v13_production_observation,v13_production_event,v13_production_position,v13_production_intent,v13_production_account,v13_live_money_policy CASCADE');
 const account='incident-'+randomUUID(),p:V13ApprovedLiveMoneyPolicy={
 id:'incident-policy',version:1,supersedesPolicyId:null,state:'APPROVED',strategyVersion:'V1.3',
 strategyParameterSetId:V13_CHAMPION_PARAMETER_SET.id,strategyParameterHash:V13_CHAMPION_PARAMETER_HASH,
 championSelectionReviewId:'test',championSelectionEvidenceHash:'a'.repeat(64),championSelectedBy:'test',championSelectedAt:new Date(0),
 capitalLimitCents:10000,maxEntryStakeCents:500,maxEntryAllInCents:550,maxOpenPositions:1,maxDailyLossCents:1000,maxTotalLossCents:2000,
 maxQuoteAgeMs:5000,maxFeeEvidenceAgeMs:15000,feePolicyVersion:'test',feeSourceUrl:'https://invalid.test',feeFormulaVersion:'test',
 requireFullDepth:true,entryTimeInForce:'IOC',entryLimitSource:'SIGNAL_REFERENCE_OFFER',policyHash:null,
 createdBy:'test',approvedBy:'test',approvedAt:new Date(1)};
 p.policyHash=computeV13LiveMoneyPolicyHash(p);
 const keys=Object.keys(p);
 await pool.query('INSERT INTO v13_live_money_policy('+keys.map(k=>k.replace(/[A-Z]/g,c=>'_'+c.toLowerCase())).join(',')+') VALUES('+keys.map((_,i)=>'$'+(i+1)).join(',')+') ON CONFLICT(id) DO NOTHING',Object.values(p));
 await pool.query(`INSERT INTO v13_production_account(id,policy_id,subaccount,exchange_index,key_fingerprint,
 commissioning_digest,minimum_exit_micros,fee_artifact_digest,cash_precision_verified,commissioned,
 kill_switch,execution_enabled,cash_micros,initial_cash_micros)
 VALUES($1,$2,1,2,$3,$4,400000,$4,true,true,false,true,100000000,100000000)`,[account,p.id,'b'.repeat(64),'c'.repeat(64)]);
 const open=Date.UTC(2026,11,16,13,30),close=open+900000,ticker='KXBTC15M-INCIDENT-'+randomUUID().slice(0,8).toUpperCase();
 let now=open+10000,btc=100001,bookKind='normal',throttle=false,btcReads=0,marketReads=0;
 const feeds={
  btc:async()=>{btcReads++;return {price:btc,providerAt:new Date(now-50),receivedAt:new Date(now)};},
  market:async()=>{marketReads++;if(throttle)throw new PublicFeedThrottleError('fixed fixture throttle','kalshi','market_detail','provider_429',30000);
   return {ticker,target:100000,startsAt:new Date(open),endsAt:new Date(close),yesBid:.48,noBid:.51,yesAsk:.49,noAsk:.52,
    yesPrice:.49,noPrice:.52,result:null,status:'active',fetchedAt:new Date(now)};},
  book:async()=>({ticker,requestStartedAtMs:now,receivedAtMs:now,bodyCompletedAtMs:now,rawResponseDigest:'a'.repeat(64),
   source:'KALSHI_PUBLIC_REST' as const,timestampAuthority:'LOCAL_RECEIPT_ONLY' as const,
   yesBids:bookKind==='normal'?[{priceTicks:4800,contractsHundredths:1000}]:[],
   noBids:bookKind==='malformed'?[{priceTicks:-1,contractsHundredths:1000}]:[{priceTicks:5100,contractsHundredths:1000}]})
 };
 const source=DirectEntrySource.isolatedWarrenSimulation({accountId:account,ownerId:null},feeds,()=>now);
 return {account,source,feeds,open,close,ticker,policy:p,setPrice:(v:number)=>{btc=v;},advance:(ms:number)=>{now+=ms;},get now(){return now;},get reads(){return {btc:btcReads,market:marketReads};},
  setBook:(kind:string)=>{bookKind=kind;},setThrottle:(value:boolean)=>{throttle=value;},
  tick:async(price:number,step=1000)=>{now+=step;btc=price;return source.capture(pool);}};
}

test('persistent Warren exits use original entry profile and real sealed native held receipts',async()=>{
 const f=await fixture(),profile=WARREN_PROFILES.persistent_exit_v1!,selection:WarrenExperiment={version:'WARREN_EXPERIMENT_SELECTION_V1',profile,
  profileHash:experimentDigest(profile),revision:1,selectionId:randomUUID(),policyHash:f.policy.policyHash!,calibrationDigest:null};
 f.source.configureIsolatedExperiment(selection);
 await f.tick(99999);await f.tick(100003);const sourceId=await f.tick(100010);assert.ok(sourceId);
 const entry=await f.source.readExact(pool,sourceId,f.now);assert.ok(entry);assert.deepEqual(entry.warren_experiment,selection);
 const position=randomUUID();
 // Recorded fixture state, not a claimed live fill. No provider transport is
 // available. Native source custody and classification use the real SQL path.
 await pool.query(`INSERT INTO public.v13_production_intent(id,account_id,direct_source_id,crossing_key,kind,market,side,state,
  request,decision,policy_hash,fee_fingerprint,capability_digest,client_order_id,reserved_micros,exit_fee_micros,filled_hundredths,terminal)
  VALUES($1,$2,$3,$4,'ENTRY',$5,'YES','TERMINAL',$6,$7,$8,'fixture-fee',$9,$10,0,0,300,true)`,
  [position,f.account,sourceId,entry.crossing_key,f.ticker,JSON.stringify({side:'YES',action:'BUY',market:f.ticker,contracts:3,limitMicros:500000,timeInForce:'IOC',reduceOnly:false,clientOrderId:'fixture-'+position}),
   JSON.stringify({source:entry,warrenExperiment:selection}),f.policy.policyHash,'b'.repeat(64),'fixture-'+position]);
 await pool.query('INSERT INTO public.v13_production_position(id,account_id,market,side,quantity_hundredths,basis_micros,realized_pnl_micros) VALUES($1,$2,$3,chr(89)||chr(69)||chr(83),300,1500000,0)',[position,f.account,f.ticker]);
 const capture=async(price:number,ms=1000)=>{f.setPrice(price);f.advance(ms);return f.source.captureHeld(pool,position);};
 assert.equal(await capture(100005),null); // First held observation has no velocity history.
 assert.equal(await capture(99995),null);assert.equal(await capture(99994),null);
 const heldId=await capture(99993);assert.ok(heldId,'three consecutive fresh adverse observations admit a held proof');
 const held=await f.source.readHeldExact(pool,heldId,position,f.now);assert.ok(held);assert.equal(held.warren_exit_proof?.reason,'persistent_reversal');
 assert.equal(held.warren_exit_proof?.samples.length,3);assert.equal(held.warren_experiment?.profile.id,'persistent_exit_v1');
 // A new configuration must not change an existing entry's original exit.
 const baseline=WARREN_PROFILES.baseline_v1!;f.source.configureIsolatedExperiment({...selection,profile:baseline,profileHash:experimentDigest(baseline),revision:2,selectionId:randomUUID()});
 assert.ok(await f.source.readHeldExact(pool,heldId,position,f.now));
 const forged={query:async(sql:string,args:unknown[])=>{const r=await pool.query(sql,args);return sql.includes('AS warren_experiment')?{...r,rows:r.rows.map(x=>({...x,warren_experiment:{...selection,revision:99}}))}:r;}};
 assert.equal(await f.source.readHeldExact(forged as never,heldId,position,f.now),null);
 assert.equal(await f.source.readHeldExact(pool,heldId,randomUUID(),f.now),null);
 assert.equal(await f.source.readHeldExact(pool,heldId,position,f.now+5001),null);
 assert.equal((await pool.query("SELECT count(*)::int n FROM public.v13_production_intent WHERE kind='EXIT'")).rows[0].n,0,'source tests never create or send an order');
});
