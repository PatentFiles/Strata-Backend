import {OWNER_UNKNOWN_ACCOUNTING_CONFIRMATION} from './ownerUnknownRecoveryPlan';

/** One explicit owner confirmation covers fencing and accounting, never START.
 * Every monetary decision still belongs to the existing signed-history ledger.
 * This coordinator has no signer, order transport, SQL writer or retry loop. */
export const OWNER_ARM_UNKNOWN_RECOVERY_CONFIRMATION='RECOVER_MY_STOPPED_UNKNOWN_ENTRY_THEN_PREPARE_ARM_V1';
export const ARM_RECOVERY_PROTECTION_ACK='I_UNDERSTAND_KILL_HALTS_PROTECTIVE_AUTOMATION_AND_DOES_NOT_CANCEL_OR_LIQUIDATE';
type Row=Record<string,unknown>;
export type ArmUnknownRecoveryResult={
 version:'OWNER_ARM_UNKNOWN_RECOVERY_V1';ok:boolean;reason:string;targetIntentId:string;
 fenceReceiptId:string|null;receiptId:string|null;accountingCommitted:boolean|null;
 executionRemainsKilled:boolean;localAccountingTerminalAndFlat:boolean;outcomeUnknown:boolean;
 ordersSubmitted:false;workerStarted:false;tradingAuthorized:false;retryAuthorized:false;
};
const uuid=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(v);
export function armUnknownResult(targetIntentId:string,reason:string,extra:Partial<ArmUnknownRecoveryResult>={}):ArmUnknownRecoveryResult{
 return {version:'OWNER_ARM_UNKNOWN_RECOVERY_V1',ok:false,reason,targetIntentId,
  fenceReceiptId:null,receiptId:null,accountingCommitted:false,executionRemainsKilled:false,
  localAccountingTerminalAndFlat:false,outcomeUnknown:false,...extra,
  ordersSubmitted:false,workerStarted:false,tradingAuthorized:false,retryAuthorized:false};
}
function unchangedReceipt(r:Row,target:string,id:string,accounting:boolean){
 return r.ok===true&&r.receiptId===id&&r.targetIntentId===target&&r.receiptCommitted===true&&
  r.currentStateMatchesReceipt===true&&r.executionRemainsKilled===true&&r.outcomeUnknown===false&&
  r.accountingCommitted===accounting&&r.ordersSubmitted===false&&r.workerStarted===false&&
  r.tradingAuthorized===false&&r.riskFreezeCleared===false&&
  r.receiptKind===(accounting?'OWNER_UNKNOWN_ACCOUNTING_RECONCILIATION':'OWNER_UNKNOWN_ACCOUNTING_KILL_FENCE')&&
  (accounting?r.localAccountingTerminalAndFlat===true:r.successorRequired!==true&&r.freshFenceAvailable!==true);
}
export function accountingReadyForArm(target:string,id:string,r:Row){
 return unchangedReceipt(r,target,id,true);
}
type Port={
 candidates(owner:string):Promise<{ok:boolean;candidates:{intentId:string}[]}>;
 fence(owner:string,body:unknown):Promise<Row>;
 reconcile(owner:string,body:unknown):Promise<Row>;
 receipt(owner:string,id:string):Promise<Row>;
 status(owner:string,target:string):Promise<ArmUnknownRecoveryResult>;
};
const safeReason=(r:Row,fallback:string)=>typeof r.reason==='string'&&/^[a-z_]{1,120}$/.test(r.reason)?r.reason:fallback;
export async function recoverUnknownForArm(owner:string,body:unknown,port:Port):Promise<ArmUnknownRecoveryResult>{
 const b=body&&typeof body==='object'&&!Array.isArray(body)?body as Row:{};
 const target=uuid(b.targetIntentId)?b.targetIntentId:'';
 if(!uuid(owner)||!target||Object.keys(b).length!==3||
  !Object.keys(b).every(k=>['targetIntentId','confirmation','protectiveAutomationAcknowledgment'].includes(k))||
  b.confirmation!==OWNER_ARM_UNKNOWN_RECOVERY_CONFIRMATION||b.protectiveAutomationAcknowledgment!==ARM_RECOVERY_PROTECTION_ACK)
  return armUnknownResult(target,'arm_recovery_exact_owner_confirmation_required');
 let fenceReceiptId:string|null=null,receiptId:string|null=null,writeAttempted=false;
 try{
  // A committed recovery can be read back after a lost HTTP response. A prior
  // fence/attempt is never inferred to have rolled back and is never replayed.
  const current=await port.status(owner,target);
  if(current.reason!=='arm_recovery_not_started')return current;
  const found=await port.candidates(owner);
  if(!found.ok||found.candidates.length!==1||found.candidates[0]?.intentId!==target)
   return armUnknownResult(target,'arm_recovery_exact_single_unknown_entry_required');
  writeAttempted=true;
  const fence=await port.fence(owner,{targetIntentId:target,confirmation:OWNER_UNKNOWN_ACCOUNTING_CONFIRMATION,
   protectiveAutomationAcknowledgment:ARM_RECOVERY_PROTECTION_ACK});
  fenceReceiptId=uuid(fence.attemptId)?fence.attemptId:null;
  if(fence.ok!==true||!fenceReceiptId)return armUnknownResult(target,safeReason(fence,'arm_recovery_fence_unverified'),
   {fenceReceiptId,accountingCommitted:null,outcomeUnknown:fence.outcomeUnknown===true});
  const fenceProof=await port.receipt(owner,fenceReceiptId);
  if(!unchangedReceipt(fenceProof,target,fenceReceiptId,false))
   return armUnknownResult(target,'arm_recovery_fence_readback_unverified',{fenceReceiptId,accountingCommitted:null,outcomeUnknown:true});
  const accounting=await port.reconcile(owner,{targetIntentId:target,fenceReceiptId,confirmation:OWNER_UNKNOWN_ACCOUNTING_CONFIRMATION});
  receiptId=uuid(accounting.receiptId)?accounting.receiptId:null;
  if(accounting.ok!==true||accounting.accountingCommitted!==true||!receiptId)
   return armUnknownResult(target,safeReason(accounting,'arm_recovery_accounting_unverified'),
    {fenceReceiptId,receiptId,accountingCommitted:null,outcomeUnknown:accounting.outcomeUnknown===true});
  const proof=await port.receipt(owner,receiptId);
  if(!accountingReadyForArm(target,receiptId,proof))
   return armUnknownResult(target,'arm_recovery_accounting_readback_unverified',{fenceReceiptId,receiptId,accountingCommitted:null,outcomeUnknown:true});
  return armUnknownResult(target,'arm_recovery_verified_requires_normal_arm',{
   ok:true,fenceReceiptId,receiptId,accountingCommitted:true,executionRemainsKilled:true,localAccountingTerminalAndFlat:true});
 }catch{
  return armUnknownResult(target,'arm_recovery_outcome_unverified',{
   fenceReceiptId,receiptId,accountingCommitted:writeAttempted?null:false,outcomeUnknown:writeAttempted});
 }
}
