import {recoverUnknownForArm,armUnknownResult,accountingReadyForArm,type ArmUnknownRecoveryResult} from './ownerArmUnknownRecovery';
import {fenceOwnerUnknownForAccounting,verifiedAccountingAttemptClaim} from './ownerUnknownRecoveryFence';
import {createHeldUnknownAccountingRecovery} from './ownerUnknownRecoveryHeld';
import {unresolvedEconomicExposureSQL} from './economicExitDischargeScope';
import {OWNER_UNKNOWN_ACCOUNTING_CONFIRMATION,ownerUnknownEvidenceDigest} from './ownerUnknownRecoveryPlan';

export const OWNER_UNKNOWN_PROTECTION_ACKNOWLEDGMENT =
 'I_UNDERSTAND_KILL_HALTS_PROTECTIVE_AUTOMATION_AND_DOES_NOT_CANCEL_OR_LIQUIDATE';
export const OWNER_UNKNOWN_NEW_ATTEMPT_CONFIRMATION = 'I_AUTHORIZE_ONE_NEW_ACCOUNTING_ATTEMPT_AND_KEEP_EXECUTION_KILLED';
export type UnknownRecoveryDependencies = Parameters<typeof createHeldUnknownAccountingRecovery>[0];
type Body = Record<string, unknown>;
const uuid = (x: unknown): x is string => typeof x === 'string' &&
 /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(x);
const fail = (reason: string) => ({ok:false,reason,ordersSubmitted:false,workerStarted:false,
 tradingAuthorized:false,riskFreezeCleared:false,accountingCommitted:false});
function fields(body: unknown, allowed: string[]): body is Body {
 return !!body && typeof body === 'object' && !Array.isArray(body) &&
  Object.keys(body).length === allowed.length && Object.keys(body).every(k => allowed.includes(k));
}
/** Trusted server composition only. No ambient DB, signer, provider or supervisor.
 * The owner comes exclusively from verified AAL2 middleware, never the body.
 * Separate legacy actions and the explicit Dashboard coordinator share these
 * same native guards. No uncertain request is automatically retried.
 */
