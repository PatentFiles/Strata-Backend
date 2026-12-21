import {waitForFixtureElapsed} from './fixtureElapsedWait.fixture';
import {WARREN_BOT,WARREN_BOT_HASH} from '../strategies/warrenBotIdentity';
import {logger as incidentLogger} from "../logger";
import * as protectiveAdvisoryReadHooks from "./ownerFeeEmergencyExitRead";
import {normalizeLiveDecision,writeLiveDecisionBatch} from '../v13-production/liveDecisionAnalytics';
import {economicExitNotDischarged} from "./economicExitDischargeScope";
import {AsyncLocalStorage} from 'node:async_hooks';
import {FinalPublicMetadataPhases} from './finalPublicMetadataPhases';
import {AccountScopedExchange} from './accountProductionSession';
import {processCommittedPublicMetadata} from './committedPublicMetadata';
import {HISTORICAL_BASELINE_ID,HISTORICAL_BASELINE_SHA256,HISTORICAL_FEE_VERSION,HISTORICAL_SOURCE_KIND,HISTORICAL_MODEL_CONFIRM} from './historicalOwnerFeeBaseline';
import {checkCombinedDatabase,checkIndependentAccount} from './directNativeCombined.fixture';
import {nativeOwner} from '../../direct-review/pair.fixture';
import {encodeProductionOrder} from "../v13-production/transport";
import {issueDisposableOwnerDecision,primeDisposableOwner} from '../../direct-review/ownedNative.fixture';
import {policyDigest as directPolicyDigest} from './directRoundingReviewEvidence';
import {ProductionLedger} from '../v13-production/ledger';
import {ProductionExecutor} from '../v13-production/executor';
import {openDecisionBrtiConnection} from '../brtiDecisionPublisher';
import {parseKalshiFastBrtiTick} from '../cfBenchmarksFastReference';
import {DirectEntrySource,type V2RecrossProducerWitness} from '../v13-production/directEntrySource';
import {recordVerifiedRecrossSourceV2} from '../v13-production/verifiedTerminalZeroRecrossSourceV2';
import {getScopedKalshiJson} from '../kalshiAccountClient';
import {readFileSync,writeFileSync} from 'node:fs';
import {V13_ENTRY_POLICY_VERSION} from '@workspace/v13-strategy';
import {createOwnerUnknownRecoveryService,OWNER_UNKNOWN_PROTECTION_ACKNOWLEDGMENT,OWNER_UNKNOWN_NEW_ATTEMPT_CONFIRMATION} from './ownerUnknownRecoveryService';
import {OWNER_UNKNOWN_ACCOUNTING_CONFIRMATION} from './ownerUnknownRecoveryPlan';
import {economicSettlementFixture} from './ownerEconomicSettlementFixture';
import {proveEconomicSettlement,economicSettlementPlan} from './ownerEconomicSettlementProof';
import {commitEconomicSettlement} from './ownerEconomicSettlementCommit';
import {proveEconomicDischarge} from './economicExitDischargeEvidence';
import {commitEconomicDischarge} from './economicExitDischargeCommit';
import {pinOwnerProtectiveHistory} from "./ownerProtectiveHistoryPreviewPin";
import assert from 'node:assert/strict';
import {localSignedRecorder} from './localSignedRecorder.fixture';
import {generateKeyPairSync,createPublicKey,verify,constants,randomUUID} from 'node:crypto';
import {pool,type Pool} from '@workspace/db';
import {installRestrictedProtectiveRuntime,assertRestrictedAuthority,assertRestrictedOutcome,restrictedRuntimeDiagnostics,beginRestrictedRuntimeDiagnostics} from './restrictedProtectiveRuntime.fixture';
import {V13_CHAMPION_PARAMETER_SET,V13_CHAMPION_PARAMETER_HASH} from '@workspace/v13-strategy';
import {digest,type Request,type Snapshot} from '../v13-production/types';
import {stageTerminalZeroCandidate} from '../v13-production/terminalZeroDurableReviewCandidate';
import {inspectTerminalZeroUnderWorkerLock} from '../v13-production/terminalZeroLockedShadow.fixture';
import {inspectFreshCommittedTerminalZero} from '../v13-production/terminalZeroVenueBoundary.fixture';
import {reconciliationObservation} from '../v13-production/reconciliationObservation';
import {conservativeExitFeeMicros} from '../v13-production/fractionalExitFee';
import {maximumExitFeePerContractMicros} from '../microLiveEntryFees';
import {decodePolicy} from '../v13-production/ledger';
import {independentLiveRolloutAllowed,qualifyPublicIndependentLiveScope} from '../v13-production/liveEntryContainment';
import {CLASS_IOC_V2,CLASS_SET,CLASS_HASH,matchesClassTerms,matchesClassPolicy} from '../v13ClassIocTerms';
import {cashRiskFeeFingerprint,cashRiskModelFingerprint,validEntryCashRisk} from '../v13EntryCashRisk';
import {bindClassCeiling} from './bindClassCeiling';
import {computeV13LiveMoneyPolicyHash} from '../v13LiveMoneyRisk';
import {dedicatedSignerFingerprint} from './commissioning';
import {createProductionPersonalSession,type PersonalSessionControl} from './personalExecutionSupervisor';
import {activatePaperFreeApiRuntime} from './deployedGitSha';
import {PERSONAL_KALSHI_HOST,personalAccountSnapshot,readOwnedKalshiFeeds} from './personalExchangeRead';
import {readOwnedSelfServiceScope} from './ownerSelfServiceEligibility';
import {createUnknownEntryHeldFence} from './unknownEntryHeldFence';
import {OWNER_STALE_LEASE_CONFIRMATION,recoverOwnerStaleLease} from './ownerStaleLeaseRecovery';
import {createDatabaseUserScopePort} from './userScopeDatabase';
import {readExactEmergencyFeeEvidence} from './ownerFeeEmergencyExitMarket';
import {probeCurrentKalshiFeeApi} from './twoSourceFeeEvidence';
import {preparePdfFreeApiFeePolicyReview} from './apiFeePolicyReviewCandidate';
import {API_SOURCE_POLICY_VERSION,API_SOURCE_FORMULA_VERSION} from './apiFeeSourceStage';
import {PDF_FREE_API_RATE_REVIEW_DECISION_SHA256,PDF_FREE_RATE_REVIEW_VECTOR_VERSION} from './apiFeeRateReference';
import {backendRole,installFullRecoverySchema} from './ownerUnknownRecoverySchema.fixture';
import {installCombinedPlatformShape,installCombinedRestrictedRuntime,assertCombinedAuthority,seedCombinedStanding,combinedHumanSnapshot,observeCombinedStatements} from './restrictedCombinedRuntime.fixture';

// Full real supervisor/native-ledger integration. Only external Vault storage
// and HTTP responses are fixture data. No executor, policy, reserve, dispatcher,
// outcome, scheduler or authority validator is replaced. No EXIT row is seeded.
// All approval records are SYNTHETIC and exist only in the pinned disposable DB.
const url=process.env.V13_DISPOSABLE_DATABASE_URL;
assert.ok(url&&url===process.env.DATABASE_URL&&/^postgresql:\/\/v13_test@127\.0\.0\.1:\d+\/v13_disposable_\d+$/.test(url));
// Match the workspace DB package's installed native driver; the API does not
// directly depend on pg. No alternative driver or connection fallback.
const NativePool=pool.constructor as new(config:{connectionString:string;max:number})=>Pool;
const db=pool,owner='11111111-1111-4111-8111-111111111111',target='22222222-2222-4222-8222-222222222222';
const financial='33333333-3333-4333-8333-333333333333',provider='44444444-4444-4444-8444-444444444444';
const secret='55555555-5555-4555-8555-555555555555',credential='66666666-6666-4666-8666-666666666666';
const reviewer='77777777-7777-4777-8777-777777777777',grant='88888888-8888-4888-8888-888888888888';
const account=nativeOwner?.accountId??'full-schema-synthetic',hash='a'.repeat(64),sha=process.env.STRATA_COMBINED_FIXTURE_SHA??'a'.repeat(40);
const material=nativeOwner?.execution??{keyId:'offline-supervisor-only',privateKey:generateKeyPairSync('rsa',{modulusLength:2048}).privateKey.export({type:'pkcs8',format:'pem'}).toString()};
const fingerprint=dedicatedSignerFingerprint(material.keyId,material.privateKey)!;
const sourceUrl='strata-api-reviewed://kxbtc15m/'+grant;
const request:Request={market:'KXBTC15M-SYNTHETIC',side:'NO',action:'BUY',contracts:3,limitMicros:430000,timeInForce:'IOC',reduceOnly:false,clientOrderId:`v13p-${target}`};
let policy='full-schema-policy',policyHash=hash;
const pause=(ms:number)=>new Promise<void>(r=>setTimeout(r,ms));
async function until(check:()=>Promise<boolean>,diagnostic:()=>Promise<unknown>,timeout=20000){
 const end=Date.now()+timeout;
 while(!await check()){if(Date.now()>end)assert.fail('native supervisor timeout: '+JSON.stringify(await diagnostic()));await pause(25);}
}
async function reset(artifact:string,db:Pool=pool){
 await db.query("UPDATE public.live_execution_config SET mode='V13_PRODUCTION',live_execution_enabled=true,manual_kill_switch=false WHERE id='singleton'");
 // Fresh disposable cluster only. TRUNCATE is fixture reset, not a recovery path.
 await db.query('TRUNCATE vault.decrypted_secrets,private.strata_protective_exit_release CASCADE');
 await db.query(`TRUNCATE public.v13_production_account,public.v13_live_money_policy,
  public.financial_accounts,auth.users,vault.secrets,public.forward_test_evaluations CASCADE`);
 await db.query('INSERT INTO auth.users(id,email,email_confirmed_at) VALUES($1,\'owner@example.invalid\',now())',[owner]);
 await db.query('INSERT INTO vault.secrets(id) VALUES($1)',[secret]);
 await db.query('INSERT INTO public.financial_accounts(id,user_id,provider) VALUES($1,$2,\'kalshi\')',[financial,owner]);
 await db.query('INSERT INTO private.provider_connections(id,financial_account_id) VALUES($1,$2)',[provider,financial]);
 await db.query(`INSERT INTO private.kalshi_connection_credentials(id,owner_user_id,financial_account_id,
  provider_connection_id,role,vault_secret_id,key_fingerprint,verified_at,verification_reason)
  VALUES($1,$2,$3,$4,'restricted_execution',$5,$6,now(),'credential_verified')`,[credential,owner,financial,provider,secret,fingerprint]);
 await db.query(`INSERT INTO public.v13_production_account(id,owner_user_id,kalshi_connection_id,subaccount,
  exchange_index,key_fingerprint,cash_micros,reserved_micros,initial_cash_micros,revision,blocked_reason)
  VALUES($1,$2,$3,1,2,$4,25000000,0,25000000,0,NULL)`,[account,owner,financial,fingerprint]);
 await db.query(`INSERT INTO public.v13_live_money_policy(id,version,state,execution_account_id,created_by,
  champion_selection_review_id,champion_selection_evidence_hash,champion_selected_by,champion_selected_at,
  capital_limit_cents,max_entry_stake_cents,max_entry_all_in_cents,max_daily_loss_cents,max_total_loss_cents,
  max_quote_age_ms,max_fee_evidence_age_ms,fee_policy_version,fee_source_url,fee_formula_version,
  approved_by,approved_at,policy_hash)
  VALUES($1,1,'APPROVED',$2,$3,'offline-review',$4,$3,now(),2500,500,600,500,500,
   5000,5000,$5,$6,$7,$3,now(),$4)`,[policy,account,owner,hash,API_SOURCE_POLICY_VERSION,sourceUrl,API_SOURCE_FORMULA_VERSION]);
 await db.query(`UPDATE public.v13_production_account SET policy_id=$2,commissioning_digest=$3,
  minimum_exit_micros=400000,fee_artifact_digest=$4,reconciled_at=clock_timestamp(),commissioned=true,cash_precision_verified=true,kill_switch=false,execution_enabled=true WHERE id=$1`,[account,policy,hash,artifact]);

 const row=(await db.query('SELECT * FROM public.v13_live_money_policy WHERE id=$1',[policy])).rows[0];
 policyHash=computeV13LiveMoneyPolicyHash(decodePolicy(row));
 await db.query('UPDATE public.v13_live_money_policy SET policy_hash=$2 WHERE id=$1',[policy,policyHash]);
 await db.query(`INSERT INTO strata_configured_stake(id,execution_account_id,configured_stake_cents,revision,updated_at)
  VALUES($1,$1,200,1,clock_timestamp())`,[account]);
 await db.query("INSERT INTO auth.users(id,email,email_confirmed_at) VALUES($1,'reviewer@example.invalid',clock_timestamp())",[reviewer]);
 await db.query('DELETE FROM private.role_assignments');
 await db.query("INSERT INTO private.role_assignments VALUES('reviewer@example.invalid','ADMIN')");
 if(!process.env.STRATA_FIXTURE_FEE_WINDOW){
 const reviewed=new Date(Date.now()-30000),issued=new Date(Date.now()-20000),consented=new Date(Date.now()-10000);
 await db.query(`INSERT INTO private.strata_api_fee_rate_reviews(owner_user_id,reviewer_user_id,rate_decision_digest,
  fee_model_version,confirmation,review_note,verified_rate_source,signed_at,expires_at)
  VALUES($1,$2,$3,$4,'I_INDEPENDENTLY_APPROVE_STRATA_API_FEE_RATE_MODEL_V1',$5,'kalshi_official_fee_publication',$6,$7)`,
  [owner,reviewer,PDF_FREE_API_RATE_REVIEW_DECISION_SHA256,PDF_FREE_RATE_REVIEW_VECTOR_VERSION,
   'SYNTHETIC DISPOSABLE TEST ONLY. This is not a human approval or a production fee review. '.repeat(2),reviewed,new Date(Date.now()+3600000)]);
 await db.query(`INSERT INTO private.strata_api_fee_source_grants(grant_id,owner_user_id,issuer_admin_id,rate_decision_digest,
  fee_model_version,authorized_stages,confirmation,issued_at,expires_at)
  VALUES($1,$2,$3,$4,$5,ARRAY['STEP_9','STEP_11','ORDER_ENTRY'],'ISSUE_REVIEWED_API_FEE_POLICY_GRANT_V1',$6,$7)`,
  [grant,owner,reviewer,PDF_FREE_API_RATE_REVIEW_DECISION_SHA256,PDF_FREE_RATE_REVIEW_VECTOR_VERSION,issued,new Date(Date.now()+600000)]);
 await db.query(`INSERT INTO private.strata_api_fee_owner_consents(grant_id,owner_user_id,confirmation,confirmed_at)
  VALUES($1,$2,'CONFIRM_REVIEWED_API_FEE_SOURCE_V1',$3)`,[grant,owner,consented]);
 const qualification=randomUUID();
 await db.query(`INSERT INTO private.strata_protective_release_qualification(qualification_id,release_commit_sha,owner_user_id,execution_account_id,evidence_digest)
  VALUES($1,$2,$3,$4,$5)`,[qualification,sha,owner,account,hash]);
 await db.query(`INSERT INTO private.strata_owner_sha_approvals(owner_user_id,execution_account_id,release_commit_sha,qualification_id,qualification_digest)
  VALUES($1,$2,$3,$4,$5)`,[owner,account,sha,qualification,hash]);
 await db.query(`INSERT INTO private.strata_protective_exit_release(release_commit_sha,independent_reviewer_id,operator_approver_id,
  review_url,release_evidence_digest,expires_at) VALUES($1,$2,$3,'https://github.com/PatentFiles/Strata-Backend/pull/1',$4,clock_timestamp()+interval '1 hour')`,[sha,reviewer,owner,hash]);
 await db.query(`INSERT INTO public.v13_production_observation(id,account_id,kind,payload,digest)
  VALUES($1,$2,'OWNER_ACTIVATION_REQUEST','{}',$3)`,[randomUUID(),account,hash]);
 }
 await db.query('INSERT INTO vault.decrypted_secrets(id,decrypted_secret) VALUES($1,$2)',[secret,JSON.stringify({api_key_id:material.keyId,private_key:material.privateKey})]);
 await db.query(`INSERT INTO public.forward_test_evaluations(id,evaluated_at,market_ticker,btc_price,target,signed_buffer,
  absolute_buffer,seconds_remaining,feed_freshness,previous_side,current_side,fresh_cross,crossing_consumed,signal,direction,
  qualifying_trigger,reason,position_was_open,strategy_parameter_set_id,strategy_parameter_hash,velocity,up_offer,down_offer,
  btc_provider_age_ms,btc_receive_age_ms,market_age_ms)
  VALUES('supervisor-source',clock_timestamp(),$1,101,100,1,1,100,'current','UP','UP',false,false,'PASS','UP',false,
   'synthetic external paper feed',false,$2,$3,1,.60,.41,0,0,0)`,[request.market,V13_CHAMPION_PARAMETER_SET.id,V13_CHAMPION_PARAMETER_HASH]);
}
async function seedHistoricalDurableFee(db:Pool,nativeSchema=false){
 const modelId='99999999-9999-4999-8999-999999999999';
 process.env.STRATA_DURABLE_OWNER_FEE_ENABLED='true';process.env.STRATA_DURABLE_HISTORICAL_BASELINE_ENABLED='true';
 await db.query("UPDATE public.v13_production_account SET fee_artifact_digest=$1 WHERE id=$2",[HISTORICAL_BASELINE_SHA256,account]);
 await db.query("UPDATE public.v13_live_money_policy SET fee_policy_version=$1,fee_source_url=$2,fee_formula_version=$3 WHERE id=$4",[HISTORICAL_FEE_VERSION,'strata-durable-owner-fee://'+modelId,'standard-quadratic-0.07-v1',policy]);
 policyHash=computeV13LiveMoneyPolicyHash(decodePolicy((await db.query("SELECT * FROM public.v13_live_money_policy WHERE id=$1",[policy])).rows[0]));
 await db.query("UPDATE public.v13_live_money_policy SET policy_hash=$2 WHERE id=$1",[policy,policyHash]);
 if(nativeSchema){
  // The restricted-role integration already installed the full fixture
  // schema. Use the same synthetic owner data as ownerDurableStakePolicy.postgres.test.
  // The fixture is confined to the runner's private cluster and expires with it.
  const target=new URL(url!);
  const local=(await db.query("SELECT current_user AS login,current_database() AS name,host(inet_server_addr()) AS host,inet_server_port() AS port")).rows[0];
  assert.deepEqual(local,{login:"v13_test",name:target.pathname.slice(1),host:"127.0.0.1",port:Number(target.port)});
  await db.query(`INSERT INTO private.strata_durable_historical_baseline
    (baseline_id,source_kind,content_sha256,original_bytes,effective_date,formula_version)
    VALUES ($1,$2,$3,$4,'2026-07-07','standard-quadratic-0.07-v1')`,
    [HISTORICAL_BASELINE_ID,HISTORICAL_SOURCE_KIND,HISTORICAL_BASELINE_SHA256,
      readFileSync('../../attached_assets/0_kalshi-fee-schedule_1790474920034.pdf')]);
  await db.query(`INSERT INTO private.strata_durable_owner_fee_model
    (model_id,owner_user_id,execution_account_id,release_commit_sha,approved_policy_hash,official_source_digest,
     source_kind,historical_baseline_id,policy_version,formula_version,effective_date,confirmation,genuine_source_verified)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'standard-quadratic-0.07-v1','2026-07-07',$10,false)`,
    [modelId,owner,account,['15000','stale-market'].includes(process.env.STRATA_FIXTURE_FEE_WINDOW??'')?'a'.repeat(40):sha,
     process.env.STRATA_FIXTURE_FEE_WINDOW==='wrong-hash'?'0'.repeat(64):policyHash,HISTORICAL_BASELINE_SHA256,HISTORICAL_SOURCE_KIND,HISTORICAL_BASELINE_ID,HISTORICAL_FEE_VERSION,HISTORICAL_MODEL_CONFIRM]);
  await db.query("INSERT INTO private.strata_durable_owner_fee_state(model_id) VALUES($1)",[modelId]);
  return;
 }
 await db.query(`CREATE SCHEMA IF NOT EXISTS private;
 CREATE TABLE private.strata_durable_owner_fee_model(model_id uuid,owner_user_id uuid,execution_account_id text,release_commit_sha text,approved_policy_hash text,official_source_digest text,policy_version text,formula_version text,effective_date date,source_kind text,genuine_source_verified boolean,source_capture_id bigint,historical_baseline_id text);
 CREATE TABLE private.strata_durable_owner_fee_state(model_id uuid,known_publication_change boolean,monitor_state text,entry_revoked boolean);
 CREATE TABLE private.strata_durable_historical_baseline(baseline_id text,original_bytes bytea,content_sha256 text);
 CREATE TABLE private.strata_durable_fee_release_authorization(model_id uuid,owner_user_id uuid,execution_account_id text,original_release_sha text,release_commit_sha text,policy_hash text,source_digest text,state text);`);
 await db.query('INSERT INTO private.strata_durable_owner_fee_model VALUES($1,$2,$3,$4,$5,$6,$7,$8,\'2026-07-07\',$9,false,NULL,$10)',[modelId,owner,account,sha,policyHash,HISTORICAL_BASELINE_SHA256,HISTORICAL_FEE_VERSION,'standard-quadratic-0.07-v1',HISTORICAL_SOURCE_KIND,HISTORICAL_BASELINE_ID]);
 await db.query("INSERT INTO private.strata_durable_owner_fee_state VALUES($1,false,'never_checked',false)",[modelId]);
 await db.query('INSERT INTO private.strata_durable_historical_baseline VALUES($1,$2,$3)',[HISTORICAL_BASELINE_ID,readFileSync('../../attached_assets/0_kalshi-fee-schedule_1790474920034.pdf'),HISTORICAL_BASELINE_SHA256]);
}
async function acknowledgedEntry(db:Pool=pool){
 // Input boundary only: an already acknowledged BUY from the same running
 // session. Every EXIT intent and reservation must be produced by production.
 const decision={},capability=digest({id:target,request,decision,policyHash,fee:hash});
 const at=Date.now()-1000;
 // The acknowledged boundary retains the real conservative fragmented-fill
 // exit-loss reserve, not the much smaller fee for one whole-contract fill.
 const perContractExit=maximumExitFeePerContractMicros(1,undefined,'no');
 assert(perContractExit!==null);
 const reservedExitFeeCents=Math.ceil(perContractExit*request.contracts!/10000);
 const exitReserve=Number(conservativeExitFeeMicros({contracts:request.contracts!,reservedExitFeeCents},String(request.contracts!*100)));
 assert.equal(exitReserve,3000000);
 assert(exitReserve+1280000<=6000000,'synthetic initial reservation covers entry and conservative exit');
 const c=await db.connect();
 try{
  await c.query('BEGIN');await c.query('SELECT id FROM public.v13_production_account WHERE id=$1 FOR UPDATE',[account]);
  await c.query(`INSERT INTO public.v13_production_intent(id,account_id,evaluation_id,crossing_key,kind,market,side,state,
   request,decision,policy_hash,fee_fingerprint,capability_digest,client_order_id,exchange_order_id,reserved_micros,exit_fee_micros,created_at,dispatch_at)
   VALUES($1,$2,'supervisor-source','synthetic-acknowledged-crossing','ENTRY',$3,'NO','UNKNOWN',$4,'{}',$5,$6,$7,$8,
    'entry-order',6000000,$10,$9,$9)`,[target,account,request.market,JSON.stringify(request),policyHash,hash,capability,request.clientOrderId,new Date(at),exitReserve]);
  await c.query('INSERT INTO public.v13_production_position(id,account_id,market,side) VALUES($1,$2,$3,\'NO\')',[target,account,request.market]);
  await c.query('UPDATE public.v13_production_account SET reserved_micros=6000000,revision=revision+1 WHERE id=$1',[account]);
  const payload={id:target,outcome:'GET_RECONCILIATION_REQUIRED'};
  await c.query("INSERT INTO public.v13_production_observation(id,account_id,kind,payload,digest) VALUES($1,$2,'POST_ATTEMPT',$3,$4)",[randomUUID(),account,JSON.stringify(payload),digest(payload)]);
  await c.query('COMMIT');
 }catch(e){await c.query('ROLLBACK');throw e;}finally{c.release();}
 return at;
}
type Scenario='partial_then_flat'|'durable_no_send'|'ambiguous_post';
function externalFixture(scenario:Scenario,allowFlatRenewal=false,beforeFinalMetadata?:()=>Promise<void>,
 cooperative=false){
 const started=Date.now(),market={ticker:request.market,event_ticker:request.market+'-EVENT',series_ticker:'KXBTC15M',exchange_index:2,
  status:'active',price_level_structure:'deci_cent',open_time:new Date(started-(cooperative?300000:60000)).toISOString(),
  ...(cooperative?{floor_strike:100000}:{}),
  close_time:new Date(started+600000).toISOString(),expiration_time:new Date(started+660000).toISOString(),
  expected_expiration_time:new Date(started+660000).toISOString(),latest_expiration_time:new Date(started+660000).toISOString()};
 let phase:'flat'|'armed'|'entry'='flat',cash=25000000,quantity=0,entryAt=0,failHistory=true;
 let unblock!:()=>void;const ready=new Promise<void>(r=>{unblock=r;});
 let holdFlat=false,flatHeld!:()=>void,revocationDone=false;const flatBarrier=new Promise<void>(r=>{flatHeld=r;});
 let balances=0,posts=0,metadataFailures=0,requests=0;
 let nextBalanceDelta=0;
 const submitted:{id:string;count:number;filled:number;sourceAgeMs:number|null}[]=[];
 const postClients=new Set<string>(),orders:Record<string,unknown>[]=[],fills:Record<string,unknown>[]=[];
 const paths:string[]=[];
 const entryOrder=()=>({order_id:'entry-order',client_order_id:request.clientOrderId,ticker:request.market,book_side:'ask',side:'no',action:'buy',
  subaccount_number:1,exchange_index:2,created_time:new Date(entryAt).toISOString(),status:'executed',yes_price_dollars:'0.5700',initial_count_fp:'3.00',fill_count_fp:'3.00',remaining_count_fp:'0.00'});
 const entryFill=()=>({trade_id:'entry-fill',order_id:'entry-order',ticker:request.market,count_fp:'3.00',yes_price_dollars:'0.5900',no_price_dollars:'0.4100',fee_cost:'0.0500',
  subaccount_number:1,exchange_index:2,created_time:new Date(entryAt+100).toISOString()});
 const response=(body:unknown,status=200)=>new Response(JSON.stringify(body),{status,headers:{'content-type':'application/json'}});
 const transport:typeof fetch=async(input,init)=>{
  const u=new URL(typeof input==='string'?input:input instanceof URL?input.href:input.url);
  const method=init?.method??'GET';
  if(cooperative&&u.origin==='https://api.exchange.coinbase.com'){
   assert.equal(method,'GET');
   assert.equal(u.pathname,'/products/BTC-USD/ticker');
   return response({price:'100100',time:new Date().toISOString()});
  }
  assert.equal(u.origin,'https://external-api.kalshi.com');
  const path=u.pathname;requests++;paths.push(method+' '+path);
  assert(paths.length<1000,'unexpected transport loop');
  if(method==='POST'){
   const wireAt=Date.now();
   assert.equal(path,'/trade-api/v2/portfolio/events/orders');assert.equal(phase,'entry');
   const body=JSON.parse(String(init?.body));assert.equal(body.reduce_only,true);assert.equal(body.side,'bid');
   assert.equal(body.time_in_force,'immediate_or_cancel');
   assert.equal(body.subaccount,1);assert.equal(body.exchange_index,2);assert.equal(body.ticker,request.market);
   assert(!postClients.has(body.client_order_id),'uncertain order replay');postClients.add(body.client_order_id);posts++;
   const h=new Headers(init?.headers),timestamp=h.get('KALSHI-ACCESS-TIMESTAMP')!;
   assert.equal(h.get('KALSHI-ACCESS-KEY'),material.keyId);
   assert(verify('sha256',Buffer.from(timestamp+'POST'+path),{key:createPublicKey(material.privateKey),padding:constants.RSA_PKCS1_PSS_PADDING,saltLength:32},Buffer.from(h.get('KALSHI-ACCESS-SIGNATURE')!,'base64')));
   const marker=(await db.query(`SELECT r.state,w.arm_requested,i.state AS intent_state FROM private.strata_emergency_exit_reservations r
    JOIN private.kalshi_account_worker_lease w ON w.execution_account_id=r.execution_account_id
    JOIN public.v13_production_intent i ON i.client_order_id=r.client_order_id WHERE r.client_order_id=$1`,[body.client_order_id])).rows[0];
   assert.deepEqual(marker,{state:'UNKNOWN',arm_requested:false,intent_state:'DISPATCHED'});
   assert(scenario!=='durable_no_send','durable no-send must not transmit');
   if(scenario==='ambiguous_post')return response({message:'synthetic ambiguous response'},503);
   const count=Math.round(Number(body.count)*100);assert.equal(count,quantity);
   const filled=posts===1?100:quantity;assert(filled<=quantity);
   let sourceAgeMs:number|null=null;
   if(cooperative){
    const proof=(await db.query(`SELECT i.parent_id,i.request,i.decision,w.fencing_token::text,w.holder_id
     FROM public.v13_production_intent i JOIN private.kalshi_account_worker_lease w ON w.execution_account_id=i.account_id
     WHERE i.account_id=$1 AND i.client_order_id=$2`,[account,body.client_order_id])).rows[0];
    assert.equal(proof.parent_id,target);
    assert.equal(proof.request.action,'SELL');
    assert.equal(proof.request.reduceOnly,true);
    const source=proof.decision.ownedEvaluation.source;
    assert.equal(source.worker_pin.holderId,proof.holder_id);
    assert.equal(source.worker_pin.fencingToken,proof.fencing_token);
    sourceAgeMs=wireAt-source.original_oldest_ms;
    assert(sourceAgeMs>=0&&sourceAgeMs<5000,'signed POST crossed the original held-source cutoff');
   }
   submitted.push({id:body.client_order_id,count,filled,sourceAgeMs});
   const at=Date.now(),id='exit-order-'+posts,fp=(filled/100).toFixed(2),remaining=((count-filled)/100).toFixed(2);
   quantity-=filled;cash+=filled*4000-10000;
   orders.push({order_id:id,client_order_id:body.client_order_id,ticker:request.market,book_side:'bid',side:'no',action:'sell',
    subaccount_number:1,exchange_index:2,created_time:new Date(at).toISOString(),status:filled===count?'executed':'canceled',yes_price_dollars:body.price,
    initial_count_fp:body.count,fill_count_fp:fp,remaining_count_fp:'0.00',reduce_only:true});
   fills.push({trade_id:'exit-fill-'+posts,order_id:id,ticker:request.market,count_fp:fp,yes_price_dollars:'0.6000',no_price_dollars:'0.4000',fee_cost:'0.0100',
    subaccount_number:1,exchange_index:2,created_time:new Date(at).toISOString()});
   return response({order_id:id,client_order_id:body.client_order_id,fill_count:fp,remaining_count:remaining,ts_ms:at},201);
  }
  assert.equal(method,'GET');
  if(path==='/trade-api/v2/portfolio/balance'){
   balances++;if(balances>=3&&phase==='armed'&&(!allowFlatRenewal||holdFlat)){flatHeld();await ready;}
   const balance=cash+nextBalanceDelta;nextBalanceDelta=0;
   return response({balance_dollars:(balance/1000000).toFixed(4),subaccount:1,exchange_index:2});
  }
  if(path.includes('/historical/'))return response({orders:[],fills:[],cursor:''});
  if(path==='/trade-api/v2/portfolio/orders'){
   if(phase!=='entry')return response({orders:[],cursor:''});
   if(failHistory){failHistory=false;return response({orders:[{...entryOrder(),yes_price_dollars:'0.1234'}],cursor:''});}
   return response({orders:[entryOrder(),...orders],cursor:''});
  }
  if(path==='/trade-api/v2/portfolio/fills')return response({fills:phase==='entry'?[entryFill(),...fills]:[],cursor:''});
  if(path==='/trade-api/v2/portfolio/positions')return response({market_positions:phase==='entry'?[{ticker:request.market,position_fp:quantity?'-'+(quantity/100).toFixed(2):'0.00',subaccount_number:1,exchange_index:2}]:[],cursor:''});
  if(path==='/trade-api/v2/portfolio/settlements')return response({settlements:[],cursor:''});
  if(path.endsWith('/orderbook'))return response({orderbook_fp:{yes_dollars:[['0.5900','100.00']],no_dollars:[['0.4000','100.00']]}});
  if(path==='/trade-api/v2/markets')return response({markets:[market],cursor:''});
  if(path==='/trade-api/v2/markets/'+request.market){
   if(beforeFinalMetadata&&!revocationDone&&phase==='entry'){
    const unknown=(await db.query("SELECT count(*)::int AS n FROM private.strata_emergency_exit_reservations WHERE execution_account_id=$1 AND state='UNKNOWN'",[account])).rows[0].n;
    if(unknown){await beforeFinalMetadata();revocationDone=true;}
   }
   if(scenario==='durable_no_send'&&phase==='entry'){
    const unknown=(await db.query("SELECT count(*)::int AS n FROM private.strata_emergency_exit_reservations WHERE execution_account_id=$1 AND state='UNKNOWN'",[account])).rows[0].n;
    if(unknown){metadataFailures++;return response({message:'synthetic final public read outage'},503);}
   }
   return response({market});
  }
  if(path==='/trade-api/v2/series/KXBTC15M')return response({series:{ticker:'KXBTC15M',exchange_index:2,fee_type:'quadratic',fee_multiplier:'1'}});
  if(path==='/trade-api/v2/events/'+market.event_ticker)return response({event:{event_ticker:market.event_ticker,series_ticker:'KXBTC15M',exchange_index:2,fee_type_override:null,fee_multiplier_override:null}});
  if(path==='/trade-api/v2/series/fee_changes')return response({series_fee_change_arr:[],cursor:''});
  if(path==='/trade-api/v2/events/fee_changes')return response({event_fee_changes:[],cursor:''});
  throw Error('unexpected_external_path:'+path);
 };
 return {transport,holdFlatRead(){holdFlat=true;return flatBarrier;},arm(){phase='armed';},entry(at:number,historyAvailable=false){entryAt=at;cash=23720000;quantity=300;phase='entry';failHistory=!historyAvailable;unblock();},
  mockNextBalanceMismatch(){nextBalanceDelta=10000;},
  summary:()=>({balances,posts,quantity,metadataFailures,requests,revocationDone,submitted:[...submitted],paths:paths.slice(-20)})};
}
async function diagnostics(control:PersonalSessionControl,external:ReturnType<typeof externalFixture>){
 return {scheduled:control.isScheduled(owner,account),external:external.summary(),runtimeQueryFailures:restrictedRuntimeDiagnostics(),
  account:(await db.query('SELECT blocked_reason,revision,cash_micros FROM public.v13_production_account WHERE id=$1',[account])).rows,
  lease:(await db.query('SELECT state,arm_requested FROM private.kalshi_account_worker_lease WHERE execution_account_id=$1',[account])).rows,
  intents:(await db.query('SELECT kind,state,terminal,filled_hundredths FROM public.v13_production_intent WHERE account_id=$1 ORDER BY created_at',[account])).rows,
  markers:(await db.query('SELECT state FROM private.strata_emergency_exit_reservations WHERE execution_account_id=$1',[account])).rows};
}

export async function runPublicHeldReplacement() {
 await withPublicHeldReplacementFixture();
}

