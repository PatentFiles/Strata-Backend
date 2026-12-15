import {WARREN_BOT} from '../strategies/warrenBotIdentity';
import {startWarrenProtectiveRead} from './warrenProtectiveReadPipeline';
import {inspectEconomicProtectiveEvidence} from './economicExitProtectiveEvidence';
import {economicExitNotDischarged} from './economicExitDischargeScope';
import {captureDurableProtectiveFinalMetadata} from "./durableOwnerFeePolicy";
import {boundedProtectiveFeeReadDatabase,type protectivePreparationDeadline} from "./protectivePreparationDeadline";
import {readExactEmergencyFeeEvidence} from "./ownerFeeEmergencyExitMarket";
import {verifyDurableFeeStage,verifyDurableProtectiveAuthority} from './durableFeeConsumers';
import {protectiveExitSourceRemainingMs} from "./protectiveExitSourceFreshness";
import {hasStandingReviewHistory,checkStandingExitReview} from './standingExecutionReview';
import {constants,createPrivateKey,createSign,createHash} from "node:crypto";
import {dedicatedSignerFingerprint} from "./commissioning";
import {pool} from "@workspace/db";
import {verifyMonetaryFeeContract} from "./monetaryFeeContract";
import {verifyReviewedProtectiveExitFee,verifyReviewedProtectiveExitFeeAuthority,isReviewedProtectiveExitFeeFresh} from "./reviewedProtectiveExitFee";
import {readOwnerV3ProtectiveSource,verifyOwnerV3ProtectiveFee,
  verifyOwnerV3ProtectiveFeeAuthority} from "./ownerStandingFeeAuthorization";
import {markOwnedEmergencyExitUnknownForReview} from "./ownerFeeEmergencyExitUnknownCommit";
import {reconcileIocEmergencyExit,type IocRecoveryObservation} from "./ownerFeeEmergencyExitReconcile";
import {readAuthenticatedProtectiveExitOutcome,protectiveHistoryReadDiagnostic,type ProtectiveHistoryDiagnosticStage} from "./ownerFeeEmergencyExitAuthenticatedRecovery";
import {persistAuthenticatedExitReconciliation,type ReconciliationCommit} from "./ownerFeeEmergencyExitReconciliationCommit";
import type {EmergencyExitOrder} from "./ownerFeeEmergencyExit";
import type {ExitWorkerLease} from "./ownerFeeEmergencyExitReserve";
import type {DirectEntrySource} from "../v13-production/directEntrySource";
import type {PoolClient} from "@workspace/db";
import {logger} from "../logger";

/**
 * P0 protective-exit signed transport candidate. Never wired to a public route;
 * worker. All production calls fail closed unless an independently approved,
 * commit-bound release exists AND a server-side feature flag is explicitly set.
 * Neither CI nor this module creates that release. Never retry UNKNOWN.
 *
 * An application controller MUST supply an authenticated owner identity and
 * credential-vault material. Never accept either from the browser JSON body.
 */
const HOST="https://external-api.kalshi.com";
const PATH="/trade-api/v2/portfolio/events/orders";
const SHA=/^[0-9a-f]{40}$/;
const SHA256=/^[0-9a-f]{64}$/;
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CLIENT=/^v13p-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const MARKET=/^KXBTC15M-[A-Za-z0-9-]+$/;
const QUANTITY=/^\d{1,9}\.\d{2}$/;
const PRICE=/^0\.(?!0000)\d{4}$/;
type DBClient={query(sql:string,args?:unknown[]):Promise<{rows:Record<string,unknown>[];command?:string}>;release():void};
type DB={connect():Promise<DBClient>};
type FinalFenceStage=
 |"fee_authority_clock"|"fee_authority_denied"|"signer_identity"|"standing_release_denied"
 |"evidence_clock"|"locked_fence_no_exact_row"|"reservation_or_heartbeat_age"
 |"held_source_scope"|"held_source_custody"|"release_or_source_invalid"
 |"db_or_reader_exception"|"commit_unacknowledged"|"send_not_entered"
 |"held_source_expired_before_commit"|"economic_evidence_expired_before_commit"
 |"reservation_expired_before_commit"|"heartbeat_expired_before_commit"
 |"wire_clock_invalid"|"wire_economic_evidence_expired"|"wire_reservation_heartbeat_or_release_expired"
 |"wire_held_source_expired"|"wire_fee_evidence_expired";
type FinalFenceOperation=
 |"connect"|"transaction_setup"|"fee_authority"
 |"signer_fingerprint"|"standing_history"|"standing_review"|"locked_intent_read"
 |"economic_evidence_read"|"held_source_verification"|"commit";
type FinalFenceFault={operation:FinalFenceOperation;sqlState?:string};
const SAFE_FENCE_SQL_STATES=new Set(["55P03","57014","40P01","40001","42501","42P01","42703","42883","08P01","08006","57P01"]);
function finalFenceFault(operation:FinalFenceOperation,error:unknown):FinalFenceFault{
 try{
  const code=(error as {code?:unknown}|null)?.code;
  if(typeof code==="string"&&SAFE_FENCE_SQL_STATES.has(code))return {operation,sqlState:code};
 }catch{/* Error diagnostics must never change dispatch outcome. */}
 return {operation};
}
type Result={
 state:"BLOCKED"|"UNKNOWN"|"RECONCILED";
 reason:string;clientOrderId?:string;filledHundredths?:string;
 mayRetry:false;tradingAuthorized:false;
 /** Means exactly one signed POST was attempted; NOT proof of a fill. */
 postAttempted:boolean;
 diagnosticStage?:FinalFenceStage;
 /** Bounded, code-owned read diagnostic. It cannot authorize a retry. */
 postReadDiagnosticStage?:ProtectiveHistoryDiagnosticStage;
 diagnosticFault?:FinalFenceFault;
 /** UNKNOWN is a verification result, not proof that COMMIT rolled back. */
 reconciliationCommitState?:ReconciliationCommit["commitState"];
 reconciliationFreshnessVerified?:boolean;
};
const fail=(reason:string,state:Result["state"]="BLOCKED",postAttempted=false):Result=>
 ({state,reason,mayRetry:false,tradingAuthorized:false,postAttempted});
type Receipt=IocRecoveryObservation["response"];
type Material={keyId:string;privateKey:string};
type Input={ownerId:string;accountId:string;reservationId:string;
  material:Material;order:Readonly<EmergencyExitOrder>;lease:ExitWorkerLease;directHeldSource?:DirectEntrySource;economicEvidence?:object;initialFeeRead?:object;advisoryAttempt?:object;warrenFinalFeeRead?:object};
