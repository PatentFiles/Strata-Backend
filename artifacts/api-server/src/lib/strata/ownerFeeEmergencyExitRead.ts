import {WARREN_BOT} from '../strategies/warrenBotIdentity';
import {AsyncLocalStorage} from "node:async_hooks";
import {boundedProtectiveStandaloneSelect} from "./protectivePreparationDeadline";
import {createHash} from "node:crypto";
import type {PostCommitProtectiveWindow} from "./ownedProtectiveFinancialIntent";
import {economicExitNotDischarged} from './economicExitDischargeScope';
import {pool} from "@workspace/db";
import {dedicatedSignerFingerprint} from "./commissioning";
import {getOwnedProductionKalshiJson,readOwnedKalshiFeeds} from "./personalExchangeRead";
import {readExactEmergencyFeeEvidence} from "./ownerFeeEmergencyExitMarket";
import {inspectEmergencyExitCandidate,type EmergencyExitOrder,
  type EmergencyExitDecision,type EmergencyExitEvidence} from "./ownerFeeEmergencyExit";

/**
 * Backend-only READ adapter. Owner must come from authenticated session,
 * key material from credential vault, never the request body. No POST, signing,
 * audit writes, worker start, or trading authorization can happen here.
 */
type DB={query(sql:string,params?:unknown[]):Promise<{rows:Record<string,unknown>[]}>};
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ACCOUNT_ID=/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/;
const yes=(x:unknown)=>x===true||x==="t"||x==="true";
const no=(x:unknown)=>x===false||x==="f"||x==="false";
const obj=(x:unknown):Record<string,unknown>|null=>
  x!==null&&typeof x==="object"&&!Array.isArray(x)?x as Record<string,unknown>:null;
const deny=(reason:string):EmergencyExitDecision=>({
  ok:false,reason,diagnosticEligible:false,
  tradingAuthorized:false,needsIndependentApproval:true,
});
type Material={keyId:string;privateKey:string};
type AdvisoryLease=Readonly<{holderId:string;fencingToken:number}>;
type Attempt={ownerId:string;accountId:string;orderHash:string;signer:string;holderId:string;
 fence:number;start:number;phase:"RESERVE"|"MARK"|"CONSUMED";
 pending?:ReturnType<typeof readExactEmergencyFeeEvidence>;markerStart?:number;markerPending?:ReturnType<typeof readExactEmergencyFeeEvidence>;
 capture?:object;warrenMarkerPrefetch?:boolean;markerProof?:Promise<EmergencyExitDecision>};
const attempts=new WeakMap<object,Attempt>();
const warrenAttempts=new WeakSet<object>();
export const isWarrenProtectiveAdvisory=(token:object|undefined)=>!!token&&warrenAttempts.has(token);
type PublicScope=Readonly<{ownerId:string;accountId:string;market:string;holderId:string;fence:number}>;
// Observation-only phase label. A label never carries fee bytes, an
// authenticated attempt, an approval or permission to send anything.
const advisoryPublicPhase=new AsyncLocalStorage<"RESERVE"|"MARK">();
export function currentProtectiveAdvisoryPublicPhase(){return advisoryPublicPhase.getStore();}
const readAdvisoryPublicFee=(phase:"RESERVE"|"MARK",ticker:string,signal?:AbortSignal)=>
  advisoryPublicPhase.run(phase,()=>readExactEmergencyFeeEvidence(ticker,undefined,undefined,signal));
const pendingAdvisoryReads=new WeakMap<object,ReturnType<typeof readExactEmergencyFeeEvidence>>();
const pendingMarkerProofs=new WeakMap<object,Promise<EmergencyExitDecision>>();
const captures=new WeakMap<object,{scope:PublicScope;start:number;pending:ReturnType<typeof readExactEmergencyFeeEvidence>}>();
/** Public read only. No authority or account database lookup occurs until the
 * tightly scoped worker has committed and checked the actual sealed request. */