export async function withPublicHeldReplacementFixture(options?:{
 holderId:string;
 cooperativeFeeMode?:'reviewed'|'durable';
 expectedProtectivePosts?:0|2;
 createIncumbent?(db:Pool,transport:typeof fetch,signedGet:typeof getScopedKalshiJson):ReturnType<typeof createProductionPersonalSession>;
 exercise(context:{db:Pool;owner:string;account:string;otherAccount:string;sha:string;parentId:string;
  material:typeof material;transport:typeof fetch;readState:()=>Promise<Record<string,unknown>>;
  replacement:ReturnType<typeof createProductionPersonalSession>;
  incumbent?:ReturnType<typeof createProductionPersonalSession>;
  exchange:ReturnType<typeof externalFixture>;
  signedPaths:readonly string[];transportErrors:readonly string[]}):Promise<void>;
}) {
 const originalFetch=globalThis.fetch;
 const external=externalFixture(options?.cooperativeFeeMode?'partial_then_flat':'durable_no_send',
  false,undefined,!!options?.cooperativeFeeMode);
 const signedPaths:string[]=[];
 const transportErrors:string[]=[];
 let mutations=0;
 const publicKey=createPublicKey(material.privateKey);
 const offlineFetch:typeof fetch=async(input,init)=>{
  const u=new URL(String(input));
  if((init?.method??'GET')!=='GET')mutations++;
  if((init?.method??'GET')!=='GET'&&!options?.cooperativeFeeMode){
   throw Error('public_held_replacement_transport_mutation');
  }
  if((init?.method??'GET')==='GET'&&(u.pathname.includes('/portfolio/')||u.pathname.includes('/historical/'))){
   const h=new Headers(init?.headers),timestamp=h.get('KALSHI-ACCESS-TIMESTAMP');
   assert(h.get('KALSHI-ACCESS-KEY')===material.keyId,'wrong synthetic signer');
   assert(timestamp&&/^\d+$/.test(timestamp));
   assert(verify('sha256',Buffer.from(timestamp+'GET'+u.pathname),
    {key:publicKey,padding:constants.RSA_PKCS1_PSS_PADDING,saltLength:32},
    Buffer.from(h.get('KALSHI-ACCESS-SIGNATURE')??'','base64')),'invalid synthetic GET signature');
   assert.equal(u.searchParams.get('subaccount'),'1');
   assert.equal(u.searchParams.get('exchange_index'),'2');
   signedPaths.push(u.pathname);
  }
  try{
   const reply=await external.transport(input,init);
   if(options?.cooperativeFeeMode)Object.defineProperty(reply,'url',{value:u.href});
   return reply;
  }catch(error){transportErrors.push(String(error));throw error;}
 };
 const signedGet:typeof getScopedKalshiJson=(creds,path,query,_fetch,_host,_owner,signal)=>
  getScopedKalshiJson(creds,path,query,offlineFetch,PERSONAL_KALSHI_HOST,undefined,signal);
 const heldScope={ownerId:owner,accountId:account,releaseSha:sha};
 const other={ownerId:randomUUID(),accountId:'other-public-standard',releaseSha:sha};
 const holderId=options?.holderId??'offline-incumbent',fencingToken='7';
 const replacement=createProductionPersonalSession(db,{kalshiGet:signedGet,
  ...(options?.cooperativeFeeMode ? {cooperativeHeldHandoffStaging:{transport:offlineFetch}} : {})});
 const controls=createDatabaseUserScopePort(db,{session:replacement});
 let incumbent:ReturnType<typeof createProductionPersonalSession>|undefined;
 try {
  const admin=await db.connect();try{await installFullRecoverySchema(admin);}finally{admin.release();}
  await installCombinedPlatformShape(db);
  await db.query('ALTER TABLE auth.users ADD COLUMN IF NOT EXISTS banned_until timestamptz');
  Object.assign(process.env,{NODE_ENV:'production',RAILWAY_GIT_COMMIT_SHA:sha,
   STRATA_PUBLIC_SELF_SERVICE_ENABLED:'true',STRATA_PUBLIC_SELF_SERVICE_QUALIFIED_SHA:sha,
   STRATA_INDEPENDENT_LIVE_SOURCE_V1:'true',STRATA_PROTECTIVE_EXIT_SIGNED_RELEASE:'true'});
  if(options?.cooperativeFeeMode)process.env.STRATA_LIVE_DECISION_ANALYTICS_ENABLED='true';
  activatePaperFreeApiRuntime();
  globalThis.fetch=offlineFetch;
  const terms=preparePdfFreeApiFeePolicyReview(await probeCurrentKalshiFeeApi(offlineFetch,Date.now,request.market));
  assert(terms.ok,JSON.stringify(terms));
  await reset(terms.reviewCandidateDigest,db);
  await db.query('UPDATE public.strata_configured_stake SET configured_stake_cents=500 WHERE execution_account_id=$1',[account]);
  if(options?.cooperativeFeeMode==='durable')await seedHistoricalDurableFee(db);
  // Reuse the existing fixture's already-approved fee and standing release inputs.
  await seedCombinedStanding(db,{owner,reviewer,grant,account,policyHash,sha});
  await completePublicInventory(owner,financial,provider);
  await seedFlatPublicCustomer(other);
  for(const scope of [heldScope,other]){
   const admission=await qualifyPublicIndependentLiveScope(db,scope);
   assert(admission);
   assert.equal(independentLiveRolloutAllowed(scope,process.env,admission),true);
  }

  // Model the persisted boundary left by a former process. The replacement
  // starts with an empty registry, and the DB still owns this exact lease.
  await db.query(`INSERT INTO private.kalshi_account_worker_lease(execution_account_id,owner_user_id,
    financial_account_id,provider_connection_id,holder_id,fencing_token,state,heartbeat_at,account_kill,
    arm_requested,credential_fingerprint,vault_secret_id)
    VALUES($1,$2,$3,$4,$5,$6,'owned',clock_timestamp()-interval '3 minutes',false,false,$7,$8)`,
   [account,owner,financial,provider,holderId,fencingToken,fingerprint,secret]);
  const readState=async()=> (await db.query(`SELECT
   (SELECT to_jsonb(a) FROM public.v13_production_account a WHERE a.id=$1) AS account,
   (SELECT to_jsonb(w) FROM private.kalshi_account_worker_lease w WHERE w.execution_account_id=$1) AS lease,
   (SELECT jsonb_agg(to_jsonb(p) ORDER BY p.id) FROM public.v13_production_position p WHERE p.account_id=$1) AS positions,
   (SELECT jsonb_agg(to_jsonb(i) ORDER BY i.id) FROM public.v13_production_intent i WHERE i.account_id=$1) AS intents,
   (SELECT jsonb_agg(to_jsonb(e) ORDER BY e.event_id) FROM public.v13_production_event e WHERE e.account_id=$1) AS events,
   (SELECT jsonb_agg(to_jsonb(o) ORDER BY o.id) FROM public.v13_production_observation o WHERE o.account_id=$1) AS observations,
   (SELECT jsonb_agg(to_jsonb(r) ORDER BY r.reservation_id) FROM private.strata_emergency_exit_reservations r
     WHERE r.execution_account_id=$1) AS exit_reservations`,[account])).rows[0];
  const beforeFlatStart=await readState();
  const flat=await controls.control(owner,'START');
  assert.equal(flat.ok,false);
  assert.equal(flat.reason,'owned_worker_lease_requires_fenced_recovery');
  assert.equal(replacement.isScheduled(owner,account),false);
  assert.deepEqual(await readState(),beforeFlatStart);

  let heldLease={holderId,fencingToken};
  if(options?.createIncumbent){
   const epoch=await db.query(`SELECT 1 FROM information_schema.columns WHERE table_schema='public'
     AND table_name='v13_production_account' AND column_name='owner_control_epoch'`);
   if(!epoch.rows.length)await db.query(readFileSync('../../supabase/migrations/20261125205247_owner_arm_preparation.sql','utf8'));
   incumbent=options.createIncumbent(db,offlineFetch,signedGet);
   await db.query(`UPDATE private.kalshi_account_worker_lease SET state='released',released_at=clock_timestamp()
    WHERE execution_account_id=$1`,[account]);
   const started=await incumbent.start({userId:owner,accountId:account,action:'START'});
   assert(started.workerStarted,JSON.stringify(started));
   const {rows:[lease]}=await db.query(`SELECT holder_id,fencing_token::text,arm_requested
    FROM private.kalshi_account_worker_lease WHERE execution_account_id=$1`,[account]);
   assert.match(lease!.holder_id,/^personal-drain-/);
   assert.equal(lease!.arm_requested,true);
   heldLease={holderId:lease!.holder_id,fencingToken:lease!.fencing_token};
  }

  // Reuse the incumbent's acknowledged BUY boundary. The production signer,
  // parser and fenced ledger turn the provider fill into the held reserve.
  external.entry(await acknowledgedEntry(),true);
  const observedAt=Date.now();
  const feeds=await readOwnedKalshiFeeds(material,observedAt,signedGet);
  assert(feeds.ok);
  const snapshot=personalAccountSnapshot({subaccount:1,exchangeIndex:2,keyFingerprint:fingerprint},feeds,[request]);
  assert('identity' in snapshot&&snapshot.authenticated&&snapshot.complete);
  assert.deepEqual(snapshot.positions,[{market:request.market,side:'NO',quantityHundredths:'300'}]);
  const ledger=new ProductionLedger(db,account);
  const prior=await ledger.readAccount();
  await db.query('UPDATE private.kalshi_account_worker_lease SET heartbeat_at=clock_timestamp(),arm_requested=false WHERE execution_account_id=$1',[account]);
  const fence=createUnknownEntryHeldFence({...heldScope,intentId:target,...heldLease,
   keyFingerprint:fingerprint,policyHash,financialAccountId:financial,providerConnectionId:provider,vaultSecretId:secret});
  await ledger.reconcileHeld(snapshot,prior.revision,{...fence,now:Date.now,deadlineMs:Date.now()+15000});
  if(incumbent)await db.query(`UPDATE private.kalshi_account_worker_lease SET arm_requested=true
   WHERE execution_account_id=$1`,[account]);
  else await db.query("UPDATE private.kalshi_account_worker_lease SET heartbeat_at=clock_timestamp()-interval '3 minutes' WHERE execution_account_id=$1",[account]);

  const before=await readState();
  assert.equal(before.account.cash_micros,23720000);
  assert.equal(before.account.reserved_micros,3000000);
  assert.equal(before.account.blocked_reason,null);
  assert.equal(before.positions[0].quantity_hundredths,300);
  assert.equal(before.positions[0].basis_micros,1280000);
  assert.deepEqual(before.intents.map((i:{kind:string;state:string;exit_fee_micros:number;reserved_micros:number})=>
   [i.kind,i.state,i.exit_fee_micros,i.reserved_micros]),[['ENTRY','TERMINAL',3000000,3000000]]);
  assert.equal(before.events.length,1);
  assert.equal(before.exit_reservations,null);
  const scope=await readOwnedSelfServiceScope(db,owner,sha);
  assert(scope?.cashConserved&&scope.cashReconciled);
  assert.equal(scope.reservedMicros,'3000000');
  assert.equal(await qualifyPublicIndependentLiveScope(db,heldScope),null);

  const readStart=signedPaths.length;
  const held=await controls.control(owner,'START');
  assert.equal(held.ok,false);
  assert.equal(held.reason,'existing_position_requires_independent_protection');
  assert.deepEqual(signedPaths.slice(readStart),[
   '/trade-api/v2/portfolio/balance','/trade-api/v2/portfolio/fills','/trade-api/v2/historical/fills',
   '/trade-api/v2/portfolio/orders','/trade-api/v2/historical/orders','/trade-api/v2/portfolio/positions',
   '/trade-api/v2/portfolio/settlements',
  ]);
  assert.equal(replacement.isScheduled(owner,account),false);
  const foreign=await replacement.start({userId:other.ownerId,accountId:account,action:'START'});
  assert.deepEqual(foreign,{ok:false,reason:'personal_signer_unavailable',workerStarted:false});
  assert.equal(signedPaths.length,readStart+7);
  assert(await qualifyPublicIndependentLiveScope(db,other));

  if(!incumbent){
   const recovery=await recoverOwnerStaleLease(owner,OWNER_STALE_LEASE_CONFIRMATION,{
    db,isScheduled:replacement.isScheduled,
    readFeeds:(creds,at)=>readOwnedKalshiFeeds(creds,at,signedGet),
   });
   assert.deepEqual(recovery,{ok:false,reason:'cash_or_exposure_not_reconciled',workerStarted:false,
    ordersSubmitted:false,riskFreezeCleared:false});
  }
  assert.deepEqual(await readState(),before);
  if(options)await options.exercise({db,owner,account,otherAccount:other.accountId,sha,parentId:target,
   material,transport:offlineFetch,readState,replacement,incumbent,exchange:external,signedPaths,transportErrors});
  assert.equal(mutations,options?.expectedProtectivePosts??(options?.cooperativeFeeMode?2:0));
  assert.deepEqual(transportErrors,[]);
 } finally {
  try{
   if(incumbent?.isScheduled(owner,account))await incumbent.stop({userId:owner,accountId:account,action:'KILL'});
   await incumbent?.quiesce?.();
   if(replacement.isScheduled(owner,account))await replacement.stop({userId:owner,accountId:account,action:'KILL'});
   await replacement.quiesce?.();
  }finally{globalThis.fetch=originalFetch;await db.end();}
 }
}

async function completePublicInventory(ownerId:string,financialId:string,providerId:string,restrictedFingerprint?:string,verificationProvided=false){
 const primary=randomUUID();
 await db.query('INSERT INTO vault.secrets(id) VALUES($1)',[primary]);
 await db.query('UPDATE private.provider_connections SET vault_secret_id=$2 WHERE id=$1',[providerId,primary]);
 const roles=['provisioning','account_setup_execution'];
 if(!verificationProvided)roles.push('verification');
 if(restrictedFingerprint)roles.push('restricted_execution');
 for(const role of roles){
  const vaultId=randomUUID();
  await db.query('INSERT INTO vault.secrets(id) VALUES($1)',[vaultId]);
  await db.query(`INSERT INTO private.kalshi_connection_credentials(id,owner_user_id,financial_account_id,
   provider_connection_id,role,vault_secret_id,key_fingerprint,verified_at,verification_reason)
   VALUES($1,$2,$3,$4,$5,$6,$7,clock_timestamp(),'credential_verified')`,
   [randomUUID(),ownerId,financialId,providerId,role,vaultId,
    role==='restricted_execution'?restrictedFingerprint:digest({ownerId,role})]);
 }
}

async function seedFlatPublicCustomer(other:{ownerId:string;accountId:string}){
 const {ownerId,accountId}=other,financialId=randomUUID(),providerId=randomUUID(),policyId=randomUUID();
 const restrictedFingerprint=digest({ownerId,role:'restricted_execution'});
 await db.query("INSERT INTO auth.users(id,email,email_confirmed_at) VALUES($1,'other-standard@example.invalid',clock_timestamp())",[ownerId]);
 await db.query("INSERT INTO public.profiles(id,role) VALUES($1,'STANDARD')",[ownerId]);
 await db.query("INSERT INTO public.financial_accounts(id,user_id,provider) VALUES($1,$2,'kalshi')",[financialId,ownerId]);
 await db.query('INSERT INTO private.provider_connections(id,financial_account_id) VALUES($1,$2)',[providerId,financialId]);
 await completePublicInventory(ownerId,financialId,providerId,restrictedFingerprint);
 await db.query(`INSERT INTO public.v13_production_account(id,owner_user_id,kalshi_connection_id,key_fingerprint,
   subaccount,exchange_index,cash_micros,reserved_micros,initial_cash_micros,revision,commissioned,cash_precision_verified,
   execution_enabled,kill_switch,reconciled_at) VALUES($1,$2,$3,$4,1,2,25000000,0,25000000,0,false,true,false,false,clock_timestamp())`,
  [accountId,ownerId,financialId,restrictedFingerprint]);
 const result=await db.query(`INSERT INTO public.v13_live_money_policy(id,execution_account_id,created_by,approved_by,
   version,state,champion_selection_review_id,champion_selection_evidence_hash,champion_selected_by,champion_selected_at,
   capital_limit_cents,max_entry_stake_cents,max_entry_all_in_cents,max_daily_loss_cents,max_total_loss_cents,
   max_quote_age_ms,max_fee_evidence_age_ms,fee_policy_version,fee_source_url,fee_formula_version,approved_at,policy_hash)
   SELECT $1,$2,$3,$3,version,state,champion_selection_review_id,champion_selection_evidence_hash,$3,clock_timestamp(),
    capital_limit_cents,max_entry_stake_cents,max_entry_all_in_cents,max_daily_loss_cents,max_total_loss_cents,
    max_quote_age_ms,max_fee_evidence_age_ms,fee_policy_version,$5,fee_formula_version,clock_timestamp(),policy_hash
   FROM public.v13_live_money_policy WHERE id=$4 RETURNING *`,
  [policyId,accountId,ownerId,policy,'strata-api-reviewed://kxbtc15m/'+randomUUID()]);
 assert.equal(result.rows.length,1);
 await db.query('UPDATE public.v13_live_money_policy SET policy_hash=$2 WHERE id=$1',
  [policyId,computeV13LiveMoneyPolicyHash(decodePolicy(result.rows[0]))]);
 await db.query(`UPDATE public.v13_production_account SET policy_id=$2,commissioned=true,execution_enabled=true,
   commissioning_digest=$3,minimum_exit_micros=10000 WHERE id=$1`,[accountId,policyId,'c'.repeat(64)]);
 await db.query(`INSERT INTO public.strata_configured_stake(id,execution_account_id,configured_stake_cents,revision,updated_at)
   VALUES($1,$1,500,1,clock_timestamp())`,[accountId]);
}

export async function runHeldSupervisorDispatchScenario(scenario:'partial_then_flat'|'durable_no_send'|'ambiguous_post',restricted=false,combined?:'success'|'revocation'){
 assert(!combined||restricted,'combined capability mode always uses a genuine restricted login');
 // Each caller is a separate canonical-runner process with its own database.
 // Never restore real HTTP: a failed assertion may leave an in-flight task.

 let active:PersonalSessionControl|null=null,sourceTimer:ReturnType<typeof setInterval>|undefined;
 const setup=restricted?new NativePool({connectionString:url!,max:2}):pool;
 const seen=new Set<string>();
 let standing:Awaited<ReturnType<typeof seedCombinedStanding>>|undefined,humanBefore:Record<string,unknown>|undefined;
 let heldTechnical:unknown,financialBeforeRevocation:unknown;
 const technical=async()=>({lease:(await setup.query('SELECT * FROM private.strata_continuous_execution_technical_lease ORDER BY grant_id')).rows,
  audit:(await setup.query('SELECT * FROM private.strata_continuous_execution_audit ORDER BY audit_id')).rows});
 const financial=async()=>({account:(await setup.query('SELECT cash_micros,reserved_micros FROM public.v13_production_account WHERE id=$1',[account])).rows,
  positions:(await setup.query('SELECT quantity_hundredths,basis_micros,realized_pnl_micros FROM public.v13_production_position WHERE account_id=$1 ORDER BY id',[account])).rows});
 try{
  const admin=await pool.connect();try{await installFullRecoverySchema(admin);}finally{admin.release();}
  // This test-only table is the external Vault read contract, not any trading
  // schema. It stores only this process's freshly generated ephemeral key.
  await pool.query(`CREATE TABLE vault.decrypted_secrets(id uuid PRIMARY KEY REFERENCES vault.secrets(id),decrypted_secret text NOT NULL);
   ALTER TABLE vault.decrypted_secrets OWNER TO ${backendRole}; REVOKE ALL ON vault.decrypted_secrets FROM PUBLIC`);
  if(combined)await installCombinedPlatformShape(setup);
  if(!restricted){
  pool.on('connect',c=>{void c.query(`SET ROLE ${backendRole}`);});
  const existing=await pool.connect();try{await existing.query(`SET ROLE ${backendRole}`);}finally{existing.release();}
  assert.equal((await db.query('SELECT current_user AS name')).rows[0].name,backendRole);
  }
  // Exercise production checks, including real independent-release and owner
  // startup approval SQL. Do not use the NODE_ENV=test startup short circuit.
  process.env.NODE_ENV='production';process.env.RAILWAY_GIT_COMMIT_SHA=sha;
  // Generic demo configuration must not redirect this production-owned
  // supervisor's independent protective reads. All HTTP remains synthetic.
  process.env.KALSHI_API_ENVIRONMENT='demo';
  process.env.STRATA_PROTECTIVE_EXIT_SIGNED_RELEASE='true';process.env.STRATA_UNKNOWN_ENTRY_PROTECTIVE_RECOVERY_ENABLED='true';
  {
   const external=externalFixture(scenario,Boolean(combined),combined==='revocation'?async()=>{
    assert(standing);assert(seen.has('successor'),'preliminary native successor read must have succeeded');
    assert(!seen.has('successor_refused'));financialBeforeRevocation=await financial();
    const result=await setup.query("UPDATE private.strata_standing_execution_reviews SET revoked_at=clock_timestamp(),revocation_reason='synthetic final-fence revocation' WHERE release_id=$1 RETURNING release_id",[standing.review]);
    assert.equal(result.rows.length,1);
   }:undefined);globalThis.fetch=external.transport;
   const exact=await readExactEmergencyFeeEvidence(request.market);assert(exact.ok,JSON.stringify(exact));
   const probe=await probeCurrentKalshiFeeApi(globalThis.fetch,Date.now,request.market);
   const candidate=preparePdfFreeApiFeePolicyReview(probe);assert(candidate.ok,JSON.stringify(candidate));
   assert.notEqual(candidate.reviewCandidateDigest,PDF_FREE_API_RATE_REVIEW_DECISION_SHA256);
   await reset(candidate.reviewCandidateDigest,setup);
   if(combined){
    standing=await seedCombinedStanding(setup,{owner,reviewer,grant,account,policyHash,sha});
    await installCombinedRestrictedRuntime(setup,client=>observeCombinedStatements(client,seen));
    await assertCombinedAuthority(setup);
   }
   if(restricted){if(!combined)await installRestrictedProtectiveRuntime(setup);await assertRestrictedAuthority(setup,account,owner);}
   if(combined)humanBefore=await combinedHumanSnapshot(setup);
   if(restricted)beginRestrictedRuntimeDiagnostics();
   const control=createProductionPersonalSession(db);active=control;
   external.arm();const started=await control.start({userId:owner,accountId:account,action:'START'});
   assert.equal(started.workerStarted,true,JSON.stringify({started,external:external.summary(),runtimeQueryFailures:restrictedRuntimeDiagnostics()}));assert.equal(started.ok,true);
   if(combined){
    await until(async()=>seen.has('technical_renewal')&&Number((await technical()).lease[0]?.generation)===2,()=>diagnostics(control,external));
    assert(seen.has('fee_renewal'),'expired bootstrap grant must use actual standing fee renewal');
    const renewed=await technical();assert.equal(renewed.audit.length,1);assert.equal(renewed.audit[0].kind,'LEASE_RENEWED');
    assert.equal(new Date(renewed.lease[0].expires_at).getTime()-new Date(renewed.lease[0].observed_at).getTime(),300000);
    assert.equal((await setup.query('SELECT lease_expires_at>clock_timestamp() AS current FROM private.strata_api_fee_standing_delegations WHERE delegation_id=$1',[standing!.delegation])).rows[0].current,true);
    // Block the next serialized flat read before seeding the already-acknowledged
    // entry. This keeps the initial renewal outside held mode, as production requires.
    await Promise.race([external.holdFlatRead(),pause(10000).then(()=>{throw Error('combined_flat_read_barrier_timeout');})]);
    heldTechnical=await technical();
   }
   const at=await acknowledgedEntry(setup);external.entry(at);
   let sourceFailure:unknown;
   sourceTimer=setInterval(()=>{void setup.query("UPDATE public.forward_test_evaluations SET evaluated_at=clock_timestamp() WHERE id='supervisor-source'").catch((e:unknown)=>{sourceFailure=e;});},250);
   const detail=()=>diagnostics(control,external);
   const receiptCount=async()=>Number((await db.query("SELECT count(*)::int AS n FROM public.v13_production_observation WHERE account_id=$1 AND kind='HELD_RECONCILIATION_RECEIPT'",[account])).rows[0].n);
   const proveLaterCompletedTick=async()=>{
    const prior=await receiptCount();
    await until(async()=>await receiptCount()>prior,detail);
    // One tick can read balance for mandatory reconciliation and again for
    // its protective outcome. Three later reads therefore cross a completed
    // serialized tick boundary; an inserted no-send marker alone cannot pass.
    const balances=external.summary().balances;
    await until(async()=>external.summary().balances>=balances+3,detail);
    assert.equal(control.isScheduled(owner,account),true);
   };

   if(combined==='revocation'){
    await until(async()=>external.summary().revocationDone&&!control.isScheduled(owner,account),detail);
    assert(seen.has('successor_refused'),'native final successor query must refuse revoked technical review');
    assert.equal(external.summary().posts,0);
    assert.equal((await db.query('SELECT state FROM private.strata_emergency_exit_reservations WHERE execution_account_id=$1',[account])).rows[0].state,'UNKNOWN');
    assert.equal((await db.query('SELECT count(*)::int AS n FROM private.strata_protective_exit_reconciliations WHERE execution_account_id=$1',[account])).rows[0].n,0);
    assert.deepEqual(await financial(),financialBeforeRevocation);
    const before=external.summary().requests;await pause(2700);
    assert.equal(external.summary().requests,before);assert.equal(external.summary().posts,0);
   }else if(scenario==='partial_then_flat'){
    await until(async()=>external.summary().posts===2&&(await db.query('SELECT quantity_hundredths FROM public.v13_production_position WHERE id=$1',[target])).rows[0]?.quantity_hundredths==='0',detail);
    const exits=(await db.query("SELECT request,state,filled_hundredths FROM public.v13_production_intent WHERE account_id=$1 AND kind='EXIT' ORDER BY created_at,id",[account])).rows;
    assert.equal(exits.length,2);assert.deepEqual(exits.map(r=>r.filled_hundredths),['100','200']);assert(exits.every(r=>r.state==='TERMINAL'));
    assert.deepEqual(exits.map(r=>r.request.quantityHundredths),['300','200']);
    assert.equal((await db.query('SELECT count(*)::int AS n FROM private.strata_protective_exit_reconciliations WHERE execution_account_id=$1',[account])).rows[0].n,2);
    await until(async()=>(await db.query("SELECT count(*)::int AS n FROM private.strata_emergency_exit_reservations WHERE execution_account_id=$1 AND state='RECONCILED'",[account])).rows[0].n===2,detail);
    await proveLaterCompletedTick();
   }else if(scenario==='durable_no_send'){
    await until(async()=>(await db.query('SELECT count(*)::int AS n FROM private.strata_protective_exit_local_no_send WHERE execution_account_id=$1',[account])).rows[0].n===1,detail);
    assert.equal(external.summary().posts,0);assert(external.summary().metadataFailures>0);
    assert.equal((await db.query("SELECT state FROM public.v13_production_intent WHERE account_id=$1 AND kind='EXIT'",[account])).rows[0].state,'BLOCKED');
    assert.equal((await db.query('SELECT state FROM private.strata_emergency_exit_reservations WHERE execution_account_id=$1',[account])).rows[0].state,'VOID');
    await proveLaterCompletedTick();
    assert.equal(control.isScheduled(owner,account),true,'known no-send continues through a later completed held tick');
   }else{
    await until(async()=>external.summary().posts===1&&!control.isScheduled(owner,account),detail);
    assert.equal((await db.query('SELECT state FROM private.strata_emergency_exit_reservations WHERE execution_account_id=$1',[account])).rows[0].state,'UNKNOWN');
    const before=external.summary().requests;await pause(2700);
    assert.equal(external.summary().posts,1);assert.equal(external.summary().requests,before,'stopped scheduler must not poll or resend');
    const proofConn=await setup.connect();
    try{
     await proofConn.query('BEGIN');
     await proofConn.query("UPDATE private.kalshi_account_worker_lease SET state='owned',account_kill=false,arm_requested=false WHERE execution_account_id=$1",[account]);
     const i=(await proofConn.query("SELECT state,terminal,dispatch_at,exchange_order_id FROM public.v13_production_intent WHERE account_id=$1 AND kind='EXIT'",[account])).rows[0];
     assert.equal(i.state,'DISPATCHED');assert.equal(i.terminal,false);assert.ok(i.dispatch_at);assert.equal(i.exchange_order_id,null);
     assert.ok(await pinOwnerProtectiveHistory(proofConn,owner,sha),"matched owned, disarmed retained fence should pin");
     assert.equal(await pinOwnerProtectiveHistory(proofConn,reviewer,sha),null,"foreign owner must not pin");
     await proofConn.query("UPDATE private.kalshi_account_worker_lease SET arm_requested=true WHERE execution_account_id=$1",[account]);
     assert.equal(await pinOwnerProtectiveHistory(proofConn,owner,sha),null,"armed owner must not pin");
     await proofConn.query("UPDATE private.kalshi_account_worker_lease SET arm_requested=false,fencing_token=fencing_token+1 WHERE execution_account_id=$1",[account]);
     assert.equal(await pinOwnerProtectiveHistory(proofConn,owner,sha),null,"different lease token must not pin");
     console.log("PIN_INCIDENT_POSITIVE_ARMED_FOREIGN_STALE_FENCE_PASS");
    }finally{await proofConn.query('ROLLBACK');proofConn.release();}

   }
   assert.equal(sourceFailure,undefined);
   if(combined){
    assert(seen.has('successor'),'held EXIT must actually execute native standing successor SQL');
    assert.deepEqual(await technical(),heldTechnical,'held mode must not renew continuous entry technical evidence');
    const after=await combinedHumanSnapshot(setup);
    if(combined==='revocation'){
     const before=humanBefore!['private.strata_standing_execution_reviews'] as {row:Record<string,unknown>}[];
     const revoked=after['private.strata_standing_execution_reviews'] as {row:Record<string,unknown>}[];
     assert.equal(before.length,1);assert.equal(revoked.length,1);assert(revoked[0]!.row.revoked_at);
     assert.equal(revoked[0]!.row.revocation_reason,'synthetic final-fence revocation');
     const {revoked_at:_at,revocation_reason:_reason,...original}=before[0]!.row;
     const {revoked_at:_afterAt,revocation_reason:_afterReason,...actual}=revoked[0]!.row;
     assert.deepEqual(actual,original);
     after['private.strata_standing_execution_reviews']=before;
    }
    assert.deepEqual(after,humanBefore,'worker never changes human authority bytes');
   }
   if(restricted){
    // Stop scheduling. An already-running optional audit may still finish.
    const stopped=await control.stop({userId:owner,accountId:account,action:'KILL'});
    assert.equal(stopped.workerStopped,true);assert.equal(control.isScheduled(owner,account),false);
    assert.deepEqual((await db.query('SELECT state,account_kill,arm_requested FROM private.kalshi_account_worker_lease WHERE execution_account_id=$1',[account])).rows[0],{state:'killed',account_kill:true,arm_requested:false});
    active=null;
    await assertRestrictedOutcome(setup,account);
   }
   const lease=(await db.query('SELECT arm_requested FROM private.kalshi_account_worker_lease WHERE execution_account_id=$1',[account])).rows[0];assert.equal(lease.arm_requested,false);
   assert.equal((await db.query("SELECT count(*)::int AS n FROM public.v13_production_intent WHERE account_id=$1 AND kind='ENTRY'",[account])).rows[0].n,1);
   assert((await db.query("SELECT count(*)::int AS n FROM public.v13_production_observation WHERE account_id=$1 AND kind='HELD_RECONCILIATION_RECEIPT'",[account])).rows[0].n>0);
  }
 }finally{
  if(sourceTimer)clearInterval(sourceTimer);
  try{if(active)await (active as PersonalSessionControl).stop({userId:owner,accountId:account,action:'KILL'});}
  finally{
   // No next scenario/reset exists in this process. Keep synthetic HTTP and
   // production-mode validation settings until process exit, including failures.
   try{await pool.end();}finally{if(restricted)await setup.end();}
  }
 }
}