/** Narrow seams are for isolated tests; not injectable by public controllers. */
type Ports={
 db?:DB;now?:()=>number;monotonicNow?:()=>number;
 mark?:typeof markOwnedEmergencyExitUnknownForReview;
 verifyFee?:typeof verifyMonetaryFeeContract;
 verifyFeeAuthority?:typeof verifyReviewedProtectiveExitFeeAuthority;
 post?:(material:Material,order:Readonly<EmergencyExitOrder>)=>Promise<Receipt>;
 readAuthenticatedOutcome?:(input:Input,receipt:Receipt)=>Promise<IocRecoveryObservation>;
 persistReconciled?:typeof persistAuthenticatedExitReconciliation;
};
function validOrder(o:EmergencyExitOrder):boolean{
 return !!o&&typeof o.ticker==="string"&&MARKET.test(o.ticker)&&
 typeof o.client_order_id==="string"&&CLIENT.test(o.client_order_id)&&
 (o.side==="ask"||o.side==="bid")&&
 typeof o.count==="string"&&QUANTITY.test(o.count)&&
 typeof o.price==="string"&&PRICE.test(o.price)&&
 o.reduce_only===true&&o.time_in_force==="immediate_or_cancel"&&
 o.self_trade_prevention_type==="taker_at_cross"&&o.post_only===false&&
 o.subaccount===1&&o.exchange_index===2&&o.expiration_time===undefined;
}
/** Use only the fixed production host/path and Kalshi's RSA-PSS signing rule. */
async function signedPost(material:Material,order:Readonly<EmergencyExitOrder>,beforeSend:()=>void):Promise<Receipt>{
 const key=createPrivateKey(material.privateKey.trim().replaceAll("\\n","\n"));
 if(!["rsa","rsa-pss"].includes(key.asymmetricKeyType??""))throw Error("exit_signer_type_invalid");
 const timestamp=String(Date.now()),signer=createSign("sha256");
 signer.update(timestamp+"POST"+PATH);signer.end();
 const signature=signer.sign({key,padding:constants.RSA_PKCS1_PSS_PADDING,saltLength:32}).toString("base64");
 const init:RequestInit={
  method:"POST",redirect:"error",credentials:"omit",
  headers:{"Content-Type":"application/json","Accept":"application/json",
   "KALSHI-ACCESS-KEY":material.keyId,
   "KALSHI-ACCESS-TIMESTAMP":timestamp,"KALSHI-ACCESS-SIGNATURE":signature},
  body:JSON.stringify({ticker:order.ticker,client_order_id:order.client_order_id,
    side:order.side,count:order.count,price:order.price,
    time_in_force:"immediate_or_cancel",self_trade_prevention_type:"taker_at_cross",
    post_only:false,cancel_order_on_pause:true,reduce_only:true,subaccount:1,exchange_index:2}),
  signal:AbortSignal.timeout(8000),
 };
 // No serialization, signing or asynchronous work after the final clock proof.
 beforeSend();
 const response=await fetch(HOST+PATH,init);
 if(response.status!==201)return null; // All HTTP failures are ambiguous after POST.
 const body=await response.text();
 if(body.length>8192)return null;
 let raw:unknown;
 try{raw=JSON.parse(body);}catch{return null;}
 if(!raw||typeof raw!=="object"||Array.isArray(raw))return null;
 const r=raw as Record<string,unknown>;
 if(r.client_order_id!==order.client_order_id||
    typeof r.order_id!=="string"||!/^[A-Za-z0-9._:-]{1,128}$/.test(r.order_id)||
    typeof r.fill_count!=="string"||typeof r.remaining_count!=="string"||
    !QUANTITY.test(r.fill_count)||!QUANTITY.test(r.remaining_count)||
    typeof r.ts_ms!=="number"||!Number.isSafeInteger(r.ts_ms))
  return null;
 return {httpStatus:201,order_id:r.order_id,client_order_id:r.client_order_id,
   fill_count:r.fill_count,remaining_count:r.remaining_count,ts_ms:r.ts_ms};
}
const durableLocalNoSend=new WeakMap<object,Readonly<{ownerId:string;accountId:string;reservationId:string}>>();
/** Read-only provenance check. This never clears a gate or supplies entry authority. */
export function isDurableProtectiveExitNoSend(value:unknown,scope:{ownerId:string;accountId:string;reservationId:string}):boolean{
 const proof=value!==null&&typeof value==="object"?durableLocalNoSend.get(value):undefined;
 return !!proof&&proof.ownerId===scope.ownerId&&proof.accountId===scope.accountId&&proof.reservationId===scope.reservationId;
}
type NeverSentProof=Readonly<{input:Input;reason:"final_evidence_expired"|"final_fee_rejected"|"final_fee_unavailable"|"final_fence_no_exact_row_before_commit"}>;
const neverSentProofs=new WeakMap<object,NeverSentProof>();
/** Only explicit control-flow branches before raw POST mint this one-use proof.
 * Nothing from a caller/provider response, error string or database row can mint it. */
function mintNeverSent(input:Input,reason:NeverSentProof["reason"]):object {
 const token=Object.freeze({});neverSentProofs.set(token,{input,reason});return token;
}
async function finalizeNeverSent(token:object,db:DB):Promise<boolean>{
 const proof=neverSentProofs.get(token);neverSentProofs.delete(token);
 if(!proof)return false;
 const {input,reason}=proof,{ownerId,accountId,reservationId,order,lease}=input;
 const fingerprint=dedicatedSignerFingerprint(input.material.keyId,input.material.privateKey);
 const orderDigest=createHash("sha256").update(JSON.stringify(order)).digest("hex");
 const quantity=BigInt(String(order.count).split(".")[0]!)*100n+BigInt(String(order.count).split(".")[1]!);
 const side=order.side==="ask"?"YES":"NO",yesMicros=Number(String(order.price).slice(2))*100;
 const limitMicros=order.side==="ask"?yesMicros:1_000_000-yesMicros;
 const auditDigest=createHash("sha256").update(JSON.stringify({version:1,ownerId,accountId,reservationId,
  clientOrderId:order.client_order_id,orderDigest,market:order.ticker,side,quantity:String(quantity),limitMicros,signerFingerprint:fingerprint,holderId:lease.holderId,fencingToken:lease.fencingToken,reason})).digest("hex");
 let c:DBClient|null=null,committed=false;
 try{
  c=await db.connect();await c.query("BEGIN");
  await c.query("SET LOCAL lock_timeout='750ms'");await c.query("SET LOCAL statement_timeout='5000ms'");
  // Same account-first ordering as the financial ledger. Expired heartbeat is
  // permitted for cleanup ONLY: exact current lease/token ownership is locked.
  const account=await c.query("SELECT id FROM public.v13_production_account WHERE id=$1 AND owner_user_id=$2::uuid AND subaccount=1 AND exchange_index=2 AND key_fingerprint=$3 FOR UPDATE",[accountId,ownerId,fingerprint]);
  if(account.rows.length!==1)return false;
  const held=await c.query("SELECT execution_account_id FROM private.kalshi_account_worker_lease WHERE execution_account_id=$1 AND owner_user_id=$2::uuid AND holder_id=$3 AND fencing_token=$4::bigint AND state='owned' AND credential_fingerprint=$5 FOR UPDATE",[accountId,ownerId,lease.holderId,lease.fencingToken,fingerprint]);
  if(held.rows.length!==1)return false;
  const exact=await c.query(`SELECT r.reservation_id,i.id AS intent_id
   FROM private.strata_emergency_exit_reservations r JOIN public.v13_production_intent i
    ON i.account_id=r.execution_account_id AND i.client_order_id=r.client_order_id
   JOIN public.v13_production_position pos ON pos.id=i.parent_id AND pos.account_id=i.account_id
   JOIN public.v13_production_intent parent ON parent.id=i.parent_id AND parent.account_id=i.account_id
   WHERE r.reservation_id=$1::uuid AND r.owner_user_id=$2::uuid AND r.execution_account_id=$3
    AND r.client_order_id=$4 AND r.market_ticker=$5 AND r.order_digest=$6
    AND r.worker_holder_id=$7 AND r.worker_fencing_token=$8::bigint
    AND r.state='UNKNOWN' AND r.trading_authorized=false
    AND i.kind='EXIT' AND i.market=r.market_ticker AND i.state='DISPATCHED' AND i.terminal=false
    AND i.exchange_order_id IS NULL AND i.filled_hundredths=0 AND i.reserved_micros=0
    AND i.request->>'clientOrderId'=r.client_order_id AND i.request->>'reduceOnly'='true'
    AND i.request->>'action'='SELL' AND i.request->>'timeInForce'='IOC'
    AND i.request->>'market'=r.market_ticker AND i.side=r.reducing_side AND i.request->>'side'=r.reducing_side
    AND r.reducing_side=$9 AND r.quantity_hundredths=$10::bigint
    AND private.strata_exit_request_quantity_hundredths(i.request)=r.quantity_hundredths
    AND i.request->>'limitMicros'=$11::text
    AND pos.market=r.market_ticker AND pos.side=r.reducing_side AND pos.quantity_hundredths>=r.quantity_hundredths
    AND parent.kind='ENTRY' AND parent.terminal=true
   FOR UPDATE OF r,i,pos,parent`,[reservationId,ownerId,accountId,order.client_order_id,order.ticker,orderDigest,lease.holderId,lease.fencingToken,side,String(quantity),String(limitMicros)]);
  if(exact.rows.length!==1||exact.rows[0]?.reservation_id!==reservationId)return false;
  const intentId=exact.rows[0]!.intent_id;
  const inserted=await c.query(`INSERT INTO private.strata_protective_exit_local_no_send
   (reservation_id,owner_user_id,execution_account_id,client_order_id,order_digest,worker_holder_id,worker_fencing_token,reason,evidence_sha256,signer_fingerprint,market_ticker,reducing_side,quantity_hundredths,limit_micros)
   VALUES($1::uuid,$2::uuid,$3,$4,$5,$6,$7::bigint,$8,$9,$10,$11,$12,$13::bigint,$14::bigint) ON CONFLICT DO NOTHING RETURNING reservation_id`,
   [reservationId,ownerId,accountId,order.client_order_id,orderDigest,lease.holderId,lease.fencingToken,reason,auditDigest,fingerprint,order.ticker,side,String(quantity),String(limitMicros)]);
  if(inserted.rows.length!==1)return false;
  const blocked=await c.query("UPDATE public.v13_production_intent SET state='BLOCKED',terminal=true WHERE id=$1 AND account_id=$2 AND client_order_id=$3 AND kind='EXIT' AND state='DISPATCHED' AND terminal=false AND exchange_order_id IS NULL AND filled_hundredths=0 AND reserved_micros=0 RETURNING id",[intentId,accountId,order.client_order_id]);
  if(blocked.rows.length!==1)return false;
  const released=await c.query("UPDATE private.strata_emergency_exit_reservations SET state='VOID',updated_at=now() WHERE reservation_id=$1::uuid AND owner_user_id=$2::uuid AND execution_account_id=$3 AND client_order_id=$4 AND state='UNKNOWN' RETURNING reservation_id",[reservationId,ownerId,accountId,order.client_order_id]);
  if(released.rows.length!==1)return false;
  const acknowledged=await c.query("COMMIT");
  if(acknowledged?.command!=="COMMIT")return false;
  committed=true;return true;
 }catch{return false;}
 finally{if(c){if(!committed){try{await c.query("ROLLBACK");}catch{}}c.release();}}
}
async function refuseNeverSent(input:Input,reason:NeverSentProof["reason"],db:DB,diagnosticStage?:FinalFenceStage):Promise<Result>{
 const terminal=await finalizeNeverSent(mintNeverSent(input,reason),db);
 const result=Object.freeze({
  ...fail(terminal?"protective_exit_proven_not_posted_refresh_required":"protective_exit_local_abort_persistence_unverified",terminal?"BLOCKED":"UNKNOWN"),
  ...(diagnosticStage?{diagnosticStage}:{})
 });
 if(terminal)durableLocalNoSend.set(result,Object.freeze({ownerId:input.ownerId,accountId:input.accountId,reservationId:input.reservationId}));
 return result;
}

