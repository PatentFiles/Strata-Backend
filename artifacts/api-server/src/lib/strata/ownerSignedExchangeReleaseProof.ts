import {readChampionLossPairs,championAccountingLosses} from './championArchivedLoss';
import {ownerArmFence} from './ownerArmContext';
import {memberReadBudgetEnabled,MEMBER_READ_BINDING_SQL} from './kalshiMemberReadBudget';
import {performance} from 'node:perf_hooks';
import {isDeepStrictEqual} from 'node:util';
import {createDecisionBrtiReader} from './brtiDecisionFeed';
import {liveBrtiMode} from './liveBrtiRelease';
import {deployedGitSha} from './deployedGitSha';
import {isCurrentDecisionBrti} from '../brtiDecisionEvents';
import {accountingSettlements} from './retainedZeroFillOrderEvidence';
import {checkMissingOrderMarkets} from "./checkMissingOrderMarkets";
import {orderHistoryDiagnostic} from "./orderHistoryDiagnostic";
import {digest as maintenanceDigest} from "../v13-production/types";
import {currentExpectedHistoryRequests} from './retainedZeroFillOrderEvidence';
import {economicExitNotDischarged} from './economicExitDischargeScope';
import {readNeverPostedReleaseHistory} from "./neverPostedReleaseHistory";
/**
 * #165: Explicit owner-initiated signed-exchange release diagnostic.
 * Not an issuer grant, reconciliation write, review, exit approval or live order.
 * Private signer stays server-side. No client account selector or credentials.
 */
import {pool} from "@workspace/db";
import {loadedMaterial} from "./inAppProtectiveRelease";
import {getOwnedProductionKalshiJson,readOwnerDischargeFeeds,readOwnedKalshiFeeds,personalAccountSnapshot,type OwnedKalshiRead} from "./personalExchangeRead";
import {migrationFlatHistoryCheck} from "./ownerApiFeePolicyMigration";
import {probeCurrentKalshiFeeApi} from "./twoSourceFeeEvidence";
import {inspectWalletV4Readiness} from "./walletV4CommissioningReadiness";
import type {Identity,Request,Snapshot} from "../v13-production/types";
import {historyMappingDiagnostic,type HistoryMappingStage} from "./personalHistoryMappingDiagnostic";
import {dedicatedSignerFingerprint} from "./commissioning";

type Row=Record<string,unknown>;
type Db={query(sql:string,params?:unknown[]):Promise<{rows:Row[]}>};
/** Prepared stopped signer only. Use the same per-GET admission as held cash
 * recovery. Keep one owner binding across the scan without changing the
 * shared quota, minting a replacement ticket, or holding a lock over I/O. */
async function readStoppedHistory(db:Db, owner:string, account:string,
 credentials:Parameters<typeof readOwnedKalshiFeeds>[0], observedAt:number) {
 const fingerprint=dedicatedSignerFingerprint(credentials.keyId,credentials.privateKey);
 if(!fingerprint)throw Error('stopped_history_binding_required');
 const charged=memberReadBudgetEnabled();
 let binding:string|undefined;
 // The signer holds one PostgreSQL client. Serialize its comparison reads
 // only. Both transport lanes and the original deadline remain independent.
 let tail=Promise.resolve();
 const seen=new Set<string>();
 const checkPage=async(path:string,query:string,signal:AbortSignal)=>{
  signal.throwIfAborted();
  if(memberReadBudgetEnabled()!==charged||seen.has(path+query))
   throw Error('stopped_history_scope_changed');
  seen.add(path+query);
  if(!charged)return;
  const {rows}=await db.query(MEMBER_READ_BINDING_SQL,[null,owner,null,fingerprint]);
  const token=rows[0]?.binding_token;
  if(rows.length!==1||rows[0]?.binding_verified!==true||typeof token!=='string'||
    (binding!==undefined&&binding!==token))throw Error('stopped_history_binding_changed');
  const identity:unknown=JSON.parse(token);
  if(!Array.isArray(identity)||identity.length!==5||identity[1]!=='restricted_execution'||
     identity[2]!==account||identity[3]!==owner)throw Error('stopped_history_scope_changed');
  binding=token;
 };
 return readOwnerDischargeFeeds(owner,credentials,observedAt,async (creds,at,get,options)=>{
  if(!get||options?.admission!=='per_request_recovery_v1')throw Error('stopped_history_admission_required');
  return readOwnedKalshiFeeds(creds,at,async(material,path,query,_,_host,_owner,signal)=>{
   if(!signal||material!==credentials||!query)throw Error('stopped_history_scope_changed');
   const checked=tail.then(()=>checkPage(path,query,signal));
   tail=checked;
   await checked;
   signal.throwIfAborted();
   return get(material,path,query,undefined,undefined,owner,signal);
  },options);
 },'per_request_recovery_v1');
}