export async function runEconomicDischargeFullCycle(priceRetry=false,replay?: "serial"|"overlap"|"candidate"|"final_only", durable=false, adverse?: "duplicate_latency"|"wire_expiry"|"protective_cycle"|"yes_1523"|"yes_1523_db"|"yes_1523_plan"|"yes_1523_work"|"yes_1523_lock"|"mismatch"|"revoked"|"wire_fee_deadline"|"post_exit_resume"|"post_exit_stop"|"post_commit_overlap"|"post_commit_moved"|"post_commit_timeout"|"post_commit_stop"|"post_commit_ab_candidate"|"post_commit_ab_serial"|"post_commit_fee_stale", sameRestOverlap=false,walletAccounting=false,successorRecovery=false,quoteSwing?: "mixed"|"partial"|"worse", incident:boolean|"no_52_45"=false, oneSidedHeld=false, stalledFee?:'deadline'|'STOP'|'KILL'|'cleanup'|'held_deadline',overnight=false,bufferReplay?:'unknown'|'stale'|'sizing'|'sizing52'|'terminal_zero_recross'|'terminal_zero_v2_prepare'|'terminal_zero_v2_crash'|'terminal_zero_v2_native_intent'|'terminal_zero_v2_newer_flat'|'terminal_zero_v2_native_reserve'|'native_terminal_zero'|'direct_native_combined',warrenPipeline=false,warrenReadDelayMs=0,warrenDbDelayMs=0,warrenExpectExpiry=false){
  assert.ok(!overnight||incident,"overnight requires the full synthetic incident boundary");
  const exactStages:string[]=[];
  const oldRecoveryDiagnostic=process.env.STRATA_PROTECTIVE_EXIT_RECOVERY_DIAGNOSTIC_ENABLED;
  if(overnight||warrenPipeline)process.env.STRATA_PROTECTIVE_EXIT_RECOVERY_DIAGNOSTIC_ENABLED="true";
  const warnBeforeOvernight=incidentLogger.warn;
  if(overnight)incidentLogger.warn=(function(this:unknown,...args:unknown[]){
   const event=args[0] as {event?:string;phase?:string;stage?:string}|undefined;
   if(event?.event==="protective_exit_diagnostic"&&event.phase==="final_fence"&&event.stage)exactStages.push(event.stage);
   return Reflect.apply(warnBeforeOvernight,this,args);
  }) as typeof incidentLogger.warn;
 const noIncident=incident==="no_52_45", incidentQuantity=noIncident?200:300;
 let stalledAt=0,abortAt=0,abortName="",failedAttempt="",heldFeeGets=0,cleanupDepthRejected=false,preparedAt=0,lateReadReturned=false;
 const originalPrepare=ProductionExecutor.prototype.prepareExitWithCommittedRequest;
 const exitOverlap=adverse?.startsWith("post_commit_")===true;
 const ab=adverse==="post_commit_ab_candidate"||adverse==="post_commit_ab_serial";
 const serialAB=adverse==="post_commit_ab_serial";
 let exitPrepareCount=0, markFeeAt=0, markFeeDone=0, latestOldest=0, firstCleanupVisibleAt=0;
 const feeStale=adverse==="post_commit_fee_stale";
 const originalWarn=console.warn,protectiveRefusals:string[]=[];
 if(feeStale)console.warn=(...args:unknown[])=>{
  const payload=args[1] as {reason?:unknown}|undefined;
  if(args[0]==="strata_personal_worker_tick_rejected"&&typeof payload?.reason==="string")
   protectiveRefusals.push(payload.reason);
  originalWarn.apply(console,args);
 };
 const exitNegative=adverse==="post_commit_moved"||adverse==="post_commit_timeout";
 let firstExitClient="",signedLate=false,depthAbortAt=0,reservePublicAt=0,reservePublicDoneAt=0;
 const economicRawClock=Date.now,staleReserveOffsetMs=3200;
 let reservePublicClockSample=0;
 const publicCounts=new Map<string,{reserve:number;mark:number}>();
 const oldStackLimit=Error.stackTraceLimit;
 if(serialAB)Error.stackTraceLimit=30;
 // Namespace lookup stays compatible with the verbatim serial baseline,
 // where no explicit phase accessor exists.
 const phaseAccessor=Reflect.get(protectiveAdvisoryReadHooks,"currentProtectiveAdvisoryPublicPhase");
 const observedPublicPhase=()=>typeof phaseAccessor==="function"?phaseAccessor():undefined;
 // Negative fixture only: give the first attempt's public RESERVE capture
 // an older independent wall observation. Signed history, heartbeat, held
 // quote, final sender and DB retain the real clock and actual evidence.
 if(feeStale)Date.now=()=>{
  const wall=economicRawClock();
  return firstExitClient&&activeExitClient===firstExitClient&&observedPublicPhase()==="RESERVE"?wall-staleReserveOffsetMs:wall;
 };
 const abRequests:Record<string,number>={};
 let exitPreparedAt=0,depthAt=0,balanceAt=0,depthFinishedAt=0,originalOldest=0,exitWireAge=0;
 const sealTransportScope=new AsyncLocalStorage<string>();
 let activeExitClient="",wireExitClient="";
 let depthArgumentSignalSeen=false,depthSignalSeen=false,signedSignalSeen=false;
 let advisoryGateAt=0,advisoryGateDoneAt=0,advisoryGateResult="";
 const exactAdvisoryGate=(sql:unknown)=>typeof sql==="string"&&sql.includes(") AS accounts,")&&sql.includes(") AS globals");
 const observeAdvisoryGate=async<T>(sql:unknown,execute:()=>Promise<T>)=>{
  if(!exitOverlap||activeExitClient!==firstExitClient||!firstExitClient||advisoryGateAt||!exactAdvisoryGate(sql))
   return execute();
  advisoryGateAt=Date.now();
  try{
   const result=await execute(),rows=(result as {rows?:unknown[]})?.rows;
   advisoryGateResult=Array.isArray(rows)?String(rows.length):"no rows";
   advisoryGateDoneAt=Date.now();
   return result;
  }catch(error){advisoryGateResult=error instanceof Error?error.message:String(error);throw error;}
 };
 // Negative test only. Age the specific first public RESERVE observation
 // without aging the physically separate signed position, held source,
 // lease or DB clock. The stale sample cannot mint authority.
 if(feeStale)Date.now=()=>economicRawClock()-
  (observedPublicPhase()==="RESERVE"&&activeExitClient&&activeExitClient===firstExitClient?staleReserveOffsetMs:0);
 const fixtureGet:typeof getScopedKalshiJson=(creds,path,query,transport,_host,_rateOwner,signal,_onFetch,quota)=>{
  const invoke=()=>getScopedKalshiJson(creds,path,query,transport,PERSONAL_KALSHI_HOST,undefined,signal,undefined,quota);
  if(exitOverlap&&activeExitClient===firstExitClient&&firstExitClient&&!depthAt&&path.endsWith("/orderbook")&&query==="?depth=100"){
   depthArgumentSignalSeen=!!signal;
   return sealTransportScope.run(firstExitClient,invoke);
  }
  return invoke();
 };
 const originalHeldCapture=DirectEntrySource.prototype.captureHeld, originalSnapshot=AccountScopedExchange.prototype.snapshot;
 const prepareEconomicClock=new AsyncLocalStorage<{observedAtMs?:number}>();
 const preparedEconomic=new Map<string,number>();
 const signedWorkerSnapshots=new Map<string,Snapshot>();
 const latency=process.env.STRATA_DISPOSABLE_BRTI_CASE;
 const finalAsk=Number(process.env.STRATA_FIXTURE_FINAL_CENTS??0);
 const ceilingReplay=finalAsk!==0;
 const referenceCents=Number(process.env.STRATA_FIXTURE_SIGNAL_CENTS??0);
 const profile=process.env.STRATA_FIXTURE_CLASS_VARIANT;
 const stress=process.env.STRATA_FIXTURE_CLASS_STRESS;
 const delayFee=stress==="tail"||stress==="double";
 let delayedFee=false,guardQueries=0;
 const fifth=profile==="50N",fourthRefusal=profile==="50R";
 const refusalScenario=profile?.startsWith("class-refusal-")===true;
 const refusalOff=profile==="class-refusal-off";
 const refusalPressure=profile==="class-refusal-pressure";
 const isNo=referenceCents===49||fifth||profile==="class-refusal-no",confirm=referenceCents===53;
 // Stronger than a self-loop on the same quote. One initial refusal and
 // one independently requalified refusal, followed by a third fresh source.
 let refusalRound=0;
 const refusalHistory:Array<{id:string;provider:number;recorded:number}>=[];
 const refusalOffer=()=>refusalRound===0?52:50;
 let freshDebit50=0;
 const sideExpected=isNo?"NO":"YES", countExpected=fourthRefusal?28:27,ceilingCents=fourthRefusal?50:confirm?53:52;
 const expectedAllIn=fourthRefusal?1456:confirm?1485:1458;
 const missingHistory=profile==="ack-gap-missing";
 const ackGap=profile==="ack-gap"||missingHistory;
 const firstAsk=ackGap||referenceCents===50||referenceCents===52?referenceCents:45;
 const aboveClass=!fourthRefusal&&finalAsk>ceilingCents;
 const feeDrift=latency==="price"&&referenceCents===50&&finalAsk===51;
 let comparison50:import('../v13-production/finalComparisonDiagnostics').FinalComparisonDiagnostics|undefined;
 const ceilingSigned=new Set<string>();
 let sampled=0,lastAsk=0,encodedCeiling=false,initialBook=false,verifiedSnapshot=false;
 if(ceilingReplay){
   assert.ok([49,50,52,53].includes(referenceCents)||(ackGap&&referenceCents===51));
   assert.ok(Number.isSafeInteger(finalAsk)&&finalAsk>=45&&finalAsk<=(fourthRefusal?52:ceilingCents+1));
   if(fourthRefusal)assert.ok(referenceCents===50&&finalAsk===52&&latency==="price");
   if(fifth)assert.ok(referenceCents===50);
   assert.ok(sha && /^[0-9a-f]{40}$/.test(sha));
   assert.equal(process.env.STRATA_OFFLINE_ORDERS_DISABLED,"true");
   process.env.STRATA_DIRECT_CHAMPION_IOC_V2_SHA=sha;
   assert.ok(latency && (["incident","price","fixed","gap","late","slow","unknown","stop","credential","lease","reserve"].includes(latency)||
     (latency==="fast"&&(stress==="guards"||ackGap||refusalScenario))));
   assert.ok(latency==="price"?fourthRefusal||aboveClass||(isNo&&finalAsk===48)||feeDrift:!aboveClass);
   assert.equal(process.env.NODE_ENV,"test");
 }
 if(latency){
   assert.equal(bufferReplay,"direct_native_combined");
   assert.equal(process.env.STRATA_TEST_CONTROLLED_RUN,"true");
   assert.equal(process.env.STRATA_OFFLINE_ORDERS_DISABLED,"true");
   assert.equal(process.env.LIVE_EXECUTION_ENABLED,"false");
   assert.equal(process.env.V13_PRODUCTION_EXECUTION_ENABLED,"false");
   assert.equal(process.env.FORWARD_TEST_PRODUCTION_WORKER_ENABLED,"false");
   process.env.STRATA_DIRECT_FIRST_READ_BATCH_SHA=latency==="off"?"0".repeat(40):sha;
 }
 const combinedZero=bufferReplay==='direct_native_combined';
 const nativeZero=bufferReplay==='native_terminal_zero'||combinedZero;
 const classRecross=process.env.STRATA_FIXTURE_CLASS_RECROSS==='true';
 const amendClass=classRecross||ceilingReplay&&!fourthRefusal;
 if(classRecross){
   assert.ok(combinedZero&&!latency&&!ceilingReplay&&process.env.NODE_ENV==='test');
   assert.equal(process.env.STRATA_TEST_CONTROLLED_RUN,'true');
   for(const flag of ["LIVE_EXECUTION_ENABLED","V13_PRODUCTION_EXECUTION_ENABLED","FORWARD_TEST_PRODUCTION_WORKER_ENABLED"])
     assert.equal(process.env[flag],"false");
   process.env.STRATA_DIRECT_CHAMPION_IOC_V2_SHA=process.env.STRATA_DIRECT_FIRST_READ_BATCH_SHA=sha;
 }
 if(nativeZero){
   assert.equal(process.env.STRATA_OFFLINE_ORDERS_DISABLED,'true');
   assert.equal(process.env.STRATA_OFFLINE_NATIVE_ZERO,durable?'durable':'reviewed');
   assert.equal(process.env.DATABASE_URL,url);
   assert.match(url??'',/^postgresql:\/\/v13_test@127\.0\.0\.1:\d+\/v13_disposable_\d+$/);
 }
 const crashV2Review=bufferReplay==='terminal_zero_v2_crash'||bufferReplay==='terminal_zero_v2_native_intent'||bufferReplay==='terminal_zero_v2_newer_flat'||bufferReplay==='terminal_zero_v2_native_reserve';
 const prepareV2Review=bufferReplay==='terminal_zero_v2_prepare'||crashV2Review;
 const inspectTerminalZero=bufferReplay==='terminal_zero_recross'||prepareV2Review;
 const baselineCapture=DirectEntrySource.prototype.capture;
 const baselineIndependentCapture=ProductionExecutor.prototype.captureIndependentEntry;
 let actualV2Executor:ProductionExecutor|undefined;
 let brtiSocket:ReturnType<typeof openDecisionBrtiConnection>|undefined,brtiTimer:ReturnType<typeof setInterval>|undefined;
 let completedWarrenEntryObservations=0,completedNativeObservations=0;
 if(prepareV2Review||nativeZero||warrenPipeline)ProductionExecutor.prototype.captureIndependentEntry=async function(...args){
   actualV2Executor=this;reads++;
   const result=await baselineIndependentCapture.apply(this,args);
   if(warrenPipeline)completedWarrenEntryObservations++;
   if(nativeZero)completedNativeObservations++;
   return result;
 };
 let actualV2Witness:V2RecrossProducerWitness|undefined;
 if(inspectTerminalZero)DirectEntrySource.prototype.capture=function(db,signal,afterCommit){
  return baselineCapture.call(this,db,signal,afterCommit,w=>{actualV2Witness=w;});
 };
 if(incident||inspectTerminalZero||warrenPipeline)AccountScopedExchange.prototype.snapshot=async function(...args){
  const result=await originalSnapshot.apply(this,args);
  const scope=prepareEconomicClock.getStore();
  if(scope)scope.observedAtMs=result.observedAtMs;
  if(inspectTerminalZero){signedWorkerSnapshots.set(digest(result),structuredClone(result));if(signedWorkerSnapshots.size>16)signedWorkerSnapshots.delete(signedWorkerSnapshots.keys().next().value!);}
  return result;
 };
 const scopedHeldCapture=new AsyncLocalStorage<boolean>();
 if(stalledFee==="held_deadline")DirectEntrySource.prototype.captureHeld=function(db,id,signal){
  return scopedHeldCapture.run(!!signal,()=>originalHeldCapture.call(this,db,id,signal));
 };
 if(stalledFee||exitOverlap||incident||warrenPipeline)ProductionExecutor.prototype.prepareExitWithCommittedRequest=async function(...args){
  if(!preparedAt)preparedAt=performance.now();
  try{
   const economic:{observedAtMs?:number}={};
   const prepared=await (incident||warrenPipeline?prepareEconomicClock.run(economic,()=>originalPrepare.apply(this,args)):originalPrepare.apply(this,args));
   if((incident||warrenPipeline)&&Number.isSafeInteger(economic.observedAtMs))preparedEconomic.set(prepared.request.clientOrderId,economic.observedAtMs!);
   if(warrenPipeline&&warrenExpectExpiry)await pause(3100);
   if(exitOverlap){
    exitPrepareCount++;
    // Read the actual persisted source in both exact A/B builds. Recovery
    // timestamps and the fresh sealed book timestamp are not source stamps.
    activeExitClient=prepared.request.clientOrderId;
    latestOldest=ab?Number((await setup.query("SELECT decision->'ownedEvaluation'->'source'->>'original_oldest_ms' AS oldest FROM public.v13_production_intent WHERE id=$1",[prepared.id])).rows[0]?.oldest)
      :prepared.sealFreshness?.originalOldestMs??0;
    if(!exitPreparedAt){
     exitPreparedAt=Date.now();firstExitClient=prepared.request.clientOrderId;originalOldest=latestOldest;
    }
   }
   return prepared;
  }
  catch(error){
   if(error instanceof Error&&error.message.startsWith("protective_pre_intent_"))failedAttempt=error.message;
   throw error;
  }
 };
 const stages:Record<string,number>={}, durations:Record<string,number>={};
 let transportReached=0, mockWireCalls=0, recordedFailure="", oneSidedReads=0;
 const originalTiming=ProductionExecutor.prototype.startTiming, originalGate=ProductionExecutor.prototype.gate;
 const originalProof=ProductionLedger.prototype.finalAccountProof;
 const fetchDescriptor=Object.getOwnPropertyDescriptor(processCommittedPublicMetadata,'fetchImpl')!;
 const postExit=adverse==="post_exit_resume"||adverse==="post_exit_stop";
 let refuseExitHistory=postExit,blockedExitReads=0;
 const profiled=replay!==undefined&&adverse!=="protective_cycle"&&!postExit&&!exitOverlap&&!bufferReplay;
 const second=adverse?.startsWith("yes_1523")===true;
 let providerAt=0,finalGateFinished=0;
 const originalMarket=AccountScopedExchange.prototype.market,originalDispatch=ProductionExecutor.prototype.dispatch;
 const protectiveMarket=new AsyncLocalStorage<boolean>();
 if(stalledFee)AccountScopedExchange.prototype.market=function(...args){
  return protectiveMarket.run(args[3]==="EXIT",()=>originalMarket.apply(this,args));
 };
 const borders:Record<string,number>={};
 const feeReads:Array<{start:number,end:number,elapsedMs:number,phase?:'FINAL_MARKET'|'WIRE_FEE'}>=[];
 const phaseScope=new AsyncLocalStorage<'FINAL_MARKET'|'WIRE_FEE'>();
 const oldPhaseStart=FinalPublicMetadataPhases.prototype.start;
 if(second&&sameRestOverlap)FinalPublicMetadataPhases.prototype.start=function(phase,context){
    return phaseScope.run(phase,()=>oldPhaseStart.call(this,phase,context));
 };
 const originalTransaction=ProductionLedger.prototype.transaction, originalWireClock=ProductionLedger.prototype.assertFinalWireClock;
 if(adverse==="wire_expiry")ProductionLedger.prototype.assertFinalWireClock=function(){
  // Isolated test thread only. Delay the synchronous, post-sign wire clock itself.
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,bufferReplay==="stale"?5050:2200);
  return originalWireClock.call(this);
 };
 const transactionTimes:Array<{phase:string,checkoutBeginAccountLockMs:number,queries:Record<string,{count:number,ms:number}>}>=[];
 if(second)ProductionLedger.prototype.transaction=function(this:ProductionLedger,body,options){
  const start=performance.now();
  return originalTransaction.call(this,async(tx,a)=>{
   if(!stages.prepare_entry)return body(tx,a);
   const item={phase:stages.dispatch?"final_dispatch":durations.prepare_entry?"claim":"prepare",
    checkoutBeginAccountLockMs:Math.round(performance.now()-start),queries:{} as Record<string,{count:number,ms:number}>};
   transactionTimes.push(item);
   const port=tx as unknown as {query:(...args:unknown[])=>Promise<unknown>};
   const original=port.query;
   port.query=function(...args){
    const sql=String(args[0]),k=sql.includes("fixture_dispatch_gate_contention")||sql.includes("pg_sleep(")?"injected_wait":
     /FOR (?:UPDATE|SHARE)/i.test(sql)?"locking_sql":/^\s*(INSERT|UPDATE|DELETE)/i.test(sql)?"write_sql":"read_sql";
    const clock=performance.now(),result=original.apply(this,args);
    if(result&&typeof result.then==="function"){
     const done=()=>{const v=item.queries[k]??={count:0,ms:0};v.count++;v.ms+=performance.now()-clock;};
     void result.then(done,done);
    }
    return result;
   };
   try{return await body(tx,a);}finally{port.query=original;}
  },options);
 } as typeof originalTransaction;
 const gateTimes:Array<{phase:string,ms:number}>=[];
 if(profiled){
  if(second)AccountScopedExchange.prototype.market=async function(...args){
   if(stages.final_preparation)await pause(234);
   return originalMarket.apply(this,args);
  };
  const proof=originalProof;
  if(adverse==="duplicate_latency"||second){
   let injected=false;
   ProductionExecutor.prototype.gate=async function(...args){
    const at=Date.now(),phase=stages.final_preparation?"final":stages.dispatch?"dispatch":"prepare";
    const padPrepare=Boolean(stages.prepare_entry)&&!injected;
    if(padPrepare)injected=true;
    if(second&&phase==="dispatch"&&providerAt)await pad(at,465);
    const dbAt=Date.now();
    const result=await originalGate.apply(this,args);
    const sqlMs=Date.now()-dbAt;
    if(padPrepare)await pad(at,second?762:1918);
    if(second&&stages.prepare_entry){borders[phase+"GateSqlMs"]=(borders[phase+"GateSqlMs"]??0)+sqlMs;}
    if(second&&phase==="final"&&!finalGateFinished&&providerAt){
     // Place the unresolved portion before the private read, at the measured boundary.
     if(adverse==="yes_1523_lock"){
      const contender=await setup.connect();await contender.query("BEGIN");
      try{
       await contender.query("SELECT id FROM public.fixture_dispatch_gate_contention WHERE id=1 FOR UPDATE");
       const start=Date.now(),release=pause(1030).then(()=>contender.query("COMMIT"));
       try{await args[0].query("SELECT id FROM public.fixture_dispatch_gate_contention WHERE id=1 FOR UPDATE");}
       finally{await release;}
       borders.injectedRowLockMs=Date.now()-start;
      }finally{contender.release();}
     }else if(adverse==="yes_1523_db"||adverse==="yes_1523_plan"||adverse==="yes_1523_work"){
      const from=Date.now(),remaining=adverse==="yes_1523_work"?1030:Math.max(0,providerAt+4413-from);
      await args[0].query('SELECT pg_sleep($1)',[remaining/1000]);
      borders.injectedConnectionWaitMs=Date.now()-from;
     }else await pad(providerAt,4413);
     finalGateFinished=Date.now();
    }
    if(stages.prepare_entry)gateTimes.push({phase,ms:Date.now()-at});return result;
   };
  }
  ProductionLedger.prototype.finalAccountProof=async function(...args){
   if(stages.final_preparation)borders.proofStart??=Date.now();
   await proof.apply(this,args);
   if(stages.final_preparation)borders.proofEnd??=Date.now();
   // Unattributed serial work from the observed aggregate, outside either overlapping read.
   if(stages.final_preparation)await pause(second?60:465);
  };
  const original=ProductionExecutor.prototype.startTiming;
  ProductionExecutor.prototype.startTiming=function(stage,context){
   const done=original.call(this,stage,context),start=Date.now();stages[stage]=start;
   return (outcome,details)=>{durations[stage]=Date.now()-start; if(details?.error instanceof Error)recordedFailure=details.error.message; done(outcome,details);};
  };
 }
 const pad=async(start:number,ms:number)=>{if(start)await pause(Math.max(0,start+ms-Date.now()));};

 const setup=new NativePool({connectionString:url!,max:2});
 if(adverse==="revoked")ProductionExecutor.prototype.dispatch=async function(id){
  await setup.query("UPDATE private.strata_durable_owner_fee_state SET entry_revoked=true");
  return originalDispatch.call(this,id);
 };
 const controls:PersonalSessionControl[]=[];let control:PersonalSessionControl|undefined;
 const moved=new Set<string>(), finalExpired=new Set<string>();
 let interruptOutcome=false, interruptedReads=0;
 const heldTail=new Map<string,{start:number;dbEnd:number;oldest:number;minAgeAtDb:number;dbInjected:number}>();
 const wireTail:Array<{oldestAgeMs:number;remainingMs:number;finalDbMs:number;dbInjectedMs:number}>=[];
 const feeTail:number[]=[];
 const exactTailByReservation=new Map<string,{clientId:string;heldAgeAtFenceMs?:number;heartbeatAgeAtFenceMs?:number;
   economicObservedAtMs?:number;economicAgeAtLockedReadMs?:number;economicAgeAfterLockedReadMs?:number}>();
 const originalConnect=db.connect.bind(db),originalQuery=db.query;
 if(warrenPipeline)db.query=(async function(this:typeof db,...args:unknown[]){
  if(qty>0&&warrenDbDelayMs>0)await pause(warrenDbDelayMs);
  return Reflect.apply(originalQuery,this,args);
 }) as typeof db.query;
 if(exitOverlap)db.query=(function(this:typeof db,...args:unknown[]){
  if(!exactAdvisoryGate(args[0]))return Reflect.apply(originalQuery,this,args);
  return observeAdvisoryGate(args[0],()=>Reflect.apply(originalQuery,this,args));
 }) as typeof db.query;
 if(incident||exitOverlap||warrenPipeline)db.connect=(async (...args:unknown[])=>{
  const c=await (originalConnect as (...as:unknown[])=>Promise<any>)(...args);
  if(args.length||!c)return c;
  const query=c.query,release=c.release;
  let finalReservationId:string|undefined;
  c.release=(...as:unknown[])=>{c.query=query;c.release=release;return release.apply(c,as);};
  c.query=async (sql:unknown,...as:unknown[])=>{
   if(exitOverlap&&exactAdvisoryGate(sql))
    return observeAdvisoryGate(sql,()=>query.call(c,sql,...as));
   if(warrenPipeline&&qty>0&&warrenDbDelayMs>0)await pause(warrenDbDelayMs);
   if(!incident)return query.call(c,sql,...as);
   if(typeof sql==="string"&&sql.includes("AS source_age_ms")&&sql.includes("r.state='UNKNOWN'")&&
      !sql.startsWith("/* protective_final_clock_resample */ ")){
    const params=as[0] as string[];
    finalReservationId=params[1]!;
    const clientId=params[4]!;
    exactTailByReservation.set(finalReservationId,{clientId,economicObservedAtMs:preparedEconomic.get(clientId)});
   }
   if(finalReservationId&&typeof sql==="string"&&sql.includes("SELECT d.*,d.xmin::text AS row_revision")&&
      sql.includes("FROM private.strata_economic_exit_discharge d")){
    const sample=exactTailByReservation.get(finalReservationId);
    if(sample&&sample.economicObservedAtMs!==undefined&&sample.economicAgeAtLockedReadMs===undefined){
     sample.economicAgeAtLockedReadMs=Date.now()-sample.economicObservedAtMs;
     const result=await query.call(c,sql,...as);
     if(overnight&&[...finalExpired][0]===finalReservationId)
      await pause(Math.max(0,sample.economicObservedAtMs+5100-Date.now()));
     sample.economicAgeAfterLockedReadMs=Date.now()-sample.economicObservedAtMs;
     return result;
    }
   }
   if(typeof sql==='string'&&sql.includes('AS source_age_ms')&&sql.includes("r.state='UNKNOWN'")&&finalExpired.size<(overnight?3:2)){
    const params=as[0] as string[];
    const id=params[1]!;
    if(!finalExpired.has(id)){
     finalExpired.add(id);
     // Synthetic latency at the exact final query. The held BTC proof starts
     // older than the reservation/heartbeat, so only source age must fail.
     if(!overnight||finalExpired.size===2)await pause(3850);
     if(overnight&&finalExpired.size===3){
      const started=(await query.call(c,'SELECT transaction_timestamp() AS started')).rows[0].started;
      await setup.query("UPDATE private.kalshi_account_worker_lease SET heartbeat_at=$2::timestamptz-interval '4.9 seconds' WHERE execution_account_id=$1",[account,started]);
      await query.call(c,"SELECT pg_sleep(0.20)");
     }
    }
   }
   if(typeof sql==='string'&&sql.includes('AS source_age_ms')&&sql.includes("r.state='UNKNOWN'")&&finalExpired.size>=(overnight?3:2)){
    const params=as[0] as string[];
    if(!finalExpired.has(params[1]!)){
     if(sql.startsWith("/* protective_final_clock_resample */ "))return query.call(c,sql,...as);
     const start=performance.now();
     await query.call(c,'SELECT pg_sleep(0.850)');
     const injectedEnd=performance.now(), result=await query.call(c,sql,...as), dbEnd=performance.now();
     const row=result.rows[0], source=row?.owned_evaluation?.source;
     if(source){
      const oldest=Math.min(source.original_oldest_ms,Date.parse(source.evaluated_at)-Math.max(source.btc_provider_age_ms,source.btc_receive_age_ms,source.market_age_ms));
      heldTail.set(params[4]!,{start,dbEnd,oldest,minAgeAtDb:row.source_age_ms+Date.parse(source.evaluated_at)-oldest,dbInjected:injectedEnd-start});
      const phase=exactTailByReservation.get(params[1]!);
      if(phase){phase.heldAgeAtFenceMs=row.source_age_ms+Date.parse(source.evaluated_at)-oldest;
       phase.heartbeatAgeAtFenceMs=Number(row.heartbeat_age_ms);}
     }
     console.log("ATTEMPT_BOUND_FENCE",JSON.stringify({durable,matched:Boolean(source),sourceAge:source?
       Math.ceil(row.source_age_ms+Date.parse(source.evaluated_at)-heldTail.get(params[4]!)!.oldest):null,
       heartbeatAge:row?.heartbeat_age_ms,dbMs:Math.ceil(dbEnd-start),rawFeeReadsSoFar:feeTail.length}));
     return result;
    }
   }
   return query.call(c,sql,...as);
  };
  return c;
 }) as typeof db.connect;
 const zeroRecross=inspectTerminalZero||nativeZero;
 const priceBufferReplay=Boolean(bufferReplay), sizing=combinedZero||bufferReplay==='sizing'||bufferReplay==='sizing52';
 const sizing52=!!latency||bufferReplay==='sizing52',sizingCents=sizing52?52:51,sizingQuantity=sizing52?2700:2800;
 const verificationMaterial=sizing?nativeOwner?.verification??{keyId:'offline-verification-only',privateKey:generateKeyPairSync('rsa',{modulusLength:2048}).privateKey.export({type:'pkcs8',format:'pem'}).toString()}:null;
 let signedZeroHistoryReads=0, recrossOffer=false; const signedPostIocReadKinds=new Set<string>();
 let bufferMockTransportAt=0;
 const at=Date.now();let btc=ceilingReplay?(isNo?100010:99990):priceBufferReplay?99990:(quoteSwing||noIncident)?100010:profiled&&!second?100010:99990,cash=0,qty=0,reads=0;
 let priceRefusal=priceRetry,entryBookReads=0;
 const ticker=request.market, orders:Record<string,unknown>[]=[],fills:Record<string,unknown>[]=[];
 const submitted:Array<{id:string;reduce:boolean;count:number}>=[],httpErrors:string[]=[];
 const open=new Date(at-90000).toISOString(),close=new Date(at+810000).toISOString();
 const market={ticker,event_ticker:ticker+'-EVENT',series_ticker:'KXBTC15M',exchange_index:2,
  status:'active',floor_strike:100000,price_level_structure:'deci_cent',open_time:open,close_time:close,
  expiration_time:close,expected_expiration_time:close,latest_expiration_time:close,
  yes_bid_dollars:'0.5000',yes_ask_dollars:'0.5000',no_bid_dollars:'0.5000',no_ask_dollars:'0.5000'};
 if(incident)Object.assign(market,noIncident?{yes_bid_dollars:'0.4800',yes_ask_dollars:'0.5300',no_bid_dollars:'0.4700',no_ask_dollars:'0.5200'}:{yes_ask_dollars:'0.5100',no_bid_dollars:'0.4900'});
 const marketReference=refusalScenario?refusalOffer():referenceCents;
 if(ceilingReplay)Object.assign(market,isNo?
   {yes_bid_dollars:(1-marketReference/100).toFixed(4),no_ask_dollars:(marketReference/100).toFixed(4),yes_ask_dollars:'0.5600',no_bid_dollars:'0.4400'}:
   {yes_bid_dollars:'0.4400',no_ask_dollars:'0.5600',yes_ask_dollars:(marketReference/100).toFixed(4),
    no_bid_dollars:(1-marketReference/100).toFixed(4)});
 // Like the Direct-only qualification, require the complete venue tick grid.
 if(quoteSwing||combinedZero)Object.assign(market,{price_level_structure:'tapered_deci_cent',price_ranges:[{start:'0.0000',end:'0.1000',step:'0.0010'},{start:'0.1000',end:'0.9000',step:'0.0100'},{start:'0.9000',end:'1.0000',step:'0.0010'}]});
 const archive=latency?[3,2,1].map(n=>economicSettlementFixture(at-n*45000,false,n)):[];
 const held=economicSettlementFixture(at);
 // Keep the new live market distinct from the historical already-settled market.
 let successor='KXBTC15M-REHEARSAL-SUCCESSOR';market.ticker=successor;market.event_ticker=successor+'-EVENT';
 const savedSubmit=AccountScopedExchange.prototype.submit,savedCancel=AccountScopedExchange.prototype.cancel;
 const register=DirectEntrySource.prototype.registerNative;
 let orphanRejected=0,changedReleaseRejected=0;
 let nativeFences=0,transportMutations=0,firstClient="",nativeClient="";
 let nativeRuntime:Pool|undefined;
 let controlObservation:Awaited<ReturnType<typeof checkIndependentAccount>>|undefined;
 const nativeFailures:string[]=[];
 let verifyOwner:(()=>Promise<void>)|undefined;
 let verifiedKeys=0,verifiedBalances=0,directReleaseRejected=0,disabledReleaseRejected=0;
 // Synthetic transport timings apply only in isolated PG17, equally to the
 // unmodified and candidate executors. Never patch the clock or pin a new tick.
 const originalExact=DirectEntrySource.prototype.readExact;
 const times:Record<string,number>={};
 let wireSql=0;
 let single=0,projected=0,queries=0,preparedGates=0,rechecks=0,claimChanged=false,failure="",gateReason="",outcome="";
 const modelDelay=delayFee||["incident","fixed","slow","off"].includes(latency??"")||(ceilingReplay&&latency==="price");
 // Observe only. Each release sees the same original production clock,
 // real PostgreSQL callbacks, authenticated history and loopback transport.
 const measureZero=classRecross&&process.env.STRATA_FIXTURE_ENABLE_REFUSAL==="true";
 const freshClock=measureZero&&process.env.STRATA_FIXTURE_FRESH_CLOCK==="true";
 type Trace={provider:number;origin:number;stage:string;spans:[string,number,number][];sql:Record<string,number[]>};
 let trace:Trace|undefined;
 const ms=(n:number)=>Math.round(n*100)/100;
 if(measureZero){
   DirectEntrySource.prototype.capture=async function(...args){
     const id=await baselineCapture.apply(this,args);
     if(id){
       const event=this.readConsumedBrtiDiagnostic();assert.ok(event?.current);
       trace={provider:event.providerAtMs,origin:performance.now(),stage:"captured",spans:[],sql:{}};
     }
     return id;
   };
   ProductionExecutor.prototype.startTiming=function(stage,context){
     const done=originalTiming.call(this,stage,context),t=trace;
     if(!t)return done;
     const prev=t.stage,start=performance.now();t.stage=stage;
     return (result,extra)=>{
       t.spans.push([stage,ms(start-t.origin),ms(performance.now()-start)]);
       t.stage=prev;return done(result,extra);
     };
   };
   ProductionLedger.prototype.transaction=async function(this:ProductionLedger,body,options){
     const t=trace;
     if(!t)return originalTransaction.call(this,body,options);
     const start=performance.now(),where=t.stage;
     try{
       return await originalTransaction.call(this,async(tx,a)=>{
         const port=tx as unknown as {query:(...args:unknown[])=>Promise<unknown>};
         const raw=port.query;
         port.query=async function(...args){
           const stage=t.stage,at=performance.now();
           try{return await raw.apply(this,args);}
           finally{(t.sql[stage]??=[]).push(ms(performance.now()-at));}
         };
         try{return await body(tx,a);}finally{port.query=raw;}
       },options);
     }finally{t.spans.push(["tx/"+where,ms(start-t.origin),ms(performance.now()-start)]);}
   } as typeof originalTransaction;
 }
 const sinceTick=()=>Date.now()-providerAt;
 const mark=(name:string)=>{if(providerAt)times[name]??=sinceTick();};
 const delay=waitForFixtureElapsed;
 if(latency){
   ProductionLedger.prototype.assertFinalWireClock=function(){
     mark("feeFence");
     if(ceilingReplay)return originalWireClock.call(this);
     originalWireClock.call(this);
     // The entry-clock classifier owns this synthetic refusal. It runs after
     // the real fee and authority guards. Never enter the order transport.
     nativeFences++;
     throw Error("fixture_clock_complete_orders_disabled");
   };
   DirectEntrySource.prototype.capture=async function(...args){
     const id=await baselineCapture.apply(this,args);
     if(id&&!providerAt){
       const d=this.readConsumedBrtiDiagnostic();assert.ok(d?.current);
       providerAt=d.providerAtMs;mark("capture");
       if(modelDelay)await delay(providerAt,259);
     }
     return id;
   };
   ProductionExecutor.prototype.startTiming=function(stage,context){
     const done=originalTiming.call(this,stage,context);
     if(!providerAt||outcome)return done;
     mark(stage);
     return (result,extra)=>{
       mark(stage+"End");
       if(ceilingReplay&&stage==="final_preparation"&&result==="completed")mark(stress==="double"?"preFee":"fee");
       if((aboveClass||fourthRefusal)&&stage==="final_preparation"&&extra?.finalComparison)
         comparison50=extra.finalComparison;
       if((stage==="final_preparation"||stage==="wire_source_admission")&&extra&&"finalSourceGate" in extra)
         gateReason=String(extra.finalSourceGate??"");
       if(stage==="dispatch"){
         outcome=result;
         if(extra?.error instanceof Error&&/^[a-z0-9_]{1,90}$/.test(extra.error.message))failure=extra.error.message;
       }
       return done(result,extra);
     };
   };
   DirectEntrySource.prototype.readExact=async function(...args){
     const final=times.final_preparation!==undefined&&!outcome;
     // Preserve the fifth original-clock miss independently of the fast
     // successful profile. No fresh book, timestamp or BRTI event is supplied.
     if(final&&fifth&&latency==="fixed")await delay(providerAt,3197);
     if(final)mark("source");
     else if(modelDelay&&providerAt&&times.book===undefined)await pause(52);
     const result=await originalExact.apply(this,args);
     if(final)mark("sourceEnd");
     return result;
   };
   ProductionLedger.prototype.finalAccountProof=async function(...args){
     const final=times.final_signed_snapshotEnd!==undefined&&!outcome;
     if(final)mark("flat");
     const result=await originalProof.apply(this,args);
     if(final)mark("flatEnd");
     return result;
   };
   ProductionLedger.prototype.transaction=async function(this:ProductionLedger,body,options){
     if(!providerAt||outcome)return originalTransaction.call(this,body,options);
     if(refusalPressure&&times.prepare_entryEnd!==undefined&&times.dispatch===undefined&&
       refusalRound===2&&times.claimPause===undefined){
       mark("claimPause");
       await delay(providerAt+times.claimPause,72);
       mark("claimResume");
     }
     if(times.dispatch!==undefined&&!claimChanged){
       claimChanged=true;
       // Inject only after the real dispatch claim commits, outside the next
       // fenced transaction. This account exists only in the disposable cluster.
       if(latency==="lease"){
         assert.equal((await setup.query("UPDATE private.kalshi_account_worker_lease SET fencing_token=fencing_token+1 WHERE execution_account_id=$1",[account])).rowCount,1);
       }
       if(latency==="stop"){
         const {armTransaction}=await import("./ownerArmStore");
         const {cancelOwnerArmInTransaction}=await import("./ownerArmContext");
         const {RELEASE_LEASE_SQL}=await import("./accountScopedExecution");
         await armTransaction(nativeRuntime!,async c=>{
           await cancelOwnerArmInTransaction(c,owner);
           await c.query(RELEASE_LEASE_SQL,[account,owner,new Date().toISOString()]);
         });
       }
       if(latency==="credential"){
         assert.equal((await setup.query("UPDATE private.kalshi_connection_credentials SET verified_at=clock_timestamp() WHERE owner_user_id=$1 AND role='verification'",[owner])).rowCount,1);
       }
       if(latency==="reserve"){
         // Change the reserve coherently (intent and total) but leave the
         // approved economics untouched. FINAL must reject that difference.
         assert.equal((await setup.query(`WITH changed AS (
           UPDATE public.v13_production_intent SET reserved_micros=reserved_micros+10000
           WHERE account_id=$1 AND market=$2 AND kind='ENTRY' AND state='DISPATCHED' RETURNING account_id
         ) UPDATE public.v13_production_account SET reserved_micros=reserved_micros+10000
         WHERE id IN (SELECT account_id FROM changed)`,[account,successor])).rowCount,1);
       }
     }
     const roundTrip=times.prepare_entryEnd!==undefined&&times.final_signed_snapshot===undefined?23:25;
     const value=await originalTransaction.call(this,async(tx,a)=>{
       if(modelDelay)await pause(roundTrip);
       const port=tx as unknown as {query:(...args:unknown[])=>Promise<unknown>};
       const raw=port.query;
       port.query=async function(...args){
         const sql=String(args[0]);
         if(!outcome){
           queries++;
           if(sql.includes(" AS remaining_ids"))rechecks++;
           if(times.prepare_entryEnd===undefined&&sql.includes(" AS has_uncertain_order")&&
             !sql.includes(" AS remaining_ids")&&(args[1] as unknown[])?.[2]===false)preparedGates++;
           if(sql.startsWith("SELECT private.strata_has_economic_exit_discharge("))single++;
           if(sql.startsWith("WITH selected AS MATERIALIZED (")&&sql.includes("strata_has_economic_exit_discharge("))projected++;
         }
         if(!outcome&&times.preFee!==undefined&&times.fee===undefined){
           await delay(providerAt,2833);
           mark("fee");
         }
         const wireMark=!outcome&&times.fee!==undefined&&times.feeFence===undefined?
           "wire"+String.fromCharCode(65+wireSql++):null;
         if(wireMark==="wireA"&&ceilingReplay&&stress!=="double"&&latency==="late")
           await delay(providerAt,3030);
         if(wireMark)mark(wireMark);
         if(wireMark&&stress==="guards"&&sql.startsWith("WITH standing AS MATERIALIZED")){
           const original=args[1] as unknown[];
           // Same locks, real PG, independent read-only controls. Never count
           // extra probes as production timing evidence.
           for(const [index,replacement] of [[0,randomUUID()],[1,randomUUID()],[2,"0".repeat(64)],
               [3,"0".repeat(64)],[4,"strata-api-reviewed://kxbtc15m/"+randomUUID()],
               [5,Number(original[5])+1],[6,randomUUID()],[8,"0".repeat(40)]] as const){
             const params=[...original];params[index]=replacement;
             const result=await raw.call(this,sql,params) as {rows:{id:string|null}[]};
             assert.equal(result.rows.length,1);assert.equal(result.rows[0]?.id,null);
             guardQueries++;
           }
         }
         const r=await raw.apply(this,args);
         if(wireMark)mark(wireMark+"QueryEnd");
         if(modelDelay&&!outcome)await pause(roundTrip);
         if(wireMark&&delayFee&&sql.includes("UPDATE private.strata_api_fee_standing_delegations d")){
           // Minimum total fee interval of the prior miss, not an earlier
           // clock, cached row, substituted tick, or replacement market book.
           assert.equal(delayedFee,false);delayedFee=true;
           await delay(providerAt+times.fee,448);
         }
         if(wireMark)mark(wireMark+"End");
         return r;
       };
       try{return await body(tx,a);}finally{port.query=raw;}
     },options);
     if(modelDelay&&!outcome)await pause(roundTrip);
     return value;
   } as typeof originalTransaction;
   AccountScopedExchange.prototype.market=async function(...args){
     if(!providerAt||outcome)return originalMarket.apply(this,args);
     const prep=times.dispatch===undefined,t=Date.now(),name=prep?"book":"finalBook";
     mark(name);
     let value=await originalMarket.apply(this,args);
     if(ceilingReplay){
       assert.equal(args[0],successor);assert.equal(args[1],sideExpected);
       const cents=Math.round(Number(value.bestAskDollars)*100);
       if(prep){
         sampled=cents;
         if(refusalScenario&&refusalRound<2)assert.equal(cents,53);
         else assert.ok(value.asks.some(l=>Number(l.priceDollars)===(firstAsk===45 ? .46 : firstAsk/100)));
       }else{
         lastAsk=cents;
         if(fourthRefusal)freshDebit50=value.fee.cashRisk?.entryCashDebitPerContractMicros??0;
         if(feeDrift){
           assert.ok(value.fee.cashRisk);
           const risk={...value.fee.cashRisk,feeMetadataDigest:"b".repeat(64)};
           assert.notEqual(risk.feeMetadataDigest,value.fee.cashRisk.feeMetadataDigest);
           risk.modelFingerprint=cashRiskModelFingerprint(risk);
           const fee={...value.fee,cashRisk:risk};
           fee.fingerprint=cashRiskFeeFingerprint(fee);
           assert.ok(validEntryCashRisk(fee));
           value={...value,fee};
         }
       }
     }
     if(modelDelay)await delay(t,prep?506:108);
     mark(name+"End");
     return value;
   };
   AccountScopedExchange.prototype.snapshot=async function(...args){
     if(times.final_signed_snapshot===undefined||times.final_signed_snapshotEnd!==undefined)return originalSnapshot.apply(this,args);
     const start=Date.now();
     if(modelDelay)await pause(latency==="slow"?1210:515);
     const value=await originalSnapshot.apply(this,args);
     if(ceilingReplay){
       verifiedSnapshot=value.authenticated===true&&value.complete===true&&value.cashExact===true&&!value.unexplainedCashActivity;
       assert.ok(verifiedSnapshot);
     }
     if(modelDelay)await delay(start,latency==="slow"?1383:693);
     // Simulate an independently late response, even if dispatch began earlier.
     if(latency==="fixed")await delay(providerAt,2973);
     if(latency==="gap"){clearInterval(brtiTimer);brtiSocket!.close();}
     return value;
   };
 }
 if(nativeZero){
   // Never invoke the order implementation, signer or a mutating transport.
   // The real executor supplies FINAL. The first response is available only
   // from the independent authenticated mock history on a later worker poll.
   DirectEntrySource.prototype.registerNative=async function(tx,source,now){
     await register.call(this,tx,source,now);
     const role=(await tx.query("SELECT session_user AS login,current_user AS acting")).rows[0];
     assert.deepEqual(role,{login:"strata_native_registration_fixture",acting:"strata_native_registration_fixture"});
     // Force the real deferred constraint while this is still only a source.
     // Restore the savepoint so normal PREPARE has to satisfy it at COMMIT.
     await tx.query("SAVEPOINT source_without_intent");
     try{
       await assert.rejects(tx.query("SET CONSTRAINTS public.strata_native_zero_registered IMMEDIATE"),
         /native_recross_atomic_registration_missing/);
       orphanRejected++;
     }finally{await tx.query("ROLLBACK TO SAVEPOINT source_without_intent");}
   };
   ProductionExecutor.prototype.dispatch=async function(id){
     // The deliberate SHA mismatch consumes the prepared handoff by design.
     // Keep that independent negative in the original qualification profile.
     // The A/B clock profile instead measures one untouched first dispatch.
     if(firstClient&&!freshClock&&changedReleaseRejected===0){
       const check=async()=>(await setup.query(`SELECT state,dispatch_at,reserved_micros,capability_digest
         FROM public.v13_production_intent WHERE id=$1 AND account_id=$2`,[id,account])).rows[0];
       const before=await check();
       assert.equal(before.state,"PREPARED");assert.equal(before.dispatch_at,null);
       process.env.STRATA_NATIVE_ZERO_RECROSS_SHA="b".repeat(40);
       try{await assert.rejects(originalDispatch.call(this,id),
         measureZero&&process.env.STRATA_CHAMPION_RECROSS_READ_BATCH_ENABLED==="true"
           ?/native_recross_read_binding_changed/:/native_recross_dispatch_custody/);}
       finally{process.env.STRATA_NATIVE_ZERO_RECROSS_SHA=sha;}
       assert.deepEqual(await check(),before);
       assert.equal(nativeFences,1);assert.equal(transportMutations,0);
       changedReleaseRejected++;
     }
     return originalDispatch.call(this,id);
   };
   AccountScopedExchange.prototype.cancel=async()=>{transportMutations++;throw Error("orders_disabled");};
   const verifyTamper=(ledger:ProductionLedger)=>{
         // Revoke just Direct after FINAL, keeping native and BRTI current.
         process.env.STRATA_DIRECT_PRECISION_RELEASE_SHA="b".repeat(40);
         try{assert.throws(()=>originalWireClock.call(ledger),/direct_rounding_release_changed/);}
         finally{process.env.STRATA_DIRECT_PRECISION_RELEASE_SHA=sha;}
         directReleaseRejected++;
         process.env.STRATA_DIRECT_PRECISION_ENABLED="false";
         try{assert.throws(()=>originalWireClock.call(ledger),/direct_rounding_release_changed/);}
         finally{process.env.STRATA_DIRECT_PRECISION_ENABLED="true";}
         disabledReleaseRejected++;
         const token=ledger.currentWireScopeToken;
         try{
           ledger.currentWireScopeToken=()=>Object.freeze({});
           assert.throws(()=>originalWireClock.call(ledger),/direct_rounding_wire_authority_unverified/);
         }finally{ledger.currentWireScopeToken=token;}
   };
   if(classRecross)ProductionLedger.prototype.assertFinalWireClock=function(){
     if(firstClient)verifyTamper(this);
     return originalWireClock.call(this);
   };
   // Champion uses the production adapter (including signing, not an emulated submit).
   if(!ceilingReplay&&!classRecross)AccountScopedExchange.prototype.submit=async function(request,final){
     assert.ok(ProductionExecutor.isFinalFence(final));
     try{
       await final();
       const ledger=actualV2Executor!.ledger;
       if(combinedZero&&firstClient)verifyTamper(ledger);
       if(latency){
         assert.equal(request.action,"BUY");assert.equal(request.market,successor);
         if(latency==="unknown"){
           // A plain error after FINAL is deliberately ambiguous. Never call
           // the venue or retry this intent to manufacture an outcome.
           originalWireClock.call(ledger);
           nativeFences++;
           throw Error("native_fixture_orders_disabled");
         }
         if(stress==="double")await delay(providerAt,2833);
         else if(latency==="late")await delay(providerAt,3030);
         assert.ok(this.fetchImpl&&this.fetchImpl!==globalThis.fetch);
         // Unsigned, synthetic body for the supervisor's actual fee pipeline.
         // The synchronous wire check above ALWAYS throws before raw transport.
         // The outer fixture independently rejects every non-GET.
         mark("fee");
         await this.fetchImpl("https://external-api.kalshi.com/trade-api/v2/portfolio/events/orders",{
           method:"POST",body:JSON.stringify(encodeProductionOrder(request))});
         assert.fail("disposable transport unexpectedly returned");
       }else ledger.assertFinalWireClock();
     }
     catch(err){nativeFailures.push((err as Error).message);throw err;}
     assert.equal(request.action,"BUY");assert.equal(request.market,successor);
     nativeFences++;
     if(!firstClient){
       firstClient=request.clientOrderId;
       orders.push({order_id:randomUUID(),client_order_id:firstClient,ticker:successor,book_side:'bid',
         subaccount_number:1,exchange_index:2,created_time:new Date().toISOString(),status:'canceled',
         yes_price_dollars:(request.limitMicros/1000000).toFixed(4),
         initial_count_fp:request.contracts!.toFixed(2),fill_count_fp:'0.00',remaining_count_fp:'0.00',reduce_only:false});
     } else nativeClient=request.clientOrderId;
     throw Error('native_fixture_orders_disabled');
   };
 }
 let gapReads=0,settledAt="",beforeDebit=0,heldRefusal="";
 const dischargeState=async()=>(await setup.query(`SELECT payload_digest,
    private.strata_has_economic_exit_discharge($1,client_order_id) AS current
   FROM private.strata_economic_exit_discharge WHERE execution_account_id=$1 ORDER BY client_order_id`,[account])).rows;
 let initialDischarges:Awaited<ReturnType<typeof dischargeState>>=[];
 const savedHeld=ProductionLedger.prototype.reconcileHeld;
 if(missingHistory)ProductionLedger.prototype.reconcileHeld=async function(...args){
   try{return await savedHeld.apply(this,args);}
   catch(e){heldRefusal=(e as Error).message;throw e;}
 };
 const recorder=ceilingReplay||classRecross?await localSignedRecorder(material,(body,id,index)=>{
   mark("loopback");
   assert.equal(AccountScopedExchange.prototype.submit,savedSubmit);
   assert.ok(index===0||classRecross&&index===1);
   assert.equal(body.ticker,successor);assert.equal(body.side,isNo?"ask":"bid");
   assert.equal(body.count,countExpected.toFixed(2));
   assert.equal(body.price,isNo?"0.4800":(ceilingCents/100).toFixed(4));
   encodedCeiling=true;nativeFences++;
   if(ackGap){
     const created_time=new Date().toISOString();
     beforeDebit=cash;cash-=14511800;qty=2700;
     orders.push({order_id:id,client_order_id:body.client_order_id,ticker:successor,book_side:'bid',
       subaccount_number:1,exchange_index:2,created_time,status:'executed',yes_price_dollars:body.price,
       initial_count_fp:body.count,fill_count_fp:body.count,remaining_count_fp:'0.00',reduce_only:false});
     fills.push({trade_id:'ack-gap-fill',order_id:id,ticker:successor,count_fp:body.count,yes_price_dollars:body.price,
       no_price_dollars:'0.4800',fee_cost:'0.471800',subaccount_number:1,exchange_index:2,created_time});
   }
   if(classRecross){
     if(index===1){nativeClient=body.client_order_id;return false;}
     firstClient=body.client_order_id;
     orders.push({order_id:id,client_order_id:firstClient,ticker:successor,book_side:'bid',
       subaccount_number:1,exchange_index:2,created_time:new Date().toISOString(),status:'canceled',
       yes_price_dollars:body.price,initial_count_fp:body.count,fill_count_fp:'0.00',remaining_count_fp:'0.00',reduce_only:false});
   }
   return latency!=="unknown";
 }):null;
 const respond=(body:unknown,status=200)=>new Response(JSON.stringify(body),{status,headers:{'content-type':'application/json'}});
 globalThis.fetch=async(input,init)=>{
  const u=new URL(typeof input==='string'?input:input instanceof URL?input.href:input.url);
  const path=u.pathname,method=init?.method??'GET';
  if(recorder&&method==="POST"&&init){
    if(measureZero){
      assert.ok(trace);
      console.log("NATIVE_ZERO_STAGES",JSON.stringify({durable,index:recorder.records.length,
        captureAgeMs:ms(Date.now()-trace.provider-(performance.now()-trace.origin)),transportAgeMs:Date.now()-trace.provider,
        spans:trace.spans,sql:trace.sql}));
      trace=undefined;
    }
    mark("transport");return recorder.send(u,init);
  }
  if(nativeZero&&(method!=='GET'||(input instanceof Request&&input.method!=='GET'))){
   transportMutations++;throw Error('native_fixture_mutation_at_transport');
  }
  if(u.origin==='https://api.exchange.coinbase.com'&&method==='GET'){
   if(stalledFee==="held_deadline"&&scopedHeldCapture.getStore()&&!stalledAt){
    stalledAt=performance.now();const signal=init?.signal;
    assert.ok(signal,"exact held provider obtains the original deadline signal");
    await new Promise<void>(resolve=>{
     const onAbort=()=>{abortAt=performance.now();abortName=signal.reason?.name??"";setTimeout(()=>{lateReadReturned=true;resolve();},320);};
     if(signal.aborted)onAbort();else signal.addEventListener("abort",onAbort,{once:true});
    });
   }
   reads++;const stamp=Date.now()-(incident&&qty>0?1550:ab&&qty>0&&exitPrepareCount===0?1500:profiled?(second?1348:1449):0);
   if(second&&btc>100000&&!providerAt)providerAt=stamp;
   return respond({price:String(btc),time:new Date(stamp).toISOString()});
  }
  try{
   assert.equal(u.origin,'https://external-api.kalshi.com');
   if(sizing&&verificationMaterial&&method==='GET'&&['/trade-api/v2/api_keys','/trade-api/v2/portfolio/subaccounts/balances'].includes(path)){
    const keys=path.endsWith('api_keys'), signer=keys?verificationMaterial:material,h=new Headers(init?.headers),ts=h.get('KALSHI-ACCESS-TIMESTAMP');
    assert.equal(h.get('KALSHI-ACCESS-KEY'),signer.keyId);
    assert.ok(verify('sha256',Buffer.from(ts+'GET'+path),{key:createPublicKey(signer.privateKey),padding:constants.RSA_PKCS1_PSS_PADDING,saltLength:32},Buffer.from(h.get('KALSHI-ACCESS-SIGNATURE')!,'base64')));
    if(combinedZero){if(keys)verifiedKeys++;else verifiedBalances++;}
    return keys?respond({api_keys:[{api_key_id:material.keyId,subaccount:1,scopes:['read','write::trade']},{api_key_id:verificationMaterial.keyId,scopes:['read']}]}):
      respond({subaccount_balances:[{subaccount_number:1,exchange_index:2,balance:'25.0000',updated_ts:Date.now()}]});
   }
   if(process.env.STRATA_FIXTURE_FEE_WINDOW&&/^\/trade-api\/v2\/(portfolio|historical)\//.test(path)){
    const headers=new Headers(init?.headers),ts=headers.get('KALSHI-ACCESS-TIMESTAMP');
    assert.equal(method,'GET');assert.equal(headers.get('KALSHI-ACCESS-KEY'),material.keyId);
    assert.ok(verify('sha256',Buffer.from(ts+'GET'+path),{key:createPublicKey(material.privateKey),
      padding:constants.RSA_PKCS1_PSS_PADDING,saltLength:32},Buffer.from(headers.get('KALSHI-ACCESS-SIGNATURE')!,'base64')));
    return respond({balance_dollars:'25.000000',subaccount:1,exchange_index:2,
      orders:[],fills:[],market_positions:[],settlements:[],cursor:''});
   }
   if(method==='POST'){
    if(profiled){mockWireCalls++;transportReached=Date.now();assert.equal(JSON.parse(String(init?.body)).side,second?'bid':'ask');assert.equal(JSON.parse(String(init?.body)).price,'0.5000');return respond({},503);}
    assert.equal(path,'/trade-api/v2/portfolio/events/orders');
    const h=new Headers(init?.headers),ts=h.get('KALSHI-ACCESS-TIMESTAMP')!;
    assert.equal(h.get('KALSHI-ACCESS-KEY'),material.keyId);
    assert(verify('sha256',Buffer.from(ts+'POST'+path),{key:createPublicKey(material.privateKey),padding:constants.RSA_PKCS1_PSS_PADDING,saltLength:32},Buffer.from(h.get('KALSHI-ACCESS-SIGNATURE')!,'base64')));
    const b=JSON.parse(String(init?.body)),count=Math.round(Number(b.count)*100),id='venue-'+(submitted.length+1);
    if(warrenPipeline&&b.reduce_only===true){
     const receivedAt=Date.now();
     const row=(await setup.query(`SELECT i.decision->'ownedEvaluation'->'source' source,
        p.decision->'source'->>'bot_strategy_id' AS opening_bot
       FROM public.v13_production_intent i JOIN public.v13_production_intent p
        ON p.id=i.parent_id AND p.account_id=i.account_id
       WHERE i.account_id=$1 AND i.client_order_id=$2`,[account,b.client_order_id])).rows[0];
     assert.equal(row?.opening_bot,WARREN_BOT,'fixture must exercise the recorded Warren strategy');
     const source=row?.source,provider=source?.brti?.sourceTimestampMs;
     assert.ok(source?.brti,'Warren exit must use a genuine fixture-publisher BRTI capability');
     const age=receivedAt-Number(provider??source.original_oldest_ms);
     assert.ok(age>=0&&age<=3000,JSON.stringify({age,brti:source.brti}));
     const economicAt=preparedEconomic.get(String(b.client_order_id));
     assert.ok(Number.isSafeInteger(economicAt),'actual signed preparation snapshot must be retained');
     const economicAgeMs=receivedAt-economicAt!;
     assert.ok(economicAgeMs>=0&&economicAgeMs<=5000,'original economic proof must still be fresh at raw transport');
     console.log('WARREN_BRTI_EXIT_WIRE',JSON.stringify({readDelayMs:warrenReadDelayMs,dbDelayMs:warrenDbDelayMs,
       ageMs:age,economicAgeMs,side:b.side,price:b.price,count:b.count,reduceOnly:b.reduce_only}));
    }
    assert.equal(b.ticker,successor);assert.equal(b.subaccount,1);assert.equal(b.exchange_index,2);
    assert.equal(b.time_in_force,'immediate_or_cancel');assert(!submitted.some(x=>x.id===b.client_order_id));
    assert(Number.isSafeInteger(count)&&count>0);assert.equal(b.reduce_only,incident?submitted.length>0:submitted.length===1);
    const reducing=b.reduce_only===true,orderTime=new Date().toISOString();
    if(incident&&reducing){
     const t=heldTail.get(b.client_order_id);assert.ok(t,'actual final SQL must precede mock wire');
     assert.ok(t.dbInjected>=840,'native PostgreSQL wait must be exercised');
     const age=Math.ceil(Math.max(Date.now()-t.oldest,t.minAgeAtDb+(performance.now()-t.dbEnd)));
     wireTail.push({oldestAgeMs:age,remainingMs:5000-age,finalDbMs:Math.ceil(t.dbEnd-t.start),dbInjectedMs:Math.ceil(t.dbInjected)});
    }
    if(priceBufferReplay&&!reducing){
     bufferMockTransportAt=Date.now();
     assert.equal(b.side,'bid');assert.equal(b.price,sizing?(sizingCents/100).toFixed(4):'0.4900');if(sizing)assert.equal(count,sizingQuantity);
     assert.equal(submitted.length,0);
     submitted.push({id:b.client_order_id,reduce:false,count});
     if(zeroRecross){
      orders.push({order_id:id,client_order_id:b.client_order_id,ticker:successor,book_side:'bid',
       subaccount_number:1,exchange_index:2,created_time:orderTime,status:'canceled',
       yes_price_dollars:b.price,initial_count_fp:b.count,fill_count_fp:'0.00',remaining_count_fp:'0.00',reduce_only:false});
      return respond({order_id:id,client_order_id:b.client_order_id,fill_count:'0.00',remaining_count:'0.00',ts_ms:Date.now()},201);
     }
     return respond({message:'fixture_transport_outcome_unknown'},503);
    }
    if(quoteSwing){
     assert.equal(b.side,reducing?'bid':'ask');
     if(reducing)assert.equal(count,qty);
     else{assert.equal(b.price,'0.5100');assert.equal(b.count,'3.00');}
     const executions=reducing?[[count,Math.round((1-Number(b.price))*100)]]:quoteSwing==='partial'?[[100,48]]:[[100,48],[200,49]];
     const filled=executions.reduce((n,[size])=>n+size!,0),filledFp=(filled/100).toFixed(2);
     qty+=reducing?-filled:filled;
     submitted.push({id:b.client_order_id,reduce:reducing,count});
     orders.push({order_id:id,client_order_id:b.client_order_id,ticker:successor,book_side:b.side,
      subaccount_number:1,exchange_index:2,created_time:orderTime,status:filled<count?'canceled':'executed',yes_price_dollars:b.price,
      initial_count_fp:b.count,fill_count_fp:filledFp,remaining_count_fp:'0.00',reduce_only:reducing});
     for(const [idx,[size,noCents]] of executions.entries()){
      const paid=size!*noCents!*100,fee=Math.round(.07*(noCents!/100)*(1-noCents!/100)*(size!/100)*1e6);
      cash+=reducing?paid-fee:-paid-fee;
      fills.push({trade_id:'fill-'+id+'-'+idx,order_id:id,ticker:successor,count_fp:(size!/100).toFixed(2),
       yes_price_dollars:((100-noCents!)/100).toFixed(4),no_price_dollars:(noCents!/100).toFixed(4),fee_cost:(fee/1e6).toFixed(6),
       subaccount_number:1,exchange_index:2,created_time:orderTime});
     }
     return respond({order_id:id,client_order_id:b.client_order_id,fill_count:filledFp,remaining_count:'0.00',ts_ms:Date.now()},201);
    }
    if(exitOverlap&&reducing){
     const wireAt=Date.now();
     const own=(await setup.query("SELECT decision->'ownedEvaluation'->'source'->>'original_oldest_ms' AS oldest FROM public.v13_production_intent WHERE client_order_id=$1",[b.client_order_id])).rows[0];
     exitWireAge=wireAt-Number(own?.oldest);
     wireExitClient=b.client_order_id;
    }
    assert.equal(b.side,noIncident?(reducing?'bid':'ask'):(reducing?'ask':'bid'));if(reducing)assert.equal(count,qty);
    const fill=incident&&!overnight&&reducing&&submitted.length<=4?0:count;
    const yesCents=Math.round(Number(b.price)*100),cents=noIncident?100-yesCents:yesCents,gross=fill*cents*100;
    const fee=fill?(incident?(noIncident?(reducing?34700:35000):(reducing?52000:52500)):10000):0;
    if(incident)assert.equal(count,incidentQuantity);
    if(incident&&fill)assert.equal(cents,reducing?45:noIncident?52:51);
    qty+=reducing?-fill:fill;cash+=reducing?gross-fee:-gross-fee;
    submitted.push({id:b.client_order_id,reduce:reducing,count});
    const fp=(fill/100).toFixed(2);
    orders.push({order_id:id,client_order_id:b.client_order_id,ticker:successor,book_side:b.side,
     subaccount_number:1,exchange_index:2,created_time:orderTime,status:fill===count?'executed':'canceled',yes_price_dollars:b.price,
     initial_count_fp:b.count,fill_count_fp:fp,remaining_count_fp:'0.00',reduce_only:reducing});
    if(fill)fills.push({trade_id:'fill-'+id,order_id:id,ticker:successor,count_fp:fp,
     yes_price_dollars:b.price,no_price_dollars:(1-Number(b.price)).toFixed(4),fee_cost:(fee/1000000).toFixed(6),
     subaccount_number:1,exchange_index:2,created_time:orderTime});
    if(incident&&!overnight&&reducing)interruptOutcome=true;
    return respond({order_id:id,client_order_id:b.client_order_id,fill_count:fp,remaining_count:(count/100-fill/100).toFixed(2),ts_ms:Date.now()},201);
   }
   assert.equal(method,'GET');
   // Actual wall-clock latency on synthetic external reads only. No evidence
   // time is rewritten and no freshness/lease/fee guard is relaxed.
   if(warrenPipeline&&qty>0&&warrenReadDelayMs>0)await pause(warrenReadDelayMs);
   if(exitOverlap&&exitPreparedAt&&qty>0&&submitted.length===1&&activeExitClient===firstExitClient){
    if(ab)abRequests[path]=(abRequests[path]??0)+1;
    if(sealTransportScope.getStore()===firstExitClient&&path.endsWith('/orderbook')&&!depthAt){
     depthAt=Date.now();
     depthSignalSeen=!!init?.signal;
     if(adverse==="post_commit_timeout"){
      const signal=init?.signal;
      if(!signal)throw Error("post-COMMIT seal abort signal missing");
      await new Promise<void>(resolve=>{
       const fallback=setTimeout(resolve,6500);
       const canceled=()=>{clearTimeout(fallback);depthAbortAt=Date.now();resolve();};
       if(signal.aborted)canceled();else signal.addEventListener("abort",canceled,{once:true});
      });
      assert.ok(depthAbortAt,"real protected depth transport must receive expiry, not merely fail after returning");
      // Synthetic connection reports late success despite cancellation.
      await pause(200);
     }else await pause(ab?1900:1400);
     depthFinishedAt=Date.now();
     if(adverse==="post_commit_moved"){
      const out=respond({orderbook_fp:{yes_dollars:[["0.0100","100.00"]],no_dollars:[]}});
      Object.defineProperty(out,'url',{value:u.href});return out;
     }
    }else if(path==='/trade-api/v2/portfolio/balance'&&!balanceAt&&advisoryGateDoneAt){
     signedSignalSeen=!!init?.signal;
     balanceAt=Date.now();
     if(adverse==="post_commit_timeout"){
      // Deliberately noncooperative mock: return after both the sibling and
      // signed read deadlines. No late response may resurrect authority.
      await pause(5500);signedLate=true;
     }else await pause(ab?650:150);
    }
    if(path==='/trade-api/v2/markets/'+successor){
     const phase=observedPublicPhase();
     if(phase==="RESERVE"||phase==="MARK"){
      const counts=publicCounts.get(firstExitClient)??{reserve:0,mark:0};
      if(phase==="RESERVE")counts.reserve++;else counts.mark++;
      publicCounts.set(firstExitClient,counts);
     }
     if(phase==="RESERVE"&&!reservePublicAt){
      reservePublicAt=economicRawClock();
      reservePublicClockSample=Date.now();
      if(feeStale)await pause(850);
      reservePublicDoneAt=economicRawClock();
     }
     // The unmodified baseline starts MARK from its synchronous RESERVE
     // invocation, directly through readExactEmergencyFeeEvidence -> json.
     // It has no phase accessor. Inspect the actual old call stack on the
     // first market GET to distinguish that fetch from workers and retries.
     const stack=serialAB&&!phase&&depthFinishedAt?new Error().stack??"":"";
     const legacyMarker=stack.includes("readExactEmergencyFeeEvidence")&&
       stack.includes("inspectProtectiveAdvisoryAttempt")&&!stack.includes("readFees");
     if(ab&&!markFeeAt&&(phase==="MARK"||legacyMarker)){
      markFeeAt=Date.now();await pause(750);markFeeDone=Date.now();
     }
    }
   }
   if(stalledFee&&stalledFee!=="held_deadline"&&qty>0&&!stalledAt&&path.endsWith('/series/fee_changes')&&
      (stalledFee==="cleanup"
        ?protectiveMarket.getStore()!==true&&u.searchParams.has("limit")
        :protectiveMarket.getStore()===true&&(durable?++heldFeeGets===2:u.searchParams.has('limit')))){
    stalledAt=performance.now();
    assert.ok(init?.signal,"native read must pass a transport signal");
    const signal=init.signal;
    // The request never supplies a response; only actual signal cancellation
    // settles transport. Keep a delayed success available to catch late mutation.
    await new Promise<void>((resolve,reject)=>{
      const late=setTimeout(resolve,6500);
      const onAbort=()=>{clearTimeout(late);abortAt=performance.now();abortName=signal.reason?.name??"";reject(signal.reason);};
      if(signal.aborted)onAbort();
      else signal.addEventListener("abort",onAbort,{once:true});
    });
   }
   if(second&&stages.final_signed_snapshot&&path.endsWith('/portfolio/balance'))borders.privateBalanceStart??=Date.now();
   if(profiled&&stages.prepare_entry){
    if(path.endsWith('/series/fee_changes')){

     const start=Date.now();
     // FINAL prefetch may start inside the durable claim, before the dispatch timer.
     const phase=phaseScope.getStore();
     const began=performance.now(),minimum=second?(phase||durations.prepare_entry?1124:493):665;
     const wireFeeDeadline=adverse==="wire_fee_deadline"&&Boolean(durations.prepare_entry)&&
       feeReads.some(r=>r.start>=stages.prepare_entry!+durations.prepare_entry!);
     const deadline=began+(wireFeeDeadline?3000:minimum);
     while(performance.now()<deadline)await pause(Math.ceil(deadline-performance.now()));
     feeReads.push({start,end:Date.now(),elapsedMs:performance.now()-began,phase});
    }
    if(path.endsWith('/orderbook')&&!stages.dispatch)await pad(stages.prepare_entry,second?493:927);
    if(path.endsWith('/portfolio/settlements')&&stages.final_signed_snapshot){
     await pad(stages.final_signed_snapshot,second?1421:866);
     if(second)borders.privateHistoryEnd??=Date.now();
    }
   }
   const o=held.snapshot.orders[0]!,f=held.snapshot.fills[0]!;
   if(incident&&interruptOutcome&&path==='/trade-api/v2/portfolio/balance'){interruptOutcome=false;interruptedReads++;return respond({},503);}
   if(refuseExitHistory&&submitted.length===2&&path==='/trade-api/v2/portfolio/balance'){blockedExitReads++;return respond({},503);}
   if(ceilingReplay&&times.final_signed_snapshot!==undefined&&times.final_signed_snapshotEnd===undefined&&
      /^\/trade-api\/v2\/portfolio\/(balance|orders|fills|positions|settlements)$/.test(path)){
     const headers=new Headers(init?.headers);
     const stamp=headers.get('KALSHI-ACCESS-TIMESTAMP');
     assert.equal(method,'GET');assert.equal(headers.get('KALSHI-ACCESS-KEY'),material.keyId);
     assert.ok(verify('sha256',Buffer.from(stamp+'GET'+path),{key:createPublicKey(material.privateKey),
       padding:constants.RSA_PKCS1_PSS_PADDING,saltLength:32},Buffer.from(headers.get('KALSHI-ACCESS-SIGNATURE')!,'base64')));
     ceilingSigned.add(path.split('/').at(-1)!);
   }
   if(path.includes('/historical/'))return respond({orders:[],fills:[],cursor:''});
   if(zeroRecross&&orders.length&&method==='GET'&&/^\/trade-api\/v2\/portfolio\/(balance|orders|fills|positions)$/.test(path)){
    const h=new Headers(init?.headers), ts=h.get('KALSHI-ACCESS-TIMESTAMP');
    assert.equal(h.get('KALSHI-ACCESS-KEY'),material.keyId);
    assert(verify('sha256',Buffer.from(ts+'GET'+path),{key:createPublicKey(material.privateKey),padding:constants.RSA_PKCS1_PSS_PADDING,saltLength:32},Buffer.from(h.get('KALSHI-ACCESS-SIGNATURE')!,'base64')));
    signedPostIocReadKinds.add(path.split('/').at(-1)!);
    if(path.endsWith('/orders'))signedZeroHistoryReads++;
   }
   if(path==='/trade-api/v2/portfolio/balance')return respond({balance_dollars:(cash/1000000).toFixed(6),subaccount:1,exchange_index:2});
   if(path==='/trade-api/v2/portfolio/orders')return respond({orders:[...held.snapshot.orders.map(o=>({
    client_order_id:o.request.clientOrderId,ticker:o.request.market,order_id:o.orderId,status:'executed',
    book_side:'ask',yes_price_dollars:'0.49',initial_count_fp:'3.00',fill_count_fp:'3.00',
    created_time:new Date(held.snapshot.fills.find(x=>x.orderId===o.orderId)!.occurredAtMs-5000).toISOString(),subaccount_number:1,exchange_index:2})),
    // Only the first history response after the ACK lags its corresponding fill.
    ...(ackGap&&orders.length&&++gapReads===1?[]:orders)],cursor:''});
   if(path==='/trade-api/v2/portfolio/fills')return respond({fills:[...held.snapshot.fills.map(f=>({
    trade_id:f.id,order_id:f.orderId,ticker:f.market,count_fp:'3.00',yes_price_dollars:'0.51',no_price_dollars:'0.49',
    fee_cost:'0.052500',created_time:new Date(f.occurredAtMs).toISOString(),subaccount_number:1,exchange_index:2})),...fills],cursor:''});
   if(path==='/trade-api/v2/portfolio/positions')return respond({market_positions:(ackGap?qty>0:submitted.length&&!zeroRecross)?[{ticker:successor,
    position_fp:((quoteSwing||noIncident?-qty:qty)/100).toFixed(2),subaccount_number:1,exchange_index:2}]:[],cursor:''});
   if(path==='/trade-api/v2/portfolio/settlements')return respond({settlements:[
     ...[held,...(missingHistory&&orders.length?archive.slice(1):archive)].map(x=>x.rawSettlement),
     ...(settledAt?[{ticker:successor,yes_count_fp:'27.00',no_count_fp:'0.00',market_result:'no',revenue:0,settled_time:settledAt}]:[])],cursor:''});
   if(ceilingReplay&&path.endsWith('/orderbook')){
     assert.equal(path,'/trade-api/v2/markets/'+successor+'/orderbook');
     // Asks are complements of opposite-side bids. The actual worker
     // derives the crossing, reprices depth and seals the original request.
     const final=times.final_preparation!==undefined;
     const preparing=times.prepare_entry!==undefined;
     if(!preparing)initialBook=true;
     const displayed=refusalScenario?(preparing&&refusalRound<2?53:refusalOffer()):referenceCents;
     const bids=final?[[(1-finalAsk/100).toFixed(4),latency==="price"&&isNo&&finalAsk===48?'26.99':'100.00']]:
       preparing&&firstAsk===45?[['0.5400','100.00'],['0.5500','100.00']]:[[(1-displayed/100).toFixed(4),'100.00']];
     const other=[['0.4400','100.00']];
     const resp=respond({orderbook_fp:{yes_dollars:isNo?bids:other,no_dollars:isNo?other:bids}});
     Object.defineProperty(resp,'url',{value:u.href});return resp;
   }
   if(path.endsWith('/orderbook')&&priceBufferReplay){entryBookReads++;
    const no=latency==="price"&&times.final_preparation!==undefined?[['0.4700','100.00']]:recrossOffer&&!combinedZero?[['0.5400','100.00']]:sizing?[[(1-sizingCents/100).toFixed(4),'100.00']]:entryBookReads===2?[['0.5200','17496.83'],['0.5100','6566.09']]:
      [[entryBookReads===1?'0.4900':'0.5100','100.00']];
    const resp=respond({orderbook_fp:{yes_dollars:[[recrossOffer?'0.4500':'0.4700','100.00']],no_dollars:no}});
    Object.defineProperty(resp,'url',{value:u.href});return resp;
   }
   if(path.endsWith('/orderbook')&&quoteSwing){entryBookReads++;
    const yes=entryBookReads===2?[['0.5200','5800.94'],['0.5100','2198.67']]:
      [[quoteSwing==='worse'&&entryBookReads>=3?'0.5000':'0.5100','100.00']];
    const resp=respond({orderbook_fp:{yes_dollars:yes,no_dollars:[['0.4700','100.00']]}});Object.defineProperty(resp,'url',{value:u.href});return resp;
   }
   if(stalledFee==="cleanup"&&stalledAt&&qty>0&&!cleanupDepthRejected&&
      protectiveMarket.getStore()!==true&&path.endsWith("/orderbook")){
    const prepared=(await setup.query("SELECT 1 FROM public.v13_production_intent WHERE account_id=$1 AND kind='EXIT' AND state='PREPARED'",[account])).rowCount;
    if(prepared===1){cleanupDepthRejected=true;return respond({},503);}
   }
   if(incident&&qty>0&&path.endsWith('/orderbook')&&moved.size<(overnight?3:2)){
    const active=(await setup.query("SELECT id FROM public.v13_production_intent WHERE account_id=$1 AND kind='EXIT' AND state='PREPARED' AND market=$2 LIMIT 1",[account,successor])).rows[0];
    if(active){moved.add(active.id);if(overnight)await pause(5100);if(oneSidedHeld)oneSidedReads++;const resp=respond({orderbook_fp:noIncident?{yes_dollars:oneSidedHeld?[]:[['0.4900','100.00']],no_dollars:[['0.4400','100.00']]}:{yes_dollars:[['0.4400','100.00']],no_dollars:oneSidedHeld?[]:[['0.4900','100.00']]}});Object.defineProperty(resp,'url',{value:u.href});return resp;}
   }
   if(path.endsWith('/orderbook')){entryBookReads++;const noBid=incident?'0.4900':priceRefusal&&entryBookReads>1?'0.4800':'0.5000';const yesBid=incident&&qty>0?'0.4500':'0.5000';if(oneSidedHeld&&qty>0)oneSidedReads++;const resp=respond({orderbook_fp:noIncident?{yes_dollars:oneSidedHeld&&qty>0?[]:[['0.4800','100.00']],no_dollars:[[qty>0?'0.4500':'0.4700','100.00']]}:{yes_dollars:[[yesBid,'100.00']],no_dollars:oneSidedHeld&&qty>0?[]:[[noBid,'100.00']]}});Object.defineProperty(resp,'url',{value:u.href});return resp;}
   if(path==='/trade-api/v2/markets'){
    if(process.env.STRATA_FIXTURE_FEE_WINDOW==='stale-market')await pause(5100);
    return respond({markets:[market],cursor:''});
   }
   if(path==='/trade-api/v2/markets/'+successor)return respond({market:adverse==='mismatch'&&durations.prepare_entry?{...market,ticker:successor+'-OTHER'}:market});
   if(path==='/trade-api/v2/series/KXBTC15M')return respond({series:{ticker:'KXBTC15M',exchange_index:2,fee_type:'quadratic',fee_multiplier:'1'}});
   if(path==='/trade-api/v2/events/'+market.event_ticker)return respond({event:{event_ticker:market.event_ticker,series_ticker:'KXBTC15M',exchange_index:2,fee_type_override:null,fee_multiplier_override:null}});
   if(path==='/trade-api/v2/series/fee_changes'){
    if(incident&&qty>0&&finalExpired.size>=(overnight?3:2)){
     const start=performance.now();await pause(650);feeTail.push(Math.ceil(performance.now()-start));
    }
    return respond({series_fee_change_arr:[],cursor:''});
   }
   if(path==='/trade-api/v2/events/fee_changes')return respond({event_fee_changes:[],cursor:''});
   throw Error('unrecognized synthetic request '+path);
  }catch(e){httpErrors.push(String(e));throw e;}
 };
 try{
  // The process coordinator captured fetch at module import, before installation of the fixture HTTP port.
  if(replay==='candidate'||warrenPipeline)Object.defineProperty(processCommittedPublicMetadata,'fetchImpl',{value:globalThis.fetch});
  const admin=await setup.connect();try{await installFullRecoverySchema(admin);}finally{admin.release();}
  await setup.query("CREATE TABLE vault.decrypted_secrets(id uuid PRIMARY KEY REFERENCES vault.secrets(id),decrypted_secret text NOT NULL)");
  await installCombinedPlatformShape(setup);
  if(successorRecovery){
   // Disposable Supabase-managed objects only. The runtime grants and RLS
   // come unchanged from the real production migration immediately after.
   await setup.query('ALTER TABLE auth.users ADD COLUMN banned_until timestamptz');
   for(const file of ['lib/db/owner-self-release/001_explicit_owner_authority.sql','lib/db/owner-self-release/002_owner_standing_fee_v1.sql',
    'docs/durable-fee/schema.sql','lib/db/owner-self-release/005_durable_fee_release_authorization.sql',
    'lib/db/owner-self-release/006_capital_credit_repair.sql','lib/db/owner-self-release/007_platform_uploaded_fee_schedule.sql',
    'lib/db/owner-self-release/008_terminal_lease_fee_renewal.sql','docs/member-read-budget/schema.sql'])
    await setup.query(readFileSync('../../'+file,'utf8'));
   await setup.query(`CREATE ROLE strata_paper_runtime NOLOGIN NOSUPERUSER NOBYPASSRLS;
    CREATE FUNCTION public.register_kalshi_credential(uuid,uuid,text,text,text) RETURNS uuid LANGUAGE plpgsql AS
    $$ BEGIN RAISE EXCEPTION 'registration_outside_successor_fixture'; END $$;
    CREATE FUNCTION vault.create_secret(text,text,text) RETURNS uuid LANGUAGE plpgsql AS
    $$ BEGIN RAISE EXCEPTION 'credential_creation_outside_successor_fixture'; END $$;`);
   await setup.query(readFileSync('../../supabase/migrations/20261125183143_audit_runtime_least_privilege.sql','utf8'));
  }
  for(const migration of ['20261125205247_owner_arm_preparation','20261126004500_economic_settlement_receipt','20261126113609_economic_exit_obligation_discharge'])
   await setup.query(readFileSync('../../supabase/migrations/'+migration+'.sql','utf8'));
  if(priceRetry||zeroRecross){
   await setup.query("DO $$ BEGIN IF NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname='strata_api_runtime') THEN CREATE ROLE strata_api_runtime NOLOGIN NOSUPERUSER NOBYPASSRLS; END IF; IF NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname='strata_paper_runtime') THEN CREATE ROLE strata_paper_runtime NOLOGIN NOSUPERUSER NOBYPASSRLS; END IF; END $$; GRANT USAGE ON SCHEMA private TO strata_api_runtime");
   await setup.query(readFileSync('../../supabase/migrations/20261127021634_direct_price_refusal_retry.sql','utf8'));
   const privileges=(await setup.query("SELECT has_table_privilege('strata_api_runtime','private.strata_direct_price_refusal','SELECT') api_read,has_table_privilege('strata_api_runtime','private.strata_direct_price_refusal','INSERT') api_insert,has_table_privilege('strata_api_runtime','private.strata_direct_price_refusal','UPDATE') api_update,has_table_privilege('strata_api_runtime','private.strata_direct_price_refusal','DELETE') api_delete,has_table_privilege('anon','private.strata_direct_price_refusal','SELECT') anon_read,has_table_privilege('authenticated','private.strata_direct_price_refusal','INSERT') browser_insert,has_table_privilege('strata_paper_runtime','private.strata_direct_price_refusal','SELECT') paper_read")).rows[0];
   assert.deepEqual(privileges,{api_read:true,api_insert:true,api_update:false,api_delete:false,anon_read:false,browser_insert:false,paper_read:false});
   const access=await setup.connect();try{await access.query('SET ROLE strata_api_runtime');assert.equal((await access.query('SELECT count(*)::int n FROM private.strata_direct_price_refusal')).rows[0].n,0);await assert.rejects(access.query('DELETE FROM private.strata_direct_price_refusal'),{code:'42501'});}finally{await access.query('RESET ROLE');access.release();}
  }
  Object.assign(process.env,{NODE_ENV:'production',RAILWAY_GIT_COMMIT_SHA:sha,
   ...(priceRetry?{STRATA_DIRECT_PRICE_RETRY_V1_SHA:sha}:{}),
   STRATA_PROTECTIVE_EXIT_SIGNED_RELEASE:'true',STRATA_ECONOMIC_EXIT_FINALITY_ENABLED:'true',
   STRATA_INDEPENDENT_LIVE_SOURCE_V1:'true',
   STRATA_INDEPENDENT_LIVE_SOURCE_V1_SCOPES:JSON.stringify([{ownerId:owner,accountId:account,releaseSha:sha}])});
  if(zeroRecross)process.env.STRATA_LIVE_DECISION_ANALYTICS_ENABLED='true';
  if(nativeZero){
   // The common recovery setup loads these idempotent files before the API
   // role exists. Apply their original role-aware branches in deployment order.
   for(const name of ['009_owner_bot_selection','010_owner_bot_api_rls'])
     await setup.query(readFileSync('../../lib/db/owner-self-release/'+name+'.sql','utf8'));
   await setup.query(readFileSync('../../docs/qualification/terminal-zero-native-registration.sql','utf8').replaceAll("\r\n","\n"));
   Object.assign(process.env,{STRATA_NATIVE_ZERO_RECROSS_ENABLED:'true',STRATA_NATIVE_ZERO_RECROSS_SHA:sha});
  }
  if(prepareV2Review||nativeZero||warrenPipeline){
   Object.assign(process.env,{STRATA_LIVE_BRTI_ENABLED:'true',STRATA_LIVE_BRTI_SHA:sha,STRATA_CF_BRTI_SHADOW_ENABLED:'true',STRATA_CF_BRTI_5HZ_SHADOW_ENABLED:'true'});
   brtiSocket=openDecisionBrtiConnection();
   brtiSocket.observe({type:'subscribed',id:3,msg:{sid:9,channel:'cfbenchmarks_value_5hz'}},Date.now());
   brtiSocket.observe({type:'cfbenchmarks_value_5hz_indexlist',id:4,sid:9,msg:{index_ids:['BRTI']}},Date.now());
   let seq=0;
   brtiTimer=setInterval(()=>{
    const now=Date.now(),price=btc.toFixed(2);
    const frame={type:'cfbenchmarks_value_5hz',sid:9,seq:++seq,
      msg:{index_id:'BRTI',source_ts_ms:now-2,received_at:now-1,value_usd:price,
       data:JSON.stringify({type:'value',id:'BRTI',time:now-2,value:price})}};
    brtiSocket!.observe(frame,now,parseKalshiFastBrtiTick(frame,now));
   },200);
  }

  const probe=await probeCurrentKalshiFeeApi(globalThis.fetch,Date.now,successor);
  const fee=preparePdfFreeApiFeePolicyReview(probe);assert(fee.ok,JSON.stringify(fee));
  await reset(fee.reviewCandidateDigest,setup);
  if(quoteSwing==='mixed'){
   const sample=normalizeLiveDecision({accountId:account,ownerId:owner,releaseSha:sha,observedAtMs:Date.now()-3000,
    stage:'OBSERVATION',outcome:'ERROR',reasonCode:'live_evaluation_or_execution_failed',facts:{
     failureStage:'feed_read',failureFeedSource:'btc',failureFeedProvider:'coinbase',failureFeedEndpoint:'btc_ticker',
     failureFeedThrottlePhase:'provider_429',failureFeedCooldownRemainingMs:30000,
     failureFeedBtcPending:true,failureFeedMarketPending:false,failureFeedCause:'untrusted response secret',
    }});
   assert.ok(sample);assert.equal(await writeLiveDecisionBatch(setup,[sample]),1);
   const stored=(await setup.query("SELECT facts FROM private.strata_live_decision_log_v1 WHERE id=$1",[sample.id])).rows[0].facts;
   assert.equal(stored.failureFeedProvider,'coinbase');assert.equal(stored.failureFeedThrottlePhase,'provider_429');
   assert.equal(stored.failureFeedCooldownRemainingMs,30000);assert.equal(stored.failureFeedCause,undefined);
  }
  await setup.query("UPDATE public.strata_configured_stake SET configured_stake_cents=500,risk_capital_cents=2500 WHERE execution_account_id=$1",[account]);
  await setup.query("UPDATE public.v13_live_money_policy SET entry_policy_version=$2 WHERE id=$1",[policy,V13_ENTRY_POLICY_VERSION]);
  if(quoteSwing||incident)await setup.query("UPDATE public.v13_live_money_policy SET max_entry_all_in_cents=$2,max_daily_loss_cents=$2,max_total_loss_cents=$2 WHERE id=$1",[policy,noIncident?500:625]);
  if(prepareV2Review||sizing||nativeZero){
   await setup.query("UPDATE public.strata_configured_stake SET configured_stake_cents=1500,risk_capital_cents=4500,risk_preset_id='strata-fixed-15-no-loss-cap-v1',risk_preset_revision=1 WHERE execution_account_id=$1",[account]);
   await setup.query("UPDATE public.v13_live_money_policy SET capital_limit_cents=4500,max_entry_stake_cents=1500,max_entry_all_in_cents=1500,max_daily_loss_cents=4500,max_total_loss_cents=4500 WHERE id=$1",[policy]);
  }
  const windowCase=process.env.STRATA_FIXTURE_FEE_WINDOW;
  // Seed the original signed policy before calculating its fingerprint. The adverse
  // 50 -> 53 worker profile also uses the 15-second production-shaped predecessor.
  if(windowCase||amendClass&&latency==="price"&&referenceCents===50&&finalAsk===53){
   assert.ok(amendClass&&latency==="price"&&aboveClass&&combinedZero&&sizing&&verificationMaterial);
   assert.equal(process.env.STRATA_OFFLINE_ORDERS_DISABLED,"true");
   const age=windowCase&&/^\d+$/.test(windowCase)?Number(windowCase):15000;
   assert.ok([15000,10000,5000,3500].includes(age));
   await setup.query("UPDATE public.v13_live_money_policy SET max_fee_evidence_age_ms=$2 WHERE id=$1",[policy,age]);
  }
  if((windowCase==='15000'||windowCase==='stale-market')&&durable){
   Object.assign(process.env,{STRATA_PUBLIC_SELF_SERVICE_ENABLED:'true',STRATA_PUBLIC_SELF_SERVICE_QUALIFIED_SHA:sha});
   await setup.query('UPDATE public.v13_production_account SET minimum_exit_micros=10000 WHERE id=$1',[account]);
   await completePublicInventory(owner,financial,provider,undefined,true);
  }
  if(durable)await seedHistoricalDurableFee(setup,nativeZero);
  else {
   policyHash=computeV13LiveMoneyPolicyHash(decodePolicy((await setup.query("SELECT * FROM public.v13_live_money_policy WHERE id=$1",[policy])).rows[0]));
   await setup.query("UPDATE public.v13_live_money_policy SET policy_hash=$2 WHERE id=$1",[policy,policyHash]);
  }
  if(sizing&&verificationMaterial){
   await setup.query(readFileSync('../../docs/qualification/direct-rounding-authority.sql','utf8').replaceAll("\r\n","\n"));
   const slot=randomUUID(),vf=dedicatedSignerFingerprint(verificationMaterial.keyId,verificationMaterial.privateKey)!;
   await setup.query('INSERT INTO vault.secrets(id) VALUES($1)',[slot]);
   await setup.query('INSERT INTO vault.decrypted_secrets(id,decrypted_secret) VALUES($1,$2)',[slot,JSON.stringify({api_key_id:verificationMaterial.keyId,private_key:verificationMaterial.privateKey})]);
   await setup.query("INSERT INTO private.kalshi_connection_credentials(id,owner_user_id,financial_account_id,provider_connection_id,role,vault_secret_id,key_fingerprint,verified_at,verification_reason) VALUES($1,$2,$3,$4,'verification',$5,$6,now(),'credential_verified')",[randomUUID(),owner,financial,provider,slot,vf]);
   if(!combinedZero)await setup.query("INSERT INTO private.strata_direct_rounding_authority(account_id,owner_user_id,scope_generation,documentation_policy_digest,execution_fingerprint,verification_fingerprint,state,review_record_digest,reviewed_by_user_id,issued_at,expires_at) VALUES($1,$2,1,$3,$4,$5,'APPROVED',$3,$6,now()-interval '5 seconds',now()+interval '1 hour')",[account,owner,directPolicyDigest,fingerprint,vf,reviewer]);
   Object.assign(process.env,{STRATA_DIRECT_PRECISION_ENABLED:'true',STRATA_DIRECT_PRECISION_RELEASE_SHA:sha});
  }
  let early:Awaited<ReturnType<typeof primeDisposableOwner>>|undefined;
  let revokePricing:(()=>Promise<void>)|undefined;
  const openNative=async(dsn:URL)=>{
   await setup.query(`CREATE ROLE strata_native_registration_fixture LOGIN INHERIT NOSUPERUSER NOBYPASSRLS
     NOCREATEDB NOCREATEROLE NOREPLICATION;
     GRANT strata_api_runtime TO strata_native_registration_fixture`);
   assert.equal(process.env.STRATA_RESTRICTED_RUNTIME_AUTH,'true');
   return new NativePool({connectionString:dsn.toString(),max:6});
  };
  if(prepareV2Review||sizing||nativeZero){
   await setup.query(readFileSync('../../lib/db/drizzle/0052_owner_hold_to_settlement.sql','utf8'));
   await setup.query("UPDATE public.v13_production_account SET kill_switch=true,execution_enabled=false WHERE id=$1",[account]);
   await setup.query('UPDATE public.v13_production_account SET owner_held_policy=$2 WHERE id=$1',[account,{name:'HOLD_TO_SETTLEMENT_V1',ownerId:owner,accountId:account,policyId:policy,policyHash}]);
   if(amendClass||fourthRefusal){
     assert.ok(combinedZero&&sizing&&verificationMaterial&&process.env.STRATA_OFFLINE_ORDERS_DISABLED==="true");
     const dsn=new URL(url!);dsn.username='strata_native_registration_fixture';
     nativeRuntime=await openNative(dsn);
     await (await checkCombinedDatabase(setup,nativeRuntime,owner,account))();
     early=await primeDisposableOwner(setup,nativeRuntime,owner,account,sha);
     await (await import('../../direct-review/controlledNative.fixture')).installControlledRun(setup,nativeRuntime,owner,account,early);
     process.env.STRATA_DIRECT_OWNER_RUN_SHA=sha;
     const amendment=await (await import('./ownerClassPolicy.fixture')).exercisePolicyAmendment(
       setup,nativeRuntime,owner,account,early,durable,fourthRefusal);
     if(windowCase){
       if(["10000","no-consent","wrong-hash","revoked","changed"].includes(windowCase))assert.equal(amendment,null);
       else {assert.ok(amendment);
         if(durable&&(windowCase==="15000"||windowCase==="stale-market")){
           const {readOwnerArmScope,OWNER_ARM_CONFIRM}=await import('./ownerArmScope');
           const {prepareOwnerArm}=await import('./ownerArmPreparation');
           const scope=await readOwnerArmScope(owner);
           assert.equal(scope.policyHash,amendment.hash);
           const requestId=randomUUID();
           const lease=(await setup.query("SELECT state,arm_requested FROM private.kalshi_account_worker_lease WHERE execution_account_id=$1 AND owner_user_id=$2",[account,owner])).rows;
           assert.ok(lease.length===0||lease.length===1&&lease[0].state==='released'&&!lease[0].arm_requested);
           const result=await prepareOwnerArm(owner,{requestId,confirmation:OWNER_ARM_CONFIRM,scopeDigest:scope.scopeDigest},
             {settings:async()=>({ownerUserId:owner,workerRunning:false,workerLeaseState:lease[0]?.state})} as unknown as Parameters<typeof prepareOwnerArm>[2]);
           const attempt=(await setup.query("SELECT state,stage,reason FROM private.strata_owner_arm_attempt WHERE request_id=$1",[requestId])).rows[0];
           console.log("ARM_FEE_HANDOFF",result.ok,attempt?.state,attempt?.stage,attempt?.reason);
           const stale=windowCase==='stale-market';
           assert.equal(result.ok,false);
           assert.equal(attempt?.stage,stale?'fee_authorization':'release_review');
           assert.equal(attempt.reason,stale?'durable_reauthorization_fresh_market_unverified':'public_release_platform_execution_not_qualified');
           assert.equal(attempt.state,'BLOCKED');
           assert.equal((await setup.query(`SELECT 1 FROM private.strata_durable_fee_release_authorization
             WHERE state='RECORDED' AND release_commit_sha=$1 AND policy_hash=$2 AND owner_user_id=$3 AND execution_account_id=$4`,
             [sha,amendment.hash,owner,account])).rowCount,stale?0:1);
           assert.equal(transportMutations,0);
         }
         await amendment.withdraw();
       }
       const untouched=await setup.query("SELECT count(*) AS n FROM public.v13_production_intent");
       assert.equal(untouched.rows[0].n,"0");
       console.log("FEE_WINDOW_NO_RUN_NO_INTENTS",windowCase);
       return;
     }
     if(amendClass){
       assert.ok(amendment);
       policy=amendment.id;policyHash=amendment.hash;revokePricing=amendment.withdraw;
       if((refusalScenario&&!refusalOff)||(classRecross&&process.env.STRATA_FIXTURE_ENABLE_REFUSAL==="true")){
         const sql=readFileSync("../../docs/qualification/champion-fresh-after-refusal.sql","utf8");
         await setup.query(sql);
         const restricted=await nativeRuntime.connect();
         try{
           await restricted.query("BEGIN READ ONLY");
           const gate=await restricted.query(readFileSync("../../docs/qualification/champion-fresh-after-refusal-worker-preflight.sql","utf8"));
           assert.equal(gate.rows.length,1);
           const checks=Object.values(gate.rows[0]);
           assert.ok(checks.length&&checks.every(v=>v===true),JSON.stringify(gate.rows[0]));
           console.log("CLASS_REFUSAL_ROLE_VERIFIED",JSON.stringify(gate.rows[0]));
         }finally{
           try{await restricted.query("ROLLBACK");}finally{restricted.release();}
         }
         process.env.STRATA_CHAMPION_FRESH_AFTER_REFUSAL_ENABLED="true";
       }
     }else assert.equal(amendment,null);
   }
   await setup.query("UPDATE public.v13_production_account SET kill_switch=false,execution_enabled=true WHERE id=$1",[account]);
  }
  await seedCombinedStanding(setup,{owner,reviewer,grant,account,policyHash,sha});
  // The stale-preview test leaves one committed control-epoch advance.
  // Build subsequent synthetic settlement requests on that exact baseline.
  // Never rewind the epoch or change the settlement commit check.
  const initialControlEpoch=amendClass?1:0;
  for(const [n,entry] of archive.entries())await recordEconomicRehearsalReceipt(setup,entry,archive.slice(0,n),initialControlEpoch);
  const retired=await recordEconomicRehearsalReceipt(setup,held,archive,initialControlEpoch);
  if(latency){
    const receipts=await setup.query("SELECT private.strata_has_economic_exit_discharge($1,client_order_id) AS current FROM private.strata_economic_exit_discharge WHERE execution_account_id=$1",[account]);
    assert.equal(receipts.rows.length,4);assert.ok(receipts.rows.every(x=>x.current));
    if(ackGap)initialDischarges=await dischargeState();
    console.log("FOUR_EXITS_VERIFIED");
  }
  if(warrenPipeline){
   // Match the already-installed production proof planner configuration.
   // Same canonical function body, permissions and financial checks; this
   // qualified migration changes only join order, never receipt meaning.
   await setup.query(readFileSync('../../supabase/migrations/20261127154500_economic_discharge_join_order.sql','utf8'));
   const config=(await setup.query(`SELECT proconfig,prosecdef FROM pg_proc
    WHERE oid='private.strata_has_economic_exit_discharge(text,text)'::regprocedure`)).rows[0];
   assert.ok(config.proconfig.includes('join_collapse_limit=1'));assert.equal(config.prosecdef,false);
   // Synthetic owner choice in this credential-stripped disposable cluster only.
   Object.assign(process.env,{STRATA_WARREN_BUFFETT_LIVE_ENABLED:'true',STRATA_WARREN_BUFFETT_LIVE_SHA:sha});
   await setup.query(readFileSync('../../lib/db/owner-self-release/009_owner_bot_selection.sql','utf8'));
   await setup.query(`INSERT INTO private.strata_owner_bot_selection
    (execution_account_id,owner_user_id,bot_id,bot_fingerprint,policy_hash,release_sha,request_id)
    VALUES($1,$2,$3,$4,$5,$6,$7)`,[account,owner,WARREN_BOT,WARREN_BOT_HASH,policyHash,sha,randomUUID()]);
  }
  if(walletAccounting){
   if(!successorRecovery)await runWalletAccountingAfterDischarge(setup,held,retired,false,setup);
   else{
    const login='strata_successor_fixture_login',dsn=new URL(url!);dsn.username=login;
    await setup.query(`CREATE ROLE ${login} LOGIN INHERIT NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION;
       GRANT strata_api_runtime TO ${login}`);
    const runtime=new NativePool({connectionString:dsn.toString(),max:4});
    try{
     const privileges=(await runtime.query(`SELECT session_user AS login,rolsuper,rolbypassrls,
      pg_has_role(session_user,'strata_api_runtime','USAGE') AS runtime,
      has_table_privilege(session_user,'public.v13_production_observation','DELETE') AS may_delete
      FROM pg_roles WHERE rolname=session_user`)).rows[0];
     assert.deepEqual(privileges,{login,rolsuper:false,rolbypassrls:false,runtime:true,may_delete:false});
     await runWalletAccountingAfterDischarge(setup,held,retired,true,runtime);
    }finally{await runtime.end();}
   }
   return;
  }
  if(adverse==="yes_1523_lock")await setup.query("CREATE TABLE public.fixture_dispatch_gate_contention(id int PRIMARY KEY); INSERT INTO public.fixture_dispatch_gate_contention VALUES(1)");
  if(replay==="candidate"&&(adverse==="yes_1523_plan"||adverse==="yes_1523_work"||adverse==="yes_1523_lock")){
   const key=(await setup.query("SELECT client_order_id FROM private.strata_economic_exit_discharge WHERE execution_account_id=$1",[account])).rows[0].client_order_id;
   const probe=async()=>{const values=[];for(let i=0;i<8;i++){
    const start=performance.now();const r=await setup.query("SELECT private.strata_has_economic_exit_discharge($1,$2) AS ok",[account,key]);assert.equal(r.rows[0].ok,true);values.push(performance.now()-start);
   }return values;};
   const before=await probe();
   const definition=async()=>(await setup.query("SELECT prosrc,prosecdef,proacl::text FROM pg_proc WHERE oid='private.strata_has_economic_exit_discharge(text,text)'::regprocedure")).rows[0];
   const original=await definition();
   const wrong=async()=>(await setup.query("SELECT private.strata_has_economic_exit_discharge($1,$2) AS ok",[account,key+'-other'])).rows[0].ok;
   assert.equal(await wrong(),false);
   await setup.query(readFileSync('../../supabase/migrations/20261127154500_economic_discharge_join_order.sql','utf8'));
   assert.deepEqual(await definition(),original);assert.equal(await wrong(),false);
   const after=await probe();console.log("DISCHARGE_PLAN",JSON.stringify({before,after}));
  }else if(replay==="candidate"){
   await setup.query(readFileSync('../../supabase/migrations/20261127154500_economic_discharge_join_order.sql','utf8'));
  }
  cash=Number(held.snapshot.cashMicros);
  if(nativeZero){
   const dsn=new URL(url!);
   dsn.username='strata_native_registration_fixture';
   if(!nativeRuntime)nativeRuntime=await openNative(dsn);
   if(combinedZero){
     assert.ok(nativeOwner&&nativeOwner.accountId===account);
     if(amendClass){
       const probe=(await nativeRuntime.query(`SELECT
         has_any_column_privilege(session_user,'private.strata_class_review_v2','INSERT, UPDATE')
         OR has_table_privilege(session_user,'private.strata_class_review_v2','DELETE,TRUNCATE,TRIGGER') AS writer,
         (SELECT count(*)::int FROM private.strata_class_review_v2 WHERE account_id=$1) AS receipts`,[account])).rows[0];
       assert.deepEqual(probe,{writer:false,receipts:1});
     }
     if(early){
       verifyOwner=await (await import('../../direct-review/controlledNative.fixture')).qualifyOwnerRun(
         setup,nativeRuntime,owner,account,early,true);
     }else{
       await (await checkCombinedDatabase(setup,nativeRuntime,owner,account))();
       verifyOwner=await issueDisposableOwnerDecision(setup,nativeRuntime,owner,account,sha);
     }
     controlObservation=await checkIndependentAccount(setup,nativeRuntime,sha);
     if(process.env.STRATA_TEST_CONTROLLED_RUN!=="true")await verifyOwner();
   }
   const row=(await nativeRuntime.query(`SELECT session_user AS login,rolsuper,rolbypassrls,
     has_table_privilege(session_user,'public.strata_direct_entry_source','DELETE') AS may_delete,
     pg_has_role(session_user,'strata_api_runtime','USAGE') AS runtime
     FROM pg_roles WHERE rolname=session_user`)).rows[0];
   assert.deepEqual(row,{login:dsn.username,rolsuper:false,rolbypassrls:false,may_delete:false,runtime:true});
  }
  control=createProductionPersonalSession(nativeRuntime??db,warrenPipeline?{
    expectedBotId:WARREN_BOT,boundedHistoryReads:true,publicMetadataPrefetch:true,
    finalPublicMetadataPrefetch:true,earlyDirectPublicMetadataPrefetch:true,
    overlapInitialMarketRead:true,overlapFinalAccountSnapshot:true}:replay?{overlapFinalAccountSnapshot:replay==='candidate'||replay==='overlap',finalPublicMetadataPrefetch:replay==='candidate'||replay==='final_only',earlyDirectPublicMetadataPrefetch:sameRestOverlap,overlapInitialMarketRead:sameRestOverlap,
    ...(sizing?{directPrecisionSizing:async(scope:{ownerId:string;accountId:string;releaseSha:string})=>{
      const {selectDirectPrecisionSizing}=await import('./directPrecisionRollout');
      const {createDirectRoundingRegistry}=await import('./directRoundingRegistry');
      const read=(ownerId:string,accountId:string)=>createDirectRoundingRegistry(nativeRuntime??db,ownerId,Date.now,true)(accountId);
      if(combinedZero){
        assert.ok(nativeRuntime);
        assert.equal(await selectDirectPrecisionSizing({...scope,ownerId:randomUUID()},read),false);
      }
      const selected=await selectDirectPrecisionSizing(scope,read);
      if(combinedZero)assert.equal(selected,true);
      return selected;
    }}:{}),
    ...(exitOverlap?{kalshiGet:fixtureGet}:{})}:{});controls.push(control);
  const beforeStart={keys:verifiedKeys,balances:verifiedBalances};
  const startWorker=()=>control!.start({userId:owner,accountId:account,action:'START'});
  const started=combinedZero&&process.env.STRATA_TEST_CONTROLLED_RUN==="true"?
    await (await import('../../direct-review/controlledNative.fixture')).withControlledStart(nativeRuntime!,startWorker):await startWorker();
  assert.equal(started.workerStarted,true,JSON.stringify({started,httpErrors}));
  const profile=()=>({firstExitClient,activeExitClient,wireExitClient,depthArgumentSignalSeen,depthSignalSeen,signedSignalSeen,exitPrepareCount,exitPreparedAt,depthAt,depthFinishedAt,balanceAt,advisoryGateAt,advisoryGateDoneAt,advisoryGateResult,reservePublicAt,reservePublicDoneAt,markFeeAt,markFeeDone,originalOldest,exitWireAge});
  const describe=async()=>({submitted,httpErrors,cash,qty,reads,completedWarrenEntryObservations,completedNativeObservations,...(exitOverlap?{protectiveFirstAttempt:profile()}:{}),
   account:(await setup.query("SELECT blocked_reason,cash_micros,reserved_micros FROM public.v13_production_account WHERE id=$1",[account])).rows,
   decisions:(await setup.query("SELECT stage,outcome,reason_code FROM private.strata_live_decision_log_v1 WHERE execution_account_id=$1 ORDER BY observed_at DESC LIMIT 8",[account])).rows,
   intents:(await setup.query('SELECT state,kind FROM public.v13_production_intent WHERE account_id=$1',[account])).rows});
  let horizon:Awaited<ReturnType<typeof import('./runHorizon.fixture').runHorizon>>|undefined;
  if(combinedZero&&process.env.STRATA_TEST_CONTROLLED_RUN==="true"){
    await until(async()=>verifiedKeys>beforeStart.keys&&verifiedBalances>beforeStart.balances&&reads>=2,describe);
    if(process.env.STRATA_DISPOSABLE_SQL_CLOCK){
      await pause(300);
      const before={keys:verifiedKeys,balances:verifiedBalances,reads};
      horizon=await (await import('./runHorizon.fixture')).runHorizon(setup,account,durable);
      // New venue interval. No old quote, crossing, market or proof is carried over.
      successor='KXBTC15M-REHEARSAL-LATER';
      const finish=new Date(Date.now()+810000).toISOString();
      Object.assign(market,{ticker:successor,event_ticker:successor+'-EVENT',
        open_time:new Date(Date.now()-90000).toISOString(),close_time:finish,expiration_time:finish,
        expected_expiration_time:finish,latest_expiration_time:finish});
      await until(async()=>verifiedKeys>before.keys&&verifiedBalances>before.balances&&reads>=before.reads+3&&
        await horizon!.refreshed(),describe);
    }
  }
  // The Warren latency case measures EXIT work after a real entry. Do not
  // cross the synthetic venue before the worker has actually consumed its
  // below-target baseline: an invocation counter alone races slower CI reads.
  // Both observations use the original live fixture clock and 5Hz feed.
  // Native capture also awaits database checks before sampling the feed.
  // Keep the baseline in place until that capture completes, even on cold CI.
  await until(async()=>warrenPipeline?completedWarrenEntryObservations>=2:
    nativeZero?completedNativeObservations>=1:reads>=1,describe);
  await pause(250);entryBookReads=0;btc=ceilingReplay?(isNo?99989:confirm?100021:100011):priceBufferReplay?100011:(quoteSwing||noIncident)?99990:profiled&&!second?99980:100020;
  if(nativeZero){
    const entries=async()=>(await setup.query(`SELECT i.*,s.evidence_bytes,s.evidence_sha256,s.entry_generation,
        p.quantity_hundredths,p.basis_micros,a.reserved_micros AS account_reserve,a.owner_held_policy
      FROM public.v13_production_intent i JOIN public.strata_direct_entry_source s
        ON s.id=i.direct_source_id AND s.account_id=i.account_id AND s.crossing_key=i.crossing_key
      JOIN public.v13_production_position p ON p.id=i.id AND p.account_id=i.account_id
      JOIN public.v13_production_account a ON a.id=i.account_id
      WHERE i.account_id=$1 AND i.kind='ENTRY' AND i.market=$2 ORDER BY i.created_at`,[account,successor])).rows;
    if(refusalScenario){
      assert.ok(actualV2Executor&&recorder&&nativeRuntime);
      const status=async()=>({refusalRound,sampled,times,...await describe()});
      const flat=async()=>{
        const row=(await setup.query(`SELECT a.reserved_micros::text AS reserve,
         (SELECT count(*)::int FROM public.v13_production_position WHERE account_id=a.id AND quantity_hundredths<>0) AS held,
         (SELECT count(*)::int FROM public.v13_production_intent WHERE account_id=a.id AND market=$2) AS intents
         FROM public.v13_production_account a WHERE id=$1`,[account,successor])).rows[0];
        assert.deepEqual(row,{reserve:"0",held:0,intents:0});
        assert.equal(recorder!.records.length,0);assert.equal(nativeFences,0);assert.equal(transportMutations,0);
      };
      const sources=async()=> (await setup.query(`SELECT id,entry_generation,evidence_bytes,evidence_sha256
        FROM public.strata_direct_entry_source WHERE account_id=$1 AND market_ticker=$2
        ORDER BY observed_at`,[account,successor])).rows;
      const refuseCount=refusalOff?1:2;
      for(let index=0;index<refuseCount;index++){
        await until(async()=>times.prepare_entryEnd!==undefined,status,10000);
        assert.equal(sampled,53);
        await flat();
        const prior=await sources();assert.equal(prior.length,index+1);
        const item=prior[index],source=JSON.parse(item.evidence_bytes).source;
        assert.equal(source.entry_offer,refusalOffer()/100);
        assert.equal(source.signal,"SCOUT");assert.equal(source.fresh_cross,true);
        assert.equal(source.direction,isNo?"DOWN":"UP");
        assert.equal(item.entry_generation,index?2:1);
        assert.equal(source.class_refusal_of,refusalHistory.at(-1)?.id);
        if(!refusalOff){
          const receipts=(await setup.query(`SELECT source_id,source_sha256,best_ask_micros,class_ceiling,
            extract(epoch FROM recorded_at)*1000 AS recorded FROM private.strata_champion_price_refusal
            WHERE account_id=$1 AND crossing_key=$2 ORDER BY recorded_at`,[account,successor+":first"])).rows;
          assert.equal(receipts.length,index+1,JSON.stringify(await status()));
          const refusal=receipts[index];
          assert.equal(refusal.source_id,item.id);assert.equal(refusal.source_sha256,item.evidence_sha256);
          assert.equal(Number(refusal.best_ask_micros),530000);
          assert.equal(refusal.class_ceiling.executionCeilingMicros,520000);
          assert.equal(refusal.class_ceiling.observedOffer,source.entry_offer);
          assert.ok(Number(refusal.recorded)>=source.brti.sourceTimestampMs);
          if(index){
            assert.ok(source.brti.sourceTimestampMs>refusalHistory[index-1].recorded);
            assert.ok(source.class_previous.sourceTimestampMs>refusalHistory[index-1].recorded);
            assert.ok(source.direct_quote_evidence.started>refusalHistory[index-1].recorded);
          }else{
            // The actual restricted runtime cannot backdate or edit receipts,
            // or acquire the old V1 price-retry route for the same source.
            const table="private.strata_champion_price_refusal";
            await assert.rejects(nativeRuntime.query("INSERT INTO "+table+"(recorded_at) VALUES(now())"),{code:"42501"});
            await assert.rejects(nativeRuntime.query("UPDATE "+table+" SET recorded_at=now()"),{code:"42501"});
            await assert.rejects(nativeRuntime.query("DELETE FROM "+table),{code:"42501"});
            await assert.rejects(nativeRuntime.query(`INSERT INTO private.strata_direct_price_refusal
             (source_id,account_id,crossing_key,owner_user_id,source_sha256,release_sha,policy_hash,reference_micros,best_ask_micros,reason)
             SELECT source_id,account_id,crossing_key,owner_user_id,source_sha256,release_sha,policy_hash,
             520000,best_ask_micros,'live_money_best_ask_above_signal_ceiling' FROM private.strata_champion_price_refusal
             WHERE source_id=$1`,[item.id]),/class_legacy_refusal_forbidden/);
          }
          refusalHistory.push({id:item.id,provider:source.brti.sourceTimestampMs,recorded:Number(refusal.recorded)});
        }
        // A cheaper quote on the same side is insufficient. Observe at least
        // two completed scans before generating the opposite-side BRTI.
        refusalRound++;Object.assign(market,isNo?{yes_bid_dollars:"0.5000",no_ask_dollars:"0.5000"}:
          {no_bid_dollars:"0.5000",yes_ask_dollars:"0.5000"});
        // Reset only the harness stopwatch for the next independent capture.
        // Never replace a timestamp in a worker sample, receipt or clock.
        providerAt=0;for(const k of Object.keys(times))delete times[k];
        let scans=completedNativeObservations;
        await until(async()=>completedNativeObservations>=scans+2,status,8000);
        await flat();assert.equal((await sources()).length,index+1);
        btc=isNo?100004:99996;
        scans=completedNativeObservations;
        await until(async()=>completedNativeObservations>=scans+2,status,8000);
        await flat();assert.equal((await sources()).length,index+1);
        btc=isNo?99989:100011;
      }
      if(refusalOff){
        await until(async()=>(await setup.query(`SELECT 1 FROM private.strata_live_decision_log_v1
         WHERE execution_account_id=$1 AND reason_code='crossing_already_consumed' LIMIT 1`,[account])).rowCount===1,status,8000);
        await flat();assert.equal((await sources()).length,1);
        console.log("CLASS_REFUSAL_DISABLED_PASS",JSON.stringify({durable,consumed:true,orders:0}));
        return;
      }
    }
    if(ackGap){
      const status=async()=>({gapReads,nativeFences,outcome,failure,...await describe()});
      await until(async()=>gapReads>=2,status,9000);
      if(missingHistory){
        await until(async()=>!!heldRefusal,status,4500);
        assert.equal(heldRefusal,'economic_discharge_final_settlement_unverified');
        const rows=await entries();assert.equal(rows.length,1);
        assert.equal(rows[0].state,'UNKNOWN');assert.equal(Number(rows[0].account_reserve),14580000);
        assert.equal(Number(rows[0].filled_hundredths),0);
        const a=(await setup.query("SELECT a.cash_micros,w.arm_requested FROM public.v13_production_account a JOIN private.kalshi_account_worker_lease w ON w.execution_account_id=a.id WHERE a.id=$1",[account])).rows[0];
        assert.equal(Number(a.cash_micros),beforeDebit);assert.equal(a.arm_requested,false);
        assert.deepEqual(await dischargeState(),initialDischarges);
        assert.equal(recorder?.records.length,1);assert.equal(nativeFences,1);assert.equal(transportMutations,0);
        console.log("STRATA_ACK_GAP_REFUSED",JSON.stringify({durable,gapReads,heldRefusal,nativeFences,transportMutations}));
        return;
      }
      await until(async()=>Number((await entries())[0]?.quantity_hundredths)===2700,status,4500);
      qty=0;settledAt=new Date().toISOString();
      await until(async()=>Number((await entries())[0]?.quantity_hundredths)===0,status,7500);
      const rows=await entries();assert.equal(rows.length,1);
      const one=rows[0];
      assert.equal(one.exchange_order_id,recorder?.records[0]?.orderId);
      assert.equal(Number(one.filled_hundredths),2700);assert.equal(one.terminal,true);
      assert.equal(Number(one.account_reserve),0);
      const events=await setup.query("SELECT kind,cash_delta_micros FROM public.v13_production_event WHERE account_id=$1 AND intent_id=$2 ORDER BY occurred_at",[account,one.id]);
      assert.deepEqual(events.rows.map(e=>[e.kind,Number(e.cash_delta_micros)]),[['FILL',-14511800],['SETTLEMENT',0]]);
      const a=(await setup.query("SELECT a.cash_micros,w.arm_requested FROM public.v13_production_account a JOIN private.kalshi_account_worker_lease w ON w.execution_account_id=a.id WHERE a.id=$1",[account])).rows[0];
      assert.equal(Number(a.cash_micros),beforeDebit-14511800);assert.equal(a.arm_requested,false);
      assert.equal(recorder?.records.length,1);assert.equal(nativeFences,1);assert.equal(transportMutations,0);
      assert.ok(nativeRuntime&&recorder?.records[0]?.accepted);
      assert.deepEqual(await dischargeState(),initialDischarges);
      console.log("STRATA_ACK_GAP_PASS",JSON.stringify({durable,gapReads,nativeFences,transportMutations,events:events.rows,armed:a.arm_requested,reserve:one.account_reserve}));
      return;
    }
    if(latency){
      const status=async()=>({reads,nativeFences,transportMutations,failure,gateReason,times,outcome,single,projected,queries,rechecks,preparedGates});
      await until(async()=>!!outcome,status,12000);
      await until(async()=>(await entries()).some(r=>['BLOCKED','UNKNOWN'].includes(r.state)),status,1500);
      if(latency==="unknown")await pause(900);
      const rows=await entries();assert.equal(rows.length,1);
      const one=rows[0];
      if(ceilingReplay){
        const d=one.decision, source=d.source;
        console.log("CEILING_CASE_TRACE",JSON.stringify({initialBook,ref:Math.round(Number(source.entry_offer)*100),
          sampled,lastAsk,limit:one.request.limitMicros/10000,qty:one.request.contracts,
          allIn:d.preflight.plannedAllInCents,verifiedSnapshot,signed:ceilingSigned.size,encodedCeiling,
          down:source.direction==='DOWN',no:one.side==='NO',scout:source.signal==='SCOUT'}));
        assert.ok(initialBook);assert.equal(sampled,firstAsk);
        if(fourthRefusal){
          // Even with the class pin present, a legacy policy stays legacy.
          assert.equal(d.policy.entryLimitSource,"SIGNAL_REFERENCE_OFFER");
          assert.equal(d.executionCeiling,undefined);
        }else{
          assert.equal(d.executionCeiling.releaseSha,sha);
          assert.equal(d.executionCeiling.executionCeilingMicros,ceilingCents*10000);
          assert.equal(d.executionCeiling.observedOffer,referenceCents/100);
          assert.equal(d.executionCeiling.policyHash,policyHash);
          assert.equal(d.executionCeiling.accountId,account);
          assert.equal(d.executionCeiling.ownerId,owner);
          assert.equal(source.executionCeiling,undefined);
          if(latency==="incident"){
            const p=decodePolicy((await setup.query("SELECT * FROM public.v13_live_money_policy WHERE id=$1",[policy])).rows[0]);
            const c=d.executionCeiling, r=d.book.fee.cashRisk;
            assert.deepEqual(bindClassCeiling(p,account,owner,source,r),c);
            assert.notEqual(computeV13LiveMoneyPolicyHash({...p,entryLimitSource:"SIGNAL_REFERENCE_OFFER"}),p.policyHash);
            assert.ok(matchesClassPolicy(c,p));
            for(const source of ["SIGNAL_REFERENCE_OFFER","DIRECT_FIRST_CHAMPION_IOC_V1:SCOUT=520000:CONFIRM=530000"]){
              const old={...p,entryLimitSource:source};
              old.policyHash=computeV13LiveMoneyPolicyHash(old);
              assert.notEqual(old.policyHash,p.policyHash);
              assert.equal(matchesClassPolicy({...c,policyHash:old.policyHash},old),false);
            }
            assert.equal(matchesClassPolicy(c,{...p,supersedesPolicyId:null}),false);
            assert.equal(matchesClassPolicy(c,{...p,version:1}),false);
            for(const change of [{scoutMicros:undefined},{confirmMicros:undefined},{scoutMicros:530000},
              {confirmMicros:540000},{executionCeilingMicros:undefined},{executionCeilingMicros:540000},
              {parameterSetId:"unknown"},{parameterHash:undefined},{parameterHash:"0".repeat(64)},
              {observedOffer:undefined},{signal:"OTHER"},{version:"SIGNAL_REFERENCE_OFFER"}])
              assert.equal(matchesClassTerms({...c,...change},source.signal,source.entry_offer),false);
            assert.equal(matchesClassPolicy(undefined,p),false);
            assert.equal(matchesClassPolicy(c,{...p,entryLimitSource:"SIGNAL_REFERENCE_OFFER"}),false);
            for(const change of [{strategy_parameter_hash:undefined},{strategy_parameter_hash:"0".repeat(64)},
              {strategy_parameter_set_id:"wrong"},{signal:"SCOUT",entry_offer:.53},
              {signal:"CONFIRM",entry_offer:.54},{signal:"OTHER"}])
              assert.equal(bindClassCeiling(p,account,owner,{...source,...change},r),null);
            assert.ok(bindClassCeiling(p,account,owner,source,r,{...process.env,STRATA_OFFLINE_ORDERS_DISABLED:undefined}));
            for(const key of ["STRATA_DIRECT_CHAMPION_IOC_V2_SHA","STRATA_DIRECT_FIRST_READ_BATCH_SHA",
              "STRATA_DIRECT_OWNER_RUN_SHA","RAILWAY_GIT_COMMIT_SHA"])
              for(const value of [undefined,"0".repeat(40)])
                assert.equal(bindClassCeiling(p,account,owner,source,r,{...process.env,[key]:value}),null);
            assert.equal(bindClassCeiling({...p,maxEntryAllInCents:1501},account,owner,source,r),null);
            assert.equal(bindClassCeiling(p,account,reviewer,source,r),null);
            assert.equal(bindClassCeiling(p,randomUUID(),owner,source,r),null);
            console.log("CLASS_PRICE_SCOPE_DENIALS_VERIFIED");
          }
        }
        if(!["stop","lease","credential"].includes(latency))assert.equal(lastAsk,finalAsk);
        assert.equal(source.entry_offer,referenceCents/100);assert.equal(source.direction,isNo?'DOWN':'UP');
        assert.equal(source.signal,confirm?'CONFIRM':'SCOUT');assert.equal(source.previous_side,isNo?'UP':'DOWN');
        assert.equal(source.fresh_cross,true);assert.equal(source.market_ticker,successor);
        assert.equal(source.btc_price,isNo?99989:confirm?100021:100011);assert.equal(source.target,100000);
        assert.deepEqual(JSON.parse(one.evidence_bytes).source,source);
        assert.equal(one.side,sideExpected);assert.equal(one.request.side,sideExpected);
        assert.equal(one.request.limitMicros,ceilingCents*10000);assert.equal(one.request.contracts,countExpected);
        assert.equal(Number(d.book.bestAskDollars),firstAsk/100);
        assert.equal(d.preflight.cashRisk.limitMicros,ceilingCents*10000);assert.equal(d.preflight.plannedAllInCents,expectedAllIn);
        assert.equal(d.preflight.cashRisk.plannedAllInCents,expectedAllIn);assert.equal(d.preflight.cashRisk.reservedExitFeeCents,0);
        if(!["price","reserve","credential","lease","stop"].includes(latency)){
          assert.ok(verifiedSnapshot);
          assert.deepEqual([...ceilingSigned].sort(),['balance','fills','orders','positions','settlements']);
        }
        assert.equal(encodedCeiling,times.transport!==undefined);
        assert.equal(recorder?.records.length,nativeFences);
        if(encodedCeiling){
          assert.equal(nativeFences,1);
          assert.deepEqual(recorder!.records[0]!.body,encodeProductionOrder(one.request));
          assert.equal(one.client_order_id,"v13p-"+one.id);
          assert.ok(times.feeFence<=times.transport&&times.transport<=3000&&times.loopback>=times.transport);
        }
      }else{
        assert.equal(one.request.limitMicros,520000);assert.equal(one.request.contracts,27);
        assert.equal(one.decision.source.signal,'SCOUT');assert.equal(one.side,'YES');
        assert.equal(one.decision.source.entry_offer,0.52);
      }
      assert.equal(transportMutations,0);assert.equal(submitted.length,0);
      assert.equal(one.decision.source.brti.sourceTimestampMs,providerAt);
      assert.equal(Number(one.quantity_hundredths),0);assert.equal(Number(one.filled_hundredths),0);
      assert.equal(one.decision.source.crossing_key,successor+":first");
      assert.equal(one.decision.source.native_zero,undefined);
      assert.equal(one.decision.source.bot_strategy_id,undefined);
      const obs=await setup.query("SELECT kind,payload->>'acknowledgedOrderId' AS ack,payload->>'reason' AS reason,payload->'diagnostic' AS diagnostic,payload->>'entryRefusalAudit' AS audit FROM public.v13_production_observation WHERE account_id=$1 AND payload->>'id'=$2 AND kind IN ('PROVEN_NOT_POSTED','POST_UNCERTAIN','POST_ATTEMPT')",[account,one.id]);
      assert.equal(obs.rowCount,1);
      assert.equal(obs.rows[0].reason??"",failure);
      if(fourthRefusal){
        assert.equal(latency,'price');assert.ok(verifiedSnapshot);
        assert.deepEqual([...ceilingSigned].sort(),['balance','fills','orders','positions','settlements']);
        const c=comparison50;assert.ok(c);
        // The all-in per-contract debit moves from 52 to 54 cents even with
        // unchanged fee terms. Both price and its cash bound still refuse; the
        // diagnostic now identifies the above-limit ask without hiding it.
        assert.deepEqual(c.categories,['fresh_fee_limit_above_pinned','cash_or_fee_bound_changed']);
        assert.equal(c.flags.cashBoundEqual,false);
        assert.equal(Number(one.decision.preflight.cashRisk.entryCashDebitMicros),14560000);
        assert.equal(freshDebit50,540000);assert.equal(freshDebit50*28,15120000);
        assert.equal(c.sourceReferenceOffer,.50);assert.equal(c.requestContracts,28);
        assert.equal(c.pinnedLimitMicros,500000);assert.equal(c.storedFeeLimit,.50);
        assert.equal(c.freshFeeLimit,.52);assert.equal(c.freshBestAsk,.52);
        for(const field of ['storedCashValid','freshCashValid','modelEqual','policyHashEqual',
          'artifactDigestEqual','feeMetadataDigestEqual','seriesDigestEqual','gridEqual','marketEqual',
          'sideEqual','formulaVersionEqual','exitBoundEqual','tradeBoundNotHigher','samePriceTradeBoundEqual'])assert.equal(c.flags[field],true,field);
        assert.equal(c.flags.feeLimitNotHigher,false);assert.equal(c.flags.samePinnedCashModel,false);
        assert.equal(obs.rows[0].audit,'final_ask_above_sealed_limit');
        assert.deepEqual(obs.rows[0].diagnostic,{code:'final_ask_above_sealed_limit',finalAskMicros:520000,pinnedLimitMicros:500000});
        assert.equal(encodedCeiling,false);assert.equal(nativeFences,0);
        assert.equal(times.fee,undefined);assert.equal(times.wire_source_admission,undefined);
        assert.ok(times.dispatchEnd<3000);
        console.log('REFERENCE_50_LIMIT_AND_CASH_REFUSAL');
      }
      if(aboveClass){
        assert.equal(latency,"price");
        const c=comparison50;assert.ok(c);
        assert.equal(c.sourceReferenceOffer,referenceCents/100);assert.equal(c.requestContracts,27);
        assert.equal(c.pinnedLimitMicros,ceilingCents*10000);assert.equal(c.storedFeeLimit,ceilingCents/100);
        assert.equal(c.freshFeeLimit,finalAsk/100);assert.equal(c.freshBestAsk,finalAsk/100);
        assert.equal(c.flags.modelEqual,true);assert.equal(c.flags.feeLimitNotHigher,false);
        assert.equal(c.flags.samePinnedCashModel,false);
        assert.equal(obs.rows[0].audit,'final_ask_above_sealed_limit');
        assert.deepEqual(obs.rows[0].diagnostic,{code:'final_ask_above_sealed_limit',finalAskMicros:finalAsk*10000,pinnedLimitMicros:ceilingCents*10000});
        assert.equal(encodedCeiling,false);assert.equal(nativeFences,0);
        assert.equal(times.fee,undefined);assert.equal(times.wire_source_admission,undefined);
        console.log('ABOVE_AUTHORIZED_CLASS_REFUSED');
      }
      if(outcome==="post_uncertain"||outcome==="reconciliation_required"){
        assert.equal(one.state,"UNKNOWN");assert.equal(one.terminal,false);
        assert.equal(Number(one.reserved_micros),ceilingReplay?expectedAllIn*10000:14580000);
        assert.equal(Number(one.account_reserve),ceilingReplay?expectedAllIn*10000:14580000);
        assert.equal(nativeFences,1);
        if(outcome==="reconciliation_required"){
          assert.ok(recorder?.records[0]?.accepted);assert.equal(obs.rows[0].kind,"POST_ATTEMPT");
          assert.equal(obs.rows[0].ack,recorder.records[0].orderId);
        }else{
          assert.equal(failure,ceilingReplay?"production_mutation_response_unproven":"native_fixture_orders_disabled");
          assert.equal(obs.rows[0].kind,"POST_UNCERTAIN");
          if(recorder)assert.equal(recorder.records[0]?.accepted,false);
        }
        if(recorder){
          await actualV2Executor!.dispatch(one.id);
          assert.equal((await entries()).length,1);assert.equal(recorder.records.length,1);
          console.log("CLASS_SIGNED_LOOPBACK_AND_REPLAY_BLOCKED",outcome);
        }
      }else{
        assert.equal(one.state,"BLOCKED");assert.equal(one.terminal,true);
        assert.equal(Number(one.reserved_micros),0);assert.equal(Number(one.account_reserve),0);
        assert.equal(nativeFences,failure==="fixture_clock_complete_orders_disabled"?1:0);
        assert.equal(obs.rows[0].kind,"PROVEN_NOT_POSTED");
      }
      const reference=process.env.STRATA_DISPOSABLE_BRTI_BASELINE==="true";
      const serial=reference||latency==="off";
      const summary={latency,durable,reference,signedLocalRequests:recorder?.records.length??0,...await status(),state:one.state,reserve:Number(one.account_reserve)};
      if(refusalScenario){
        const predecessor=refusalHistory[1];
        assert.equal(one.decision.source.class_refusal_of,predecessor.id);
        assert.equal(one.entry_generation,2);
        assert.ok(providerAt>predecessor.recorded);
        assert.equal(one.decision.source.price_retry_of,undefined);
        assert.ok(one.decision.source.class_previous.sourceTimestampMs>predecessor.recorded);
        assert.ok(one.decision.source.direct_quote_evidence.started>predecessor.recorded);
        if(latency==="late"){
          assert.ok(times.sourceEnd<=3000&&times.feeFence>3000);
          assert.equal(failure,"production_final_wire_source_expired");
          assert.equal(gateReason,"brti_expired");
          assert.equal(recorder!.records.length,0);assert.equal(one.state,"BLOCKED");
          assert.equal(Number(one.account_reserve),0);
          console.log("CLASS_REFUSAL_LATE_PASS",JSON.stringify({sourceMs:times.sourceEnd,feeFenceMs:times.feeFence,orders:0}));
          return;
        }
        if(refusalPressure){
          console.log("CLASS_REFUSAL_PRESSURE",JSON.stringify({times,outcome,failure}));
          assert.ok(delayedFee&&times.feeFence-times.fee>=448);
          assert.ok(times.claimResume-times.claimPause>=72);
        }
        assert.equal(outcome,isNo?"post_uncertain":"reconciliation_required");
        assert.equal(Number(one.account_reserve),14580000);assert.equal(one.state,"UNKNOWN");
        assert.equal(recorder!.records.length,1);assert.equal(nativeFences,1);
        assert.equal(times.wire_source_admission<=3000,true);
        const chain=(await setup.query(`SELECT id,class_generation FROM public.strata_direct_entry_source
          WHERE account_id=$1 AND market_ticker=$2 ORDER BY class_generation`,[account,successor])).rows;
        assert.deepEqual(chain.map(x=>[x.id,Number(x.class_generation)]),
          [[refusalHistory[0].id,0],[predecessor.id,1],[one.direct_source_id,2]]);
        assert.equal((await setup.query("SELECT count(*)::int AS n FROM private.strata_champion_price_refusal WHERE account_id=$1",[account])).rows[0].n,2);
        assert.equal(transportMutations,0);assert.deepEqual(httpErrors,[]);
        assert.ok(nativeRuntime);
        await assert.rejects(nativeRuntime.query(`INSERT INTO public.v13_production_intent
          SELECT (jsonb_populate_record(NULL::public.v13_production_intent,to_jsonb(i)||
            jsonb_build_object('id',$2::text,'client_order_id',$3::text,'direct_source_id',$4::text))).*
            FROM public.v13_production_intent i WHERE i.id=$1`,
          [one.id,randomUUID(),'v13p-'+randomUUID(),predecessor.id]),/class_refused_source_retired/);
        const replayed=await nativeRuntime.query(`INSERT INTO public.strata_direct_entry_source
          (id,account_id,market_ticker,crossing_key,observed_at,oldest_source_at,closes_at,evidence_bytes,evidence_sha256)
          SELECT id,account_id,market_ticker,crossing_key,observed_at,oldest_source_at,closes_at,evidence_bytes,evidence_sha256
          FROM public.strata_direct_entry_source WHERE id=$1 RETURNING id`,[one.direct_source_id]);
        assert.equal(replayed.rowCount,0);
        assert.equal((await entries()).length,1);assert.equal(recorder!.records.length,1);
        console.log("CLASS_REFUSAL_FRESH_PASS",JSON.stringify({durable,side:sideExpected,refusals:2,
          signal:referenceCents,finalAsk,quantity:one.request.contracts,pinnedCents:ceilingCents,
          reserveCents:expectedAllIn,transportAgeMs:times.transport,outcome,loopback:nativeFences,
          duplicatePrevented:true,orders:0}));
        return;
      }
      // Preserve sanitized timings even when the machine genuinely misses a deadline.
      console.log("STRATA_LATENCY_MEASURED",JSON.stringify(summary));
      assert.ok(preparedGates>=1&&claimChanged);
      assert.equal(single>0,serial);
      assert.equal(rechecks>0,!serial);
      if(modelDelay)assert.equal(preparedGates,2,"retain both PREPARE checks for a pending book");
      if(amendClass&&!durable&&times.feeFence!==undefined){
        assert.ok(times.wireA>=times.fee&&times.wireAEnd<=times.wireB&&times.wireBEnd<=times.wireC&&
          times.wireCEnd<=times.feeFence&&times.wireD===undefined);
      }
      if(delayFee){
        assert.ok(delayedFee&&times.feeFence-times.fee>=448);
        if(stress==="double")assert.ok(times.fee>=2833&&times.feeFence>=3281);
        console.log("CLASS_FEE_TAIL_VERIFIED",stress);
      }
      if(stress==="guards"){
        assert.equal(guardQueries,8);
        console.log("CLASS_REVIEWED_SQL_FENCES_VERIFIED");
      }
      if((latency==="incident"&&reference)||["off","slow","fixed","gap"].includes(latency)){
        assert.equal(failure,"production_final_source_changed_or_expired");
        assert.equal(gateReason,reference?"":latency==="gap"?"brti_invalid":"brti_expired");
        assert.equal(times.sourceEnd<=3000,latency==="gap");
        assert.ok(times.sourceEnd<5000&&times.sourceEnd-times.finalBookEnd<5000);
        assert.equal(times.fee,undefined);
        if(latency==="fixed")assert.ok(times.final_signed_snapshotEnd>=2973);
        if(latency==="fixed"&&fifth)assert.ok(times.source>=3197&&times.sourceEnd>=3197);
      }else if(latency==="incident"||latency==="fast"){
        assert.equal(failure,ceilingReplay?"":"fixture_clock_complete_orders_disabled");
        if(ceilingReplay){assert.equal(outcome,"reconciliation_required");assert.equal(nativeFences,1);}
        assert.ok(times.sourceEnd<=3000&&times.feeFence>=times.fee);
        assert.ok(times.wire_source_admission<=3000);
        assert.equal(single,0);assert.equal(projected,preparedGates+6);
        assert.equal(rechecks,preparedGates+3);
      }else if(latency==="unknown"){
        assert.equal(outcome,"post_uncertain");assert.equal(nativeFailures.length,ceilingReplay?0:1);
      }else if(latency==="late"){
        assert.ok(times.sourceEnd<=3000&&times.feeFence>3000);
        assert.equal(failure,"production_final_wire_source_expired");
        assert.equal(gateReason,"brti_expired");
      }else{
        const denials:Record<string,string>={reserve:"production_pinned_cash_bound_changed",
          price:ceilingReplay&&isNo&&finalAsk===48?"production_final_depth_changed":"production_final_fee_or_quote_changed",credential:"direct_rounding_authority_changed_or_expired",
          stop:"production_entry_release_not_current",lease:"production_entry_release_not_current"};
        assert.equal(failure,denials[latency]);
        assert.equal(times.fee,undefined);
      }
      console.log("STRATA_LATENCY_PASS",JSON.stringify(summary));
      return;
    }
    const status=async()=>({...await describe(),nativeFences,transportMutations,nativeFailures,signedZeroHistoryReads});
    await until(async()=>nativeFailures.length>0||nativeFences===1&&signedPostIocReadKinds.size===4&&(await entries())[0]?.state==='TERMINAL',status);
    assert.deepEqual(nativeFailures,[]);
    const [first]=await entries();
    assert.equal(first.client_order_id,firstClient);assert.equal(first.filled_hundredths,'0');
    assert.equal(first.crossing_key,successor+':first');assert.equal(first.exchange_order_id,orders[0]!.order_id);
    assert.equal(first.reserved_micros,'0');assert.equal(first.account_reserve,'0');
    assert.deepEqual([...signedPostIocReadKinds].sort(),['balance','fills','orders','positions']);
    const prior=completedNativeObservations;recrossOffer=true;btc=99990;
    await until(async()=>completedNativeObservations>=prior+2,status);
    assert.equal((await entries()).length,1,'no attempt on a level or previous crossing');
    btc=100010;
    await until(async()=>nativeFailures.length>0||nativeFences===2&&(await entries())[1]?.state==='UNKNOWN',status);
    assert.deepEqual(nativeFailures,[]);
    const rows=await entries();assert.equal(rows.length,2);
    const [old,next]=rows,origin=next.decision.source.native_zero;
    assert.equal(old.id,first.id);assert.equal(old.state,'TERMINAL');assert.equal(old.filled_hundredths,'0');
    assert.equal(next.crossing_key,successor+':brti-zero:1');assert.notEqual(next.direct_source_id,first.direct_source_id);
    assert.equal(next.evaluation_id,null);assert.equal(next.client_order_id,'v13p-'+next.id);
    assert.equal(nativeClient,next.client_order_id);assert.notEqual(nativeClient,firstClient);
    assert.equal(next.entry_generation,1);assert.equal(next.request.limitMicros,classRecross?520000:combinedZero?510000:460000);
    if(combinedZero){
      assert.ok(verifiedKeys>0&&verifiedBalances>0);// The real adapter checks both the wire clock and consumption of the one-use permit.
      assert.equal(directReleaseRejected,classRecross?2:1);assert.equal(disabledReleaseRejected,classRecross?2:1);
      await verifyOwner!();
      if(classRecross){assert.ok(revokePricing);await revokePricing();}
      for(const intent of [first,next]){
        const proof=intent.decision.book.fee.cashRisk.roundingEvidence;
        assert.equal(proof.accountId,account);assert.equal(proof.documentationPolicyDigest,directPolicyDigest);
        if(process.env.STRATA_TEST_CONTROLLED_RUN==="true"){
          assert.equal(proof.releaseSha,sha);assert.equal(proof.scopeGeneration,6);
          assert.equal(proof.authorityExpiresAtMs,null);assert.ok(proof.runId);
          assert.ok(proof.expiresAtMs-proof.observedAtMs<=15000);
          if(horizon){
            assert.ok(proof.observedAtMs>=horizon.shifted);
            assert.ok(proof.observedAtMs-proof.authorityIssuedAtMs>8*3600000);
          }
        }
        assert.equal(proof.executionCredentialFingerprint,fingerprint);
        assert.equal(proof.verificationCredentialFingerprint,dedicatedSignerFingerprint(verificationMaterial!.keyId,verificationMaterial!.privateKey));
        assert.equal(intent.decision.source.worker_pin.releaseSha,sha);
        assert.equal(intent.request.contracts,classRecross?27:28);assert.equal(intent.decision.preflight.plannedAllInCents,classRecross?1458:1484);
        if(classRecross){
          const terms=intent.decision.executionCeiling;
          assert.equal(terms.version,CLASS_IOC_V2);assert.equal(terms.policyHash,policyHash);
          assert.equal(terms.runId,first.decision.executionCeiling.runId);assert.equal(terms.generation,6);
          assert.equal(terms.observedOffer,intent.decision.source.entry_offer);
          assert.equal(terms.executionCeilingMicros,520000);assert.equal(intent.request.limitMicros,520000);
        }
      }
      assert.equal(next.reserved_micros,classRecross?'14580000':'14840000');
    }
    assert.equal(next.decision.policy.capitalLimitCents,4500);assert.equal(next.owner_held_policy.name,'HOLD_TO_SETTLEMENT_V1');
    assert.equal(next.decision.policy.maxEntryAllInCents,1500);assert.equal(next.exit_fee_micros,'0');
    assert.equal(origin.kind,'NATIVE_BRTI_ZERO_V1');assert.equal(origin.originalId,first.id);
    assert.equal(origin.orderId,first.exchange_order_id);assert.notEqual(origin.beforeId,origin.currentId);
    assert.equal(next.decision.source.brti.generation,origin.previous.generation);
    assert.ok(next.decision.source.brti.seq>origin.previous.seq);
    assert.deepEqual(JSON.parse(next.evidence_bytes).source,next.decision.source);
    assert.equal(next.account_reserve,next.reserved_micros);assert.equal(next.quantity_hundredths,'0');
    assert.equal(next.reserved_micros,String(next.decision.preflight.plannedAllInCents*10000));
    assert.ok(BigInt(next.reserved_micros)>0n&&BigInt(next.reserved_micros)<=15000000n);
    assert.equal(next.capability_digest,digest({id:next.id,request:next.request,decision:next.decision,
      policyHash:next.policy_hash,fee:next.fee_fingerprint}));
    await assert.rejects(actualV2Executor!.prepareEntry(next.direct_source_id),/native_recross_requires_new_worker_observation|production_source_not_qualifying_champion/);
    await actualV2Executor!.dispatch(next.id);
    assert.equal((await entries()).length,2);assert.equal(nativeFences,2);
    assert.equal(orphanRejected,1);assert.equal(changedReleaseRejected,freshClock?0:1);
    assert.equal(transportMutations,0);assert.equal(submitted.length,0);assert.deepEqual(httpErrors,[]);assert.deepEqual(nativeFailures,[]);
    assert.equal((await setup.query("SELECT to_regnamespace('strata_terminal_zero_candidate') IS NULL no_review")).rows[0].no_review,true);
    if(horizon)await horizon.finish();
    if(classRecross){
      if(process.env.STRATA_FIXTURE_ENABLE_REFUSAL==="true"){
        const receipts=await setup.query("SELECT 1 FROM private.strata_champion_price_refusal WHERE account_id=$1",[account]);
        assert.equal(receipts.rowCount,0);
        console.log("NATIVE_ZERO_UNCHANGED_REFUSAL_ENABLED");
      }
      assert.equal(recorder?.records.length,2);
      assert.equal(recorder!.records[0]!.orderId,old.exchange_order_id);
      assert.deepEqual(recorder!.records.map(r=>r.body),[old,next].map(row=>encodeProductionOrder(row.request)));
      assert.deepEqual(recorder!.records.map(r=>r.accepted),[true,false]);
      console.log("CLASS_NATIVE_TERMINAL_ZERO_AND_UNKNOWN_VERIFIED");
      console.log("CLASS_TWO_DISTINCT_SIGNED_LOOPBACK_REQUESTS");
    }
    console.log(combinedZero?"STRATA_DIRECT_NATIVE_PASS":"STRATA_NATIVE_ZERO_PASS",JSON.stringify({durable,restricted:!!nativeRuntime,nativeFences,transportMutations,signedLocalRequests:recorder?.records.length??0,orphanRejected,changedReleaseRejected,
      ...(combinedZero?{...controlObservation,sha,directReleaseRejected,disabledReleaseRejected,verifiedKeys,verifiedBalances,disposableProvenance:"OWNER_APPROVED",auditRows:process.env.STRATA_TEST_CONTROLLED_RUN==="true"?6:1}:{}),
      signedZeroHistoryReads,recrossReserveMicros:next.reserved_micros,attempts:1,duplicateRefused:true,orders:0}));
    return;
  }
  if(profiled){
   await until(async()=>Boolean(transportReached)||Boolean(recordedFailure)||(await setup.query("SELECT 1 FROM v13_production_intent WHERE account_id=$1 AND market=$2 AND state='BLOCKED'",[account,successor])).rowCount===1,describe);
   const row=(await setup.query("SELECT oldest_source_at FROM strata_direct_entry_source WHERE account_id=$1 AND market_ticker=$2",[account,successor])).rows[0];
   const oldest=new Date(row.oldest_source_at).getTime();
   const expectedWire=(replay==="overlap"||replay==="candidate")&&!adverse||second&&replay==="candidate";
   await until(async()=>(await setup.query("SELECT 1 FROM v13_production_intent WHERE account_id=$1 AND market=$2 AND state=$3",[account,successor,expectedWire?'UNKNOWN':'BLOCKED'])).rowCount===1,describe);
   await pause(expectedWire?1200:200);
   const intentState=(await setup.query("SELECT state FROM v13_production_intent WHERE account_id=$1 AND market=$2",[account,successor])).rows.map(r=>r.state);
   console.log('DISPATCH_PROFILE',JSON.stringify({replay,durable,adverse,...(second?{feeReads:feeReads.filter(r=>!transportReached||r.start<=transportReached).map(r=>({start:r.start-oldest,end:r.end-oldest})),gateTimes,transactionTimes:transactionTimes.map(t=>({...t,queries:Object.fromEntries(Object.entries(t.queries).map(([k,x])=>[k,{count:x.count,ms:Math.round(x.ms)}]))})),boundaries:Object.fromEntries(Object.entries(borders).map(([k,v])=>[k,k.endsWith("Ms")?v:v-oldest]))}:{}),mockWireCalls,intentState,recordedFailure,durations,at:Object.fromEntries(Object.entries(stages).map(([k,v])=>[k,v-oldest])),wireAge:transportReached?transportReached-oldest:null,mockHttpErrors:httpErrors.length}));
   if(second&&replay==="candidate"){
    const postPrepare=feeReads.filter(r=>r.start<=transportReached&&(sameRestOverlap?
      r.phase!==undefined:r.start>=stages.prepare_entry!+durations.prepare_entry!));
    if(sameRestOverlap)assert.deepEqual(postPrepare.map(r=>r.phase),['FINAL_MARKET','WIRE_FEE']);
    assert.equal(postPrepare.length,2,'one independent raw FINAL and one raw WIRE fee GET');
    assert.ok(postPrepare.every(r=>r.elapsedMs>=1124),'both raw reads incurred the measured provider latency');
    assert.ok(postPrepare[1]!.start>=postPrepare[0]!.end,'WIRE started after its distinct FINAL capture');
   }
   if(adverse==="wire_fee_deadline"){
    const receipt=await setup.query(`SELECT o.kind,o.payload->>'reason' AS reason,i.terminal,i.reserved_micros
      FROM v13_production_intent i JOIN v13_production_observation o ON o.account_id=i.account_id AND o.payload->>'id'=i.id
      WHERE i.account_id=$1 AND i.market=$2 AND o.kind IN ('PROVEN_NOT_POSTED','POST_UNCERTAIN')`,[account,successor]);
    assert.deepEqual(receipt.rows,[{kind:'PROVEN_NOT_POSTED',reason:'durable_fee_final_fresh_model_unverified',terminal:true,reserved_micros:'0'}]);
   }
   assert.equal(httpErrors.length,0);assert.equal(mockWireCalls,expectedWire?1:0);
   if(expectedWire){
    assert.deepEqual(intentState,['UNKNOWN']);assert.ok(transportReached-oldest<=5000&&transportReached>=oldest);
   }else{
    assert.deepEqual(intentState,['BLOCKED']);
    assert.match(recordedFailure,/expired|stale|unavailable|unverified|mismatch|market/);
   }
   return;
  }
  if(priceRetry){
   await until(async()=>(await setup.query('SELECT count(*)::int n FROM private.strata_direct_price_refusal WHERE account_id=$1',[account])).rows[0].n===1,describe);
   assert.equal(submitted.length,0,'rejected price must create no order');
   assert.equal((await setup.query('SELECT count(*)::int n FROM public.v13_production_intent WHERE account_id=$1 AND market=$2',[account,successor])).rows[0].n,0);
   assert.equal((await setup.query('SELECT reserved_micros FROM public.v13_production_account WHERE id=$1',[account])).rows[0].reserved_micros,'0');
   const receipt=(await setup.query('SELECT * FROM private.strata_direct_price_refusal WHERE account_id=$1',[account])).rows[0];
   assert.equal(receipt.reference_micros,'500000');assert.equal(receipt.best_ask_micros,'520000');
   await assert.rejects(setup.query('UPDATE private.strata_direct_price_refusal SET reason=reason WHERE source_id=$1',[receipt.source_id]),/direct_price_refusal_immutable/);
   await assert.rejects(setup.query('DELETE FROM private.strata_direct_price_refusal WHERE source_id=$1',[receipt.source_id]),/direct_price_refusal_immutable/);
   // A second observation without a new cross cannot reuse the refused source.
   const steady=reads;await until(async()=>reads>=steady+2,describe);assert.equal(submitted.length,0);
   const rowsBefore=(await setup.query('SELECT count(*)::int n FROM public.strata_direct_entry_source WHERE account_id=$1 AND market_ticker=$2',[account,successor])).rows[0].n;
   assert.equal(rowsBefore,1);
   // Forward-safe rollback: disabling replacement admission preserves the receipt
   // and refuses even a new crossing. No historical row is removed or modified.
   delete process.env.STRATA_DIRECT_PRICE_RETRY_V1_SHA;
   priceRefusal=false;btc=99990;let before=reads;await until(async()=>reads>=before+2,describe);btc=100020;
   before=reads;await until(async()=>reads>=before+2,describe);assert.equal(submitted.length,0);
   assert.equal((await setup.query('SELECT count(*)::int n FROM public.strata_direct_entry_source WHERE account_id=$1 AND market_ticker=$2',[account,successor])).rows[0].n,1);
   process.env.STRATA_DIRECT_PRICE_RETRY_V1_SHA=sha;
   btc=99990;before=reads;await until(async()=>reads>=before+2,describe);btc=100020;
  }
  if(priceBufferReplay){
   const entryRow=async()=> (await setup.query(`SELECT i.state,i.request->>'limitMicros' price,
     i.decision->'source'->>'entry_offer' reference, i.id,
     s.oldest_source_at, i.dispatch_at, i.reserved_micros
     FROM v13_production_intent i JOIN strata_direct_entry_source s ON s.id=i.direct_source_id
     WHERE i.account_id=$1 AND i.market=$2 AND i.kind='ENTRY'`,[account,successor])).rows;
   if(adverse==="wire_expiry"){
    await until(async()=>(await entryRow())[0]?.state==='BLOCKED',describe);
    const rows=await entryRow();assert.equal(rows.length,1);
    assert.equal(Number(rows[0].reference),.51);assert.equal(Number(rows[0].price),490000);
    assert.equal(rows[0].reserved_micros,'0');assert.equal(submitted.length,0);
    const receipt=(await setup.query(`SELECT payload->>'reason' reason
      FROM v13_production_observation WHERE account_id=$1
      AND kind='PROVEN_NOT_POSTED' AND payload->>'id'=$2`,[account,rows[0].id])).rows;
    assert.equal(receipt.length,1);
    assert.match(receipt[0].reason,/stale|expired|deadline|wire|fresh/);
    console.log('BUFFER_STALE_REPLAY',JSON.stringify({durable,qualifier:51,sealed:49,mockTransportCalls:0,reason:receipt[0].reason}));
    return;
   }
   if(zeroRecross){
    const state=async()=> (await setup.query(`SELECT i.id,i.state,i.terminal,i.filled_hundredths,i.exchange_order_id,
      a.blocked_reason,a.reserved_micros,
      (SELECT count(*)::int FROM public.strata_direct_entry_source s WHERE s.account_id=a.id AND s.market_ticker=$2) sources
      FROM public.v13_production_intent i JOIN public.v13_production_account a ON a.id=i.account_id
      WHERE i.account_id=$1 AND i.market=$2 AND i.kind='ENTRY'`,[account,successor])).rows;
    await until(async()=>signedZeroHistoryReads>0&&submitted.length===1&&(await state())[0]?.state==='TERMINAL',describe);
    const first=await state();
    assert.equal(first.length,1);assert.equal(first[0].terminal,true);assert.equal(Number(first[0].filled_hundredths),0);
    assert.ok(first[0].exchange_order_id);assert.equal(Number(first[0].reserved_micros),0);assert.equal(first[0].blocked_reason,null);
    await until(async()=>signedPostIocReadKinds.size===4,async()=>({postIocSignedKinds:[...signedPostIocReadKinds],worker:await describe()}),8500);
    const evidenceRow=(await setup.query(`SELECT to_jsonb(a) account,to_jsonb(i) intent,
     (SELECT to_jsonb(o) FROM public.v13_production_observation o WHERE o.account_id=a.id AND o.kind='RECONCILIATION'
       AND o.payload->>'fullSnapshotDigest'=a.evidence_digest ORDER BY o.observed_at DESC LIMIT 1) observation,
     (SELECT count(*)::int FROM public.v13_production_intent j WHERE j.account_id=a.id
       AND NOT j.terminal AND NOT (j.kind='EXIT' AND private.strata_has_economic_exit_discharge(j.account_id,j.client_order_id))) unresolved,
     (SELECT count(*)::int FROM public.v13_production_position p WHERE p.account_id=a.id AND p.quantity_hundredths<>0) positions
     FROM public.v13_production_account a JOIN public.v13_production_intent i ON i.account_id=a.id
     WHERE a.id=$1 AND i.id=$2`,[account,first[0].id])).rows[0];
    const snap=signedWorkerSnapshots.get(evidenceRow.account.evidence_digest);
    assert.ok(snap,'signed worker snapshot must match current committed digest; no synthetic success projection');
    const proof={accountId:account,ownerId:owner,intentId:first[0].id,account:evidenceRow.account,intent:evidenceRow.intent,
     observation:evidenceRow.observation,snapshot:snap,nowMs:Date.now(),localNonterminalCount:evidenceRow.unresolved,localPositionCount:evidenceRow.positions};
    assert.deepEqual([...signedPostIocReadKinds].sort(),['balance','fills','orders','positions']);
    const verified=inspectFreshCommittedTerminalZero(proof);
    assert.ok(verified.ok,JSON.stringify(verified));
    const bound=(snapshot:Snapshot)=>{
     const summary=reconciliationObservation(snapshot);
     return {...proof,snapshot,account:{...proof.account,evidence_digest:summary.fullSnapshotDigest},
      observation:{...proof.observation,payload:summary,digest:digest(summary)}};
    };
    const negatives=[
      ['wrong owner',{...proof,ownerId:'foreign'}],
      ['wrong venue ID',{...proof,intent:{...proof.intent,exchange_order_id:'wrong-id'}}],
      ['wrong account fingerprint',bound({...snap,identity:{...snap.identity,keyFingerprint:'wrong'}})],
      ['stale',{...proof,nowMs:snap.observedAtMs+5001}],
      ['UNKNOWN',{...proof,intent:{...proof.intent,state:'UNKNOWN',terminal:false}}],
      ['missing signed flat',bound({...snap,authenticated:false})],
      ['missing durable observation',{...proof,observation:{}}],
      ['current unresolved',{...proof,localNonterminalCount:1}],
      ['live exposure',bound({...snap,positions:[{market:successor,side:'YES',quantityHundredths:'1'}]})],
      ['partial fill',bound({...snap,orders:snap.orders.map(o=>o.orderId===first[0].exchange_order_id?{...o,filledHundredths:'1'}:o)})]
    ] as const;
    for(const [name,input] of negatives)assert.equal(inspectFreshCommittedTerminalZero(input).ok,false,name);
    assert.equal(verified.executionAuthority,'NONE');
    console.log('STRATA_CURRENT_TERMINAL_ZERO_BOUNDARY_PASS',JSON.stringify({authenticWorkerSnapshot:true,nativeCommit:true,negativeCases:negatives.length,authority:'NONE',orders:0}));
    recrossOffer=true;btc=99990;
    const priorReads=reads;
    await until(async()=>reads>=priorReads+2,describe);btc=100010;
    const blocked=async()=> (await setup.query(`SELECT id,facts FROM private.strata_live_decision_log_v1
      WHERE execution_account_id=$1 AND reason_code='crossing_already_consumed'
      AND facts->>'qualifyingTrigger'='true' AND facts->>'freshCross'='true' AND (facts->>'entryOffer')::numeric=.46`,[account])).rows;
    await until(async()=>(await blocked()).length>0,describe,8500);
    const [{id:candidateObservedId}]=await blocked();
    const lease=(await setup.query(`SELECT holder_id,fencing_token,credential_fingerprint
     FROM private.kalshi_account_worker_lease WHERE execution_account_id=$1`,[account])).rows[0];
    const opts={scope:{accountId:account,ownerId:owner,market:successor,policyHash,releaseSha:sha,
      holderId:lease.holder_id,fencingToken:String(lease.fencing_token),credentialFingerprint:lease.credential_fingerprint,
      priorIntentId:first[0].id,earlierZeroObservedAtMs:verified.sourceObservedAtMs,candidateObservedId},
      fixtureSnapshots:signedWorkerSnapshots,now:Date.now};
    const ledger=new ProductionLedger(setup,account);
    assert.deepEqual(await inspectTerminalZeroUnderWorkerLock(ledger,opts),{outcome:'REFUSED',reason:'shadow_disabled',executionAuthority:'NONE'});
    const locked=await inspectTerminalZeroUnderWorkerLock(ledger,{...opts,enabled:true});
    assert.deepEqual(locked,{outcome:'SHADOW_WOULD_EVALUATE',executionAuthority:'NONE'});
    const staleFence=await inspectTerminalZeroUnderWorkerLock(ledger,{...opts,enabled:true,scope:{...opts.scope,fencingToken:'-1'}});
    assert.equal(staleFence.outcome,'REFUSED');
    assert.equal(staleFence.reason,'worker_lease_changed');
    const wrongPolicy=await inspectTerminalZeroUnderWorkerLock(ledger,{...opts,enabled:true,scope:{...opts.scope,policyHash:'other'}});
    assert.equal(wrongPolicy.outcome,'REFUSED');
    await setup.query(readFileSync('../../docs/qualification/terminal-zero-durable-candidate.sql','utf8'));
    const reviewId=randomUUID();
    await setup.query(`INSERT INTO strata_terminal_zero_candidate.eligibility
      (account_id,market,owner_id,policy_hash,release_sha,review_id,expires_at) VALUES($1,$2,$3,$4,$5,$6,clock_timestamp()+interval '20 sec')`,
      [account,successor,owner,policyHash,sha,reviewId]);
    const current=(await setup.query(`SELECT o.id,a.evidence_digest FROM public.v13_production_account a
      JOIN public.v13_production_observation o ON o.account_id=a.id AND o.kind='RECONCILIATION'
       AND o.payload->>'fullSnapshotDigest'=a.evidence_digest WHERE a.id=$1 ORDER BY o.observed_at DESC LIMIT 1`,[account])).rows[0];
    const currentSnapshot=signedWorkerSnapshots.get(current.evidence_digest);
    assert.ok(currentSnapshot);
    const candidate={scope:{accountId:account,ownerId:owner,market:successor,policyHash,releaseSha:sha,
      reviewId,holderId:lease.holder_id,fencingToken:String(lease.fencing_token),originalIntentId:first[0].id,
      orderId:first[0].exchange_order_id,priorReconciliationId:verified.observationId,reconciliationId:current.id,
      laterCrossingId:candidateObservedId,intentId:randomUUID()},currentSnapshot,priorSnapshot:snap,now:Date.now,
      writeInertWitness:async()=>{throw Error('unexpected_write');}};
    assert.deepEqual(await stageTerminalZeroCandidate(ledger,candidate),{state:'DISABLED',executionAuthority:'NONE'});
    await assert.rejects(stageTerminalZeroCandidate(ledger,{...candidate,enabled:true}),/terminal_zero_candidate_gate_refused/);
    await setup.query('UPDATE strata_terminal_zero_candidate.eligibility SET enabled=true WHERE account_id=$1',[account]);
    let entered=false;
    await assert.rejects(stageTerminalZeroCandidate(ledger,{...candidate,enabled:true,writeInertWitness:async tx=>{
     entered=true;
     // Never mint a fake paper/unchecked source. Use the genuine first source and let existing SQL refuse an invalid new crossing binding.
     await tx.query(`INSERT INTO public.v13_production_intent
      (id,account_id,direct_source_id,crossing_key,kind,market,side,state,terminal,
       request,decision,policy_hash,fee_fingerprint,capability_digest,client_order_id,reserved_micros,exit_fee_micros)
       SELECT $2,account_id,direct_source_id,market||':terminal-zero-candidate',kind,market,side,'BLOCKED',true,
        request,jsonb_build_object('executionAuthority','NONE','originalIntentId',id::text,'reconciliationId',$3::text,'laterCrossingId',$4::text),
        policy_hash,fee_fingerprint,capability_digest,'v13p-'||$2,0,0
       FROM public.v13_production_intent WHERE id=$1`,
       [first[0].id,candidate.scope.intentId,candidate.scope.reconciliationId,candidateObservedId]);
    }}),{code:'23505',constraint:'v13_production_direct_source_unique'});
    assert.equal(entered,true,'claim reached existing native immutable source uniqueness');
    await assert.rejects(stageTerminalZeroCandidate(ledger,{...candidate,enabled:true,writeInertWitness:async()=>{}}),
      (e:any)=>e?.constraint==='claim_intent_id_fkey'||e?.message==='terminal_zero_candidate_immutable_intent_missing');
    const claimCount=(await setup.query('SELECT count(*)::int n FROM strata_terminal_zero_candidate.claim')).rows[0].n;
    assert.equal(claimCount,0);
    console.log('STRATA_DURABLE_TERMINAL_ZERO_BLOCKED_SOURCE_PASS',JSON.stringify({defaultOff:true,disabledRefused:true,existingSourceUniqueRefused:true,
      missingIntentCommitRefused:true,orphanClaims:claimCount,realOrders:0}));
    assert.ok(actualV2Witness,'actual post-refusal qualified worker source must be captured');
    await setup.query(readFileSync('../../docs/qualification/terminal-zero-verified-v2-source.sql','utf8'));
    const v2={enabled:true,witness:actualV2Witness,accountId:account,ownerId:owner,market:successor,policyHash,releaseSha:sha,reviewId,
      holderId:lease.holder_id,fencingToken:String(lease.fencing_token),originalIntentId:first[0].id,
      priorReceiptId:verified.observationId,currentReceiptId:current.id,priorSnapshot:snap,currentSnapshot,now:Date.now};
    for(const [name,opts] of [
       ['wrong owner',{...v2,ownerId:'foreign'}],['wrong fence',{...v2,fencingToken:'-1'}],
       ['stale',{...v2,now:()=>Date.now()+5100}],['default off',{...v2,enabled:false}],
       ['forged witness',{...v2,witness:{kind:'V2_RECROSS_READ_ONLY'}}]
     ] as const)assert.equal((await recordVerifiedRecrossSourceV2(ledger,opts)).status,'REFUSED',name);
    const record=await recordVerifiedRecrossSourceV2(ledger,v2);
    assert.equal(record.status,'VERIFIED_SOURCE_ONLY',JSON.stringify(record));
    const replay=await recordVerifiedRecrossSourceV2(ledger,v2);
    assert.deepEqual(replay,{status:'REFUSED',reason:'v2_crossing_already_recorded',executionAuthority:'NONE'});
    const persisted=(await setup.query('SELECT id,body,body_digest FROM strata_terminal_zero_candidate.verified_v2_source')).rows;
    assert.equal(persisted.length,1);assert.equal(persisted[0].body.entryOffer,.46);
    assert.equal(persisted[0].body.executionAuthority,'NONE');assert.equal(persisted[0].body_digest,digest(persisted[0].body));
    assert.notEqual(persisted[0].body.producerObservationId,(await setup.query('SELECT direct_source_id FROM public.v13_production_intent WHERE id=$1',[first[0].id])).rows[0].direct_source_id);
    if(prepareV2Review){
     assert.ok(actualV2Executor,'real worker executor not reached');
     assert.equal(record.status,'VERIFIED_SOURCE_ONLY');
     await setup.query(readFileSync('../../docs/qualification/terminal-zero-v2-prepared-review.sql','utf8'));
     if(crashV2Review){
      assert.equal((await setup.query('SELECT count(*)::int n FROM strata_terminal_zero_candidate.prepare_claim')).rows[0].n,0);
      assert.equal((await setup.query('SELECT count(*)::int n FROM strata_terminal_zero_candidate.prepared_review')).rows[0].n,0);
      assert.equal(submitted.length,1,'only the original intercepted synthetic IOC was attempted');
      const fixtureFile=process.env.STRATA_OFFLINE_SIGNED_RESTART_FIXTURE!;
      assert.ok(process.env.V13_DISPOSABLE_DATABASE_URL?.includes('@127.0.0.1:'));
      const replies:Record<string,unknown>={};
      for(const [kind,names] of Object.entries({portfolio:['balance','orders','fills','positions','settlements'],historical:['orders','fills']})){
       for(const name of names){
        const path='/trade-api/v2/'+kind+'/'+name;
        replies[path]=await getScopedKalshiJson(material,path,'?subaccount=1&exchange_index=2',globalThis.fetch,PERSONAL_KALSHI_HOST);
       }
      }
      writeFileSync(fixtureFile,JSON.stringify({material,market,replies}),{mode:0o600,flag:'wx'});
      await new Promise<void>((resolve,reject)=>process.stdout.write('STRATA_V2_PRE_CLAIM_CHECKPOINT '+JSON.stringify({
       sourceId:record.id, accountId:account, market:successor, originalIntentId:first[0].id,
       bodyDigest:persisted[0].body_digest, oldAtMs:persisted[0].body.originalOldestAtMs,
       incumbentFence:lease.fencing_token
      })+'\n',error=>error?reject(error):resolve()));
      process.kill(process.pid,'SIGKILL');
      throw Error('process survived SIGKILL');
     }
     const prepInput={v2Id:record.id,witness:actualV2Witness};
     assert.equal((await actualV2Executor.prepareTerminalZeroV2Review(prepInput)).status,'DISABLED');
     const prepared=await actualV2Executor.prepareTerminalZeroV2Review({...prepInput,enabled:true});
     assert.equal(prepared.status,'PREPARED_REVIEW_ONLY',JSON.stringify(prepared));
     const rows=(await setup.query(`SELECT contracts,limit_micros,planned_all_in_cents,stake_cents,execution_authority,
      (SELECT count(*)::int FROM strata_terminal_zero_candidate.prepare_claim) claims
      FROM strata_terminal_zero_candidate.prepared_review`)).rows;
     assert.equal(rows.length,1);assert.equal(rows[0].claims,1);assert.equal(rows[0].execution_authority,'NONE');
     assert.ok(rows[0].planned_all_in_cents<=rows[0].stake_cents);assert.ok(rows[0].limit_micros<=460000);
     const second=await actualV2Executor.prepareTerminalZeroV2Review({...prepInput,enabled:true});
     assert.equal(second.status,'ALREADY_CLAIMED');
     console.log('STRATA_V2_NATIVE_PREPARED_REVIEW_PASS',JSON.stringify({...rows[0],mockBrtiDecisionPublisher:true,orderCapUnchanged:true,realOrders:0}));
    }
    console.log('STRATA_VERIFIED_V2_SOURCE_ONLY_PASS',JSON.stringify({distinctSourceCount:1,price:46,negativeCases:6,authority:'NONE',realOrders:0}));
    assert.equal(submitted.length,1);assert.deepEqual(await state(),first);assert.equal(first[0].sources,1);
    assert.equal(httpErrors.length,0,JSON.stringify(httpErrors));assert.equal(fills.length,0);
    const stopped=await control.stop({userId:owner,accountId:account,action:'STOP'});
    assert.equal(stopped.workerStopped,true);
    const afterStop=await inspectTerminalZeroUnderWorkerLock(ledger,{...opts,enabled:true});
    assert.equal(afterStop.outcome,'REFUSED');
    console.log('STRATA_LOCKED_TERMINAL_ZERO_SHADOW_PASS',JSON.stringify({shadowWouldEvaluate:1,defaultOff:true,wrongFenceDenied:true,wrongPolicyDenied:true,afterStopDenied:true,realOrders:0}));
    console.log('STRATA_494_TERMINAL_ZERO_RECROSS',JSON.stringify({durable,signedZeroHistoryReads,venueState:'TERMINAL_ZERO',qualifiedSecondCross:46,guard:'crossing_already_consumed',ledgerIntents:1,interceptedWrites:1,realOrders:0}));
    return;
   }
   await until(async()=>submitted.length===1&&(await entryRow())[0]?.state==='UNKNOWN',describe);
   const rows=await entryRow();assert.equal(rows.length,1);
   assert.equal(Number(rows[0].reference),sizing?sizingCents/100:.51);assert.equal(Number(rows[0].price),sizing?sizingCents*10000:490000);
   assert.ok(Number(rows[0].reserved_micros)>0);
   assert.ok(new Date(rows[0].dispatch_at).getTime()-new Date(rows[0].oldest_source_at).getTime()<=5000);
   const transportAgeMs=bufferMockTransportAt-new Date(rows[0].oldest_source_at).getTime();
   assert.ok(transportAgeMs>=0&&transportAgeMs<=5000);
   btc=99990;await pause(1300);btc=100011;await pause(1300);
   assert.equal(submitted.length,1);assert.equal((await entryRow()).length,1);
   assert.equal((await entryRow())[0].state,'UNKNOWN');
   const stopped=await control.stop({userId:owner,accountId:account,action:'STOP'});
   assert.equal(stopped.workerStopped,true);
   assert.equal(submitted.length,1);
   assert.equal((await entryRow())[0].id,rows[0].id);
   if(sizing){assert.equal(Number(rows[0].reserved_micros),sizing52?14580000:14840000);assert.equal(submitted[0]?.count,sizingQuantity);}
   console.log('BUFFER_NATIVE_REPLAY',JSON.stringify({durable,qualifier:sizing?sizingCents:51,sealed:sizing?sizingCents:49,mockTransportCalls:1,transportAgeMs,unknownPreserved:true,stop:stopped.workerStopped}));
   return;
  }
  if(quoteSwing==='worse'){
   await until(async()=>(await setup.query("SELECT 1 FROM v13_production_intent WHERE account_id=$1 AND market=$2 AND state='BLOCKED'",[account,successor])).rowCount===1,describe);
   assert.equal(submitted.length,0);assert.equal(httpErrors.length,0,JSON.stringify(httpErrors));return;
  }
  await until(async()=>submitted.length===1&&Number((await setup.query("SELECT coalesce(sum(quantity_hundredths),0) AS qty FROM public.v13_production_position WHERE account_id=$1",[account])).rows[0].qty)>0,describe);
  if(priceRetry){
   const sources=(await setup.query('SELECT id,entry_generation,evidence_bytes::jsonb AS evidence FROM public.strata_direct_entry_source WHERE account_id=$1 AND market_ticker=$2 ORDER BY observed_at',[account,successor])).rows;
   assert.equal(sources.length,2);assert.deepEqual(sources.map(s=>s.entry_generation),[1,2]);assert.equal(sources[1].evidence.source.price_retry_of,sources[0].id);
   // Direct database replay/third-candidate attempts remain refused even for a
   // privileged fixture caller. Financial uniqueness is still the original index.
   const third=await setup.query('INSERT INTO public.strata_direct_entry_source(id,account_id,market_ticker,crossing_key,observed_at,oldest_source_at,closes_at,evidence_bytes,evidence_sha256) SELECT $2,account_id,market_ticker,crossing_key,observed_at,oldest_source_at,closes_at,evidence_bytes,evidence_sha256 FROM public.strata_direct_entry_source WHERE id=$1 RETURNING id',[sources[1].id,randomUUID()]);
   assert.equal(third.rows.length,0);
   assert.equal((await setup.query("SELECT i.indisunique AND i.indisvalid AS ready FROM pg_index i WHERE i.indexrelid=to_regclass('public.strata_direct_entry_source_generation_unique')")).rows[0].ready,true);
   // Retiring a source is enforced at the intent boundary even if an old caller
   // tries to reserve it directly. The failed statement cannot produce an order.
   await assert.rejects(setup.query("INSERT INTO public.v13_production_intent SELECT (jsonb_populate_record(NULL::public.v13_production_intent,to_jsonb(i)||jsonb_build_object('id',$3::text,'client_order_id',$4::text,'direct_source_id',$2::text))).* FROM public.v13_production_intent i WHERE i.account_id=$1 AND i.market=$5 AND i.kind='ENTRY'",[account,sources[0].id,randomUUID(),'v13p-'+randomUUID(),successor]),/direct_price_refused_source_retired/);
   const index=(await setup.query("SELECT indexdef FROM pg_indexes WHERE schemaname='public' AND indexname='v13_production_crossing_unique'")).rows;
   assert.equal(index.length,1);assert.match(index[0].indexdef,/UNIQUE/);
   assert.equal((await setup.query("SELECT count(*)::int n FROM public.v13_production_intent WHERE account_id=$1 AND market=$2 AND kind='ENTRY'",[account,successor])).rows[0].n,1);
  }
  if(quoteSwing){
   const entry=(await setup.query("SELECT request,filled_hundredths,terminal FROM v13_production_intent WHERE account_id=$1 AND market=$2 AND kind='ENTRY'",[account,successor])).rows;
   const expected=quoteSwing==='partial'?100:300;
   assert.equal(entry.length,1);assert.equal(entry[0].request.limitMicros,490000);
   assert.equal(Number(entry[0].filled_hundredths),expected);assert.equal(entry[0].terminal,true);
   assert.equal(qty,expected);
   const gross=fills.reduce((total,x)=>total+Math.round(Number(x.count_fp)*Number(x.no_price_dollars)*1e6),0);
   assert.equal(gross,quoteSwing==='partial'?480000:1460000);
   assert.equal((await setup.query("SELECT cash_micros FROM v13_production_account WHERE id=$1",[account])).rows[0].cash_micros,String(cash));
  }
  btc=(quoteSwing||noIncident)?100020:99980;
  if(stalledFee){
   await until(async()=>stalledAt>0,describe);
   const counts=async()=>(await setup.query(`SELECT
     (SELECT count(*)::int FROM public.v13_production_intent WHERE account_id=$1 AND kind='EXIT') AS exits,
     (SELECT count(*)::int FROM private.strata_emergency_exit_reservations WHERE execution_account_id=$1) AS reservations`,[account])).rows[0];
   assert.equal(submitted.length,1);
   const before=await counts();
   if(stalledFee==="cleanup"){
    await until(async()=>Boolean(abortAt&&cleanupDepthRejected),describe,5500);
    assert.equal(abortName,"AbortError","cleanup cancels unused speculative GET rather than relying on its deadline");
    assert.equal(submitted.length,1,"no sell after post-COMMIT depth refusal");
    assert.equal((await counts()).reservations,before.reservations,"no new protective reservation");
    console.log("BOUNDED_PROTECTIVE_FEE_CLEANUP",JSON.stringify({durable,elapsedMs:Math.round(abortAt-stalledAt)}));
    return;
   }
   const signedFlat=async()=>{
    const {openQty,exitCount,unresolved,block}= (await setup.query(`SELECT
     (SELECT coalesce(sum(quantity_hundredths),0)::int FROM public.v13_production_position WHERE account_id=$1) AS "openQty",
     (SELECT count(*)::int FROM public.v13_production_intent WHERE account_id=$1 AND kind='EXIT' AND terminal AND filled_hundredths=$2) AS "exitCount",
     (SELECT count(*)::int FROM private.strata_emergency_exit_reservations WHERE execution_account_id=$1 AND state='UNKNOWN'${economicExitNotDischarged("execution_account_id","client_order_id")}) AS unresolved,
     (SELECT blocked_reason FROM public.v13_production_account WHERE id=$1) AS block`,[account,submitted[0]!.count])).rows[0];
    return qty===0&&openQty===0&&exitCount===1&&unresolved===0&&block===null;
   };
   if(stalledFee==="held_deadline"){
    await until(async()=>Boolean(abortAt&&failedAttempt),describe,4800);
    assert.equal(failedAttempt,"protective_pre_intent_deadline");
    assert.ok(abortAt-preparedAt<4700,"all preparation charges one original budget");
    assert.ok(stalledAt-preparedAt>300,"the earlier signed reconciliation spent part of the same budget");
    assert.ok(abortAt-stalledAt<3920,"held read did not start a second 4.2s budget");
    assert.equal(lateReadReturned,false,"the worker yielded before the noncooperative read produced a value");
    assert.equal(submitted.length,1);assert.deepEqual(await counts(),before);
    await until(async()=>lateReadReturned,describe);
    await until(signedFlat,describe);assert.equal(submitted.length,2,"only a new held proof can close");
    console.log("BOUNDED_HELD_PREPARATION",JSON.stringify({durable,totalMs:Math.round(abortAt-preparedAt),heldMs:Math.round(abortAt-stalledAt)}));
    return;
   }
   const stopPromise=stalledFee==="deadline"?null:control.stop({userId:owner,accountId:account,action:stalledFee});
   await until(async()=>Boolean(abortAt&&failedAttempt),describe,6500);
   assert.equal(failedAttempt,"protective_pre_intent_"+stalledFee.toLowerCase());
   assert.ok(abortAt-stalledAt<(stalledFee==="deadline"?5000:1500),"actual HTTP abort, before ordinary HTTP timeout");
   assert.equal(submitted.length,1);
   assert.deepEqual(await counts(),before,"aborted attempt created no new EXIT intent or reservation");
   if(stalledFee==="STOP"){
    assert.deepEqual(await stopPromise,{workerStopped:true,managingExposure:true});
    await until(signedFlat,describe);
    assert.equal(submitted.length,2,"held-only tick proceeds and exits after STOP");
    assert.equal((await setup.query("SELECT arm_requested FROM private.kalshi_account_worker_lease WHERE execution_account_id=$1",[account])).rows[0]?.arm_requested,false);
   }else if(stalledFee==="KILL"){
    assert.deepEqual(await stopPromise,{workerStopped:true,managingExposure:false});
    assert.equal(control.isScheduled(owner,account),false);
    const lease=(await setup.query("SELECT arm_requested,state,account_kill FROM private.kalshi_account_worker_lease WHERE execution_account_id=$1",[account])).rows[0];
    assert.deepEqual(lease,{arm_requested:false,state:"killed",account_kill:true});
    await pause(2800);
    assert.equal(submitted.length,1,"KILL prevents subsequent send");
    assert.deepEqual(await counts(),before);
   }else{
    await until(signedFlat,describe);
    assert.equal(submitted.length,2,"the following tick proceeds after a stalled fee read");
   }
   console.log("BOUNDED_PROTECTIVE_FEE",JSON.stringify({durable,stalledFee,elapsedMs:Math.round(abortAt-stalledAt),failedAttempt,posts:submitted.length}));
   return;
  }
  if(postExit){
   await until(async()=>blockedExitReads>=2,describe);
   const unknown=(await setup.query("SELECT count(*)::int AS n FROM private.strata_emergency_exit_reservations WHERE execution_account_id=$1 AND state='UNKNOWN'"+economicExitNotDischarged("execution_account_id","client_order_id"),[account])).rows[0].n;
   assert.equal(unknown,1,"one new unresolved live protective marker holds the gate");
   const before=reads;
   await pause(200);
   assert.equal(reads,before,"no market entry observation while the exit is unresolved");
   assert.equal(submitted.length,2,"the existing exit is never posted again");
   if(adverse==="post_exit_stop"){
    assert.deepEqual(await control.stop({userId:owner,accountId:account,action:'STOP'}),{workerStopped:true,managingExposure:true});
   }
   refuseExitHistory=false;
   await until(async()=>Number((await setup.query("SELECT coalesce(sum(quantity_hundredths),0) AS qty FROM public.v13_production_position WHERE account_id=$1",[account])).rows[0].qty)===0,describe);
   if(adverse==="post_exit_stop"){
    await until(async()=>(await setup.query("SELECT arm_requested FROM private.kalshi_account_worker_lease WHERE execution_account_id=$1",[account])).rows[0]?.arm_requested===false,describe);
    await pause(2750);assert.equal(reads,before,"signed flat recovery never overrides STOP");
   }else{
    await until(async()=>reads>before,describe);
    const leaseRow=(await setup.query("SELECT arm_requested,state FROM private.kalshi_account_worker_lease WHERE execution_account_id=$1",[account])).rows[0];
    assert.deepEqual(leaseRow,{arm_requested:true,state:'owned'},"entry observations resume without STOP/START");
   }
   assert.equal(submitted.length,2);
   return;
  }
  if(exitNegative){
   await until(async()=>adverse==="post_commit_timeout"?depthAbortAt>0:depthFinishedAt>0,describe,9000);
   assert.ok(firstExitClient&&originalOldest>0&&depthArgumentSignalSeen&&depthSignalSeen&&signedSignalSeen&&depthAt>=exitPreparedAt&&balanceAt>=exitPreparedAt,JSON.stringify(profile()));
   assert.ok(depthAbortAt===0||depthAbortAt-originalOldest<=5150,"allow clock scheduling jitter, not a send-cap extension");
   const reservationCount=async()=>(await setup.query(
      "SELECT count(*)::int n FROM private.strata_emergency_exit_reservations WHERE execution_account_id=$1 AND client_order_id=$2",
      [account,firstExitClient])).rows[0].n;
   assert.equal(await reservationCount(),0);
   assert.equal(submitted.length,1,"negative held proof must not place an exit or new entry");
   const stopped=await control.stop({userId:owner,accountId:account,action:"KILL"});
   assert.deepEqual(stopped,{workerStopped:true,managingExposure:false});
   if(adverse==="post_commit_timeout")await until(async()=>signedLate,describe,9000);
   assert.equal(await reservationCount(),0,"settled late peer cannot resurrect a reservation");
   assert.equal(submitted.length,1);
   assert.deepEqual(publicCounts.get(firstExitClient),{reserve:1,mark:0},"exact canceled attempt must never start MARK");
   const stoppedLease=(await setup.query("SELECT arm_requested,account_kill FROM private.kalshi_account_worker_lease WHERE execution_account_id=$1",[account])).rows[0];
   assert.deepEqual(stoppedLease,{arm_requested:false,account_kill:true});
   console.log("PROTECTIVE_POST_COMMIT_NEGATIVE",JSON.stringify({durable,adverse,depthAbortAt,originalOldest,signedLate}));
   return;
  }
  if(warrenPipeline&&warrenExpectExpiry){
   const blocked=async()=>setup.query(`SELECT i.id,i.state,i.terminal,i.exchange_order_id,i.filled_hundredths,
      i.decision->'ownedEvaluation'->'source'->'brti'->>'sourceTimestampMs' AS original_brti,
      p.decision->'source'->>'bot_strategy_id' AS opening_bot
     FROM public.v13_production_intent i JOIN public.v13_production_intent p ON p.id=i.parent_id AND p.account_id=i.account_id
     WHERE i.account_id=$1 AND i.market=$2 AND i.kind='EXIT' AND i.state='BLOCKED' AND i.terminal`,[account,successor]);
   await until(async()=>(await blocked()).rows.length>0,describe,30000);
   const rows=(await blocked()).rows;
   assert.ok(rows.every(r=>r.opening_bot===WARREN_BOT&&r.exchange_order_id===null&&Number(r.filled_hundredths)===0&&Number(r.original_brti)>0));
   assert.equal(submitted.length,1,'expired evidence never sends a protective order');
   assert.ok(qty>0,'unfilled position is retained, not fabricated flat');
   await control.stop({userId:owner,accountId:account,action:'KILL'});
   console.log('WARREN_LATENCY_REFUSAL_SAFE',JSON.stringify({readDelayMs:warrenReadDelayMs,dbDelayMs:warrenDbDelayMs,
     outboundExitOrders:0,positionRetained:true,blockedExits:rows.length,realOrders:0}));
   return;
  }
  let entryReadsAtPostCommitStop:number|undefined;
  if(adverse==="post_commit_stop"){
   await until(async()=>Boolean(depthAt&&balanceAt),describe,9000);
   entryReadsAtPostCommitStop=reads;
   assert.deepEqual(await control.stop({userId:owner,accountId:account,action:"STOP"}),
     {workerStopped:true,managingExposure:true});
  }
  const checkFirstABCleanup=serialAB?until(async()=>{
   if(!firstExitClient)return false;
   const row=(await setup.query("SELECT state FROM public.v13_production_intent WHERE client_order_id=$1",[firstExitClient])).rows[0];
   if(row?.state!=="BLOCKED")return false;
   firstCleanupVisibleAt=Date.now();return true;
  },describe,14000):undefined;
  if(checkFirstABCleanup)void checkFirstABCleanup.catch(()=>undefined);
  const expected=incident&&!overnight?6:2;
  await until(async()=>submitted.length===expected&&Number((await setup.query("SELECT coalesce(sum(quantity_hundredths),0) AS qty FROM public.v13_production_position WHERE account_id=$1",[account])).rows[0].qty)===0,describe,incident?90000:undefined);
  if(warrenPipeline){
   const exits=(await setup.query(`SELECT state,terminal,filled_hundredths,exchange_order_id
    FROM public.v13_production_intent WHERE account_id=$1 AND market=$2 AND kind='EXIT'`,[account,successor])).rows;
   assert.equal(exits.length,1,'Warren normal and delayed paths must close without repeated prepared/expired attempts');
   assert.equal(exits[0].state,'TERMINAL');assert.equal(exits[0].terminal,true);
   assert.ok(Number(exits[0].filled_hundredths)>0&&exits[0].exchange_order_id);
  }
  if(exitOverlap){
   assert.ok(exitPreparedAt&&depthAt>=exitPreparedAt&&balanceAt>=exitPreparedAt);
   assert.ok(depthAt>0&&depthFinishedAt>0&&advisoryGateDoneAt>0&&balanceAt>0&&
      (serialAB?depthFinishedAt<=balanceAt:depthFinishedAt>balanceAt),JSON.stringify(profile()));
   if(checkFirstABCleanup)await checkFirstABCleanup;
   if(ab){
    assert.ok(markFeeAt>=depthFinishedAt&&markFeeDone-markFeeAt>=700,"separate delayed MARK public sample after depth was exercised");
    if(serialAB)assert.ok(firstCleanupVisibleAt-originalOldest>=5000,"reported separately: the first intent cleanup was after expiry");
    console.log("PROTECTIVE_POST_COMMIT_AB",JSON.stringify({durable,serialAB,originalOldest,
     firstPreparedAgeMs:exitPreparedAt-originalOldest,depthMs:depthFinishedAt-depthAt,
     reserveStartAgeMs:balanceAt-originalOldest,markPublicMs:markFeeDone-markFeeAt,
     firstCleanupVisibleAgeMs:firstCleanupVisibleAt?firstCleanupVisibleAt-originalOldest:null,
     actualMockWireAgeMs:exitWireAge,attempts:exitPrepareCount,entryCount:submitted.filter(x=>!x.reduce).length,
     firstAttemptProviderRequests:abRequests}));
   }
   assert.ok((serialAB||(depthArgumentSignalSeen&&depthSignalSeen))&&signedSignalSeen,JSON.stringify(profile()));
   assert.ok(exitWireAge>0&&exitWireAge<=5000,JSON.stringify(profile()));
   assert.equal(wireExitClient===firstExitClient,!serialAB&&!feeStale,JSON.stringify(profile()));
   if(!serialAB)assert.ok(reservePublicAt>=exitPreparedAt,JSON.stringify(profile()));
   if(feeStale){
    assert.ok(reservePublicDoneAt-reservePublicAt>=800&&reservePublicAt-reservePublicClockSample>=3100,JSON.stringify(profile()));
    assert.deepEqual(publicCounts.get(firstExitClient),{reserve:1,mark:0},"stale exact fee must never start MARK");
    assert.ok(protectiveRefusals.includes("emergency_exit_exact_fee_evidence_unverified"),JSON.stringify({profile:profile(),protectiveRefusals}));
   }
   assert.deepEqual(submitted.map(x=>x.reduce),[false,true],"one reduce-only close, no additional entries");
   // Economy fixture intentionally retains one discharged historical
   // UNKNOWN. Preserve and verify it explicitly. All *new* reservations
   // remain in scope; none may keep an unresolved marker after the close.
   const rows=(await setup.query(`SELECT r.state,r.client_order_id,coalesce(i.id=$2,false) AS historical
     FROM private.strata_emergency_exit_reservations r LEFT JOIN public.v13_production_intent i
       ON i.account_id=r.execution_account_id AND i.client_order_id=r.client_order_id
     WHERE r.execution_account_id=$1`,[account,retired])).rows;
   assert.deepEqual(rows.filter(r=>r.historical).map(r=>r.state),["UNKNOWN"],"existing discharged historical row must remain unchanged");
   const fresh=rows.filter(r=>!r.historical);
   assert.ok(fresh.every(r=>r.state==="VOID"||r.state==="RECONCILED"),JSON.stringify(fresh));
   assert.deepEqual(fresh.filter(r=>r.state==="RECONCILED").map(r=>r.client_order_id),[wireExitClient]);
   if(!serialAB&&!feeStale){
    assert.equal(fresh.length,1,"normal positive gives only the matching reservation");
    assert.deepEqual(publicCounts.get(firstExitClient),{reserve:1,mark:1},"one public verification per distinct phase");
   }
   assert.deepEqual(httpErrors,[]);
   if(entryReadsAtPostCommitStop!==undefined){
    const lease=(await setup.query("SELECT arm_requested,account_kill FROM private.kalshi_account_worker_lease WHERE execution_account_id=$1",[account])).rows[0];
    assert.deepEqual(lease,{arm_requested:false,account_kill:false},"STOP alone preserves held risk-reduction authority");
    await pause(2750);assert.equal(reads,entryReadsAtPostCommitStop,"flat signed close must never reopen STOPped entry reads");
   }
   console.log("PROTECTIVE_POST_COMMIT_OVERLAP",JSON.stringify({durable,exitWireAge,balanceLeadMs:balanceAt-depthAt}));
  }
  if(incident){
   if(oneSidedHeld)assert.ok(oneSidedReads>=3,"one-sided depth reached the held lifecycle");
   const exits=(await setup.query("SELECT state,filled_hundredths,exchange_order_id,request FROM public.v13_production_intent WHERE account_id=$1 AND kind='EXIT' AND market=$2 ORDER BY created_at",[account,successor])).rows;
   const prepared=(await setup.query("SELECT count(*)::int n FROM public.v13_production_observation WHERE account_id=$1 AND kind='PROVEN_NOT_POSTED' AND payload->>'reason'='production_prepared_exit_expired'",[account])).rows[0].n;
   const finalNoSend=(await setup.query(`SELECT reservation_id,client_order_id,recorded_at
    FROM private.strata_protective_exit_local_no_send WHERE execution_account_id=$1 AND reason='final_evidence_expired'
    ORDER BY recorded_at,reservation_id`,[account])).rows;
   const final=finalNoSend.length;
   const exactNoSend=finalNoSend.map(row=>{
    const sample=exactTailByReservation.get(row.reservation_id);
    return {reservationId:row.reservation_id,clientId:row.client_order_id,injectedFencePause:finalExpired.has(row.reservation_id),
      rawMockOrders:submitted.filter(x=>x.id===row.client_order_id).length,heldAgeAtLockedFenceMs:sample?.heldAgeAtFenceMs,
      heartbeatAgeAtLockedFenceMs:sample?.heartbeatAgeAtFenceMs,economicAgeAtLockedReadMs:sample?.economicAgeAtLockedReadMs,
      economicAgeAfterLockedReadMs:sample?.economicAgeAfterLockedReadMs,
      economicAgeAtNoSendRecordMs:sample?.economicObservedAtMs===undefined?null:new Date(row.recorded_at).getTime()-sample.economicObservedAtMs};
   });
   console.log("PROTECTIVE_ONE_SIDED_FINAL_NO_SEND_BY_ATTEMPT",JSON.stringify({durable,exactNoSend}));
   assert.ok(exactNoSend.every(row=>row.rawMockOrders===0),"a local final no-send receipt must never overlap a real mock order ID");
   if(overnight){
    assert.equal(moved.size,3);assert.equal(prepared,3);
    const preparedLocal=(await setup.query(`SELECT (payload->>'id') AS id,payload->'reservationId' AS reservation
     FROM public.v13_production_observation WHERE account_id=$1 AND kind='PROVEN_NOT_POSTED'
     AND payload->>'reason'='production_prepared_exit_expired'`,[account])).rows;
    assert.equal(new Set(preparedLocal.map(r=>r.id)).size,3);
    assert.ok(preparedLocal.every(r=>r.reservation===null),"all three expired PREPARED states remained unreserved");
    assert.equal(new Set(submitted.map(r=>r.id)).size,2,"one entry and one reduce-only close use unique client IDs");
    assert.equal(finalExpired.size,3);assert.equal(final,3);
    assert.deepEqual(exactStages,["economic_evidence_expired_before_commit","held_source_expired_before_commit","heartbeat_expired_before_commit"]);
    assert.equal(exits.length,7);
    assert.equal(exits.filter(x=>x.state==='BLOCKED'&&!x.exchange_order_id).length,6);
    assert.deepEqual(exits.filter(x=>x.state==='TERMINAL').map(x=>Number(x.filled_hundredths)),[incidentQuantity]);
    assert.deepEqual(submitted.map(x=>x.reduce),[false,true]);
    assert.equal(wireTail.length,1);assert.ok(wireTail.every(x=>x.remainingMs>0));
    assert(exits.every(x=>x.request.action==='SELL'&&x.request.reduceOnly&&(!noIncident||x.request.side==='NO')));
   if(noIncident){
    const roundTrip=(await setup.query(`SELECT i.kind, i.side, e.payload->>'priceMicros' AS price,
      e.payload->>'quantityHundredths' AS quantity, e.pnl_micros::text pnl
      FROM public.v13_production_event e JOIN public.v13_production_intent i ON i.id=e.intent_id AND i.account_id=e.account_id
      WHERE e.account_id=$1 AND i.market=$2 AND e.kind='FILL' ORDER BY e.occurred_at`,[account,successor])).rows;
    assert.deepEqual(roundTrip,[{kind:'ENTRY',side:'NO',price:'520000',quantity:'200',pnl:'0'},
      {kind:'EXIT',side:'NO',price:'450000',quantity:'200',pnl:'-209700'}]);
   }
    console.log("OVERNIGHT_PROTECTIVE_SIX_REPLAY",JSON.stringify({durable,prepared,final,exactStages,mockReduceOrders:1,wireTail}));
   }else{
   assert.equal(moved.size,2);assert.equal(prepared,2);assert.equal(finalExpired.size,2);assert.equal(final,2);
   assert.equal(exits.length,9);assert.equal(exits.filter(x=>x.state==='BLOCKED'&&!x.exchange_order_id).length,4);
   assert.deepEqual(exits.filter(x=>x.state==='TERMINAL').map(x=>Number(x.filled_hundredths)),[0,0,0,0,incidentQuantity]);
   assert.equal(interruptedReads,5);
   assert.equal(wireTail.length,5);
   assert.ok(feeTail.length>=5&&feeTail.every(x=>x>=640),'independent final fee waits exercised');
   console.log('PROTECTIVE_TAIL_REPLAY',JSON.stringify({durable,wireTail,feeTail}));
   assert.ok(wireTail.every(x=>x.oldestAgeMs>=0&&x.remainingMs>0),'all simulated sends inside unmodified cutoff');
   assert(exits.every(x=>x.request.action==='SELL'&&x.request.reduceOnly));
   assert.deepEqual(submitted.map(x=>x.reduce),[false,true,true,true,true,true]);
   const afterCloseReads=reads;
   await until(async()=>reads>afterCloseReads,describe,12000);
   assert.equal(submitted.length,6,"signed-flat resumption must not spontaneously send");
   assert.equal(control.isScheduled(owner,account),true);
   console.log("COMPOUND_PROTECTIVE_REPLAY",JSON.stringify({moved:moved.size,preparedExpiry:prepared,finalExpiry:final,
    exchangeZeroFills:4,fullCloses:1,interruptedReads,ownerEntryReadsResumed:reads>afterCloseReads,mockOrders:submitted.length}));
   }
  }else {assert.deepEqual(submitted.map(x=>x.reduce),[false,true]);assert.equal(quoteSwing==='partial'?100:submitted[0]!.count,submitted[1]!.count);}
  const stopped=await control.stop({userId:owner,accountId:account,action:'STOP'});assert.deepEqual(stopped,{workerStopped:true,managingExposure:false});
  control=createProductionPersonalSession(db);controls.push(control);
  const restarted=await control.start({userId:owner,accountId:account,action:'START'});
  assert.equal(restarted.workerStarted,true,JSON.stringify({restarted,httpErrors}));
  const observed=reads;await until(async()=>reads>observed,describe);
  assert.equal(submitted.length,expected);assert.equal(httpErrors.length,0,JSON.stringify(httpErrors));
  const final=(await setup.query("SELECT cash_micros,reserved_micros,blocked_reason FROM public.v13_production_account WHERE id=$1",[account])).rows[0];
  assert.deepEqual(final,{cash_micros:String(cash),reserved_micros:'0',blocked_reason:null});
   assert.deepEqual((await setup.query("SELECT (SELECT count(*)::int FROM private.strata_economic_settlement_receipt) booked,(SELECT count(*)::int FROM private.strata_economic_exit_discharge) discharged,(SELECT count(*)::int FROM public.v13_production_event WHERE kind='SETTLEMENT') settlement_events")).rows[0],{booked:1,discharged:1,settlement_events:1});
  assert.deepEqual((await setup.query("SELECT i.state,m.state AS marker FROM public.v13_production_intent i JOIN private.strata_emergency_exit_reservations m USING(client_order_id) WHERE i.id=$1",[retired])).rows,[{state:'DISPATCHED',marker:'UNKNOWN'}]);
 }finally{
  try{for(const c of controls)await c.stop({userId:owner,accountId:account,action:'KILL'});}
  finally{
   if(overnight||warrenPipeline){
    incidentLogger.warn=warnBeforeOvernight;
    if(oldRecoveryDiagnostic===undefined)delete process.env.STRATA_PROTECTIVE_EXIT_RECOVERY_DIAGNOSTIC_ENABLED;
    else process.env.STRATA_PROTECTIVE_EXIT_RECOVERY_DIAGNOSTIC_ENABLED=oldRecoveryDiagnostic;
   }
   if(incident||exitOverlap||warrenPipeline)db.connect=originalConnect as typeof db.connect;
   if(exitOverlap||warrenPipeline)db.query=originalQuery;
   if(feeStale){console.warn=originalWarn;Date.now=economicRawClock;}
   if(serialAB)Error.stackTraceLimit=oldStackLimit;
   ProductionExecutor.prototype.prepareExitWithCommittedRequest=originalPrepare;
   if(brtiTimer)clearInterval(brtiTimer);brtiSocket?.close();
   ProductionExecutor.prototype.captureIndependentEntry=baselineIndependentCapture;
   DirectEntrySource.prototype.capture=baselineCapture;
   DirectEntrySource.prototype.readExact=originalExact;
   DirectEntrySource.prototype.captureHeld=originalHeldCapture;
   AccountScopedExchange.prototype.snapshot=originalSnapshot;
   if(nativeZero){DirectEntrySource.prototype.registerNative=register;AccountScopedExchange.prototype.submit=savedSubmit;AccountScopedExchange.prototype.cancel=savedCancel;}
   FinalPublicMetadataPhases.prototype.start=oldPhaseStart;ProductionLedger.prototype.assertFinalWireClock=originalWireClock;
   if(missingHistory)ProductionLedger.prototype.reconcileHeld=savedHeld;
   ProductionLedger.prototype.transaction=originalTransaction;
   ProductionExecutor.prototype.dispatch=originalDispatch;
   AccountScopedExchange.prototype.market=originalMarket;
   ProductionExecutor.prototype.startTiming=originalTiming;
   ProductionExecutor.prototype.gate=originalGate;
   ProductionLedger.prototype.finalAccountProof=originalProof;
   if(replay==='candidate'||warrenPipeline)Object.defineProperty(processCommittedPublicMetadata,'fetchImpl',fetchDescriptor);
   await recorder?.close();
   await nativeRuntime?.end();
   try{await pool.end();}finally{await setup.end();}
  }
 }
}