/** Final independent release/account checks commit and release locks before POST.
 * The one-use UNKNOWN marker remains durable; DB-relative evidence lifetimes
 * are rechecked synchronously after signing, without borrowing entry authority.
 */
async function withFinalReleaseFence(input:Input, sha:string,send:(beforeSend:()=>void)=>Promise<Receipt>,db:DB,monotonicNow:()=>number,feeAuthority?:{fingerprint:string;verify:(ownerId:string,accountId:string,sha:string,db:DBClient)=>Promise<{ok:boolean;authorityFingerprint?:string;validForMs?:number}>;providerFresh:()=>boolean}):
 Promise<{attempted:boolean;receipt:Receipt;expiredBeforeSend?:true;noExactRowBeforeCommit?:true;diagnosticStage?:FinalFenceStage;diagnosticFault?:FinalFenceFault}>{
 let c:DBClient|null=null,committed=false,eligible=false,commitStarted=false;
 let operation:FinalFenceOperation="connect";
 let economicObservedAt:number|null=null,economicDeadline=Infinity;
 const denied=(diagnosticStage:FinalFenceStage)=>({attempted:false,receipt:null,diagnosticStage});
 let evidenceStart=NaN,remainingMs=NaN,sourceRemainingMs=NaN,feeAuthorityStart=NaN,feeAuthorityRemainingMs=NaN;
 const profileStarted=performance.now();
 let databaseFenceEnded=NaN;
 const timings:Record<string,number>={};
 const measure=async<T>(name:string,read:()=>Promise<T>):Promise<T>=>{
  const start=performance.now();
  try{return await read();}finally{
   const elapsed=performance.now()-start;
   if(Number.isFinite(elapsed)&&elapsed>=0)timings[name]=Math.round(elapsed*100)/100;
  }
 };
 try{
 try{
  c=await measure("pool_checkout",()=>db.connect());
  operation="transaction_setup";
  // Three fixed commands, one database round trip. No interpolation and no
  // locked evidence read before both transaction-local limits are confirmed.
  const setup:unknown=await measure("transaction_setup",()=>c!.query(
   "BEGIN; SET LOCAL lock_timeout='750ms'; SET LOCAL statement_timeout='12000ms'"));
  if(!Array.isArray(setup)||setup.length!==3||
    setup[0]?.command!=="BEGIN"||setup[1]?.command!=="SET"||setup[2]?.command!=="SET")
   throw Error("protective_final_transaction_setup_unverified");
  if(feeAuthority){
   feeAuthorityStart=monotonicNow();
   if(!Number.isFinite(feeAuthorityStart)||feeAuthorityStart<0)return denied("fee_authority_clock");
   // Recheck and SHARE-lock the SAME monetary approval after provider GETs.
   // COMMIT releases these locks before signing/network; original DB expiry
   // remains bounded at the existing synchronous beforeSend boundary.
   operation="fee_authority";
   const approved=await measure("fee_authority",()=>feeAuthority.verify(input.ownerId,input.accountId,sha,c!));
   if(!approved.ok||approved.authorityFingerprint!==feeAuthority.fingerprint||
      typeof approved.validForMs!=="number"||!Number.isFinite(approved.validForMs)||approved.validForMs<=0)
    return denied("fee_authority_denied");
   feeAuthorityRemainingMs=approved.validForMs;
  }
  const yesMicros=Number((input.order.price as string).slice(2))*100;
  const proceeds=input.order.side==="ask"?yesMicros:1_000_000-yesMicros;
  const units=(BigInt(String(input.order.count).split(".")[0]!)*100n+
    BigInt(String(input.order.count).split(".")[1]!)).toString();
  const side=input.order.side==="ask"?"YES":"NO";
  operation="signer_fingerprint";
  const fingerprint=dedicatedSignerFingerprint(input.material.keyId,input.material.privateKey);
  const digest=createHash("sha256").update(JSON.stringify(input.order)).digest("hex");
  if(!fingerprint||!/^[a-f0-9]{64}$/.test(fingerprint))return denied("signer_identity");
  operation="standing_history";
  const standingMode=await measure("standing_history",()=>hasStandingReviewHistory(c!,input.ownerId,input.accountId,sha));
  operation="standing_review";
  const standingAllowed=standingMode&&await measure("standing_review",()=>checkStandingExitReview(c!,input.ownerId,input.accountId,sha));
  if(standingMode&&!standingAllowed)return denied("standing_release_denied");
  const sql=`SELECT r.reservation_id,
 EXTRACT(EPOCH FROM (clock_timestamp()-r.updated_at))*1000::double precision AS reservation_age_ms,
 EXTRACT(EPOCH FROM (clock_timestamp()-w.heartbeat_at))*1000::double precision AS heartbeat_age_ms,
 i.decision->'ownedEvaluation' AS owned_evaluation,p.max_quote_age_ms,i.parent_id AS parent_id,i.id AS economic_target_intent_id,
 EXTRACT(EPOCH FROM (clock_timestamp()-(i.decision#>>'{ownedEvaluation,source,evaluated_at}')::timestamptz))*1000::double precision AS source_age_ms,
 CASE WHEN $14::boolean THEN NULL ELSE
 EXTRACT(EPOCH FROM (code_release.expires_at-clock_timestamp()))*1000::double precision END AS release_remaining_ms
 FROM private.strata_emergency_exit_reservations r
 JOIN public.v13_production_account a ON a.id=r.execution_account_id AND a.owner_user_id=r.owner_user_id
 JOIN public.v13_production_intent i ON i.account_id=a.id AND i.client_order_id=r.client_order_id
 JOIN public.v13_live_money_policy p ON p.id=a.policy_id AND p.execution_account_id=a.id
   AND p.policy_hash=i.policy_hash AND p.state='APPROVED'
 JOIN public.live_execution_config g ON g.id='singleton'
 JOIN private.kalshi_account_worker_lease w ON w.execution_account_id=a.id AND w.owner_user_id=a.owner_user_id
 JOIN public.v13_production_position pos ON pos.id=i.parent_id AND pos.account_id=a.id AND pos.market=r.market_ticker AND pos.side=r.reducing_side
 -- Account owner AAL2 approval is required at account activation, but NEVER
 -- constitutes independent review of the executable emergency exit.
 -- Every signed protective IOC must have a genuinely independent exact-SHA
 -- technical release, including after a durable owner-SHA authorization.
 LEFT JOIN LATERAL (
     SELECT v.expires_at FROM private.strata_protective_exit_release v
     WHERE NOT $14::boolean AND v.release_commit_sha=$1 AND v.state='approved'
       AND v.created_at<=clock_timestamp() AND v.expires_at>clock_timestamp()
       AND v.revoked_at IS NULL
       AND v.independent_reviewer_id<>a.owner_user_id
       AND v.operator_approver_id<>v.independent_reviewer_id
     FOR SHARE OF v
 ) code_release ON TRUE
 WHERE ($14::boolean OR code_release.expires_at IS NOT NULL)
 AND r.reservation_id=$2::uuid AND r.owner_user_id=$3::uuid
 AND r.execution_account_id=$4 AND r.client_order_id=$5 AND r.market_ticker=$6
 AND r.reducing_side=$7 AND r.quantity_hundredths=$8::bigint
 AND r.worker_holder_id=$9 AND r.worker_fencing_token=$10::bigint
 AND r.state='UNKNOWN' AND r.trading_authorized=false
 AND r.order_digest=$12::text
 AND r.updated_at > now()-interval '8 seconds'
 AND (to_jsonb(a)->>'owner_held_policy') IS NULL
 AND a.commissioned=true AND a.execution_enabled=true AND a.kill_switch=false
 AND a.key_fingerprint=$13::text
 AND a.subaccount=1 AND a.exchange_index=2
 AND a.minimum_exit_micros IS NOT NULL AND a.minimum_exit_micros <= $11::bigint
 AND g.live_execution_enabled=true AND g.manual_kill_switch=false
 AND w.holder_id=$9 AND w.fencing_token=$10::bigint AND w.state='owned'
 AND w.credential_fingerprint=$13::text
 AND w.account_kill=false AND w.heartbeat_at > now()-interval '5 seconds'
 AND pos.quantity_hundredths >= $8::bigint

 AND EXISTS (SELECT 1 FROM public.v13_production_observation o
   WHERE o.account_id=a.id
     AND (o.kind='OWNER_ACTIVATION_REQUEST'
       OR (o.kind='OWNER_SELF_ACCOUNT_ACTIVATED'
         AND o.payload->>'sha'=$1::text
         AND o.payload->>'ownerId'=$3::text
         AND o.payload->>'accountId'=$4::text)))
 AND i.market=r.market_ticker AND i.kind='EXIT'
   AND i.state='DISPATCHED' AND i.terminal=false
   AND i.exchange_order_id IS NULL AND i.filled_hundredths=0
   AND i.side=$7 AND i.request->>'market'=r.market_ticker
   AND i.request->>'side'=$7 AND i.request->>'clientOrderId'=r.client_order_id
   AND private.strata_exit_request_quantity_hundredths(i.request)=$8::bigint
   AND i.request->>'limitMicros'=$11::text
 AND NOT EXISTS (SELECT 1 FROM public.v13_production_intent i
   WHERE i.account_id=a.id AND i.state IN ('DISPATCHED','UNKNOWN')
   AND i.client_order_id<>r.client_order_id${economicExitNotDischarged("i.account_id","i.client_order_id")})
 FOR SHARE OF r,a,g,w,pos,i,p`;
  // Anchor local elapsed BEFORE the DB read. DB-computed ages avoid comparing
  // host/DB wall clocks; subtracting the full round trip is conservative.
  evidenceStart=monotonicNow();
  if(!Number.isFinite(evidenceStart)||evidenceStart<0)return denied("evidence_clock");
  operation="locked_intent_read";
  const rows=await measure("locked_intent_read",()=>c!.query(sql,[sha,input.reservationId,input.ownerId,
    input.accountId,input.order.client_order_id,input.order.ticker,side,units,
    input.lease.holderId,input.lease.fencingToken,proceeds,digest,fingerprint,standingAllowed]));
  // Only a successful query with zero rows proves this invocation did not
  // reach FINAL COMMIT or POST. The diagnostic alone also describes ambiguous
  // rows and is never the authorization for clearing the one-use marker.
  if(rows.rows.length===0)return {...denied("locked_fence_no_exact_row"),noExactRowBeforeCommit:true};
  if(rows.rows.length!==1||rows.rows[0]?.reservation_id!==input.reservationId)
   return denied("locked_fence_no_exact_row");
   const row=rows.rows[0]!;
   const reservationAge=row.reservation_age_ms,heartbeatAge=row.heartbeat_age_ms;
  if(typeof reservationAge!=="number"||!Number.isFinite(reservationAge)||reservationAge<0||
     typeof heartbeatAge!=="number"||!Number.isFinite(heartbeatAge)||heartbeatAge<0)
   return denied("reservation_or_heartbeat_age");
  // The prepared strategy source is pinned to this exact financial EXIT.
  // A newly fetched book or fee response cannot refresh that source.
  const sourceLifetime=protectiveExitSourceRemainingMs(row.owned_evaluation,row.max_quote_age_ms,row.source_age_ms,String(input.order.ticker));
  const owned=row.owned_evaluation as {sourceDirectHeldId?:unknown;source?:Record<string,unknown>}|null;
  if(input.directHeldSource||owned?.sourceDirectHeldId!==undefined){
   if(!input.directHeldSource||typeof owned?.sourceDirectHeldId!=="string"||typeof row.parent_id!=="string"||
      !owned.source||owned.source.account_id!==input.accountId||owned.source.owner_user_id!==input.ownerId||
      typeof owned.source.evaluated_at!=="string"||typeof row.source_age_ms!=="number"||sourceLifetime===null)
     return denied("held_source_scope");
   operation="held_source_verification";
   input.directHeldSource.assertExecutorBinding("LIVE",{accountId:input.accountId,ownerId:input.ownerId});
   // Read the sealed original receipt inside the actual locked final fence.
   // Valid expiry remains distinguishable from tampering or lost custody.
   const directSource=input.directHeldSource,sourceId=owned.sourceDirectHeldId,parentId=row.parent_id;
   const heldSource=owned.source,heldClock=Math.ceil(Date.parse(owned.source.evaluated_at)+row.source_age_ms);
   const custody=await measure("held_source_custody",()=>directSource.verifyHeldForFinalFence(
      c as unknown as Pick<PoolClient,"query">,sourceId,parentId,heldClock,heldSource));
   // Only an exact still-authenticated expired receipt may follow the existing
   // one-use no-send finalizer. Nothing has been committed or sent.
   if(custody==="brti_expired")return {attempted:false,receipt:null,expiredBeforeSend:true,diagnosticStage:"held_source_expired_before_commit"};
   if(custody!==true)return denied("held_source_custody");
  }
  const releaseRemaining=standingAllowed?Infinity:row.release_remaining_ms;
  if(sourceLifetime===null||(!standingAllowed&&(typeof releaseRemaining!=="number"||
     !Number.isFinite(releaseRemaining)||releaseRemaining<=0)))return denied("release_or_source_invalid");
  // This exact locked EXIT has intact but expired source evidence. The send
  // callback has not been entered and no COMMIT was attempted in this fence.
  // Release read locks via ROLLBACK, then use the existing one-use, audited
  // no-send finalizer. Invalid evidence and uncertain outcomes stay UNKNOWN.
  if(sourceLifetime<0)return {attempted:false,receipt:null,expiredBeforeSend:true,diagnosticStage:"held_source_expired_before_commit"};
   // Prepared/UNKNOWN marking does not grant permission to ignore an old
   // transport UNKNOWN. Recheck the immutable discharge and fresh exact signed
   // settlement proof on this real locked final sender, not just on ARM.
   operation="economic_evidence_read";
   const economicProof=await measure("economic_evidence",()=>inspectEconomicProtectiveEvidence(c!,input.economicEvidence,
     {ownerId:input.ownerId,accountId:input.accountId,clientId:String(input.order.client_order_id),intentId:String(row.economic_target_intent_id)},Date.now(),input.directHeldSource?.strategyId===WARREN_BOT));
   // This read is after the exact locked intent/reservation match and before
   // any final COMMIT or send. Only verified expiry gets audited no-send.
   if(economicProof?.kind==="expired")return {attempted:false,receipt:null,expiredBeforeSend:true,diagnosticStage:"economic_evidence_expired_before_commit"};
   economicObservedAt=economicProof?.kind==="fresh"?economicProof.observedAtMs:null;
   if(economicObservedAt!==null){
     const left=5000-(Date.now()-economicObservedAt);
     if(left>5000)return denied("evidence_clock");
     if(left<=0)return {attempted:false,receipt:null,expiredBeforeSend:true,diagnosticStage:"economic_evidence_expired_before_commit"};
     economicDeadline=monotonicNow()+left;
   }
  // A single, exact, still-locked row can cross its DB clock deadline during
  // the fence read. The clocks above are valid and the held-source and
  // economic evidence checks have succeeded; no final COMMIT or send was
  // attempted. Allow only the existing account/lease-fenced no-send audit
  // to close this client ID. This is not a heartbeat refresh or TTL extension.
  if(reservationAge>=8000||heartbeatAge>=5000)return {attempted:false,receipt:null,expiredBeforeSend:true,
   diagnosticStage:reservationAge>=8000?"reservation_expired_before_commit":"heartbeat_expired_before_commit"};
  sourceRemainingMs=sourceLifetime;
  remainingMs=Math.min(8000-reservationAge,5000-heartbeatAge,releaseRemaining as number);
  // If real locked proof is still current but the first query took most
  // of the conservative transport budget, sample its ages ONCE more under
  // the locks already acquired. Never replace the strategy observation or
  // re-anchor a stale proof. Every post-sample millisecond is still debited.
  const beforeSample=monotonicNow(),charged=beforeSample-evidenceStart;
  const currentBudget=Math.min(sourceRemainingMs,remainingMs);
  // Don't wait for the conservative charge to consume the entire budget.
  // After a material locked read, leave room for COMMIT and signing by
  // resampling the same locked proof when at most 250ms remains. A truly
  // expired original observation is still refused; no monetary or lease
  // authority is refreshed, and only one resample is allowed.
  if(input.advisoryAttempt&&Number.isFinite(charged)&&charged>=0&&
     (charged>=currentBudget||(charged>=250&&currentBudget-charged<=250))){
   operation="locked_intent_read";
   const again=await measure("clock_resample",()=>c!.query("/* protective_final_clock_resample */ "+sql,[sha,input.reservationId,input.ownerId,
     input.accountId,input.order.client_order_id,input.order.ticker,side,units,
     input.lease.holderId,input.lease.fencingToken,proceeds,digest,fingerprint,standingAllowed]));
   const pin=again.rows[0];
   if(again.rows.length!==1||pin?.reservation_id!==row.reservation_id||pin.parent_id!==row.parent_id||
     JSON.stringify(pin.owned_evaluation)!==JSON.stringify(row.owned_evaluation)||
     pin.max_quote_age_ms!==row.max_quote_age_ms)return denied("locked_fence_no_exact_row");
   const sa=pin.source_age_ms,ha=pin.heartbeat_age_ms,ra=pin.reservation_age_ms;
   const rr=standingAllowed?Infinity:pin.release_remaining_ms;
   if(typeof sa!=="number"||!Number.isFinite(sa)||typeof row.source_age_ms!=="number"||sa<row.source_age_ms||typeof ha!=="number"||!Number.isFinite(ha)||ha<heartbeatAge||
      typeof ra!=="number"||!Number.isFinite(ra)||ra<reservationAge||(!standingAllowed&&(typeof rr!=="number"||rr<=0||rr>Number(releaseRemaining))))
    return denied("release_or_source_invalid");
   const life=protectiveExitSourceRemainingMs(pin.owned_evaluation,pin.max_quote_age_ms,sa,String(input.order.ticker));
   if(life===null)return denied("release_or_source_invalid");
   if(life<0||ha>=5000||ra>=8000)return {attempted:false,receipt:null,expiredBeforeSend:true,
      diagnosticStage:life<0?"held_source_expired_before_commit":ha>=5000?"heartbeat_expired_before_commit":"reservation_expired_before_commit"};
   sourceRemainingMs=life;remainingMs=Math.min(8000-ra,5000-ha,rr as number);
   evidenceStart=beforeSample;
  }
  // The PREPARED -> UNKNOWN marker is already committed. This final
  // authorization fence must COMMIT before any network request is attempted.
  // No row lock may be held across the external transport.
  operation="commit";
  commitStarted=true;
  const acknowledged=await measure("commit",()=>c!.query("COMMIT"));
  // PostgreSQL may resolve a COMMIT on an aborted transaction as ROLLBACK.
  // Only the explicit COMMIT tag can cross the wire gate.
  if(acknowledged?.command!=="COMMIT")throw Error("protective_final_commit_unacknowledged");
  committed=true;eligible=true;
 }catch(error){
  // Ambiguous COMMIT: keep durable UNKNOWN, never transmit and never retry.
  return {...denied(commitStarted?"commit_unacknowledged":"db_or_reader_exception"),diagnosticFault:finalFenceFault(operation,error)};
 }finally{
  if(c){if(!committed){try{await c.query("ROLLBACK");}catch{}}
   c.release();}
  databaseFenceEnded=performance.now();
 }
 if(!eligible)return denied("send_not_entered");
 // At this point a kill can update immediately. An in-flight POST cannot be
 // unsent; the one-use marker ensures recovery-only behavior after a crash.
 let attempted=false;
 let expiryStage:FinalFenceStage|undefined;
 try{
  const receipt=await send(()=>{
   const current=monotonicNow();
   // Name the first failing guard without an extra clock read, query, network
   // call, or change to the checks' short-circuit order. Advisory only.
   expiryStage=!Number.isFinite(current)||current<evidenceStart?"wire_clock_invalid":
    current>=economicDeadline||
      (economicObservedAt!==null&&(Date.now()<economicObservedAt||Date.now()-economicObservedAt>5000))?"wire_economic_evidence_expired":
    current-evidenceStart>=remainingMs?"wire_reservation_heartbeat_or_release_expired":
    current-evidenceStart>sourceRemainingMs?"wire_held_source_expired":
    (feeAuthority&&(current<feeAuthorityStart||current-feeAuthorityStart>=feeAuthorityRemainingMs||!feeAuthority.providerFresh()))?"wire_fee_evidence_expired":undefined;
   if(expiryStage)throw Error("protective_exit_final_evidence_expired");
   attempted=true;
  });
  return attempted?{attempted,receipt}:denied("send_not_entered");
 }catch{
  return !attempted&&!expiryStage?denied("send_not_entered"):
    {attempted,receipt:null,...(!attempted&&expiryStage?{expiredBeforeSend:true as const,diagnosticStage:expiryStage}:{})};
 }
 }finally{
  try{
   const duration=databaseFenceEnded-profileStarted;
   if(process.env.STRATA_PROTECTIVE_EXIT_RECOVERY_DIAGNOSTIC_ENABLED==="true"&&
       Number.isFinite(duration)&&duration>=0&&(!committed||duration>=350))
    logger.info({event:"strata_protective_exit_final_timing",committed,lastOperation:operation,
     databaseFenceMs:Math.round(duration*100)/100,timings});
  }catch{/* Diagnostic reporting cannot alter the result. */}
 }
}
type ProtectivePolicy=Awaited<ReturnType<typeof readOwnerV3ProtectiveSource>>;
type FinalProviderCapture={durable?:object;reviewed?:ReturnType<typeof readExactEmergencyFeeEvidence>;fresh:()=>boolean};
function protectiveFeeReader(policy:ProtectivePolicy,ownerId:string,accountId:string,releaseSha:string,final?:FinalProviderCapture,deadline?:ReturnType<typeof protectivePreparationDeadline>){
 const readDb=deadline?boundedProtectiveFeeReadDatabase(deadline,pool):undefined;
 const ownerDurable=policy.mode==='OWNER_DURABLE';
 const ownerV3=policy.mode==='OWNER_V3'||ownerDurable;
 const ownerV3Source=ownerV3?policy.sourceUrl:null;
 const checkFee=(ownerV3
   ?async(_stage:"ORDER_ENTRY",market:string)=>{
     const evidence=await (ownerDurable?verifyDurableFeeStage(ownerId,accountId,ownerV3Source!,'PROTECTIVE_EXIT',market,undefined,readDb,undefined,final?.durable,deadline?.signal):verifyOwnerV3ProtectiveFee(ownerId,accountId,ownerV3Source!,market));
     if(!evidence.ok)return {ok:false,monetaryFeeAuthorized:false,
       marketTicker:market,verifiedAt:undefined,authorityFingerprint:undefined};
     const auth=await (ownerDurable?verifyDurableProtectiveAuthority:verifyOwnerV3ProtectiveFeeAuthority)(ownerId,accountId,releaseSha,readDb);
     deadline?.check();
     return {ok:auth.ok,monetaryFeeAuthorized:auth.ok,
       marketTicker:market,verifiedAt:new Date(evidence.verifiedAtMs).toISOString(),
       sourceFresh:ownerDurable&&'sourceFresh' in evidence?evidence.sourceFresh:undefined,
       authorityFingerprint:auth.ok?auth.authorityFingerprint:undefined};
    }
   :(_stage:"ORDER_ENTRY",market:string)=>verifyReviewedProtectiveExitFee(ownerId,accountId,market,deadline?{db:readDb,signal:deadline.signal}:final?.reviewed?{readFee:()=>final.reviewed!}:undefined));
 return {checkFee,ownerDurable,ownerV3};
}
type InitialFeeScope=Readonly<{ownerId:string;accountId:string;market:string;holderId:string;fencingToken:number}>;
type InitialRead={scope:InitialFeeScope;releaseSha:string;policy:ProtectivePolicy;result:Awaited<ReturnType<ReturnType<typeof protectiveFeeReader>["checkFee"]>>};
const initialReads=new WeakMap<object,Promise<InitialRead>>();
function protectiveDispatchSha():string|null{
 const hosted=Boolean(process.env.RAILWAY_ENVIRONMENT_ID||process.env.RAILWAY_SERVICE_ID||process.env.RAILWAY_PROJECT_ID);
 if(process.env.NODE_ENV==="test"&&!hosted)return "a".repeat(40);
 const sha=process.env.RAILWAY_GIT_COMMIT_SHA;
 return process.env.NODE_ENV==="production"&&process.env.STRATA_PROTECTIVE_EXIT_SIGNED_RELEASE==="true"&&sha&&SHA.test(sha)?sha:null;
}
/** Pre-observe only the initial provider/authority read. The one-use, server
 * minted token has no reservation, marker, sign, order or retry capability. */
