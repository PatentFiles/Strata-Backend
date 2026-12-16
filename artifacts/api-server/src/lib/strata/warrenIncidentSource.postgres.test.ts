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
 return {account,source,feeds,open,close,get now(){return now;},get reads(){return {btc:btcReads,market:marketReads};},
  setBook:(kind:string)=>{bookKind=kind;},setThrottle:(value:boolean)=>{throttle=value;},
  tick:async(price:number,step=1000)=>{now+=step;btc=price;return source.capture(pool);}};
}
test('latest incident delayed DOWN at 52 cents remains valid; no Champion-fresh-cross requirement',async()=>{
 const f=await fixture();
 assert.equal(await f.tick(100001),null);
 assert.equal(await f.tick(99997),null);
 const id=await f.tick(99989);assert.ok(id);
 const source=await f.source.readExact(pool,id,f.now+1181);assert.ok(source);
 assert.equal(source.fresh_cross,false);assert.equal(source.signal,'SCOUT');assert.equal(source.entry_offer,.52);
 assert.equal(source.bot_strategy_id,bot);
 let marketReads=0;
 const exchange={mode:'SIMULATION',market:async()=>{marketReads++;throw Error('fixture_reached_market_gate');}} as unknown as Exchange;
 const executor=new ProductionExecutor(new ProductionLedger(pool,f.account),exchange,()=>f.now+1181);
 executor.bindIndependentSimulationSource(f.source);
 await assert.rejects(executor.prepareEntry(id),/fixture_reached_market_gate/);
 assert.equal(marketReads,1);
 const noIntents=await pool.query('SELECT count(*)::int n FROM v13_production_intent WHERE account_id=$1',[f.account]);
 assert.equal(noIntents.rows[0].n,0);
 // A new process cannot use this producer's seal. Reporting callback throws
 // are also unable to convert an invalid receipt into permission.
 const restart=DirectEntrySource.isolatedWarrenSimulation({accountId:f.account,ownerId:null},f.feeds,()=>f.now);
 const reasons:DirectSourceReadRefusal[]=[];
 assert.equal(await restart.readExact(pool,id,f.now,undefined,false,r=>{reasons.push(r);throw Error('observer');}),null);
 assert.deepEqual(reasons,['producer_seal_invalid']);
 const restartedExecutor=new ProductionExecutor(new ProductionLedger(pool,f.account),exchange,()=>f.now+1181);
 restartedExecutor.bindIndependentSimulationSource(restart);
 await assert.rejects(restartedExecutor.prepareEntry(id),/direct_entry_source_producer_seal_invalid/);
 assert.equal(marketReads,1);
});
test('source failures identify custody, integrity, missing row and expiry without mutating records',async()=>{
 const f=await fixture();await f.tick(100001);await f.tick(99997);const id=await f.tick(99989);assert.ok(id);
 const before=(await pool.query('SELECT evidence_bytes,evidence_sha256 FROM strata_direct_entry_source WHERE id=$1',[id])).rows[0];
 const errors:DirectSourceReadRefusal[]=[];
 const read=(db:typeof pool,at=f.now)=>f.source.readExact(db,id,at,undefined,false,r=>errors.push(r));
 const wrap=(change:(rows:any[])=>any[])=>({query:async(sql:string,args:unknown[])=>{
  const result=await pool.query(sql,args);
  return {...result,rows:sql.includes('SELECT s.*,a.owner_user_id')?change(result.rows):result.rows};
 }}) as typeof pool;
 assert.equal(await read(wrap(()=>[])),null);assert.equal(errors.pop(),'source_not_found');
 assert.equal(await read(wrap(rs=>rs.map(r=>({...r,evidence_sha256:'0'.repeat(64)})))),null);assert.equal(errors.pop(),'stored_evidence_invalid');
 assert.equal(await read(wrap(rs=>rs.map(r=>({...r,owner_id:randomUUID()})))),null);assert.equal(errors.pop(),'identity_or_qualification_invalid');
 assert.equal(await read(pool,f.now+5001),null);assert.equal(errors.pop(),'original_source_expired');
 assert.ok(await read(pool));assert.equal(errors.length,0);
 assert.deepEqual((await pool.query('SELECT evidence_bytes,evidence_sha256 FROM strata_direct_entry_source WHERE id=$1',[id])).rows[0],before);
});
test('one provider cooldown skips new BTC and market calls and resumes only after the original wait',async t=>{
 let mono=100000;t.mock.method(performance,'now',()=>mono);
 const f=await fixture();await f.tick(100001);f.setThrottle(true);
 assert.equal(await f.tick(99997),null);const initial=f.reads;
 for(let i=0;i<10;i++){mono+=1000;assert.equal(await f.tick(99989),null);}
 assert.deepEqual(f.reads,initial,'no redundant BTC subscriptions or market reads during cooldown');
 f.setThrottle(false);mono=129999;assert.equal(await f.tick(99989),null);assert.deepEqual(f.reads,initial);
 mono=130000;assert.equal(await f.tick(99989),null,'resume needs new consecutive observations');
 assert.equal(f.reads.market,initial.market+1);
 assert.equal(await f.tick(99988),null,'no fabricated cross from pre-cooldown history');
 assert.equal((await pool.query('SELECT count(*)::int n FROM strata_direct_entry_source WHERE account_id=$1',[f.account])).rows[0].n,0);
});
test('valid empty side means no liquidity; malformed opposite side still fails',async()=>{
 const f=await fixture();await f.tick(100001);await f.tick(99997);f.setBook('empty');
 assert.equal(await f.tick(99989),null);
 assert.equal((await pool.query('SELECT count(*)::int n FROM strata_direct_entry_source WHERE account_id=$1',[f.account])).rows[0].n,0);
 const bad=await fixture();await bad.tick(100001);await bad.tick(99997);bad.setBook('malformed');
 await assert.rejects(bad.tick(99989),/direct_entry_book_depth_invalid/);
});
test('elapsed window is a truthful PASS; malformed quote stays ERROR; original diagnostic clocks remain',()=>{
 const candidate={direction:'DOWN'} as WarrenCandidate;
 const priced={outcome:'ERROR',reason:'quote_or_source_evidence_invalid',quoteRefusal:'confirmation_window_expired'} as WarrenDecision;
 assert.deepEqual(warrenQuoteAudit(candidate,priced,.44,.57),{candidateOffer:.57,outcome:'PASS',reasonCode:'warren_confirmation_window_expired'});
 assert.equal(warrenQuoteAudit(candidate,{...priced,quoteRefusal:'market_mismatch'},.44,.57).outcome,'ERROR');
 const base={ownerId:'10000000-0000-4000-8000-000000000001',accountId:'fixture',releaseSha:'a'.repeat(40),observedAtMs:Date.UTC(2026,11,16),
 stage:'OBSERVATION' as const,botId:bot,outcome:'PASS' as const,reasonCode:'warren_confirmation_window_expired',
 facts:{warrenQuoteRefusalCode:'confirmation_window_expired',warrenConfirmationRemainingMs:-45,warrenQuoteSourceAgeMs:112,
  warrenQuoteReadElapsedMs:56}};
 const report=normalizeLiveDecision(base);assert.ok(report);assert.equal(report.facts.warrenConfirmationRemainingMs,-45);
 assert.equal(normalizeLiveDecision({...base,botId:V13_CHAMPION_PARAMETER_SET.id})!.facts.warrenQuoteRefusalCode,undefined);
 const liquidity=normalizeLiveDecision({...base,reasonCode:'warren_entry_liquidity_unavailable',
  facts:{bookYesBidLevelCount:0,bookNoBidLevelCount:253,bookMsToClose:5093}})!;
 assert.equal(liquidity.facts.bookNoBidLevelCount,253);
 const waiting=normalizeLiveDecision({...base,reasonCode:'warren_feed_cooldown',facts:{
  failureStage:'feed_read',failureFeedSource:'market',failureFeedCause:'none',failureFeedProvider:'kalshi',
  failureFeedEndpoint:'market_detail',failureFeedThrottlePhase:'local_cooldown',failureFeedCooldownRemainingMs:5077,
  failureFeedBtcPending:false,failureFeedMarketPending:false}})!;
 assert.equal(waiting.facts.failureFeedCooldownRemainingMs,5077);
 assert.equal(waiting.facts.failureFeedBtcPending,false);
});