async function recordEconomicRehearsalReceipt(setup:Pool,held:ReturnType<typeof economicSettlementFixture>,prior:ReturnType<typeof economicSettlementFixture>[]=[],initialControlEpoch=0){
 Object.assign(held.account,{id:account,owner_user_id:owner,key_fingerprint:fingerprint});
 held.snapshot.identity.keyFingerprint=fingerprint;
 for(const i of held.history.rows)i.account_id=account;
 for(const e of held.history.events)e.account_id=account;
 for(const p of held.history.positions)p.account_id=account;
 for(const m of held.history.markers){m.execution_account_id=account;m.owner_user_id=owner;}
 const previous=prior.at(-1);
 const entryRows=[...held.history.rows],entryEvents=[...held.history.events];
 if(previous){
   const state=(await setup.query('SELECT revision,owner_control_epoch AS epoch,cash_micros FROM public.v13_production_account WHERE id=$1',[account])).rows[0];
   assert.equal(String(state.epoch),String(initialControlEpoch+prior.length));
   held.account.revision=String(Number(state.revision)+1);
   held.account.cash_micros=String(BigInt(state.cash_micros)-1522500n);
   held.snapshot.cashMicros=String(BigInt(held.account.cash_micros)+3000000n);
   const get=async(table:string,field="account_id")=>(await setup.query("SELECT * FROM "+table+" WHERE "+field+"=$1",[account])).rows;
   const oldRows=await get("public.v13_production_intent");
   held.history.rows.push(...oldRows);
   held.history.positions.push(...await get("public.v13_production_position"));
   held.history.events.push(...await get("public.v13_production_event"));
   held.history.markers.push(...await get("private.strata_emergency_exit_reservations","execution_account_id"));
   held.history.economicDischarges=await get("private.strata_economic_exit_discharge","execution_account_id");
   assert.equal(held.history.economicDischarges.length,prior.length);
   held.history.requests.push(...oldRows.map(row=>row.request));
   held.history.expectedRequests.push(...oldRows.filter(row=>row.kind==="ENTRY").map(row=>row.request));
   held.snapshot.orders.push(...previous.snapshot.orders);
   held.snapshot.fills.push(...previous.snapshot.fills);
   held.snapshot.settlements.push(...previous.snapshot.settlements);
   await setup.query(`INSERT INTO public.forward_test_evaluations SELECT (jsonb_populate_record(NULL::public.forward_test_evaluations,
    to_jsonb(f)||jsonb_build_object('id',$1::text))).* FROM public.forward_test_evaluations f WHERE id='supervisor-source'`,["historic-"+prior.length]);
 }
 const proof=proveEconomicSettlement(held),plan=economicSettlementPlan(proof);
 if(!previous)await setup.query(`INSERT INTO private.kalshi_account_worker_lease(execution_account_id,owner_user_id,financial_account_id,
  provider_connection_id,vault_secret_id,holder_id,fencing_token,state,credential_fingerprint,arm_requested,account_kill,heartbeat_at,released_at)
  VALUES($1,$2,$3,$4,$5,'offline-worker',7,'released',$6,false,false,clock_timestamp()-interval '1 hour',clock_timestamp()-interval '1 hour')`,
  [account,owner,financial,provider,secret,fingerprint]);
 await setup.query("UPDATE public.v13_production_account SET cash_micros=$2,reserved_micros=$3,initial_cash_micros=$4,revision=$5 WHERE id=$1",
  [account,held.account.cash_micros,held.account.reserved_micros,held.account.initial_cash_micros,held.account.revision]);
 for(const i of entryRows)await setup.query(`INSERT INTO public.v13_production_intent(id,account_id,evaluation_id,crossing_key,parent_id,kind,market,side,state,
  request,decision,policy_hash,fee_fingerprint,capability_digest,client_order_id,exchange_order_id,reserved_micros,exit_fee_micros,
  filled_hundredths,terminal,dispatch_at,created_at)
  VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb,$11::jsonb,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22)`,
  [i.id,account,i.kind==='ENTRY'?(previous?'historic-'+prior.length:'supervisor-source'):null,i.kind==='ENTRY'?(previous?'historic-crossing-'+prior.length:'historic-crossing'):null,i.parent_id,i.kind,i.market,i.side,i.state,
   JSON.stringify(i.request),JSON.stringify(i.decision),i.policy_hash,i.fee_fingerprint,i.capability_digest,i.client_order_id,i.exchange_order_id,
   i.reserved_micros,i.exit_fee_micros,i.filled_hundredths,i.terminal,i.dispatch_at,i.created_at]);
 const p=held.history.positions[0]!;
 await setup.query("INSERT INTO public.v13_production_position(id,account_id,market,side,quantity_hundredths,basis_micros,realized_pnl_micros) VALUES($1,$2,$3,$4,$5,$6,0)",[p.id,account,p.market,p.side,p.quantity_hundredths,p.basis_micros]);
 for(const e of entryEvents)await setup.query(`INSERT INTO public.v13_production_event(account_id,event_id,intent_id,kind,digest,payload,cash_delta_micros,pnl_micros,occurred_at)
  VALUES($1,$2,$3,$4,$5,$6::jsonb,$7,$8,$9)`,[account,e.event_id,e.intent_id,e.kind,e.digest,JSON.stringify(e.payload),e.cash_delta_micros,e.pnl_micros,e.occurred_at]);
 const m=held.history.markers[0]!;
 await setup.query(`INSERT INTO private.strata_emergency_exit_reservations(reservation_id,owner_user_id,execution_account_id,market_ticker,client_order_id,
  reducing_side,quantity_hundredths,order_digest,worker_fencing_token,worker_holder_id,order_request_json,initial_position_fp,position_observed_at_ms)
  VALUES($1,$2,$3,$4,$5,$6,$7,$8,7,'offline-worker',$9,'-3.00',$10)`,
  [m.reservation_id,owner,account,m.market_ticker,m.client_order_id,m.reducing_side,m.quantity_hundredths,m.order_digest,m.order_request_json,held.nowMs-14000]);
 await setup.query("UPDATE private.strata_emergency_exit_reservations SET state='UNKNOWN' WHERE reservation_id=$1",[m.reservation_id]);
 const scope={requestId:randomUUID(),ownerId:owner,scopeDigest:'b'.repeat(64),releaseSha:sha,controlEpoch:String(initialControlEpoch+prior.length),workerFence:String(7+prior.length)};
 const deps={db:setup,now:()=>held.nowMs,verifyLocked:async()=>{}};
 const settle=await commitEconomicSettlement(proof,scope,deps);assert.equal(settle.ok,true,JSON.stringify(settle));
 const posted=(await setup.query("SELECT * FROM public.v13_production_account WHERE id=$1",[account])).rows[0];
 const events=(await setup.query("SELECT * FROM public.v13_production_event WHERE account_id=$1 ORDER BY event_id",[account])).rows;
 const positions=(await setup.query("SELECT * FROM public.v13_production_position WHERE account_id=$1",[account])).rows;
 const evidence={...held,account:{...posted,subaccount:Number(posted.subaccount),exchange_index:Number(posted.exchange_index)},history:{...held.history,events,positions}};
 const booking=(await setup.query("SELECT * FROM private.strata_economic_settlement_receipt WHERE request_id=$1",[scope.requestId])).rows[0];
  const market={ticker:plan.settlement.market,exchange_index:2,market_type:'binary',status:'finalized',result:plan.settlement.result.toLowerCase(),
    settlement_ts:held.rawSettlement.settled_time,close_time:new Date(plan.settlement.occurredAtMs-1000).toISOString(),settlement_value_dollars:plan.settlement.result==='YES'?'1.0000':'0.0000'};
  const dischargeProof=proveEconomicDischarge({...evidence,booking,market,transfers:{subaccount:[],crossExchange:[],complete:true}});
  const disposed=await commitEconomicDischarge(dischargeProof,{...scope,requestId:randomUUID()},deps);
  assert.equal(disposed.status,'RECORDED',JSON.stringify(disposed));
  assert.deepEqual((await setup.query("SELECT execution_enabled,kill_switch,reserved_micros FROM public.v13_production_account WHERE id=$1",[account])).rows[0],
    {execution_enabled:false,kill_switch:true,reserved_micros:'0'});
  // Fixture-only owner reauthorization. The production discharge never enables
  // trading; actual owner ARM/consent is separately exercised in native browser CI.
  // This disposable full-cycle tests the REAL recurring worker, entry, protective
  // sender, STOP and restart after explicit synthetic owner authorization.
  await setup.query("UPDATE public.v13_production_account SET execution_enabled=true,kill_switch=false WHERE id=$1",[account]);
 return plan.exitId;
}


