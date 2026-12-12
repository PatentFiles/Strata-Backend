import {approvedFromRow} from '../strata/approvedPolicyRow';
import {computeV13LiveMoneyPolicyHash} from '../v13LiveMoneyRisk';
import {digest} from '../v13-production/types';

type Row=Record<string,unknown>;
type Query={query(sql:string,args?:unknown[]):Promise<{rows:Row[]}>};
type Scope={owner:string;account:string;policyId:string;policyHash:string;selectedPolicyHash:string};
const record=(v:unknown):v is Row=>!!v&&typeof v==='object'&&!Array.isArray(v);
const CONFIRM='I_APPROVE_MY_OWN_STAKE_RISK_POLICY_REVISION';
const immutableBotTerms=['strategyVersion','strategyParameterSetId','strategyParameterHash',
 'entryPolicyVersion','requireFullDepth','entryTimeInForce','entryLimitSource','maxOpenPositions'] as const;

/** An explicit risk SAVE already records owner consent in the same transaction
 * as the versioned policy, stake and fee-model replacement. ARM may link the
 * SAME saved algorithm to that approved snapshot; it must not ask for that
 * consent twice or describe it as unchanged financial terms.
 *
 * This read-only proof grants no execution authority. Current SHA qualification,
 * fresh signed cash, fee revocation, STOP/exposure checks, revision fencing and
 * a separate START remain mandatory. Missing/ambiguous evidence fails closed.
 */
export async function hasRecordedOwnerPolicyApproval(db:Query,scope:Scope):Promise<boolean>{
 try{
  const rows=(await db.query(`SELECT to_jsonb(p) AS policy,to_jsonb(prev) AS previous_policy,
   to_jsonb(selected) AS selected_policy,a.fee_artifact_digest,
   c.configured_stake_cents,c.risk_preset_id,c.risk_preset_revision,c.risk_capital_cents,
   o.payload,o.digest
   FROM public.v13_production_account a
   JOIN public.v13_live_money_policy p ON p.id=a.policy_id AND p.execution_account_id=a.id
   JOIN public.v13_live_money_policy prev ON prev.id=p.supersedes_policy_id AND prev.execution_account_id=a.id
   JOIN public.v13_live_money_policy selected ON selected.execution_account_id=a.id AND selected.policy_hash=$5
   JOIN public.strata_configured_stake c ON c.execution_account_id=a.id
   JOIN public.v13_production_observation o ON o.account_id=a.id AND o.kind='OWNER_STAKE_POLICY_AMENDMENT'
    AND o.payload->>'newPolicyId'=p.id
   WHERE a.owner_user_id=$1::uuid AND a.id=$2 AND p.id=$3 AND p.policy_hash=$4
    AND p.state='APPROVED' AND p.created_by=$1::text AND p.approved_by=$1::text
    AND prev.created_by=$1::text AND prev.approved_by=$1::text
    AND selected.created_by=$1::text AND selected.approved_by=$1::text
   LIMIT 2`,[scope.owner,scope.account,scope.policyId,scope.policyHash,scope.selectedPolicyHash])).rows;
  if(rows.length!==1)return false;
  const r=rows[0]!;
  if(!record(r.policy)||!record(r.previous_policy)||!record(r.selected_policy)||!record(r.payload))return false;
  const p=approvedFromRow(r.policy),prev=approvedFromRow(r.previous_policy),selected=approvedFromRow(r.selected_policy);
  if(!p||!prev||!selected||r.policy.state!=='APPROVED'||r.previous_policy.state!=='REVOKED'||
     r.selected_policy.state!=='REVOKED')return false;
  // Revocation retains the original APPROVED hash. Reconstruct it without
  // treating a revoked row as current consent or allowing another owner's row.
  for(const policy of [p,prev,selected]){
   if(policy.createdBy!==scope.owner||policy.approvedBy!==scope.owner||!policy.approvedAt||
      policy.policyHash!==computeV13LiveMoneyPolicyHash(policy))return false;
  }
  if(p.id!==scope.policyId||p.policyHash!==scope.policyHash||selected.policyHash!==scope.selectedPolicyHash||
     p.supersedesPolicyId!==prev.id||p.version<=prev.version||p.version<=selected.version||
     p.approvedAt!.getTime()<prev.approvedAt!.getTime()||p.approvedAt!.getTime()<selected.approvedAt!.getTime())return false;
  if(immutableBotTerms.some(k=>p[k]!==prev[k]||p[k]!==selected[k]))return false;
  const approval=r.payload;
  if(approval.ownerId!==scope.owner||approval.accountId!==scope.account||approval.confirmation!==CONFIRM||
     approval.newPolicyId!==p.id||approval.oldPolicyId!==prev.id||approval.policyVersion!==p.version||
     approval.previousMaxStakeCents!==prev.maxEntryStakeCents||approval.newMaxStakeCents!==p.maxEntryStakeCents||
     r.digest!==digest(approval)||!record(approval.presetSelection))return false;
  const preset=approval.presetSelection;
  if(typeof preset.presetId!=='string'||!preset.presetId||!Number.isSafeInteger(preset.presetRevision)||
     Number(preset.presetRevision)<1||!Number.isSafeInteger(preset.capitalBudgetCents)||
     Number(r.configured_stake_cents)!==p.maxEntryStakeCents||p.maxEntryStakeCents<1||
     r.risk_preset_id!==preset.presetId||Number(r.risk_preset_revision)!==preset.presetRevision||
     Number(r.risk_capital_cents)!==preset.capitalBudgetCents||p.capitalLimitCents!==preset.capitalBudgetCents)return false;
  // Risk SAVE is not consent to a new fee formula/document. A durable model's
  // ID rotates with the policy, but the recorded original source must match.
  if(p.feePolicyVersion!==prev.feePolicyVersion||p.feeFormulaVersion!==prev.feeFormulaVersion)return false;
  if(typeof approval.newFeeModelId==='string'&&typeof approval.previousFeeModelId==='string'){
   if(p.feeSourceUrl!=='strata-durable-owner-fee://'+approval.newFeeModelId||
      prev.feeSourceUrl!=='strata-durable-owner-fee://'+approval.previousFeeModelId||
      typeof r.fee_artifact_digest!=='string'||!/^[a-f0-9]{64}$/.test(r.fee_artifact_digest)||
      approval.previousFeeSourceDigest!==r.fee_artifact_digest)return false;
  }else if(approval.newFeeModelId!==null||approval.previousFeeModelId!==null||
    approval.previousFeeSourceDigest!==null||p.feeSourceUrl!==prev.feeSourceUrl)return false;
  return true;
 }catch{return false;}
}