export function beginIndependentProtectiveInitialFee(scope:InitialFeeScope,deadline?:ReturnType<typeof protectivePreparationDeadline>):object{
 scope=Object.freeze({...scope});
 const token=Object.freeze({});
 const releaseSha=protectiveDispatchSha();
 if(!releaseSha)return token;
 const pending=(async()=>{
  const policy=await readOwnerV3ProtectiveSource(scope.ownerId,scope.accountId,deadline?boundedProtectiveFeeReadDatabase(deadline,pool):undefined);
  deadline?.check();
  if(policy.mode==="UNAVAILABLE")throw Error("protective_exit_owner_policy_not_verified");
  const {checkFee}=protectiveFeeReader(policy,scope.ownerId,scope.accountId,releaseSha,undefined,deadline);
  return {scope,releaseSha,policy,result:await checkFee("ORDER_ENTRY",scope.market)};
 })();
 initialReads.set(token,pending);
 void pending.catch(()=>undefined);
 return token;
}
export async function drainIndependentProtectiveInitialFee(token:object|undefined):Promise<void>{
 if(!token)return;
 const pending=initialReads.get(token);initialReads.delete(token);
 if(pending)await Promise.allSettled([pending]);
}
/** The third provider sample is independent of RESERVE and MARK. Warren may
 * read it during the local reservation transaction; it cannot mutate money,
 * mark custody, sign, send, or renew any prior observation. A one-use token
 * binds exact serialized order, owner, account, signer, lease and release. */