export type MatchingCommissioningEvidence={account:Row;snapshot:Snapshot;feeds:OwnedKalshiRead;historyDigest:string;verifiedEconomicHistory?:true;initialFundingCandidate:boolean};
export type MaintenanceFlatEvidence = {
 accountId:string; ownerId:string; fingerprint:string; observedAtMs:number;
 cashMicros:string; historyDigest:string; snapshotDigest:string;
};
type ProofDeps={
 /** Only the explicit, owner-scoped Wallets read. No internal collectors. */
 compareOrderHistory?:boolean;
 /** Internal ARM collector only. Never accepted from an HTTP request. */
 recoverStrikeFeeHold?:true;
 /** Internal read-only capture. Cannot collect commissioning evidence or authorize execution. */
 captureMaintenanceFlat?:(e:MaintenanceFlatEvidence)=>void;
 db?:Db;now?:()=>number;
 material?:typeof loadedMaterial;read?:typeof readOwnedKalshiFeeds;
 map?:typeof personalAccountSnapshot;flat?:typeof migrationFlatHistoryCheck;
 feeProbe?:typeof probeCurrentKalshiFeeApi;v4?:typeof inspectWalletV4Readiness;
 // Internal caller only: a stopped, approved, not-yet-commissioned account
 // can collect read-only evidence. HTTP callers cannot set this option.
 allowStoppedUncommissioned?:boolean;
 /** Internal collector only. No mutation or client-supplied evidence. */
 captureCommissioningEvidence?:(evidence:MatchingCommissioningEvidence)=>void;
};
const UUID=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const digits=(x:unknown)=>typeof x==="string"&&/^(0|[1-9]\d*)$/.test(x);
const no=(reason:string,signedExchangeReadAttempted=false,settlementRefusalStage?:HistoryMappingStage)=>({
 ...(settlementRefusalStage?{settlementRefusalStage}:{}),
 ok:false as const,reason,readOnly:true as const,ordersSubmitted:false as const,
 tradingAuthorized:false as const,liveEligible:false as const,
 signedExchangeReadAttempted,
 authenticatedExchangeFlat:false as const,exchangeCashMatchesLedger:false as const,
 apiMarketFeeMetadataVerified:false as const,
 completeIssuerMonetaryAuthorityVerified:false as const,
 protectiveExitQualified:false as const,ownerShaReleasePresent:false as const,
 recordPersisted:false as const,
});
export type SignedReleaseProof=ReturnType<typeof no>|{
 marketRecheck?:Awaited<ReturnType<typeof checkMissingOrderMarkets>>;
 orderComparison?:ReturnType<ReturnType<typeof orderHistoryDiagnostic>["compare"]>;
 ok:true;reason:"owner_signed_exchange_diagnostic_completed";readOnly:true;
 ordersSubmitted:false;tradingAuthorized:false;liveEligible:false;
 signedExchangeReadAttempted:true;authenticatedExchangeFlat:boolean;
 exchangeCashMatchesLedger:boolean;apiMarketFeeMetadataVerified:boolean;
 completeIssuerMonetaryAuthorityVerified:false;
 protectiveExitQualified:boolean;ownerShaReleasePresent:boolean;
 recordPersisted:false;observedAt:string;blockedReasons:string[];
};
// xmin is a request-local equality fence, not durable order authority. It catches
// ARM -> DISARM ABA, which does not advance the worker fencing_token.
export const OWNER_SIGNED_PROOF_ACCOUNT_SQL=`
 SELECT a.id,a.owner_user_id::text AS owner_id,a.kalshi_connection_id,
 a.key_fingerprint,a.commissioned,a.execution_enabled,a.kill_switch,a.blocked_reason,
 a.cash_precision_verified,a.cash_micros,a.initial_cash_micros,COALESCE((to_jsonb(a)->>'net_funding_micros')::bigint,0)::text AS net_funding_micros,a.reserved_micros,
 a.policy_id,p.state AS policy_state,p.fee_policy_version,
 jsonb_build_object('account',a.xmin::text,'policy',p.xmin::text,
  'lease',w.xmin::text,'fence',w.fencing_token::text,'holder',w.holder_id,
  'credential',c.xmin::text,'financial',fa.xmin::text,'provider',pc.xmin::text,
  'key',c.key_fingerprint,'vault',c.vault_secret_id::text) AS hold_revision,
 (c.key_fingerprint=a.key_fingerprint AND (w.execution_account_id IS NULL OR w.owner_user_id=a.owner_user_id) AND
   ((a.kill_switch=true AND (w.execution_account_id IS NULL OR
     (w.state IN ('released','killed') AND w.arm_requested=false))) OR
    (a.kill_switch=false AND w.state='released' AND w.arm_requested=false AND w.account_kill=false))
   AND a.reserved_micros=0
   AND NOT EXISTS(SELECT 1 FROM public.v13_production_position pos WHERE pos.account_id=a.id AND pos.quantity_hundredths>0)
   AND NOT EXISTS(SELECT 1 FROM public.v13_production_intent i WHERE i.account_id=a.id
     AND (NOT i.terminal OR i.state IN ('PREPARED','DISPATCHED','UNKNOWN') OR i.reserved_micros<>0)${economicExitNotDischarged("i.account_id","i.client_order_id")})
   AND NOT EXISTS(SELECT 1 FROM private.strata_emergency_exit_reservations r WHERE r.execution_account_id=a.id
     AND r.state IN ('PREPARED','DISPATCHED','UNKNOWN')${economicExitNotDischarged("r.execution_account_id","r.client_order_id")})) AS diagnostic_held
 FROM public.v13_production_account a
 JOIN public.v13_live_money_policy p ON p.id=a.policy_id
  AND p.execution_account_id=a.id AND p.created_by=a.owner_user_id::text
 LEFT JOIN private.kalshi_account_worker_lease w ON w.execution_account_id=a.id
 JOIN public.financial_accounts fa ON fa.id=a.kalshi_connection_id AND fa.user_id=a.owner_user_id AND fa.provider='kalshi'
 JOIN private.provider_connections pc ON pc.financial_account_id=fa.id
 JOIN private.kalshi_connection_credentials c ON c.owner_user_id=a.owner_user_id
  AND c.financial_account_id=fa.id AND c.provider_connection_id=pc.id
  AND c.role='restricted_execution' AND c.revoked_at IS NULL
  AND c.verified_at IS NOT NULL AND c.verification_reason='credential_verified'
 WHERE a.owner_user_id=$1::uuid AND a.subaccount=1 AND a.exchange_index=2 LIMIT 2`;
