import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID,generateKeyPairSync} from 'node:crypto';
import {dedicatedSignerFingerprint} from './commissioning';
import {readFileSync} from 'node:fs';
import {pool,type Pool} from '@workspace/db';
import {digest,type Fill,type Snapshot,type Request} from '../v13-production/types';
import {feeTermsDigest} from '../warren-value/v3/fees';
import {STRIKE_WARREN_BOT,STRIKE_WARREN_BOT_HASH,warrenCatalogFingerprint} from '../strategies/warrenStrikeIdentity';
import {PARAMETER_HASH as ACTIVE_STRIKE_PARAMETER_HASH} from '../strike/v4/spec';
import {commitStrikeFeeRecovery,recoverStrikeExitFeeHold,STRIKE_EXIT_FEE_HOLD} from './ownerStrikeFeeRecovery';
import {proveStrikeFeeReserveDefect} from './strikeFeeRecoveryEvidence';
import {collectCommissioningCashEvidence,OWNER_SIGNED_PROOF_ACCOUNT_SQL,type MatchingCommissioningEvidence} from './ownerSignedExchangeReleaseProof';
import {readNeverPostedReleaseHistory} from './neverPostedReleaseHistory';
import {withOwnerArmFence,cancelOwnerArmInTransaction,type OwnerArmFence} from './ownerArmContext';
import type {OwnerArmScope} from './ownerArmScope';

const owner='11111111-1111-4111-8111-111111111111',other='22222222-2222-4222-8222-222222222222';
const material={keyId:'fixture',privateKey:generateKeyPairSync('rsa',{modulusLength:2048}).privateKey.export({type:'pkcs8',format:'pem'}).toString()};
const key=dedicatedSignerFingerprint(material.keyId,material.privateKey)!;
const account='fee-account',fee='c'.repeat(64),policy='d'.repeat(64),sha='e'.repeat(40);
const rewrite=(s:string)=>s.replaceAll('public.','fee_public.').replaceAll('private.','fee_private.')
 .replace(/(?<![.\w])v13_production_(account|intent|event|position|observation)\b/g,'fee_public.v13_production_$1');
