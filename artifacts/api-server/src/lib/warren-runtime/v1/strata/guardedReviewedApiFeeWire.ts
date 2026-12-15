import {beginFeeAuthorityTiming,withFeeAuthorityTimingPurpose} from "./feeAuthorityTiming";
import {probeCurrentKalshiFeeApi} from "./twoSourceFeeEvidence";
import type {PrefetchedPublicMetadata} from "./committedPublicMetadata";
import {annotateFeeFailure,getFeeFailureDiagnostics} from "./feeFailureDiagnostics";
import {classWireReads} from "../v13-production/firstEntryReadScope";
import {CLASS_IOC_V2} from "../v13ClassIocTerms";
import {CLASS_FIRST_ENTRY_STANDING,readEntryStanding} from "./continuousExecutionAuthorization";
import { pool,type PoolClient } from "@workspace/db";
import { verifyMonetaryFeeContract } from "./monetaryFeeContract";
import {
 parseReviewedApiSource, verifyReviewedApiFeeSourceStage, API_SOURCE_POLICY_VERSION, API_SOURCE_FORMULA_VERSION
} from "./apiFeeSourceStage";
/** Only exact local error identity and its validated order ID prove that this
 * fee fence stopped before invoking the underlying transport. No public error
 * property, message, cause, or copied diagnostics can grant this provenance. */
const localFeeRefusals=new WeakMap<Error,string>();
export function isReviewedApiFeeWireRefusal(error:unknown,clientOrderId:string):boolean {
 return typeof clientOrderId==="string"&&error instanceof Error&&
  localFeeRefusals.has(error)&&localFeeRefusals.get(error)===clientOrderId;
}
/**
 * Last exact-market API-source fee fence for the alternative PDF-free source.
 * Runs WITH a DB transaction and row-share locks until the signed exchange
 * POST returns. New exposure is explicitly paused: reduce-only IOC exits
 * require current independent source reviews, owner consent, fee model and
 * fresh exact-market API metadata. This is not a trading activation toggle.
 */
/** Recheck durable account/exchange signer and global controls while row locks
 * remain held through the single signed POST. Never trust worker startup state
 * as the last authorization when an operator can STOP or revoke credentials. */