/** Internal initial-funding evidence only. Keep the normal approved-policy
 * signed proof unchanged. The exact same owner/credential/lease/position/intent
 * scope is read, but the policy join may be null BEFORE the first $25 has been
 * signed and recorded. No external request can select this SQL query. */
export const OWNER_SIGNED_INITIAL_CASH_ACCOUNT_SQL=OWNER_SIGNED_PROOF_ACCOUNT_SQL.replace(
 " JOIN public.v13_live_money_policy p ON p.id=a.policy_id",
 " LEFT JOIN public.v13_live_money_policy p ON p.id=a.policy_id",
);
function sameRevision(a:unknown,b:unknown):boolean{
 if(!a||!b||typeof a!=='object'||typeof b!=='object'||Array.isArray(a)||Array.isArray(b))return false;
 const left=a as Row,right=b as Row,keys=Object.keys(left).sort();
 return keys.length>0&&keys.length===Object.keys(right).length&&keys.every(k=>left[k]===right[k]);
}
export const OWNER_SIGNED_PROOF_INTENTS_SQL=[
 "SELECT request FROM public.v13_production_intent",
 "WHERE account_id=$1 ORDER BY created_at,id"
].join(" ");
// Stopped Champion only. The host independently checks its deployment,
// approved stake/policy, released lease and final locked history digest. No
// caller can pass history, inject a reader, or derive a reusable capability.
const preparedStopped=new WeakMap<ProofDeps,{
 account:Row;history:Awaited<ReturnType<typeof readNeverPostedReleaseHistory>>;live:()=>boolean;heldIntentScope?:object;
}>();
export async function prepareStoppedSignerProof(ownerId:string,db:Db,
 expected:Readonly<{account:string;fingerprint:string;cash:string}>,heldIntentScope?:object){
 const refused='stopped_signer_preparation_unavailable';
 const wall=Date.now(),mono=performance.now();
 const live=()=>{
  const elapsed=Date.now()-wall,ticks=performance.now()-mono;
  return elapsed>=0&&elapsed<20000&&ticks>=0&&ticks<20000&&
   process.env.NODE_ENV==='production'&&process.env.STRATA_EXECUTION_RUNTIME_ROLE==='CHAMPION'&&
   ['LIVE_EXECUTION_ENABLED','V13_PRODUCTION_EXECUTION_ENABLED','FORWARD_TEST_PRODUCTION_WORKER_ENABLED']
    .every(key=>process.env[key]==='false');
 };
 // Check both clocks around every query, including all history subqueries.
 const bounded:Db={async query(sql,params){
  if(!live())throw Error(refused);
  const result=await db.query(sql,params);
  if(!live())throw Error(refused);
  return result;
 }};
 try{
  const {account:id,fingerprint,cash}=expected;
  if(typeof ownerId!=='string'||!UUID.test(ownerId)||typeof id!=='string'||!/^strata-account-[0-9a-f]{24}$/.test(id)||
    typeof fingerprint!=='string'||!/^[0-9a-f]{64}$/.test(fingerprint)||!digits(cash))throw Error(refused);
  const {rows}=await bounded.query(OWNER_SIGNED_PROOF_ACCOUNT_SQL,[ownerId]);
  if(rows.length!==1)throw Error(refused);
  const account=structuredClone(rows[0]!);
  const revision=account.hold_revision as Row|undefined;
  if(account.owner_id!==ownerId||account.id!==id||account.key_fingerprint!==fingerprint||
    String(account.cash_micros)!==cash||String(account.reserved_micros)!=='0'||account.cash_precision_verified!==true||
    account.commissioned!==true||account.diagnostic_held!==true||account.blocked_reason!==null||
    account.policy_state!=='APPROVED'||typeof account.policy_id!=='string'||!account.policy_id||
    typeof account.kalshi_connection_id!=='string'||!UUID.test(account.kalshi_connection_id)||
    !revision||revision.key!==fingerprint||typeof revision.vault!=='string'||!UUID.test(revision.vault)||
    !['account','policy','credential','financial','provider','lease','fence'].every(k=>digits(revision[k])))
   throw Error(refused);
  const history=structuredClone(await readNeverPostedReleaseHistory(bounded,id,false,
   {expiredExitOwnerId:ownerId,batchDischargeEvidence:true,...(heldIntentScope?{heldIntentScope}:{})}));
  if(!live()||!/^[0-9a-f]{64}$/.test(history.historyDigest))throw Error(refused);
  let used=false;
  return Object.freeze(async(subject:string,client:Db,captureMaintenanceFlat:(e:MaintenanceFlatEvidence)=>void,
    captureCommissioningEvidence?: (e:MatchingCommissioningEvidence)=>void):Promise<SignedReleaseProof>=>{
   if(used)return no(refused);
   used=true;
   if(subject!==ownerId||client!==db||typeof captureMaintenanceFlat!=='function'||!live())return no(refused);
   // Both captures come from this one authenticated read. The cash collector
   // receives the matching evidence only while execution is explicitly disabled.
   if(captureCommissioningEvidence!==undefined&&
     (typeof captureCommissioningEvidence!=='function'||account.execution_enabled!==false||account.kill_switch!==true))
     return no(refused);
   const deps=Object.freeze({db:bounded,captureMaintenanceFlat,...(captureCommissioningEvidence?{captureCommissioningEvidence}:{})});
   preparedStopped.set(deps,{account,history,live,...(heldIntentScope?{heldIntentScope}:{})});
   return inspectOwnerSignedExchangeReleaseProof(ownerId,deps);
  });
 }catch{throw Error(refused)}
}
/**
 * Bounded explicit action. A failing first signed Kalshi balance GET stops
 * further history reads in the existing reader. No provider PDF/cooldown.
 */