export function createOwnerUnknownRecoveryService(deps: UnknownRecoveryDependencies) {
 const recover = createHeldUnknownAccountingRecovery(deps);
 const service = {
  /**
   * Read-only owner-scoped discovery. A customer must not need an internal
   * database UUID to locate their own held UNKNOWN entry. Discovery alone is
   * never proof of no fill, no-send, terminal settlement or release authority.
   * This method does not access a signer, provider or any financial writer.
   */
  async candidates(ownerId: string) {
   const empty = {version:'OWNER_UNKNOWN_ENTRY_CANDIDATES_V1' as const,
    readOnly:true as const,ordersSubmitted:false as const,workerStarted:false as const,
    tradingAuthorized:false as const,riskFreezeCleared:false as const};
   if (!uuid(ownerId)) return {...empty,ok:false as const,
    reason:'unknown_accounting_owner_unverified',candidates:[]};
   try {
    const rows=await deps.db.query(`SELECT i.id::text AS intent_id,i.market,i.side,
      i.reserved_micros::text AS reserved_micros,i.created_at
      FROM public.v13_production_intent i
      JOIN public.v13_production_account a ON a.id=i.account_id
      WHERE a.owner_user_id=$1::uuid AND a.subaccount=1 AND a.exchange_index=2
        AND i.kind='ENTRY' AND i.state='UNKNOWN' AND i.terminal IS NOT TRUE
        AND i.reserved_micros>0
      ORDER BY i.created_at DESC,i.id LIMIT 6`,[ownerId]);
    // More than five candidates is an ambiguous review, not a reason to
    // guess an old entry or silently skip a live obligation.
    if (rows.rows.length>5) return {...empty,ok:false as const,
      reason:'unknown_accounting_candidates_ambiguous',candidates:[]};
    const candidates=rows.rows.map((r)=>{
      const id=String(r.intent_id),market=String(r.market),side=String(r.side);
      const reserve=String(r.reserved_micros);
      const when=r.created_at instanceof Date?r.created_at.toISOString():String(r.created_at);
      if(!uuid(id)||!/^[A-Z0-9-]{8,100}$/.test(market)||
         !['YES','NO'].includes(side)||!/^[1-9][0-9]{0,17}$/.test(reserve)||
         typeof when!=='string'||!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(when)||!Number.isFinite(Date.parse(when))||new Date(when).toISOString()!==when) throw Error('invalid_recovery_candidate');
      return {intentId:id,market,side,reservedMicros:reserve,createdAt:when};
    });
    return {...empty,ok:true as const,candidates};
   } catch {
    return {...empty,ok:false as const,reason:'unknown_accounting_candidates_unavailable',candidates:[]};
   }
  },
  async fence(ownerId: string, body: unknown) {
   if (!uuid(ownerId) || !fields(body, ['targetIntentId','confirmation','protectiveAutomationAcknowledgment']) ||
    !uuid(body.targetIntentId) || body.confirmation !== OWNER_UNKNOWN_ACCOUNTING_CONFIRMATION ||
    body.protectiveAutomationAcknowledgment !== OWNER_UNKNOWN_PROTECTION_ACKNOWLEDGMENT)
    return fail('recovery_exact_fence_confirmation_required');
   return fenceOwnerUnknownForAccounting({ownerId,targetIntentId:body.targetIntentId,
    confirmation:body.confirmation},deps);
  },
  async successorFence(ownerId: string, body: unknown) {
   if (!uuid(ownerId)||!fields(body,['targetIntentId','priorFenceReceiptId','confirmation','protectiveAutomationAcknowledgment'])||
    !uuid(body.targetIntentId)||!uuid(body.priorFenceReceiptId)||
    body.confirmation!==OWNER_UNKNOWN_NEW_ATTEMPT_CONFIRMATION||
    body.protectiveAutomationAcknowledgment!==OWNER_UNKNOWN_PROTECTION_ACKNOWLEDGMENT)
    return fail('recovery_exact_successor_confirmation_required');
   return fenceOwnerUnknownForAccounting({ownerId,targetIntentId:body.targetIntentId,
    priorFenceReceiptId:body.priorFenceReceiptId,confirmation:OWNER_UNKNOWN_ACCOUNTING_CONFIRMATION},deps);
  },
  async reconcile(ownerId: string, body: unknown) {
   if (!uuid(ownerId) || !fields(body, ['targetIntentId','fenceReceiptId','confirmation']) ||
    !uuid(body.targetIntentId) || !uuid(body.fenceReceiptId) ||
    body.confirmation !== OWNER_UNKNOWN_ACCOUNTING_CONFIRMATION)
    return fail('recovery_exact_accounting_confirmation_required');
   return recover({ownerId,targetIntentId:body.targetIntentId,fenceReceiptId:body.fenceReceiptId,
    confirmation:body.confirmation});
  },
  async receipt(ownerId: string, receiptId: string) {
   if (!uuid(ownerId) || !uuid(receiptId)) return fail('recovery_receipt_identity_invalid');
   try {
    // One statement observes the committed receipt and present state in the same
    // MVCC snapshot. Absence is NOT proof that an uncertain transaction aborted.
    const result = await deps.db.query(`SELECT o.id,o.account_id,o.kind,o.payload,o.digest,o.observed_at,
     a.owner_user_id::text,a.revision::text,a.reserved_micros::text,a.kill_switch,a.execution_enabled,
     w.state AS lease_state,w.account_kill,w.arm_requested,w.fencing_token::text,
     i.id AS target_intent_id,i.state AS intent_state,i.terminal AS intent_terminal,
     i.reserved_micros::text AS intent_reserved_micros,
     claim.payload AS claim_payload,claim.digest AS claim_digest,
     NOT EXISTS(SELECT 1 FROM public.v13_production_observation done
      WHERE done.account_id=a.id AND done.kind='OWNER_UNKNOWN_ACCOUNTING_RECONCILIATION'
       AND done.payload->>'targetIntentId'=i.id::text) AS no_committed_recovery,
     NOT EXISTS(SELECT 1 FROM public.v13_production_position p WHERE p.account_id=a.id
      AND p.quantity_hundredths<>0) AS local_positions_flat,
     NOT EXISTS(SELECT 1 FROM public.v13_production_intent j WHERE j.account_id=a.id
      AND (j.reserved_micros<>0 OR ((NOT j.terminal OR j.state IN ('PREPARED','DISPATCHED','UNKNOWN'))
       ${unresolvedEconomicExposureSQL('j.account_id','j.client_order_id','j.kind')}))) AS local_history_terminal
     FROM public.v13_production_observation o
     JOIN public.v13_production_account a ON a.id=o.account_id AND a.owner_user_id=$1::uuid
     JOIN private.kalshi_account_worker_lease w ON w.execution_account_id=a.id AND w.owner_user_id=a.owner_user_id
     JOIN public.v13_production_intent i ON i.account_id=a.id AND i.id=o.payload->>'targetIntentId'
     LEFT JOIN public.v13_production_observation claim ON claim.account_id=a.id
      AND claim.id='unknown-accounting-attempt:'||o.id AND claim.kind='OWNER_UNKNOWN_ACCOUNTING_ATTEMPT_STARTED'
     WHERE o.id=$2 AND o.kind IN ('OWNER_UNKNOWN_ACCOUNTING_KILL_FENCE','OWNER_UNKNOWN_ACCOUNTING_RECONCILIATION')`,
     [ownerId,receiptId]);
    if (result.rows.length !== 1) return {...fail('recovery_receipt_not_observed'),accountingCommitted:null,outcomeUnknown:true,retryAuthorized:false};
    const r = result.rows[0]!, p = r.payload as Body;
    if (!p || typeof p !== 'object' || Array.isArray(p) || ownerUnknownEvidenceDigest(p) !== r.digest ||
     p.ownerId !== ownerId || p.accountId !== r.account_id || p.targetIntentId !== r.target_intent_id ||
     p.tradingAuthorized !== false) return {...fail('recovery_receipt_binding_invalid'),accountingCommitted:null,outcomeUnknown:true,retryAuthorized:false};
    const accounting = r.kind === 'OWNER_UNKNOWN_ACCOUNTING_RECONCILIATION';
    const uint = (v: unknown): v is string => typeof v === 'string' && /^(0|[1-9][0-9]{0,18})$/.test(v);
    const digest = (v: unknown) => typeof v === 'string' && /^[a-f0-9]{64}$/.test(v);
    const validPayload = accounting
     ? fields(p,['ownerId','accountId','targetIntentId','killReceiptId','priorRevision','fencingToken',
        'holdDigest','historyDigest','snapshotDigest','observedAtMs','tradingAuthorized','riskFreezeCleared']) &&
       uuid(p.killReceiptId) && uint(p.priorRevision) && uint(p.fencingToken) &&
       [p.holdDigest,p.historyDigest,p.snapshotDigest].every(digest) &&
       typeof p.observedAtMs === 'number' && Number.isSafeInteger(p.observedAtMs) && p.observedAtMs > 0 &&
       p.observedAtMs <= 8640000000000000 && p.riskFreezeCleared === false
     : fields(p,['ownerId','accountId','targetIntentId','priorToken','nextToken','priorRevision','nextRevision',
        'financialStateChanged','tradingAuthorized',...(p.attemptClaimRequired===undefined?[]:['attemptClaimRequired']),...(p.supersedesFenceReceiptId===undefined?[]:['supersedesFenceReceiptId'])]) &&
       (p.attemptClaimRequired===undefined||p.attemptClaimRequired===true) &&
       (p.supersedesFenceReceiptId===undefined||p.attemptClaimRequired===true&&uuid(p.supersedesFenceReceiptId)) &&
       uint(p.priorToken) && uint(p.nextToken) && BigInt(p.nextToken) === BigInt(p.priorToken)+1n &&
       uint(p.priorRevision) && uint(p.nextRevision) && BigInt(p.nextRevision) === BigInt(p.priorRevision)+1n &&
       p.financialStateChanged === false;
    if (!validPayload || r.id !== receiptId || r.owner_user_id !== ownerId || !uuid(r.target_intent_id))
     return {...fail('recovery_receipt_binding_invalid'),accountingCommitted:null,outcomeUnknown:true,retryAuthorized:false};
    const token = accounting ? p.fencingToken : p.nextToken;
    const expectedRevision = accounting ? (BigInt(p.priorRevision as string)+1n).toString() : p.nextRevision;
    const unchanged = r.revision === expectedRevision && r.fencing_token === token;
    const killed = r.kill_switch === true && r.execution_enabled === false && r.lease_state === 'killed' &&
     r.account_kill === true && r.arm_requested === false && deps.isScheduled(ownerId,String(r.account_id)) === false;
    const terminalFlat = r.intent_terminal === true && r.intent_reserved_micros === '0' &&
     r.reserved_micros === '0' && r.local_positions_flat === true && r.local_history_terminal === true;
    const fenceTargetUnresolved = r.intent_state === 'UNKNOWN' && r.intent_terminal === false &&
     uint(r.intent_reserved_micros) && BigInt(r.intent_reserved_micros)>0n;
    const currentVerified = unchanged && killed && (accounting ? terminalFlat : fenceTargetUnresolved);
    return {ok:currentVerified,reason:currentVerified ? 'recovery_committed_receipt_observed' :
      'recovery_receipt_current_state_changed',receiptId,accountId:r.account_id,
     targetIntentId:r.target_intent_id,receiptKind:r.kind,observedAt:r.observed_at,
     receiptCommitted:true,accountingCommitted:accounting,outcomeUnknown:false,retryAuthorized:false,
     ...(currentVerified&&!accounting?{
      ...(p.attemptClaimRequired!==true?{successorRequired:true as const}:{}),
      ...(uuid(p.supersedesFenceReceiptId)?{supersedesFenceReceiptId:p.supersedesFenceReceiptId}:{}),
      ...(uuid(p.supersedesFenceReceiptId)&&r.no_committed_recovery===true&&
       verifiedAccountingAttemptClaim({payload:r.claim_payload,digest:r.claim_digest},ownerId,String(r.account_id),
        String(r.target_intent_id),receiptId)?{freshFenceAvailable:true as const}:{}),
     }:{}),
     currentStateMatchesReceipt:unchanged,executionRemainsKilled:killed,
     localAccountingTerminalAndFlat:terminalFlat,ordersSubmitted:false,workerStarted:false,
     tradingAuthorized:false,riskFreezeCleared:false};
   } catch { return {...fail('recovery_receipt_read_unavailable'),accountingCommitted:null,outcomeUnknown:true,retryAuthorized:false}; }
  },
 };
 // Readback uses the same owner-bound receipt verifier and live supervisor.
 // No attempt can be restarted merely because its HTTP response was lost.
 const armRecoveryStatus=async(ownerId:string,targetIntentId:string):Promise<ArmUnknownRecoveryResult>=>{
  if(!uuid(ownerId)||!uuid(targetIntentId))return armUnknownResult('', 'arm_recovery_identity_invalid');
  try{
   const r=await deps.db.query(`SELECT o.id,o.kind FROM public.v13_production_observation o
    JOIN public.v13_production_account a ON a.id=o.account_id
    WHERE a.owner_user_id=$1::uuid AND a.subaccount=1 AND a.exchange_index=2
      AND o.payload->>'targetIntentId'=$2
      AND o.kind IN ('OWNER_UNKNOWN_ACCOUNTING_KILL_FENCE','OWNER_UNKNOWN_ACCOUNTING_RECONCILIATION')
    ORDER BY o.observed_at DESC,o.id DESC LIMIT 2`,[ownerId,targetIntentId]);
   if(!r.rows.length)return armUnknownResult(targetIntentId,'arm_recovery_not_started');
   const accounting=r.rows.find(x=>x.kind==='OWNER_UNKNOWN_ACCOUNTING_RECONCILIATION');
   const fence=r.rows.find(x=>x.kind==='OWNER_UNKNOWN_ACCOUNTING_KILL_FENCE');
   const fenceReceiptId=uuid(fence?.id)?fence.id:null;
   if(accounting&&uuid(accounting.id)){
    const proof=await service.receipt(ownerId,accounting.id);
    if(accountingReadyForArm(targetIntentId,accounting.id,proof))return armUnknownResult(targetIntentId,
     'arm_recovery_verified_requires_normal_arm',{ok:true,fenceReceiptId,receiptId:accounting.id,
      accountingCommitted:true,executionRemainsKilled:true,localAccountingTerminalAndFlat:true});
    return armUnknownResult(targetIntentId,'arm_recovery_accounting_readback_unverified',
     {fenceReceiptId,receiptId:accounting.id,accountingCommitted:null,outcomeUnknown:true});
   }
   return armUnknownResult(targetIntentId,'arm_recovery_existing_attempt_requires_receipt_review',
    {fenceReceiptId,accountingCommitted:null,outcomeUnknown:true});
  }catch{return armUnknownResult(targetIntentId,'arm_recovery_status_unavailable',{accountingCommitted:null,outcomeUnknown:true});}
 };
 return {...service,armRecoveryStatus,
  recoverForArm:(ownerId:string,body:unknown)=>recoverUnknownForArm(ownerId,body,{...service,status:armRecoveryStatus})};
}
export type OwnerUnknownRecoveryPort = ReturnType<typeof createOwnerUnknownRecoveryService>;