const accountFence=(classFirst:boolean)=>`
 SELECT a.id
 FROM v13_production_account a
 JOIN v13_live_money_policy p ON p.id=a.policy_id
   AND p.execution_account_id=a.id
 JOIN live_execution_config live ON live.id='singleton'
 JOIN private.kalshi_account_worker_lease lease
   ON lease.execution_account_id=a.id AND lease.owner_user_id=a.owner_user_id
   AND lease.financial_account_id=a.kalshi_connection_id
   AND lease.credential_fingerprint=a.key_fingerprint
 JOIN private.kalshi_connection_credentials c
   ON c.owner_user_id=a.owner_user_id
   AND c.financial_account_id=a.kalshi_connection_id
   AND c.key_fingerprint=a.key_fingerprint
 WHERE a.owner_user_id=$1::uuid AND a.id=$2
   ${classFirst?`AND standing.enrolled AND standing.allowed AND p.entry_limit_source='${CLASS_IOC_V2}'`:""}
   AND a.subaccount=1 AND a.exchange_index=2
   AND a.commissioned=true AND a.execution_enabled=true
   AND a.kill_switch=false AND a.cash_precision_verified=true
   AND a.blocked_reason IS NULL
   AND a.key_fingerprint=$3
   AND p.policy_hash=$4 AND p.state='APPROVED'
   AND p.fee_source_url=$5
   AND p.fee_policy_version='${API_SOURCE_POLICY_VERSION}'
   AND p.fee_formula_version='${API_SOURCE_FORMULA_VERSION}'
   AND live.live_execution_enabled=true AND live.manual_kill_switch=false
   AND c.role='restricted_execution'
   AND c.revoked_at IS NULL AND c.verified_at IS NOT NULL
   AND c.verification_reason='credential_verified'
   AND lease.state='owned' AND lease.account_kill=false
   AND lease.fencing_token=$6::bigint AND lease.holder_id=$7
   AND lease.heartbeat_at>now()-interval '30 seconds'
   -- An entry/increase needs BOTH independently reviewed executable EXIT code
   -- and this account owner's separately authenticated exact-SHA release.
   -- Neither the checkbox nor any client-provided reduce_only flag grants it.
   AND (NOT $8::boolean OR (a.reconciled_at<=now() AND a.reconciled_at>now()-interval '15 minutes' AND a.cash_micros>=a.reserved_micros
      AND EXISTS (SELECT 1 FROM public.strata_configured_stake s WHERE s.execution_account_id=a.id AND s.configured_stake_cents=p.max_entry_stake_cents AND s.risk_capital_cents=p.capital_limit_cents FOR SHARE)
      AND p.max_entry_stake_cents BETWEEN 500 AND 2500000
      AND p.max_entry_all_in_cents>=p.max_entry_stake_cents
      AND p.max_entry_all_in_cents<=p.capital_limit_cents
      AND a.cash_micros-a.reserved_micros>=p.max_entry_all_in_cents::bigint*10000 AND
      EXISTS (
        SELECT 1 FROM private.strata_owner_sha_approvals oa
        WHERE oa.owner_user_id=a.owner_user_id
          AND oa.execution_account_id=a.id
          AND oa.release_commit_sha=$9 AND oa.revoked_at IS NULL
      )
      AND (${classFirst?"standing.allowed":"$10::boolean"} OR EXISTS (
        SELECT 1 FROM private.strata_protective_exit_release x
        WHERE x.release_commit_sha=$9 AND x.state='approved'
          AND x.revoked_at IS NULL AND x.created_at<=now()
          AND x.expires_at>now()+interval '20 minutes'
          AND x.independent_reviewer_id<>a.owner_user_id
          AND x.operator_approver_id<>x.independent_reviewer_id
        FOR SHARE OF x
      ))
   ))
 FOR SHARE OF a,p,live,c,lease
`;
export const FINAL_REVIEWED_API_ACCOUNT_FENCE_SQL=accountFence(false);
// Isolated V2 first entries only. All history and eligibility locks are
// obtained in the same transaction and before the dependent account fence.
// The outer query checks cardinality; missing/revoked history cannot be
// mistaken for an eligible grant. Native recross keeps sequential reads.
const CLASS_WIRE_SQL=`WITH standing AS MATERIALIZED (
 ${CLASS_FIRST_ENTRY_STANDING}
) SELECT standing.enrolled,standing.allowed,account.id
 FROM standing LEFT JOIN LATERAL (
   ${accountFence(true)}
 ) account ON true`;