export async function inspectOwnerSignedExchangeReleaseProof(
 ownerId:string,deps:ProofDeps={},
):Promise<SignedReleaseProof>{
 const prepared=preparedStopped.get(deps);
 if(prepared)preparedStopped.delete(deps);
 if(!UUID.test(ownerId))return no("authenticated_execution_owner_required");
 const db=deps.db??pool as unknown as Db;
 const clock=deps.now??Date.now;
 const collecting=Boolean(deps.captureCommissioningEvidence||deps.captureMaintenanceFlat);
 const originalCashProof=deps.allowStoppedUncommissioned===true&&
  typeof deps.captureCommissioningEvidence==="function";
 const audit=deps.compareOrderHistory===true&&!collecting&&!deps.allowStoppedUncommissioned
   ?orderHistoryDiagnostic():null;
 const accountSql=originalCashProof?OWNER_SIGNED_INITIAL_CASH_ACCOUNT_SQL:OWNER_SIGNED_PROOF_ACCOUNT_SQL;
 let account:Row;const requests:Request[]=[];
 let history:Awaited<ReturnType<typeof readNeverPostedReleaseHistory>>;
 try{
  const a=await db.query(accountSql,[ownerId]);
  if(a.rows.length!==1)return no("owned_execution_account_missing_or_ambiguous");
  account=a.rows[0]!;
  if(audit&&account.owner_id!==ownerId)return no("owned_execution_account_missing_or_ambiguous");
  const eligible=account.commissioned===true||(deps.allowStoppedUncommissioned===true&&
    account.commissioned===false&&account.execution_enabled===false&&account.kill_switch===true);
  // No policy-less signed diagnostic is ever eligible for a routine release.
  // The internal collector can prove only a never-funded, never-traded
  // account; the cash writer still demands the exact registered transfer.
  const initialPolicyLess=originalCashProof&&account.policy_id===null&&
    account.commissioned===false&&account.execution_enabled===false&&account.kill_switch===true&&
    String(account.cash_micros)==="0"&&String(account.initial_cash_micros)==="0"&&
    String(account.reserved_micros)==="0";
  if(!eligible&& !initialPolicyLess || account.policy_state!=="APPROVED"&&!initialPolicyLess)
   return no("approved_commissioned_account_required");
  if(account.diagnostic_held!==true||!account.hold_revision)
   return no("account_must_be_killed_or_stopped_and_flat_for_diagnostic");
  const recoveryFence=ownerArmFence();
  const recoverableFeeHold=deps.recoverStrikeFeeHold===true&&collecting&&
    recoveryFence?.phase==="PREPARING"&&recoveryFence.ownerId===ownerId&&
    recoveryFence.accountId===account.id&&account.commissioned===true&&
    account.execution_enabled===false&&account.kill_switch===true&&
    account.blocked_reason==="exit_fee_exceeded_reservation";
  if(account.blocked_reason!=null &&
    account.blocked_reason!=="awaiting_account_commissioning"&&!recoverableFeeHold)
   return no("unresolved_non_provisional_risk_freeze");
  if(!digits(String(account.cash_micros??""))||
     !digits(String(account.reserved_micros??"")))
   return no("ledger_cash_or_reservation_unverified");
  if(String(account.reserved_micros)!=="0")
   return no("ledger_reservations_must_be_zero");
  if(prepared&&(!prepared.live()||!isDeepStrictEqual(account,prepared.account)))
   return no("account_changed_during_signed_diagnostic");
  history=prepared?prepared.history:await readNeverPostedReleaseHistory(db,String(account.id),false,{expiredExitOwnerId:ownerId});
  requests.push(...history.requests);
 }catch{return no("owner_read_only_database_unavailable");}
 let creds:Awaited<ReturnType<typeof loadedMaterial>>=null;
 try{creds=await (deps.material??loadedMaterial)(db as never,
  account as never);}catch{return no("restricted_signer_read_unavailable");}
 if(!creds)return no("restricted_signer_not_verified");
 if((audit&&!account.key_fingerprint)||((collecting||audit)&&dedicatedSignerFingerprint(creds.keyId,creds.privateKey)!==account.key_fingerprint))
  return no("restricted_signer_not_verified");
 const started=clock();
 if(!Number.isSafeInteger(started)||started<=0)
  return no("signed_exchange_clock_invalid");
 let read:Awaited<ReturnType<typeof readOwnedKalshiFeeds>>;
 let marketRecheck:Awaited<ReturnType<typeof checkMissingOrderMarkets>>|undefined;
 try{
  const reader=deps.read??readOwnedKalshiFeeds;
  // Reserve each history GET when its lane is ready. A delayed fill phase
  // cannot consume the dispatch window for the subsequent order reads.
  read=prepared?.heldIntentScope&&deps.captureCommissioningEvidence
   ?await readOwnerDischargeFeeds(ownerId,creds,started,reader,"per_request_recovery_v1")
   :prepared&&!prepared.heldIntentScope&&deps.captureMaintenanceFlat&&!deps.captureCommissioningEvidence&&history.economicDischarges?.length
   ?await readStoppedHistory(db,ownerId,String(account.id),creds,started)
   :collecting&&history.economicDischarges?.length
   ?await readOwnerDischargeFeeds(ownerId,creds,started,reader)
   :audit?await reader(creds,started,async (...args)=>{
     const response=await getOwnedProductionKalshiJson(...args);
     audit.observe(args[1],args[2]??"",response);
     return response;
   }):await reader(creds,started);
  // Supplemental visibility only on an incomplete owner diagnostic. A collector,
  // a custom reader, or a request carrying incomplete evidence cannot take this path.
  if(audit && read.ok && !deps.read && !deps.map && !deps.flat &&
     read.observedAtMs===started && read.historicalCoverageComplete===true &&
     read.cashMicros===String(account.cash_micros) && account.blocked_reason==null &&
     read.orders.length<history.expectedRequests.length){
   try {
    const baseline=personalAccountSnapshot({subaccount:1,exchangeIndex:2,
     keyFingerprint:String(account.key_fingerprint)},read,requests);
    if("identity" in baseline){
     const expected=currentExpectedHistoryRequests(history,baseline);
     const comparison=audit.compare(String(account.id),history.rows,expected,baseline);
     if(comparison.status==="COMPARED" && comparison.absentOther===0 &&
        comparison.expected>comparison.observed){
      const material=creds;
      marketRecheck=await checkMissingOrderMarkets({account:String(account.id),rows:history.rows,
       expected,baseline,read,comparison,now:clock,
       get:(path,query,signal)=>getOwnedProductionKalshiJson(material,path,query,undefined,undefined,ownerId,signal)});
     }
    }
   }catch{/* Unavailable comparison never changes the primary proof. */}
  }
 }
 catch{return no("authenticated_exchange_read_unavailable",true);}
 finally{creds=null;}
 if(!read.ok)return no("authenticated_exchange_"+read.reason,true);
 if(read.observedAtMs!==started||clock()<started||
   clock()-started>45_000)return no("signed_exchange_read_stale",true);
 const identity:Identity={subaccount:1,exchangeIndex:2,
  keyFingerprint:String(account.key_fingerprint??"")};
 const mapped=(deps.map??personalAccountSnapshot)(identity,read,requests);
 if(!("identity" in mapped)){
  const stage=historyMappingDiagnostic(mapped)?.stage;
  return no(mapped.reason,true,stage?.startsWith("settlement_")?stage:undefined);
 }
 const excluded=new Set(history!.neverPosted.map(x=>x.clientOrderId));
 const contradicted=mapped.orders.some(o=>excluded.has(o.request.clientOrderId));
 let currentExpected:Request[];
 try{currentExpected=currentExpectedHistoryRequests(history!,mapped);}catch{return no('retained_zero_fill_history_unverified',true);}
 const flat=contradicted?{ok:false as const,reason:"proven_never_posted_provider_record_conflict"}:
  (history!.strikeZeroSources?.length||history!.reviewedZeros?.length||history!.neverPosted.length>0)&&read.historicalCoverageComplete!==true
   ?{ok:false as const,reason:"authenticated_exchange_history_incomplete"}
   :(deps.flat??migrationFlatHistoryCheck)(mapped,currentExpected);
 const cashMatch=digits(read.cashMicros)&&read.cashMicros===String(account.cash_micros);
 const exchangeFlat=flat.ok===true;
 // Pre-funding zero accounts may collect evidence for the existing registered
 // initial-funding transition. The collector is not permission to write it.
 const initialFundingCandidate=account.commissioned===false&&account.execution_enabled===false&&account.kill_switch===true&&
  String(account.cash_micros)==='0'&&String(account.initial_cash_micros)==='0'&&digits(read.cashMicros)&&BigInt(read.cashMicros)>0n&&
  history!.rows.length===0&&mapped.orders.length===0&&mapped.fills.length===0&&mapped.positions.length===0&&mapped.settlements.length===0;
 // Kalshi series multiplier alone is never a full issuer monetary authority.
 // Full formula, rounding, exceptions and owner fee authority are separate.
 let feeMetadata=false;
 if(!collecting&&exchangeFlat&&cashMatch){
  try{
   const f=await (deps.feeProbe??probeCurrentKalshiFeeApi)();
   feeMetadata=f.ok===true;
  }catch{feeMetadata=false;}
 }
 let exit=false,ownerSha=false;
 try{
  const v=collecting?null:await (deps.v4??inspectWalletV4Readiness)(ownerId);
  exit=v?.ok===true&&v.checks.protectiveExitRelease===true;
  ownerSha=v?.ok===true&&v.checks.ownerShaApproval===true;
 }catch{/* remain false; never grant permission */}
 // The STRIKE buffer is independent. Sample the actual Champion reader
 // without creating a worker, reserving funds or changing the signed proof.
 let readerReport:string|undefined;
 if(audit && !collecting && !deps.read && process.env.STRATA_EXECUTION_RUNTIME_ROLE==='CHAMPION'){
  readerReport='champion_decision_reader_unavailable';
  try{
   if(liveBrtiMode(deployedGitSha())==='kalshi_authenticated_5hz'){
    const readTick=createDecisionBrtiReader(),signal=AbortSignal.timeout(3500);
    const first=(await readTick(signal)).brti;
    const second=(await readTick(signal)).brti;
    const third=(await readTick(signal)).brti;
    if(first&&second&&third&&[first,second,third].every(isCurrentDecisionBrti)&&
      first.generation===second.generation&&second.generation===third.generation&&
      first.continuity===second.continuity&&second.continuity===third.continuity&&
      first.sid===second.sid&&second.sid===third.sid&&first.seq<second.seq&&second.seq<third.seq)
     readerReport='diagnostic_only_champion_execution_reader_verified_three_fresh_brti_ticks';
   }else readerReport='champion_brti_mode_not_selected';
  }catch{/* Readiness stays unverified. Never substitute display quotes. */}
 }
 // Final read is after ALL exchange/fee/readiness awaits. No locks span network.
 try{
  if(history!.neverPosted.length>0||collecting||audit){
   const finalHistory=await readNeverPostedReleaseHistory(db,String(account.id),false,{expiredExitOwnerId:ownerId,
    batchDischargeEvidence:Boolean(collecting&&history!.economicDischarges?.length),
    ...(prepared?.heldIntentScope?{heldIntentScope:prepared.heldIntentScope}:{})});
   if(finalHistory.historyDigest!==history!.historyDigest)return no("financial_history_changed_during_signed_diagnostic",true);
  }
  const final=await db.query(accountSql,[ownerId]);
  if(final.rows.length!==1||final.rows[0]!.id!==account.id||
    (audit&&(final.rows[0]!.owner_id!==ownerId||final.rows[0]!.key_fingerprint!==account.key_fingerprint))||
   (prepared&&(!prepared.live()||!isDeepStrictEqual(final.rows[0],prepared.account)))||
   final.rows[0]!.diagnostic_held!==true||!sameRevision(account.hold_revision,final.rows[0]!.hold_revision))
   return no("account_changed_during_signed_diagnostic",true);
 }catch{return no("signed_diagnostic_final_hold_unavailable",true);}
 const completed=clock();
 if(!Number.isSafeInteger(completed)||completed<started||completed-started>45_000)
  return no("signed_exchange_read_stale",true);
 if(deps.captureCommissioningEvidence&&exchangeFlat&&(cashMatch||initialFundingCandidate)&&
   account.execution_enabled===false&&account.kill_switch===true&&completed-started<=15000){
  deps.captureCommissioningEvidence({account:structuredClone(account),snapshot:structuredClone(mapped),feeds:structuredClone(read),historyDigest:history!.historyDigest,...(history!.economicDischarges?.length?{verifiedEconomicHistory:true as const}:{}),initialFundingCandidate:!cashMatch&&initialFundingCandidate});
 }
 if(deps.captureMaintenanceFlat && !originalCashProof && account.commissioned===true &&
    account.blocked_reason===null && account.cash_precision_verified===true &&
    read.historicalCoverageComplete===true && exchangeFlat && cashMatch && completed-started<=5000){
  deps.captureMaintenanceFlat({accountId:String(account.id),ownerId:String(account.owner_id),
   fingerprint:String(account.key_fingerprint),observedAtMs:started,cashMicros:read.cashMicros,
   historyDigest:history!.historyDigest,snapshotDigest:maintenanceDigest(mapped)});
 }
 const blockedReasons:string[]=[];
 if(readerReport)blockedReasons.push(readerReport);
 // Compare the exact same event keys as commissioning. This branch is only
 // exposed to the authenticated owner diagnostic, never to the collector.
 if(audit && !collecting && exchangeFlat && cashMatch){
  try {
   const archiveAudit=process.env.STRATA_EXECUTION_RUNTIME_ROLE==='CHAMPION'&&read.historicalCoverageComplete===true&&
    (history!.retainedZeroFillOrders?.length??0)>=2;
   const eventSql=archiveAudit
    ?"SELECT event_id,digest,payload,account_id,intent_id,kind,cash_delta_micros,pnl_micros,occurred_at FROM public.v13_production_event WHERE account_id=$1 ORDER BY event_id LIMIT 3001"
    :"SELECT event_id,digest,payload FROM public.v13_production_event WHERE account_id=$1 ORDER BY event_id LIMIT 3001";
   const events=(await db.query(eventSql,[account.id])).rows;
   const prior=accountingSettlements(history!,mapped);
   const pairs=archiveAudit
    ?await readChampionLossPairs(db,ownerId,String(account.id),history!.retainedZeroFillOrders,events):[];
   const accounted=championAccountingLosses(prior,mapped,pairs);
   for(const loss of accounted.slice(mapped.settlements.length))
    blockedReasons.push('accounting_only_prior_verified_settlement_'+loss.market);
   const compared=[...mapped.fills.map(f=>({key:'fill:'+f.id,value:f})),...accounted.map(s=>({key:'settlement:'+s.id,value:s}))];
   const byKey=new Map(compared.map(e=>[e.key,e.value] as const));
   const local=new Set(events.map(e=>String(e.event_id)));
   const missing=events.filter(e=>!byKey.has(String(e.event_id)));
   const extra=compared.filter(e=>!local.has(e.key));
   const changed=events.filter(e=>byKey.has(String(e.event_id))&&maintenanceDigest(byKey.get(String(e.event_id)))!==e.digest);
   if(events.length>=3001||missing.length||extra.length||changed.length||byKey.size!==compared.length||local.size!==events.length){
    blockedReasons.push(`audit_ledger_${events.length}_signed_fills_${mapped.fills.length}_settlements_${mapped.settlements.length}_ledger_only_${missing.length}_signed_only_${extra.length}_changed_${changed.length}`);
    const label=(key:string,p:unknown)=>{
     const m=(p as {market?:unknown}|null)?.market;
     return (key.startsWith('fill:')?'fill_':'settlement_')+(typeof m==='string'&&/^KXBTC15M-[A-Z0-9-]{4,42}$/.test(m)?m:'unknown');
    };
    for(const [kind,items] of [['ledger',missing],['changed',changed]] as const)
     for(const e of items.slice(0,5))blockedReasons.push(kind+'_'+label(String(e.event_id),e.payload));
    for(const e of extra.slice(0,5))blockedReasons.push('signed_'+label(e.key,e.value));
   }
  }catch{blockedReasons.push('event_comparison_unavailable');}
 }
 if(!exchangeFlat)blockedReasons.push(flat.ok?"exchange_flatness_unverified":flat.reason);
 // Existing Wallets shows only these fixed, account-safe reasons. A targeted
 // response never resolves a discrepancy with the complete signed history.
 if(marketRecheck && !exchangeFlat && !contradicted){
  const message={
   RETURNED:"market_lookup_found_missing_orders_but_full_signed_history_still_disagrees",
   PARTIAL:"market_lookup_returned_only_some_missing_orders",
   NOT_RETURNED:"market_lookup_did_not_return_the_missing_orders",
   CONFLICT:"market_lookup_conflicts_with_saved_order_evidence",
   UNVERIFIED:"market_lookup_could_not_verify_all_requested_records",
  } as const;
  blockedReasons.push(message[marketRecheck.status]);
 }
 // Owner-only context for the existing incomplete monetary authority notice.
 const absentReviewed=audit && read.historicalCoverageComplete===true && !contradicted
  ? (history!.reviewedZeros??[]).filter(z=>!currentExpected.some(r=>r.clientOrderId===z.clientOrderId))
     .map(z=>z.orderId.slice(-8)).filter(t=>/^[0-9a-f]{8}$/i.test(t)).sort()
  : [];
 if(!cashMatch)blockedReasons.push("exchange_cash_differs_from_persisted_ledger");
 if(!feeMetadata)blockedReasons.push("current_series_market_fee_metadata_unverified");
 blockedReasons.push("complete_issuer_monetary_terms_and_owner_fee_authority_not_verified_here");
 if(absentReviewed.length)blockedReasons.push('diagnostic_only_absent_terminal_zero_fill_order_suffixes_'+absentReviewed.join('_'));
 if(!exit)blockedReasons.push("exact_sha_protective_exit_release_missing");
 if(!ownerSha)blockedReasons.push("exact_sha_owner_mfa_release_missing");
 return {
  ok:true,reason:"owner_signed_exchange_diagnostic_completed",
  readOnly:true,ordersSubmitted:false,tradingAuthorized:false,liveEligible:false,
  signedExchangeReadAttempted:true,authenticatedExchangeFlat:exchangeFlat,
  exchangeCashMatchesLedger:cashMatch,apiMarketFeeMetadataVerified:feeMetadata,
  completeIssuerMonetaryAuthorityVerified:false,
  protectiveExitQualified:exit,ownerShaReleasePresent:ownerSha,
  recordPersisted:false,observedAt:new Date(started).toISOString(),
  ...(marketRecheck&&!exchangeFlat&&!contradicted?{marketRecheck}:{}),
  ...(audit&&read.historicalCoverageComplete===true&&!contradicted
    ?{orderComparison:audit.compare(String(account.id),history!.rows,currentExpected,mapped)}:{}),
  blockedReasons,
 };
}

/** Reuse the same authenticated history reader and scope fence without waiting
 * for unrelated fee/exit reads to consume the 15-second financial evidence
 * window. The returned evidence stays server-side and has no write authority. */
export async function collectCommissioningCashEvidence(ownerId:string,deps:ProofDeps={}){
 const collected:{evidence:MatchingCommissioningEvidence|null}={evidence:null};
 const proof=await inspectOwnerSignedExchangeReleaseProof(ownerId,{
  ...deps,allowStoppedUncommissioned:true,
  captureCommissioningEvidence:e=>{collected.evidence=e;},
 });
 return {proof,evidence:collected.evidence};
}