export function beginProtectiveAdvisoryPublicRead(scope:PublicScope,signal?:AbortSignal):object{
 const token=Object.freeze({});
 if(UUID.test(scope.ownerId)&&ACCOUNT_ID.test(scope.accountId)&&
 /^KXBTC15M-[A-Za-z0-9-]+$/.test(scope.market)&&
 /^[A-Za-z0-9._:-]{1,128}$/.test(scope.holderId)&&Number.isSafeInteger(scope.fence)&&scope.fence>0){
  const start=performance.now(), pending=readAdvisoryPublicFee("RESERVE",scope.market,signal);
  captures.set(token,{scope:Object.freeze({...scope}),start,pending});
  pendingAdvisoryReads.set(token,pending);
  void pending.catch(()=>undefined);
 }
 return token;
}
export async function drainProtectiveAdvisoryPublicRead(token:object|undefined):Promise<void>{
 if(!token)return;
 const pending=pendingAdvisoryReads.get(token);pendingAdvisoryReads.delete(token);captures.delete(token);
 const marker=pendingMarkerProofs.get(token);pendingMarkerProofs.delete(token);
 await Promise.allSettled([...(pending?[pending]:[]),...(marker?[marker]:[])]);
}
const orderHash=(order:EmergencyExitOrder)=>createHash("sha256").update(JSON.stringify(order)).digest("hex");
export function createProtectiveFeeAdvisoryAttempt(
 ownerId:string,accountId:string,material:Material,order:EmergencyExitOrder,lease:AdvisoryLease,capture?:object,strategyId?:string,
):object{
 const token=Object.freeze({});
 const signer=dedicatedSignerFingerprint(material.keyId,material.privateKey);
 const prior=capture?captures.get(capture):undefined;
 if(capture){
  captures.delete(capture);
  if(!prior||prior.scope.ownerId!==ownerId||prior.scope.accountId!==accountId||
     prior.scope.market!==order.ticker||prior.scope.holderId!==lease.holderId||
     prior.scope.fence!==lease.fencingToken)return token;
 }
 if(signer&&UUID.test(ownerId)&&ACCOUNT_ID.test(accountId)&&
     /^KXBTC15M-[A-Za-z0-9-]+$/.test(String(order.ticker))&&order.reduce_only===true&&
     /^[A-Za-z0-9._:-]{1,128}$/.test(lease.holderId)&&
     Number.isSafeInteger(lease.fencingToken)&&lease.fencingToken>0){
  if(strategyId===WARREN_BOT)warrenAttempts.add(token);
 attempts.set(token,{ownerId,accountId,orderHash:orderHash(order),signer,
    holderId:lease.holderId,fence:lease.fencingToken,start:prior?.start??performance.now(),phase:"RESERVE",pending:prior?.pending,
    capture,warrenMarkerPrefetch:strategyId===WARREN_BOT});
 }
 return token;
}
export async function inspectProtectiveAdvisoryAttempt(
 token:object,stage:"RESERVE"|"MARK",ownerId:string,accountId:string,
 material:Material,order:EmergencyExitOrder,lease:AdvisoryLease,
 reserveDepth?:Readonly<{depthReady:Promise<void>;window:PostCommitProtectiveWindow}>,
):Promise<EmergencyExitDecision>{
 const a=attempts.get(token);
 if(!a||a.phase!==stage||a.ownerId!==ownerId||a.accountId!==accountId||
    a.holderId!==lease.holderId||a.fence!==lease.fencingToken||
    a.orderHash!==orderHash(order)||a.signer!==dedicatedSignerFingerprint(material.keyId,material.privateKey)){
  attempts.delete(token);return deny("emergency_exit_advisory_attempt_invalid");
 }
 a.phase=stage==="RESERVE"?"MARK":"CONSUMED";
 if(stage==="MARK")attempts.delete(token);
 // Each phase creates a separate signed account/history read and a separate
 // public fee observation. Never reuse RESERVE's financial evidence for MARK.
 const readPhase=(phase:"RESERVE"|"MARK",window?:typeof reserveDepth)=>
  inspectOwnedEmergencyExitRead(ownerId,accountId,material,order,{
   ...(window?{db:boundedProtectiveStandaloneSelect(window.window,pool)}:{}),
   readFeeds:(creds,observedAt)=>readOwnedKalshiFeeds(creds,observedAt,(...args)=>{
    args[5]=ownerId;return getOwnedProductionKalshiJson(...args);
   },{mode:"bounded_history_reads_v1",signal:window
     ?AbortSignal.any([AbortSignal.timeout(3000),window.window.signal]):AbortSignal.timeout(3000)}),
   requireCompleteHistory:true,readFees:async(ticker)=>{
    const timed=()=>performance.now()-(phase==="MARK"?a.markerStart??NaN:a.start);
    const invalid={ok:false as const,reason:"emergency_exit_advisory_expired"};
    if(!Number.isFinite(timed())||timed()<0||timed()>3000)return invalid;
    if(phase==="RESERVE"&&!a.pending)a.pending=readAdvisoryPublicFee("RESERVE",ticker,window?.window.signal);
    const pending=phase==="MARK"?a.markerPending:a.pending;
    if(!pending)return invalid;
    const fee=await pending;
    return timed()>=0&&timed()<=3000&&fee.ok&&fee.marketTicker===ticker?fee:invalid;
   }
  });
 if(stage==="MARK"&&a.markerProof){
  // The original MARK clock is never advanced on adoption. A slow reserve
  // transaction cannot turn old prefetched financial evidence into a new read.
  const current=()=>{const age=performance.now()-(a.markerStart??NaN);return Number.isFinite(age)&&age>=0&&age<=3000;};
  const before=current(),proof=await a.markerProof;
  return before&&current()?proof:deny("emergency_exit_advisory_expired");
 }
 let startMarkerWhenReady:(()=>void)|undefined;
 if(stage==="RESERVE"){
  const startMarker=()=>{
   reserveDepth?.window.check();
   a.markerStart=performance.now();
   a.markerPending=readAdvisoryPublicFee("MARK",String(order.ticker),reserveDepth?.window.signal);
   void a.markerPending.catch(()=>undefined);
   if(a.warrenMarkerPrefetch&&reserveDepth){
    // Warren only: two distinct read-only signed observations may run in
    // parallel after the financial EXIT is committed. Neither RESERVE nor
    // MARK changes an exchange position; all locked transitions still follow
    // the original serial order. No fields or timestamps are reused.
    // Actual MARK still requires its own committed matching PREPARED row,
    // exact lease/owner/order proof and fresh evidence. This grants no send.
    a.markerProof=readPhase("MARK").catch(()=>deny("emergency_exit_independent_reads_unavailable"));
    if(a.capture)pendingMarkerProofs.set(a.capture,a.markerProof);
   }
  };
  if(!reserveDepth||a.warrenMarkerPrefetch)startMarker();else startMarkerWhenReady=startMarker;
 }
 const proof=readPhase(stage,reserveDepth);
 if(reserveDepth&&startMarkerWhenReady)void Promise.all([reserveDepth.depthReady,proof])
  .then(([,result])=>{if(result.diagnosticEligible)startMarkerWhenReady?.();}).catch(()=>undefined);
 return proof;
}
export async function inspectOwnedEmergencyExitRead(
  ownerId:string,accountId:string,material:{keyId:string;privateKey:string},
  order:EmergencyExitOrder,
  deps:{db?:DB;readFeeds?:typeof readOwnedKalshiFeeds;
    readFees?:typeof readExactEmergencyFeeEvidence;
    signerFingerprint?:typeof dedicatedSignerFingerprint;now?:()=>number;requireCompleteHistory?:boolean}={},
):Promise<EmergencyExitDecision>{
  if(!UUID.test(ownerId)||!ACCOUNT_ID.test(accountId))return deny("emergency_exit_owner_invalid");
  const db:DB=deps.db??pool;
  const now=deps.now??Date.now,started=now();
  if(!Number.isSafeInteger(started)||started<=0)return deny("emergency_exit_clock_invalid");
  try{
    // One read-only MVCC snapshot; retain both original cardinality checks.
    // The locked reserve, marker and final dispatch checks still run separately.
    const gate=await db.query(`SELECT
      (SELECT COALESCE(jsonb_agg(to_jsonb(a)),'[]'::jsonb) FROM
       (SELECT owner_user_id,subaccount,exchange_index,execution_enabled,kill_switch,key_fingerprint,minimum_exit_micros::text AS minimum_exit_micros
        FROM public.v13_production_account WHERE id=$1::text AND owner_user_id=$2::uuid LIMIT 2) a) AS accounts,
      (SELECT COALESCE(jsonb_agg(to_jsonb(g)),'[]'::jsonb) FROM
       (SELECT live_execution_enabled,manual_kill_switch FROM public.live_execution_config WHERE id='singleton' LIMIT 2) g) AS globals`,
      [accountId,ownerId]);
    const accounts=gate.rows[0]?.accounts,globals=gate.rows[0]?.globals;
    if(gate.rows.length!==1||!Array.isArray(accounts)||accounts.length!==1||!Array.isArray(globals)||globals.length!==1)
      return deny("emergency_exit_authenticated_pair_unverified");
    // JSONB numeric data must not be used for precise bigint values.
    // minimum_exit_micros is checked against the narrow valid floor range by inspectEmergencyExitCandidate.
    const a=obj(accounts[0]),g=obj(globals[0]);
    if(!a||!g)return deny("emergency_exit_authenticated_pair_unverified");
    const signer=(deps.signerFingerprint??dedicatedSignerFingerprint)(material.keyId,material.privateKey);
    if(String(a.owner_user_id)!==ownerId||Number(a.subaccount)!==1||
       Number(a.exchange_index)!==2||!signer||signer!==a.key_fingerprint)
      return deny("emergency_exit_authenticated_pair_unverified");
    if(!no(a.kill_switch)||!no(g.manual_kill_switch)||
       !yes(a.execution_enabled)||!yes(g.live_execution_enabled))
      return deny("emergency_exit_execution_gate_closed");
    // After the scoped account/kill gate, none of these read-only sources
    // depends on the output of the others. Keep a fresh invocation for each
    // reserve and marker advisory; drain all reads and keep fail-closed checks.
    const feedsRead=Promise.resolve().then(()=>(deps.readFeeds??readOwnedKalshiFeeds)(material,started));
    const feesRead=Promise.resolve().then(()=>(deps.readFees??readExactEmergencyFeeEvidence)(String(order.ticker??""),now));
    const unknownRead=Promise.resolve().then(()=>db.query(
      "SELECT count(*)::integer AS n FROM public.v13_production_intent WHERE account_id=$1::text AND state IN ('DISPATCHED','UNKNOWN')"+economicExitNotDischarged("account_id","client_order_id"),
      [accountId]));
    const [feedsResult,feesResult,unknownResult]=await Promise.allSettled([feedsRead,feesRead,unknownRead]);
    if(feedsResult.status==="rejected")return deny("emergency_exit_independent_reads_unavailable");
    const feeds=feedsResult.value;
    if(!feeds.ok)return deny(feeds.reason);
    if(deps.requireCompleteHistory&&feeds.historicalCoverageComplete!==true)return deny("emergency_exit_history_incomplete");
    const positions=feeds.positions.map(obj);
    if(positions.some(p=>!p))return deny("emergency_exit_live_position_unverified");
    const matching=positions.filter(p=>p?.ticker===order.ticker);
    if(matching.length!==1)return deny("emergency_exit_live_position_unverified");
    const positionFp=matching[0]?.position_fp??matching[0]?.position;
    if(typeof positionFp!=="string")return deny("emergency_exit_live_position_unverified");
    let resting=0;
    for(const raw of feeds.orders){
      const row=obj(raw),status=row?.status;
      if(typeof status!=="string"||
         !["executed","canceled","cancelled","resting","pending"].includes(status))
        return deny("emergency_exit_orders_unreconciled");
      if(status==="resting"||status==="pending")resting++;
    }
    if(unknownResult.status==="rejected")return deny("emergency_exit_independent_reads_unavailable");
    const unknown=unknownResult.value;
    // Postgres count(*)::integer should be a real integer. Number(null)=0
    // would silently treat missing/unreadable reconciliation evidence as clear.
    const pending=unknown.rows[0]?.n;
    if(unknown.rows.length!==1||typeof pending!=="number"||
       !Number.isSafeInteger(pending)||pending<0)
      return deny("emergency_exit_orders_unreconciled");
    if(feesResult.status==="rejected")return deny("emergency_exit_independent_reads_unavailable");
    const fee=feesResult.value;
    // No inferred marketOpen, no list-first market, no synthetic fee provenance.
    const evidence:EmergencyExitEvidence={
      authenticatedOwnerId:ownerId,accountOwnerId:ownerId,
      accountSubaccount:1,accountExchangeIndex:2,signerVerified:true,
      minimumExitMicros:Number(a.minimum_exit_micros),
      globalKillActive:false,accountKillActive:false,executionEnabled:true,
      positionsComplete:true,positionMarket:String(matching[0]!.ticker),
      positionFp,positionsObservedAtMs:feeds.observedAtMs,
      restingOrderCount:resting,uncertainOrderCount:pending,
      kalshiFee:fee.ok&&fee.marketOpen===true&&fee.marketTicker===order.ticker?
        {source:"kalshi_live_api",market:fee.marketTicker,
         fingerprint:fee.fingerprint,observedAtMs:fee.observedAtMs,
         feeType:"quadratic",feeMultiplier:1,
         noUnverifiedOverridesOrChanges:true,marketOpen:fee.marketOpen}:null,
    };
    return inspectEmergencyExitCandidate(ownerId,order,evidence,now());
  }catch{return deny("emergency_exit_independent_reads_unavailable");}
}