export function createGuardedReviewedApiFeeFetch(
 ownerUserId:string,executionAccountId:string,sourceUrl:string,transport:typeof fetch,
 expectedPolicyHash:string,expectedSignerFingerprint:string,
 expectedFencingToken:number,expectedLeaseHolderId:string,
 deps:{connect?:()=>ReturnType<typeof pool.connect>;
   borrowTransaction?:()=>Pick<PoolClient,"query">|null;
   consumePublicMetadata?:(clientOrderId:string,market:string)=>PrefetchedPublicMetadata|undefined;
   verify?:typeof verifyReviewedApiFeeSourceStage;
   verifyMonetary?:typeof verifyMonetaryFeeContract}={},
):typeof fetch {
 if(!parseReviewedApiSource(sourceUrl))
  throw new Error("reviewed_api_source_url_invalid");
 if(!executionAccountId || !/^[a-f0-9]{64}$/i.test(expectedPolicyHash) ||
    !/^[a-f0-9]{64}$/i.test(expectedSignerFingerprint) ||
    !Number.isSafeInteger(expectedFencingToken) || expectedFencingToken<=0 ||
    !expectedLeaseHolderId || expectedLeaseHolderId.length>200)
  throw new Error("reviewed_api_account_identity_missing");
 return async (request,init)=>{
  // Fetch accepts Request objects and normalizes method case. A POST must
  // never bypass the fee/order fence through a non-string input or 'post'.
  const rawMethod=init?.method ??
    (request instanceof Request ? request.method : "GET");
  const method=rawMethod.toUpperCase();
  if(method!=="POST"){
    if(!["GET","HEAD","DELETE"].includes(method))
      throw new Error("api_fee_unsupported_exchange_method");
    // Even read-only Kalshi calls can carry a live API signature. Never pass
    // those headers to user-provided, redirecting, or non-Kalshi URLs.
    // URL parsing normalizes ports, credentials and encoded path components.
    let parsed:URL;
    try{
      parsed=new URL(request instanceof Request ? request.url :
        typeof request==="string" ? request : request.toString());
    }catch{throw new Error("api_fee_unexpected_read_endpoint");}
    if(parsed.origin!=="https://external-api.kalshi.com" ||
       parsed.username!=="" || parsed.password!=="" ||
       !/^\/trade-api\/v2\/(?:portfolio|historical|markets|events|series|exchange)(?:\/|$)/.test(parsed.pathname) ||
       /%2f|%5c|%2e|\\\\|\/\//i.test(parsed.pathname))
      throw new Error("api_fee_unexpected_read_endpoint");
    if(method==="DELETE"){
      // Permit safety cancellations only at documented order-ID endpoints.
      if(!/^\/trade-api\/v2\/portfolio\/(?:orders|events\/orders)\/[A-Za-z0-9_-]+$/.test(parsed.pathname))
        throw new Error("api_fee_unexpected_cancel_endpoint");
    }
    // Signed request headers must never follow a provider redirect onto a
    // different origin, even when the caller used Request.redirect="follow".
    return transport(request,{...init,redirect:"error"});
  }
  if(init?.method!=="POST" || typeof request!=="string" ||
     request!=="https://external-api.kalshi.com/trade-api/v2/portfolio/events/orders"||
     typeof init.body!=="string")
    throw new Error("api_fee_unexpected_order_endpoint");
  let order:Record<string,unknown>;
  try{
   const raw=JSON.parse(init.body);
   if(!raw||typeof raw!=="object"||Array.isArray(raw))
    throw Error("invalid");
   order=raw as Record<string,unknown>;
  }catch{throw new Error("api_fee_order_body_invalid");}
  const ticker=order.ticker;
  if(typeof ticker!=="string" || !/^KXBTC15M-[A-Za-z0-9-]+$/.test(ticker) ||
     order.subaccount!==1 || order.exchange_index!==2)
    throw new Error("api_fee_order_scope_invalid");
  // A new entry is possible ONLY when exact deployed SHA, signed protective
  // EXIT capability, owner SHA authorization, and fresh Kalshi/readiness
  // evidence are independently present. This is not a browser bypass.
  if (order.reduce_only!==true && order.reduce_only!==false)
    throw new Error("api_fee_reduce_only_indicator_invalid");
  const isEntry=order.reduce_only===false;
  const deployedSha=process.env.RAILWAY_GIT_COMMIT_SHA;
  if(isEntry && (process.env.STRATA_PROTECTIVE_EXIT_SIGNED_RELEASE!=="true" ||
     process.env.NODE_ENV!=="production" ||
     !/^[a-f0-9]{40}$/.test(deployedSha??"")))
    throw new Error("api_fee_source_new_entry_blocked_pending_exit_validation");
  if(order.time_in_force!=="immediate_or_cancel"||
     order.self_trade_prevention_type!=="taker_at_cross"||
     order.post_only!==false || order.expiration_time!==undefined ||
     typeof order.client_order_id!=="string" ||
     !/^v13p-[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(order.client_order_id) ||
     (order.side!=="bid"&&order.side!=="ask") ||
     typeof order.count!=="string"||!/^[0-9]{1,9}\.[0-9]{2}$/.test(order.count) ||
     Number(order.count)<=0 ||
     typeof order.price!=="string"||!/^0\.[0-9]{4}$/.test(order.price) ||
     Number(order.price)<=0)
    throw new Error("api_fee_order_shape_unverified");
  const clientOrderId=order.client_order_id;
  let transportInvoked=false;
  try{
  const borrowed=deps.borrowTransaction?.()??null;
  if(deps.borrowTransaction&&!borrowed)throw new Error('api_fee_final_executor_transaction_required');
  const connection=borrowed?null:await(deps.connect?.()??pool.connect());
  const client=borrowed??connection!;
  let committed=false;
  try{
   if(connection){
    await client.query("BEGIN");
    await client.query("SET LOCAL lock_timeout='1000ms'");
    await client.query("SET LOCAL statement_timeout='15000ms'");
   }
   const combined=!!borrowed&&isEntry&&classWireReads(ownerUserId,executionAccountId,deployedSha!,expectedPolicyHash);
   const standing=isEntry&&!combined?await withFeeAuthorityTimingPurpose("WIRE_FEE",()=>
     readEntryStanding(client,ownerUserId,executionAccountId,deployedSha!)):null;
   const standingMode=standing?.enrolled===true,standingAllowed=standing?.allowed===true;
   if(standingMode&&!standingAllowed)throw new Error('standing_final_fee_wire_authority_closed');
   let finalAccount:{rows:Record<string,unknown>[]};
   const accountDone=withFeeAuthorityTimingPurpose("WIRE_FEE",()=>beginFeeAuthorityTiming("final_account_fence_query"));let accountOk=false;
   try{
     const parameters=[ownerUserId,executionAccountId,expectedSignerFingerprint,expectedPolicyHash,sourceUrl,
       expectedFencingToken,expectedLeaseHolderId,isEntry,isEntry?deployedSha:null];
     if(combined){
       finalAccount=await client.query(CLASS_WIRE_SQL,parameters);
       const r=finalAccount.rows[0];
       if(finalAccount.rows.length!==1||!r||typeof r.enrolled!=="boolean"||typeof r.allowed!=="boolean"||
           !r.enrolled||!r.allowed)throw Error("standing_final_fee_wire_authority_closed");
       if(r.id!==executionAccountId)throw Error("api_fee_final_entry_exit_release_owner_or_account_closed");
     }else finalAccount=await client.query(FINAL_REVIEWED_API_ACCOUNT_FENCE_SQL,[...parameters,standingAllowed]);
     accountOk=true;
   }finally{accountDone(accountOk?"fulfilled":"rejected");}
   if(finalAccount.rows.length!==1)
    throw new Error(isEntry?
     "api_fee_final_entry_exit_release_owner_or_account_closed":
     "api_fee_final_account_signer_or_kill_closed");
   // A signed reviewed-API fee source is itself the independently reviewed
   // monetary model for this market. Requiring a separate PDF fetch here
   // makes the approved PDF-free alternative impossible during HTTP 429.
   // Preserve the additional verifier for explicit test/legacy callers.
   if(deps.verifyMonetary){
    const monetary=await deps.verifyMonetary("ORDER_ENTRY",ticker);
    if(!monetary.ok || monetary.marketTicker!==ticker)
     throw new Error("api_fee_final_order_monetary_source_closed");
   }
   const publicMetadata=isEntry?deps.consumePublicMetadata?.(clientOrderId,ticker):undefined;
   const checked=await withFeeAuthorityTimingPurpose("WIRE_FEE",()=>(deps.verify??verifyReviewedApiFeeSourceStage)(
    ownerUserId,"ORDER_ENTRY",sourceUrl,ticker,{db:client,...(publicMetadata?{probe:(fetchImpl:typeof fetch,clock:()=>number,exactMarket?:string)=>probeCurrentKalshiFeeApi(fetchImpl,clock,exactMarket,publicMetadata.read,publicMetadata.capture)}:{})}));
   if(!checked.ok || checked.identity.marketTicker!==ticker ||
      checked.identity.sourceUrl!==sourceUrl ||
      checked.identity.feePolicyVersion!==API_SOURCE_POLICY_VERSION ||
      checked.identity.formulaVersion!==API_SOURCE_FORMULA_VERSION ||
      !/^[a-f0-9]{64}$/.test(checked.identity.digest))
    throw annotateFeeFailure(new Error("api_fee_final_order_grant_or_market_closed"),
      {phase:"authorization",reason:"api_fee_source_identity_mismatch"},checked);
   // Flip synchronously before calling: even a synchronous transport throw
   // may follow acceptance. Never infer non-submission from its text/type.
   transportInvoked=true;
   const response=await transport(request,init);
   if(connection)await client.query("COMMIT");committed=true;
   return response;
  }finally{
   if(connection){if(!committed){try{await connection.query("ROLLBACK");}catch{}}
    connection.release();}
  }
  }catch(error){
   if(error instanceof Error){
    // A transport can rethrow a previously captured local error. Its earlier
    // provenance must not release this now-ambiguous submission's reservation.
    localFeeRefusals.delete(error);
    if(!transportInvoked){
     const refusal=new Error(error.message,{cause:error});
     const diagnostic=getFeeFailureDiagnostics(error);
     if(diagnostic)annotateFeeFailure(refusal,{phase:diagnostic.phase,reason:diagnostic.reason},error);
     localFeeRefusals.set(refusal,clientOrderId);
     throw refusal;
    }
   }
   throw error;
  }
 };
}