type WarrenFinalRead={scope:InitialFeeScope;orderHash:string;signer:string;releaseSha:string;
 policy:ProtectivePolicy;final:FinalProviderCapture;result:Awaited<ReturnType<ReturnType<typeof protectiveFeeReader>['checkFee']>>};
const warrenFinalReads=new WeakMap<object,Promise<WarrenFinalRead>>();
export function beginWarrenProtectiveFinalFee(strategyId:string|undefined,scope:InitialFeeScope,
 material:Material,order:Readonly<EmergencyExitOrder>):object|undefined{
 if(strategyId!==WARREN_BOT)return undefined;
 const releaseSha=protectiveDispatchSha();
 if(!releaseSha||!UUID.test(scope.ownerId)||!validOrder(order)||scope.market!==order.ticker||
  !Number.isSafeInteger(scope.fencingToken)||scope.fencingToken<1)return undefined;
 const signer=dedicatedSignerFingerprint(material.keyId,material.privateKey);
 if(!signer)return undefined;
 const token=Object.freeze({}),bound=Object.freeze({...scope});
 const orderHash=createHash('sha256').update(JSON.stringify(order)).digest('hex');
 const pending=(async():Promise<WarrenFinalRead>=>{
  const policy=await readOwnerV3ProtectiveSource(bound.ownerId,bound.accountId);
  if(policy.mode==='UNAVAILABLE'||policy.mode==='OWNER_V3')throw Error('warren_final_fee_source_unavailable');
  const durable=policy.mode==='OWNER_DURABLE',start=performance.now(),wall=Date.now();
  const final:FinalProviderCapture={fresh:()=>{
   const elapsed=performance.now()-start,age=Date.now()-wall,limit=durable?5000:3000;
   return Number.isFinite(elapsed)&&elapsed>=0&&elapsed<=limit&&Number.isFinite(age)&&age>=0&&age<=limit;
  },...(durable&&'sourceUrl' in policy?{durable:captureDurableProtectiveFinalMetadata({
   owner:bound.ownerId,account:bound.accountId,sha:releaseSha,source:policy.sourceUrl,ticker:bound.market})}:
   {reviewed:readExactEmergencyFeeEvidence(bound.market)})};
  void final.reviewed?.catch(()=>undefined);
  const result=await protectiveFeeReader(policy,bound.ownerId,bound.accountId,releaseSha,final).checkFee('ORDER_ENTRY',bound.market);
  return {scope:bound,orderHash,signer,releaseSha,policy,final,result};
 })();
 warrenFinalReads.set(token,pending);void pending.catch(()=>undefined);return token;
}
export async function drainWarrenProtectiveFinalFee(token:object|undefined):Promise<void>{
 if(!token)return;const pending=warrenFinalReads.get(token);warrenFinalReads.delete(token);
 if(pending)await Promise.allSettled([pending]);
}
export async function dispatchReviewedProtectiveExitOnce(input:Input,ports:Ports={}):Promise<Result>{
 // Test seams must NEVER be reachable from a Railway process, even if
 // NODE_ENV is accidentally or maliciously set to "test" in deployment.
 const hosted=Boolean(process.env.RAILWAY_ENVIRONMENT_ID||
   process.env.RAILWAY_SERVICE_ID||process.env.RAILWAY_PROJECT_ID);
 const testMode=process.env.NODE_ENV==="test"&&!hosted;
 if(input.directHeldSource&&(!testMode&&input.directHeldSource.environment!=="LIVE_OBSERVATION"))return fail("direct_held_simulation_forbidden");
 if(!testMode&&(process.env.NODE_ENV!=="production"||
    process.env.STRATA_PROTECTIVE_EXIT_SIGNED_RELEASE!=="true"))
  return fail("protective_exit_release_disabled");
 if(!testMode&&(ports.db||ports.mark||ports.verifyFee||ports.verifyFeeAuthority||ports.post||ports.readAuthenticatedOutcome||ports.persistReconciled||ports.monotonicNow))
  return fail("protective_exit_injection_forbidden");
 const sha=process.env.RAILWAY_GIT_COMMIT_SHA;
 if(!testMode&&(!sha||!SHA.test(sha)))return fail("protective_exit_release_version_unknown");
 const releaseSha=testMode?"a".repeat(40):sha!;
 const {ownerId,accountId,reservationId}=input;
 // Snapshot every mutable scalar-bearing input before the first await.
 const order=Object.freeze({...input.order});
 const lease=Object.freeze({...input.lease}),material=Object.freeze({...input.material});
 input={...input,order,lease,material};
 if(!UUID.test(ownerId)||!UUID.test(reservationId)||!/^[A-Za-z0-9._:-]{1,128}$/.test(accountId)||
    !validOrder(order)||!lease||!/^[A-Za-z0-9._:-]{1,128}$/.test(lease.holderId)||
    !Number.isSafeInteger(lease.fencingToken)||lease.fencingToken<1)
  return fail("protective_exit_identity_invalid");
 // Production recovery is a trusted server-only implementation; tests may inject a reader.
 // Determine the approved monetary authority from the REAL owner/account
 // database record, never from request/strategy input. Historical V2 and
 // owner-consented V3 retain distinct issuer evidence and final locks.
 const policy=await (testMode&&ports.verifyFee?Promise.resolve({mode:'OTHER' as const}):
   readOwnerV3ProtectiveSource(ownerId,accountId));
 if(policy.mode==='UNAVAILABLE')return fail('protective_exit_owner_policy_not_verified');
 const {checkFee:normalCheckFee,ownerDurable,ownerV3}=protectiveFeeReader(policy,ownerId,accountId,releaseSha);
 const checkFee=ports.verifyFee??normalCheckFee;
 // Only explicit local test fee doubles may omit the new private proof.
 // Hosted processes reject all injected ports above, even under NODE_ENV=test.
 const enforceFeeAuthority=!(testMode&&ports.verifyFee&&!ports.verifyFeeAuthority);
 const initialToken=input.initialFeeRead;
 let fee:Awaited<ReturnType<typeof checkFee>>;
 if(initialToken&&!ports.verifyFee){
  const pending=initialReads.get(initialToken);
  initialReads.delete(initialToken);
  if(!pending)return fail("protective_exit_initial_fee_scope_unverified");
  try{
   const initial=await pending,{scope}=initial;
   if(initial.releaseSha!==releaseSha||scope.ownerId!==ownerId||scope.accountId!==accountId||
      scope.market!==order.ticker||scope.holderId!==lease.holderId||scope.fencingToken!==lease.fencingToken||
      initial.policy.mode!==policy.mode||
      (("sourceUrl" in initial.policy?initial.policy.sourceUrl:null)!==("sourceUrl" in policy?policy.sourceUrl:null)))
    return fail("protective_exit_initial_fee_scope_unverified");
   const observed=Date.parse(String(initial.result.verifiedAt??"")),age=Date.now()-observed;
   if(!Number.isFinite(age)||age<0||age>=5000)return fail("protective_exit_initial_fee_stale");
   fee=initial.result;
  }catch{return fail("protective_exit_initial_fee_unavailable");}
 }else fee=await checkFee("ORDER_ENTRY",String(order.ticker));
 const initialAuthority=(fee as {authorityFingerprint?:unknown}).authorityFingerprint;
 if(!fee.ok||!fee.monetaryFeeAuthorized||fee.marketTicker!==order.ticker||
    (enforceFeeAuthority&&(typeof initialAuthority!=="string"||!SHA256.test(initialAuthority))))
  return fail("protective_exit_monetary_fees_unverified");
 // Start a third, independent public GET only. Consumption, the approved
 // monetary identity read and locked wire freshness still follow committed
 // marking. Neither advisory stage can adopt this capture and no result
 // from either advisory stage is accepted as this independent final sample.
 let final:FinalProviderCapture|undefined;
 let prefetchedFinal:WarrenFinalRead|undefined;
 if(input.warrenFinalFeeRead){
  const token=input.warrenFinalFeeRead,pending=warrenFinalReads.get(token);warrenFinalReads.delete(token);
  if(input.directHeldSource?.strategyId!==WARREN_BOT||!pending||ports.verifyFee)
   return fail('protective_exit_warren_final_scope_unverified');
  try{
   prefetchedFinal=await pending;const p=prefetchedFinal,scope=p.scope;
   if(p.releaseSha!==releaseSha||scope.ownerId!==ownerId||scope.accountId!==accountId||scope.market!==order.ticker||
    scope.holderId!==lease.holderId||scope.fencingToken!==lease.fencingToken||p.policy.mode!==policy.mode||
    ('sourceUrl' in p.policy?p.policy.sourceUrl:null)!==('sourceUrl' in policy?policy.sourceUrl:null)||
    p.orderHash!==createHash('sha256').update(JSON.stringify(order)).digest('hex')||
    p.signer!==dedicatedSignerFingerprint(material.keyId,material.privateKey)||!p.final.fresh())
     return fail('protective_exit_warren_final_scope_unverified');
   final=p.final;
  }catch{return fail('protective_exit_warren_final_read_unavailable');}
 }
 if(!final&&input.advisoryAttempt&&!ports.verifyFee&&(ownerDurable||!ownerV3)){
  const start=performance.now(),wall=Date.now(),ticker=String(order.ticker);
  const fresh=()=>{
   const elapsed=performance.now()-start,age=Date.now()-wall;
   return Number.isFinite(elapsed)&&elapsed>=0&&elapsed<=(ownerDurable?5000:3000)&&
      Number.isFinite(age)&&age>=0&&age<=(ownerDurable?5000:3000);
  };
  if(ownerDurable&&(!("sourceUrl" in policy)||typeof policy.sourceUrl!=="string"))return fail("protective_exit_owner_policy_not_verified");
  final=ownerDurable&&"sourceUrl" in policy&&typeof policy.sourceUrl==="string"?{fresh,durable:captureDurableProtectiveFinalMetadata(
   {owner:ownerId,account:accountId,sha:releaseSha,source:policy.sourceUrl,ticker})}:
   {fresh,reviewed:readExactEmergencyFeeEvidence(ticker)};
  void final.reviewed?.catch(()=>undefined);
 }
 const readFinalFee=async()=>prefetchedFinal?prefetchedFinal.result:final?protectiveFeeReader(policy,ownerId,accountId,releaseSha,final).checkFee("ORDER_ENTRY",String(order.ticker)):
   checkFee("ORDER_ENTRY",String(order.ticker));
 const overlappedFee=startWarrenProtectiveRead(input.directHeldSource?.strategyId,!!final,readFinalFee);
 let marker:Awaited<ReturnType<typeof markOwnedEmergencyExitUnknownForReview>>;
 try{marker=await (ports.mark??markOwnedEmergencyExitUnknownForReview)(
  ownerId,accountId,reservationId,material,order as EmergencyExitOrder,lease,
  undefined,input.advisoryAttempt);}
 catch{await overlappedFee;return fail("protective_exit_unknown_marker_unverified","UNKNOWN");}
 if(marker.unknownRecorded!==true||marker.clientOrderId!==order.client_order_id||
    marker.mayRetry!==false||marker.transportAuthorized!==false){
  await overlappedFee; // Drain read-only work; it can never make a failed marker sendable.
  return fail("protective_exit_unknown_marker_unverified",marker.commitState==="UNKNOWN"?"UNKNOWN":"BLOCKED");
 }
 // Before final fence refresh provider fees again; never transmit with stale terms.
 let current:Awaited<ReturnType<typeof checkFee>>;
 try{
  if(overlappedFee){const observed=await overlappedFee;if(!observed.ok)throw observed.error;current=observed.value;}
  else current=await readFinalFee();
 }
 catch{
  // Production checkFee is exclusively the read-only reviewed-fee verifier;
  // hosted processes reject injected ports before any marker. This catch is
  // confined to that read, never the final fence/signing/order transport.
  return refuseNeverSent(input,"final_fee_unavailable",ports.db??(pool as unknown as DB));
 }
 const currentAuthority=(current as {authorityFingerprint?:unknown}).authorityFingerprint;
 if((final&&!final.fresh())||!current.ok||!current.monetaryFeeAuthorized||current.marketTicker!==order.ticker||
    (enforceFeeAuthority&&currentAuthority!==initialAuthority))
  return refuseNeverSent(input,"final_fee_rejected",ports.db??(pool as unknown as DB));
 const isCurrentProviderFee=()=>{
   if(final&&!final.fresh())return false;
   if(ownerV3){
     if(ownerDurable&&(!('sourceFresh' in current)||typeof current.sourceFresh!=='function'||!current.sourceFresh()))return false;
     const observedAt=Date.parse(String(current.verifiedAt??''));
     const now=Date.now();
     return Number.isFinite(observedAt)&&observedAt<=now&&
       now-observedAt<5000;
   }
   return isReviewedProtectiveExitFeeFresh(current as Awaited<ReturnType<typeof verifyReviewedProtectiveExitFee>>);
 };
 const outcome=await withFinalReleaseFence(input,releaseSha,
  beforeSend=>{
   if(ports.post){beforeSend();return ports.post(material,order);}
   return signedPost(material,order,beforeSend);
  },ports.db??(pool as unknown as DB),ports.monotonicNow??(()=>performance.now()),
    enforceFeeAuthority?{fingerprint:initialAuthority as string,
      verify:(ownerDurable?verifyDurableProtectiveAuthority:ownerV3?verifyOwnerV3ProtectiveFeeAuthority:ports.verifyFeeAuthority??verifyReviewedProtectiveExitFeeAuthority),
      providerFresh:isCurrentProviderFee}:undefined);
 if(outcome.expiredBeforeSend)return refuseNeverSent(input,"final_evidence_expired",ports.db??(pool as unknown as DB),outcome.diagnosticStage);
 if(outcome.noExactRowBeforeCommit)return refuseNeverSent(input,"final_fence_no_exact_row_before_commit",
  ports.db??(pool as unknown as DB),outcome.diagnosticStage);
 if(!outcome.attempted)return {...fail("protective_exit_final_fence_closed","UNKNOWN"),
   ...(outcome.diagnosticStage?{diagnosticStage:outcome.diagnosticStage}:{}),
   ...(outcome.diagnosticFault?{diagnosticFault:outcome.diagnosticFault}:{})};
 if(!outcome.receipt)return fail("protective_exit_exchange_response_uncertain","UNKNOWN",true);

 let observed:IocRecoveryObservation;
 try{observed=await (ports.readAuthenticatedOutcome??readAuthenticatedProtectiveExitOutcome)(input,outcome.receipt);}
 catch(error){
  const stage=protectiveHistoryReadDiagnostic(error);
  return {...fail("protective_exit_exchange_reconciliation_unavailable","UNKNOWN",true),
   ...(stage?{postReadDiagnosticStage:stage}:{})};
 }
 if(observed.clientOrderId!==order.client_order_id||observed.marketTicker!==order.ticker||
    observed.requestedCountFp!==order.count||
    observed.reducingBookSide!==order.side||
    observed.response?.order_id!==outcome.receipt.order_id)
  return fail("protective_exit_exchange_reconciliation_identity_mismatch","UNKNOWN",true);
 const result=reconcileIocEmergencyExit(observed);
 if(result.state!=="RECONCILED")
  return fail(result.reason,"UNKNOWN",true);
 // The original reservation is UNKNOWN until an audited transaction commits
 // a one-shot immutable reconciliation row and terminal state. A failed or
 // ambiguous commit never permits any retry or treats a fill as cleared.
 const persisted=await (ports.persistReconciled??persistAuthenticatedExitReconciliation)(input,observed);
 if(persisted.committed!==true||persisted.freshnessVerified!==true||persisted.commitState!=="COMMITTED"||persisted.mayRetry!==false)
  return {...fail(persisted.commitState==="COMMITTED"?"protective_exit_committed_freshness_unverified":"protective_exit_terminal_audit_unverified","UNKNOWN",true),
   reconciliationCommitState:persisted.commitState,reconciliationFreshnessVerified:persisted.freshnessVerified};
 // This response reports durable recovery, not permission for another POST.
 return {state:"RECONCILED",reason:"protective_exit_reconciled_read_only",
  clientOrderId:order.client_order_id,filledHundredths:result.filledHundredths,
  mayRetry:false,tradingAuthorized:false,postAttempted:true};
}