// Real settlement + canonical discharge + signed-GET-shaped owner accounting
// in one pinned disposable database. No worker or exchange mutation is called.
async function runWalletAccountingAfterDischarge(setup:Pool,held:ReturnType<typeof economicSettlementFixture>,oldExit:string,successorRecovery:boolean,runtime:Pool){
 const oldMarker=held.history.markers[0]!,oldOrder=held.snapshot.orders[0]!,oldFill=held.snapshot.fills[0]!;
 const checkDischarge=async()=> (await setup.query('SELECT private.strata_has_economic_exit_discharge($1,$2) AS verified',
  [account,oldMarker.client_order_id])).rows[0]!.verified;
 assert.equal(await checkDischarge(),true);
 const oldState=async()=> (await setup.query(`SELECT to_jsonb(i) AS intent,to_jsonb(m) AS marker
  FROM public.v13_production_intent i JOIN private.strata_emergency_exit_reservations m
  ON m.execution_account_id=i.account_id AND m.client_order_id=i.client_order_id
  WHERE i.account_id=$1 AND i.id=$2`,[account,oldExit])).rows;
 const original=await oldState();assert.equal(original.length,1);
 const id=randomUUID(),market='KXBTC15M-REHEARSAL-WALLETS',orderId='synthetic-wallets-order';
 const request:Request={clientOrderId:'v13p-'+id,market,side:'NO',action:'BUY',contracts:3,limitMicros:430000,timeInForce:'IOC',reduceOnly:false};
 const decision={},capability=digest({id,request,decision,policyHash:policyHash,fee:hash});
 const at=Date.now(),filledAt=at-8000,settledAt=at-4000;
 await setup.query("UPDATE public.v13_production_account SET reserved_micros=6000000 WHERE id=$1",[account]);
 await setup.query("UPDATE private.kalshi_account_worker_lease SET state='killed',account_kill=true,arm_requested=false WHERE execution_account_id=$1",[account]);
 await setup.query(`INSERT INTO public.forward_test_evaluations(id,evaluated_at,market_ticker,btc_price,target,signed_buffer,
  absolute_buffer,seconds_remaining,feed_freshness,previous_side,current_side,fresh_cross,crossing_consumed,
  signal,direction,qualifying_trigger,reason,position_was_open)
  VALUES('wallets-source',$1,$2,100,101,-1,1,100,'fresh','UP','DOWN',true,false,
    'CONFIRM','DOWN',true,'offline-only',false)`,[new Date(at-10000),market]);
 await setup.query(`INSERT INTO public.v13_production_intent(id,account_id,evaluation_id,crossing_key,kind,market,side,state,
  request,decision,policy_hash,fee_fingerprint,capability_digest,client_order_id,exchange_order_id,
  reserved_micros,exit_fee_micros,created_at,dispatch_at)
  VALUES($1,$2,'wallets-source','wallets-crossing','ENTRY',$3,'NO','UNKNOWN',$4::jsonb,'{}',$5,$6,$7,$8,
   $9,6000000,50000,$10,$10)`,[id,account,market,JSON.stringify(request),policyHash,hash,capability,request.clientOrderId,orderId,new Date(at-10000)]);
 await setup.query("INSERT INTO public.v13_production_position(id,account_id,market,side) VALUES($1,$2,$3,'NO')",[id,account,market]);
 const cash=String(BigInt(held.snapshot.cashMicros)-1280000n);
 const decimal=(n:number)=>n.toFixed(6);
 const order=(venue:string,r:Request)=>({order_id:venue,client_order_id:r.clientOrderId,ticker:r.market,status:'executed',
  book_side:'ask',side:'no',action:'buy',yes_price_dollars:decimal(1-r.limitMicros/1000000),
  initial_count_fp:'3.00',fill_count_fp:'3.00'});
 let reads=0;
 const service=createOwnerUnknownRecoveryService({db:runtime,now:Date.now,isScheduled:()=>false,material:async()=>material,
  readFeeds:async(_m,when)=>{reads++;return {ok:true,observedAtMs:when,cashMicros:cash,historicalCoverageComplete:true,
   orders:[order(oldOrder.orderId,oldOrder.request),order(orderId,request)],positions:[],
   fills:[{trade_id:oldFill.id,order_id:oldFill.orderId,ticker:oldFill.market,count_fp:'3.00',
    yes_price_dollars:'0.5100',no_price_dollars:'0.4900',fee_cost:'0.052500',created_time:new Date(oldFill.occurredAtMs).toISOString()},
    {trade_id:'synthetic-wallets-fill',order_id:orderId,ticker:market,count_fp:'3.00',yes_price_dollars:'0.5900',
     no_price_dollars:'0.4100',fee_cost:'0.0500',created_time:new Date(filledAt).toISOString()}],
   settlements:[held.rawSettlement,{ticker:market,yes_count_fp:'0.00',no_count_fp:'3.00',
    market_result:'yes',revenue:0,settled_time:new Date(settledAt).toISOString()}]};}});
 const confirmation=OWNER_UNKNOWN_ACCOUNTING_CONFIRMATION;
 const fence=await service.fence(owner,{targetIntentId:id,confirmation,protectiveAutomationAcknowledgment:OWNER_UNKNOWN_PROTECTION_ACKNOWLEDGMENT});
 assert.equal(fence.ok,true,JSON.stringify(fence));assert('attemptId' in fence&&typeof fence.attemptId==='string');
 let effectiveFence=fence.attemptId;
 if(successorRecovery){
  const original=(await setup.query("SELECT payload FROM public.v13_production_observation WHERE id=$1",[effectiveFence])).rows[0]!.payload;
  const {attemptClaimRequired:_,...legacy}=original;
  await setup.query("UPDATE public.v13_production_observation SET payload=$2::jsonb,digest=$3 WHERE id=$1",
   [effectiveFence,JSON.stringify(legacy),digest(legacy)]);
  const initial=await service.receipt(owner,effectiveFence);
  assert.equal(initial.ok,true);assert('successorRequired' in initial&&initial.successorRequired===true);
  const legacyAttempt=await service.reconcile(owner,{targetIntentId:id,confirmation,fenceReceiptId:effectiveFence});
  assert.equal(legacyAttempt.reason,'recovery_legacy_fence_requires_successor');assert.equal(reads,0);
  const request={targetIntentId:id,priorFenceReceiptId:effectiveFence,confirmation:OWNER_UNKNOWN_NEW_ATTEMPT_CONFIRMATION,
   protectiveAutomationAcknowledgment:OWNER_UNKNOWN_PROTECTION_ACKNOWLEDGMENT};
  const financial=async()=>(await setup.query("SELECT cash_micros,reserved_micros,blocked_reason FROM public.v13_production_account WHERE id=$1",[account])).rows;
  const originalFinancial=await financial();
  assert.equal((await service.successorFence(owner,{...request,targetIntentId:randomUUID()})).ok,false);
  assert.equal((await service.fence(owner,{targetIntentId:id,confirmation,
   protectiveAutomationAcknowledgment:OWNER_UNKNOWN_PROTECTION_ACKNOWLEDGMENT})).ok,false);
  const outcome=await Promise.all([service.successorFence(owner,request),service.successorFence(owner,request)]);
  const committed=outcome.filter(r=>r.ok);
  assert.equal(committed.length,1,JSON.stringify(outcome));assert('attemptId' in committed[0]!&&typeof committed[0].attemptId==='string');
  effectiveFence=committed[0].attemptId;
  const newFence=await service.receipt(owner,effectiveFence);
  assert.equal(newFence.ok,true,JSON.stringify(newFence));
  assert.equal((await service.receipt(owner,request.priorFenceReceiptId)).ok,false);
  assert.equal((await service.reconcile(owner,{targetIntentId:id,confirmation,fenceReceiptId:request.priorFenceReceiptId})).ok,false);
  assert.equal((await service.successorFence(owner,{...request,priorFenceReceiptId:effectiveFence})).ok,false);
  assert.equal((await service.fence(owner,{targetIntentId:id,confirmation,
   protectiveAutomationAcknowledgment:OWNER_UNKNOWN_PROTECTION_ACKNOWLEDGMENT})).ok,false);
  assert.equal(reads,0);assert.deepEqual(await financial(),originalFinancial);
 }
 const input={targetIntentId:id,confirmation,fenceReceiptId:effectiveFence};
 const outcomes=successorRecovery?await Promise.all([service.reconcile(owner,input),service.reconcile(owner,input)]):
  [await service.reconcile(owner,input)];
 if(successorRecovery)assert.equal(outcomes.filter(o=>o.ok).length,1,JSON.stringify(outcomes));
 const recovered=outcomes.find(o=>o.ok)??outcomes[0]!;
 assert.equal(recovered.ok,true,JSON.stringify(recovered));assert('receiptId' in recovered&&typeof recovered.receiptId==='string');
 const receipt=await service.receipt(owner,recovered.receiptId);
 assert.equal(receipt.ok,true,JSON.stringify(receipt));
 assert('accountingCommitted' in receipt&&receipt.accountingCommitted===true);
 assert('executionRemainsKilled' in receipt&&receipt.executionRemainsKilled===true);
 assert('localAccountingTerminalAndFlat' in receipt&&receipt.localAccountingTerminalAndFlat===true);
 assert.equal((await service.reconcile(owner,input)).ok,false);
 assert.equal(reads,1);
 if(successorRecovery)assert.equal((await setup.query("SELECT count(*)::integer n FROM public.v13_production_observation WHERE account_id=$1 AND kind='OWNER_UNKNOWN_ACCOUNTING_ATTEMPT_STARTED'",[account])).rows[0]!.n,1);
 assert.equal(await checkDischarge(),true);
 assert.deepEqual(await oldState(),original);
 assert.deepEqual((await setup.query("SELECT cash_micros,reserved_micros,kill_switch,execution_enabled FROM public.v13_production_account WHERE id=$1",[account])).rows[0],
  {cash_micros:cash,reserved_micros:'0',kill_switch:true,execution_enabled:false});
 assert.equal((await setup.query("SELECT count(*)::integer n FROM public.v13_production_event WHERE account_id=$1 AND kind='SETTLEMENT'",[account])).rows[0]!.n,2);
}