const db={query:(s:string,p?:unknown[])=>pool.query(rewrite(s),p),connect:async()=>{
 const c=await pool.connect();return {query:(s:string,p?:unknown[])=>c.query(rewrite(s),p),release:(e?:Error)=>c.release(e)};
}} as unknown as Pool;
let snapshot:Snapshot,scope:OwnerArmScope,fence:OwnerArmFence;
let parentId:string,exitId:string;
async function setup(){
 await pool.query('DROP SCHEMA IF EXISTS fee_private CASCADE; DROP SCHEMA IF EXISTS fee_public CASCADE; CREATE SCHEMA fee_public; CREATE SCHEMA fee_private');
 for(const name of ['account','intent','position','event','observation'])
  await pool.query('CREATE TABLE fee_public.v13_production_'+name+' (LIKE public.v13_production_'+name+' INCLUDING ALL)');
 await pool.query('CREATE TABLE fee_public.v13_live_money_policy (LIKE public.v13_live_money_policy INCLUDING ALL)');
 await db.query(`ALTER TABLE public.v13_production_account ADD COLUMN IF NOT EXISTS owner_control_epoch bigint NOT NULL DEFAULT 1;
  CREATE TABLE public.strata_configured_stake(execution_account_id text PRIMARY KEY,configured_stake_cents int);
  CREATE TABLE public.financial_accounts(id uuid PRIMARY KEY,user_id uuid,provider text);
  CREATE TABLE private.provider_connections(id uuid PRIMARY KEY,financial_account_id uuid);
  CREATE TABLE private.kalshi_connection_credentials(owner_user_id uuid,financial_account_id uuid,provider_connection_id uuid,
   role text,revoked_at timestamptz,verified_at timestamptz,verification_reason text,key_fingerprint text,vault_secret_id uuid);
  CREATE TABLE private.kalshi_account_worker_lease(execution_account_id text PRIMARY KEY,owner_user_id uuid,
   state text,arm_requested boolean,account_kill boolean,fencing_token bigint,holder_id text);
  CREATE TABLE private.strata_owner_bot_selection(execution_account_id text PRIMARY KEY,owner_user_id uuid,bot_id text,bot_fingerprint text,revision bigint);
  CREATE TABLE private.strata_owner_arm_attempt(request_id uuid PRIMARY KEY,owner_user_id uuid,execution_account_id text,
   control_epoch bigint,release_commit_sha text,state text,expires_at timestamptz,
   final_key_fingerprint text,final_fee_digest text,final_policy_hash text,final_stake_cents int);
  CREATE TABLE private.strata_emergency_exit_reservations(execution_account_id text,state text);
`);
 await db.query(readFileSync('../../supabase/migrations/20261228203000_strike_live_entry_source.sql','utf8'));
 await db.query(`INSERT INTO public.v13_live_money_policy(id,version,state,strategy_version,strategy_parameter_set_id,strategy_parameter_hash,
  champion_selection_review_id,champion_selection_evidence_hash,champion_selected_by,champion_selected_at,
  capital_limit_cents,max_entry_stake_cents,max_entry_all_in_cents,max_open_positions,max_daily_loss_cents,max_total_loss_cents,
  max_quote_age_ms,max_fee_evidence_age_ms,fee_policy_version,fee_source_url,fee_formula_version,created_by,approved_by,approved_at,policy_hash,execution_account_id)
  VALUES('fee-policy',1,'APPROVED','V1.3','v13-champion-2-c52-confirm53','314e7b49f5cd9782175dbb88fb7a05bbf80bb4c5e1458d0d48a15348b35f6161',
  'fixture',$1,$2,now(),10000,2000,2000,1,1000,2000,15000,15000,'fixture','https://invalid.test/fees','fixture',$2,$2,now(),$3,$4)`,
  ['a'.repeat(64),owner,policy,account]);
 const fa=randomUUID(),pc=randomUUID(),vault=randomUUID();
 await db.query(`INSERT INTO public.v13_production_account(id,owner_user_id,policy_id,subaccount,exchange_index,key_fingerprint,
  commissioning_digest,minimum_exit_micros,fee_artifact_digest,cash_precision_verified,commissioned,kill_switch,execution_enabled,
  cash_micros,initial_cash_micros,blocked_reason,kalshi_connection_id)
  VALUES($1,$2,'fee-policy',1,2,$3,$4,10000,$4,true,true,true,false,49664700,50000000,$5,$6)`,[account,owner,key,fee,STRIKE_EXIT_FEE_HOLD,fa]);
 await db.query('INSERT INTO public.strata_configured_stake VALUES($1,2000)',[account]);
 await db.query("INSERT INTO public.financial_accounts VALUES($1,$2,'kalshi')",[fa,owner]);
 await db.query('INSERT INTO private.provider_connections VALUES($1,$2)',[pc,fa]);
 await db.query("INSERT INTO private.kalshi_connection_credentials VALUES($1,$2,$3,'restricted_execution',NULL,now(),'credential_verified',$4,$5)",[owner,fa,pc,key,vault]);
 await db.query("INSERT INTO private.kalshi_account_worker_lease VALUES($1,$2,'released',false,false,1,'fixture')",[account,owner]);
 await db.query('INSERT INTO private.strata_owner_bot_selection VALUES($1,$2,$3,$4,7)',[account,owner,STRIKE_WARREN_BOT,STRIKE_WARREN_BOT_HASH]);
 fence={ownerId:owner,accountId:account,requestId:randomUUID(),epoch:'1',sha,phase:'PREPARING'};
 await db.query("INSERT INTO private.strata_owner_arm_attempt VALUES($1,$2,$3,1,$4,'PREPARING',clock_timestamp()+interval '5 minutes')",[fence.requestId,owner,account,sha]);
 const limits={capital_limit_cents:10000,max_entry_stake_cents:2000,max_entry_all_in_cents:2000,max_daily_loss_cents:1000,max_total_loss_cents:2000,max_open_positions:1,max_quote_age_ms:15000,max_fee_evidence_age_ms:15000};
 scope={ownerId:owner,accountId:account,releaseSha:sha,policyId:'fee-policy',policyHash:policy,policyVersion:1,
  botId:STRIKE_WARREN_BOT,botRevision:8,botSpecHash:STRIKE_WARREN_BOT_HASH,controlEpoch:'0',initialLeaseRequired:false,
  stakeCents:2000,feeDigest:fee,feeSource:'https://invalid.test/fees',feeVersion:'fixture',fingerprint:key,
  minimumExitMicros:10000,limits,scopeDigest:'a'.repeat(64),recoveryReason:STRIKE_EXIT_FEE_HOLD,recoveryBotRevision:7};
 const at=Date.now(),market='KXBTC15M-26DEC281745-45',oldPolicy='9'.repeat(64),binding='8'.repeat(64);
 const terms={version:'WV3_FEE_EVIDENCE' as const,market,accountBinding:binding,verifiedAtMs:at-1000,validUntilMs:at+4000,
  scheduleDigest:fee,marketMetadataDigest:fee,precision:'DIRECT_0_0001' as const,makerRatePpm:0,takerRatePpm:70000,settlementFeeMicrosPerHundredth:'0'};
 const fees={...terms,termsDigest:feeTermsDigest(terms)};
 const oldScope={policyHash:oldPolicy,accountBinding:binding},parameterHash='7'.repeat(64);
 parentId=randomUUID();exitId=randomUUID();
 const entryIntent={action:'BUY',side:'NO',market,priceMicros:770000,centicontracts:600,decisionAtMs:at-900,decisionDigest:'6'.repeat(64)};
 const exitIntent={...entryIntent,action:'SELL',priceMicros:740000,decisionAtMs:at-400};
 const base={strategyId:'strike-quantitative-v4',version:'4.1.0',parameterHash,scope:oldScope};
 const original={...base,intent:entryIntent,fees};
 await db.query('INSERT INTO private.strata_strike_v4_live_source(id,execution_account_id,owner_user_id,market_ticker,decision_digest,evidence_digest,original_evidence,observed_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8)',[parentId,account,owner,market,entryIntent.decisionDigest,digest(original),original,new Date(entryIntent.decisionAtMs)]);
 const requests:Request[]=[];
 for(const [id,intent,kind] of [[parentId,entryIntent,'ENTRY'],[exitId,exitIntent,'EXIT']] as const){
  const common={market,side:'NO' as const,limitMicros:intent.priceMicros,timeInForce:'IOC' as const,clientOrderId:'v13p-'+id};
  const request:Request=kind==='ENTRY'
   ? {...common,action:'BUY',reduceOnly:false,contracts:6}
   : {...common,action:'SELL',reduceOnly:true,quantityVersion:'EXIT_HUNDREDTHS_V1',quantityHundredths:'600'};
  const decision={...base,intent};
  const capability=digest({id,request,decision,policyHash:oldPolicy,fee:fees.termsDigest});
  await db.query(`INSERT INTO public.v13_production_intent(id,account_id,kind,parent_id,strike_source_id,crossing_key,market,side,state,request,decision,
   policy_hash,fee_fingerprint,capability_digest,client_order_id,exchange_order_id,reserved_micros,exit_fee_micros,filled_hundredths,terminal)
   VALUES($1,$2,$3,$4,$5,CASE WHEN $3='ENTRY' THEN $1 ELSE NULL END,$6,'NO','TERMINAL',$7,$8,$9,$10,$11,$12,$13,0,$14,600,true)`,
   [id,account,kind,kind==='EXIT'?parentId:null,kind==='ENTRY'?parentId:null,market,request,decision,oldPolicy,fees.termsDigest,capability,request.clientOrderId,'order-'+id,kind==='ENTRY'?60000:0]);
  requests.push(request);
 }
 const buy:Fill={id:'buy',orderId:'order-'+parentId,clientOrderId:'v13p-'+parentId,market,side:'NO',action:'BUY',
  quantityHundredths:'600',priceMicros:770000,grossMicros:'4620000',feeMicros:'74400',occurredAtMs:at-800};
 const sell:Fill={...buy,id:'sell',orderId:'order-'+exitId,clientOrderId:'v13p-'+exitId,action:'SELL',priceMicros:740000,
  grossMicros:'4440000',feeMicros:'80900',occurredAtMs:at-300};
 for(const [f,id,cash,pnl] of [[buy,parentId,'-4694400','0'],[sell,exitId,'4359100','-335300']] as const)
  await db.query("INSERT INTO public.v13_production_event(account_id,event_id,intent_id,kind,digest,payload,cash_delta_micros,pnl_micros,occurred_at) VALUES($1,$2,$3,'FILL',$4,$5,$6,$7,$8)",[account,'fill:'+f.id,id,digest(f),f,cash,pnl,new Date(f.occurredAtMs)]);
 await db.query('INSERT INTO public.v13_production_position(id,account_id,market,side,quantity_hundredths,basis_micros,realized_pnl_micros) VALUES($1,$2,$3,\'NO\',0,0,-335300)',[parentId,account,market]);
 snapshot={identity:{subaccount:1,exchangeIndex:2,keyFingerprint:key},observedAtMs:at,authenticated:true,complete:true,
  historyFromMs:0,cashMicros:'49664700',cashExact:true,unexplainedCashActivity:false,positions:[],settlements:[],fills:[buy,sell],
  orders:requests.map(r=>({request:r,orderId:'order-'+r.clientOrderId.slice(5),filledHundredths:'600',terminal:true}))};
}
async function evidence():Promise<MatchingCommissioningEvidence>{
 const history=await readNeverPostedReleaseHistory(db,account,false,{expiredExitOwnerId:owner,batchDischargeEvidence:true});
 const a=(await db.query(OWNER_SIGNED_PROOF_ACCOUNT_SQL,[owner])).rows[0]!;
 return {account:a,snapshot:structuredClone(snapshot),historyDigest:history.historyDigest,initialFundingCandidate:false,
  feeds:{ok:true,observedAtMs:snapshot.observedAtMs,historicalCoverageComplete:true,cashMicros:snapshot.cashMicros,orders:[],fills:[],settlements:[],positions:[]}};
}
test('native STRIKE ARM recovery preserves the new $20 policy and every financial record',async t=>{
 assert.ok(process.env.V13_DISPOSABLE_DATABASE_URL,'disposable cluster required');
 process.env.STRATA_ECONOMIC_EXIT_FINALITY_ENABLED='false';
 try{
  await t.test('ARM collector admits the real catalog identity and exact stopped fee hold only inside the owner request',async()=>{
   assert.equal(STRIKE_WARREN_BOT_HASH,warrenCatalogFingerprint(STRIKE_WARREN_BOT,'unused','unused'));
   assert.notEqual(STRIKE_WARREN_BOT_HASH,digest(STRIKE_WARREN_BOT),'a bot-name digest is not a saved selection');
   assert.notEqual(STRIKE_WARREN_BOT_HASH,ACTIVE_STRIKE_PARAMETER_HASH,'runtime releases retain the saved catalog identity');
   await setup();
   const collect:typeof collectCommissioningCashEvidence=(id,deps={})=>collectCommissioningCashEvidence(id,{
    ...deps,db,material:async()=>material,
    read:async(_material,at)=>({ok:true,historicalCoverageComplete:true,observedAtMs:at,
     cashMicros:snapshot.cashMicros,orders:[],fills:[],positions:[],settlements:[]}),
    map:(venue,feed)=>({...structuredClone(snapshot),identity:venue,observedAtMs:feed.observedAtMs})});
   assert.equal((await collect(owner,{recoverStrikeFeeHold:true})).proof.ok,false,'GET cannot authorize held recovery');
   const recovered=await withOwnerArmFence(fence,()=>recoverStrikeExitFeeHold(scope,{db,collect}));
   assert.equal(recovered.stakeCents,2000);assert.equal(recovered.workerStarted,false);
   assert.equal((await db.query('SELECT blocked_reason FROM public.v13_production_account')).rows[0]!.blocked_reason,null);
  });
  await t.test('signed completed exit clears only the explained hold, stays disarmed, replay refuses',async()=>{
   await setup();const proof=await evidence();
   const before=(await db.query('SELECT * FROM public.v13_production_event ORDER BY event_id')).rows;
   const result=await withOwnerArmFence(fence,()=>commitStrikeFeeRecovery(scope,proof,db));
   assert.equal(result.stakeCents,2000);assert.equal(result.workerStarted,false);
   const a=(await db.query('SELECT * FROM public.v13_production_account WHERE id=$1',[account])).rows[0]!;
   assert.equal(a.blocked_reason,null);assert.equal(a.cash_micros,'49664700');assert.equal(a.reserved_micros,'0');
   assert.equal(a.execution_enabled,false);assert.equal(a.kill_switch,true);assert.equal(a.policy_id,'fee-policy');
   assert.deepEqual((await db.query('SELECT * FROM public.v13_production_event ORDER BY event_id')).rows,before);
   assert.equal((await db.query('SELECT configured_stake_cents FROM public.strata_configured_stake')).rows[0]!.configured_stake_cents,2000);
   assert.equal((await db.query("SELECT * FROM public.v13_production_observation WHERE kind='OWNER_ARM_STRIKE_FEE_RESERVE_RECOVERY'")).rows.length,1);
   await assert.rejects(withOwnerArmFence(fence,()=>commitStrikeFeeRecovery(scope,proof,db)),/account_changed/);
  });
  await t.test('STOP wins during signed collection; stale preparation cannot clear the hold',async()=>{
   await setup();const proof=await evidence();await cancelOwnerArmInTransaction(db,owner);
   await assert.rejects(withOwnerArmFence(fence,()=>commitStrikeFeeRecovery(scope,proof,db)),/owner_arm_interrupted/);
   assert.equal((await db.query('SELECT blocked_reason FROM public.v13_production_account')).rows[0]!.blocked_reason,STRIKE_EXIT_FEE_HOLD);
  });
  await t.test('cross-owner requests, absent ARM and changed saved stake all refuse',async()=>{
   await setup();const proof=await evidence();
   await assert.rejects(commitStrikeFeeRecovery(scope,proof,db),/explicit_arm_required/);
   await assert.rejects(withOwnerArmFence(fence,()=>commitStrikeFeeRecovery({...scope,ownerId:other},proof,db)),/explicit_arm_required/);
   await db.query('UPDATE public.strata_configured_stake SET configured_stake_cents=500');
   await assert.rejects(withOwnerArmFence(fence,()=>commitStrikeFeeRecovery(scope,proof,db)),/saved_terms_changed/);
  });
  // Reject identity substitutions independently of the successful catalog case.
  // The previous fixture used the same bot-name digest as the faulty validator,
  // hiding the production mismatch instead of exercising the catalog contract.
  for(const [name,change] of [
   ['bot-name digest',async()=>{await db.query('UPDATE private.strata_owner_bot_selection SET bot_fingerprint=$1',[digest(STRIKE_WARREN_BOT)]);}],
   ['active runtime hash',async()=>{await db.query('UPDATE private.strata_owner_bot_selection SET bot_fingerprint=$1',[ACTIVE_STRIKE_PARAMETER_HASH]);}],
   ['different saved bot',async()=>{await db.query("UPDATE private.strata_owner_bot_selection SET bot_id='v13-champion-2-c52-confirm53'");}],
   ['changed selection revision',async()=>{await db.query('UPDATE private.strata_owner_bot_selection SET revision=revision+1');}],
   ['changed reviewed identity',async()=>{scope={...scope,botSpecHash:digest(STRIKE_WARREN_BOT)};}],
   ['changed approved policy',async()=>{await db.query('UPDATE public.v13_live_money_policy SET policy_hash=$1',['a'.repeat(64)]);}],
   ['changed all-in limit',async()=>{await db.query('UPDATE public.v13_live_money_policy SET max_entry_all_in_cents=2001');}]
  ] as const)await t.test(name+' cannot authorize recovery of the saved selection',async()=>{
   await setup();const proof=await evidence();await change();
   await assert.rejects(withOwnerArmFence(fence,()=>commitStrikeFeeRecovery(scope,proof,db)),/owner_arm_fee_recovery_saved_terms_changed/);
   const a=(await db.query('SELECT blocked_reason,cash_micros,reserved_micros FROM public.v13_production_account')).rows[0]!;
   assert.equal(a.blocked_reason,STRIKE_EXIT_FEE_HOLD);assert.equal(a.cash_micros,'49664700');assert.equal(a.reserved_micros,'0');
   assert.equal((await db.query('SELECT * FROM public.v13_production_observation')).rows.length,0);
  });
  for(const [name,change] of [
   ['cash mismatch',(e:MatchingCommissioningEvidence)=>{e.snapshot.cashMicros='50000000';}],
   ['missing signed fill',(e:MatchingCommissioningEvidence)=>{e.snapshot.fills.pop();}],
   ['open venue position',(e:MatchingCommissioningEvidence)=>{e.snapshot.positions=[{market:snapshot.orders[0]!.request.market,side:'NO',quantityHundredths:'100'}];}],
   ['incomplete archival history',(e:MatchingCommissioningEvidence)=>{e.feeds.historicalCoverageComplete=false;}],
   ['expired snapshot',(e:MatchingCommissioningEvidence)=>{e.snapshot.observedAtMs-=16000;}]
  ] as const)await t.test(name+' retains the hold and writes no audit',async()=>{
   await setup();const proof=await evidence();change(proof);
   await assert.rejects(withOwnerArmFence(fence,()=>commitStrikeFeeRecovery(scope,proof,db)));
   assert.equal((await db.query('SELECT blocked_reason FROM public.v13_production_account')).rows[0]!.blocked_reason,STRIKE_EXIT_FEE_HOLD);
   assert.equal((await db.query('SELECT * FROM public.v13_production_observation')).rows.length,0);
  });
  await t.test('other holds and genuine above-schedule fees cannot use this recovery',async()=>{
   await setup();const proof=await evidence();
   await db.query("UPDATE public.v13_production_account SET blocked_reason='cash_mismatch'");
   await assert.rejects(withOwnerArmFence(fence,()=>commitStrikeFeeRecovery(scope,proof,db)),/account_changed/);
   const history=(await db.query('SELECT * FROM public.v13_production_intent')).rows;
   const sources=(await db.query('SELECT * FROM private.strata_strike_v4_live_source')).rows;
   const bad=structuredClone(snapshot);bad.fills[1]!.feeMicros='1000000';
   assert.throws(()=>proveStrikeFeeReserveDefect(owner,account,history,sources,bad),/defect_not_proven/);
   sources[0]!.owner_user_id=other;
   assert.throws(()=>proveStrikeFeeReserveDefect(owner,account,history,sources,snapshot),/defect_not_proven/);
  });
 }finally{await pool.query('DROP SCHEMA IF EXISTS fee_private CASCADE;DROP SCHEMA IF EXISTS fee_public CASCADE');await pool.end();}
});
