import {randomUUID} from 'node:crypto';
import {V13_CHAMPION_PARAMETER_SET,V13_CHAMPION_PARAMETER_HASH,V13_ENTRY_POLICY_VERSION} from '@workspace/v13-strategy';
import {approvedFromRow} from '../strata/approvedPolicyRow';
import {computeV13LiveMoneyPolicyHash} from '../v13LiveMoneyRisk';
import {digest} from '../v13-production/types';

/** Synthetic owner approval; never imports account IDs or financial data. */
export function ownerPolicyApprovalFixture(){
 const owner=randomUUID(),account='approval-test-'+randomUUID();
 const oldModel=randomUUID(),newModel=randomUUID();
 const previous:Record<string,unknown>={
  id:randomUUID(),version:1,supersedes_policy_id:null,state:'REVOKED',execution_account_id:account,
  strategy_version:'V1.3',strategy_parameter_set_id:V13_CHAMPION_PARAMETER_SET.id,
  strategy_parameter_hash:V13_CHAMPION_PARAMETER_HASH,entry_policy_version:V13_ENTRY_POLICY_VERSION,
  champion_selection_review_id:'synthetic-reviewed-champion',champion_selection_evidence_hash:V13_CHAMPION_PARAMETER_HASH,
  champion_selected_by:owner,champion_selected_at:'2026-01-01T00:00:00.000Z',
  capital_limit_cents:500,max_entry_stake_cents:100,max_entry_all_in_cents:100,
  max_open_positions:1,max_daily_loss_cents:500,max_total_loss_cents:500,
  max_quote_age_ms:5000,max_fee_evidence_age_ms:15000,
  fee_policy_version:'owner_attested_historical_terms_v1',fee_source_url:'strata-durable-owner-fee://'+oldModel,
  fee_formula_version:'standard-quadratic-0.07-v1',require_full_depth:true,
  entry_time_in_force:'IOC',entry_limit_source:'SIGNAL_REFERENCE_OFFER',
  created_by:owner,approved_by:owner,approved_at:'2026-01-01T00:01:00.000Z',policy_hash:null,
 };
 previous.policy_hash=computeV13LiveMoneyPolicyHash(approvedFromRow(previous)!);
 const policy={...previous,id:randomUUID(),version:2,supersedes_policy_id:previous.id,state:'APPROVED',
  max_entry_stake_cents:200,max_entry_all_in_cents:200,
  fee_source_url:'strata-durable-owner-fee://'+newModel,approved_at:'2026-01-01T00:02:00.000Z',policy_hash:''};
 policy.policy_hash=computeV13LiveMoneyPolicyHash(approvedFromRow(policy)!);
 const payload={ownerId:owner,accountId:account,oldPolicyId:previous.id,newPolicyId:policy.id,
  previousFeeModelId:oldModel,newFeeModelId:newModel,previousFeeSourceDigest:'f'.repeat(64),
  previousMaxStakeCents:100,newMaxStakeCents:200,policyVersion:2,
  confirmation:'I_APPROVE_MY_OWN_STAKE_RISK_POLICY_REVISION',
  presetSelection:{presetId:'strata-cash-all-in-allocation-40pct-v1',presetRevision:1,capitalBudgetCents:500}};
 const row={policy,previous_policy:previous,selected_policy:{...previous},fee_artifact_digest:'f'.repeat(64),
  configured_stake_cents:200,risk_preset_id:payload.presetSelection.presetId,risk_preset_revision:1,
  risk_capital_cents:500,payload,digest:digest(payload)};
 return {scope:{owner,account,policyId:policy.id,policyHash:policy.policy_hash,selectedPolicyHash:String(previous.policy_hash)},row};
}
