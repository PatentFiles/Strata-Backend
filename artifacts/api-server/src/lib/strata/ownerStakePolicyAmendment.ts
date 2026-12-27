declare const __STRATA_OFFLINE_OWNER_CHAIN__:boolean;
declare const __STRATA_OFFLINE_SAVE_PROOF__:boolean;
import {beginOwnerSavedTerms} from "./ownerSavedTermsEvidence";
import {approvedFromRow} from './approvedPolicyRow';
import {CLASS_HASH,CLASS_IOC_V2,CLASS_SET} from '../v13ClassIocTerms';
import {ownedRuntimeBot} from './ownedRuntimeScope';
export {approvedFromRow} from './approvedPolicyRow';
import {unresolvedEconomicExposureSQL} from "./economicExitDischargeScope";
import {isRetiredLegacyOperatorFee,LEGACY_OPERATOR_FEE_ACTIVATION_RETIRED} from "./retiredLegacyOperatorFee";
import { randomUUID, createHash } from "node:crypto";
import { computeV13LiveMoneyPolicyHash, V13_MAX_ENTRY_STAKE_CENTS, type V13ApprovedLiveMoneyPolicy } from "../v13LiveMoneyRisk";
import { digest as v13Digest } from "../v13-production/types";
import { STANDARD_PROPORTIONAL_PRESET, STANDARD_PROPORTIONAL_PRESET_ID, TEST_TWENTY_PERCENT_PRESET, TEST_TWENTY_PERCENT_PRESET_ID, FULL_BALANCE_ALL_IN_PRESET, FULL_BALANCE_ALL_IN_PRESET_ID, FIXED_FIFTEEN_DOLLAR_PRESET, FIXED_FIFTEEN_DOLLAR_PRESET_ID, FIXED_FIFTEEN_NO_LOSS_CAP_PRESET, FIXED_FIFTEEN_NO_LOSS_CAP_PRESET_ID, PROPORTIONAL_TWENTY_NO_LOSS_CAP_PRESET, PROPORTIONAL_TWENTY_NO_LOSS_CAP_PRESET_ID, CASH_ALL_IN_NO_LOSS_CAP_PRESET, CASH_ALL_IN_NO_LOSS_CAP_PRESET_ID, cashAllocationPercentFromPresetId, makeCashAllInAllocationPreset, type SharedPreset } from "./sharedPresets";
import { resolveStrictPresetStake, type StrictPresetSelection } from "./strictPresetStake";
import {DYNAMIC_FEE_POLICY_VERSION_V4} from "./dynamicFeeOrderRiskV4";
import {API_POLICY_SIGNED_REVIEW_V1} from "./apiFeeGrantEligibility";
import {verifyDurableStakeSource,recordDurableStakeSource,type DurableStakeFeeSnapshot} from "./ownerDurableStakePolicy";

/**
 * Owner-scoped, audited policy amendment when a production stake exceeds the
 * existing approved policy. Saving the stake does NOT arm or start the bot.
 * All entry/exposure checks remain active and the account's kill switches stay untouched.
 */
// New owner-approved live stakes start at $5. Historical $1.50 policy rows
// remain immutable until the owner saves a versioned replacement.
export const MIN_OWNER_STAKE_CENTS = 500;
export const OWNER_STAKE_POLICY_CONFIRM = "I_APPROVE_MY_OWN_STAKE_RISK_POLICY_REVISION";

type Row = Record<string, unknown>;
type Tx = { query(sql: string, args?: unknown[]): Promise<{rows: Row[];rowCount?: number | null}>; release(): void };
type Database = { connect(): Promise<Tx> };
export type StakeAmendmentResult =
  | { ok: true; policyId: string; policyVersion: number; stakeRevision: number; unchanged?: true }
  | { ok: false; reason: string };

const int = (v: unknown): number | null => {
  const n = Number(v);
  return Number.isSafeInteger(n) && n >= 0 ? n : null;
};
const asText = (v: unknown): string => typeof v === "string" ? v : "";

// Only the fixed-dollar, versioned SAVE may discount a canonically discharged EXIT.
export function fixedStakeExposureFilter(selection?: StrictPresetSelection): string {
  return selection?.presetId === FIXED_FIFTEEN_DOLLAR_PRESET_ID ||
    selection?.presetId === FIXED_FIFTEEN_NO_LOSS_CAP_PRESET_ID ||
    selection?.presetId === PROPORTIONAL_TWENTY_NO_LOSS_CAP_PRESET_ID ||
    cashAllocationPercentFromPresetId(selection?.presetId)!==null
    ? unresolvedEconomicExposureSQL("i.account_id","i.client_order_id","i.kind")
    : "";
}

// Server-only dependency of the unmounted private SAVE action. No browser
// input or environment switch can select this port.
export type OriginalSaveCapture = Readonly<{
  before(tx: Tx): Promise<void>;
  append(tx: Tx,policy: string,hash: string|null|undefined,revision: number|null,
         auditId: string,auditDigest: string,audit: Record<string,unknown>): Promise<void>;
  current(): void;
}>;

export async function amendOwnedStakePolicy(
  db: Database, ownerId: string, accountId: string, stakeCents: number, expectedRevision: number | null,
  policyConfirmation?: string,
  presetSelection?: StrictPresetSelection,
  original?: OriginalSaveCapture,
): Promise<StakeAmendmentResult> {
  const fraction=cashAllocationPercentFromPresetId(presetSelection?.presetId);
  if (!Number.isSafeInteger(stakeCents) ||
      stakeCents<(fraction!==null?1:MIN_OWNER_STAKE_CENTS) ||
      stakeCents>V13_MAX_ENTRY_STAKE_CENTS) {
    return {ok:false,reason:"stake_outside_permitted_range"};
  }
  let tx: Tx | null = null;
  let committed = false;
  const reject = (reason: string): StakeAmendmentResult => ({ok:false,reason});
  try {
    const collectSavedTerms = typeof __STRATA_OFFLINE_SAVE_PROOF__ !== "undefined" && __STRATA_OFFLINE_SAVE_PROOF__ === true
      ? beginOwnerSavedTerms(ownerId, accountId, stakeCents, expectedRevision, presetSelection)
      : null;
    if (original && (collectSavedTerms || policyConfirmation !== OWNER_STAKE_POLICY_CONFIRM))
      return reject("stake_capture_scope_mismatch");
    tx = await db.connect();
    await tx.query("BEGIN ISOLATION LEVEL SERIALIZABLE");
    await tx.query("SET LOCAL lock_timeout='1500ms'");
    await tx.query("SET LOCAL statement_timeout='12000ms'");
    if (original) await original.before(tx);
    const accountRows = await tx.query(`SELECT * FROM public.v13_production_account
      WHERE id=$1 AND owner_user_id=$2::uuid AND subaccount=1 AND exchange_index=2 FOR UPDATE`, [accountId,ownerId]);
    if (accountRows.rows.length !== 1) return reject("execution_account_missing");
    const a = accountRows.rows[0]!;
    if(process.env.STRATA_OWNER_CASH_TRANSFERS_V1_ENABLED==='true'){
      const financial=await tx.query(`SELECT 1 WHERE EXISTS(SELECT 1 FROM private.strata_manual_profit_withdrawals WHERE execution_account_id=$1 AND (state IN ('attempted','pending','uncertain') OR state='prepared' AND expires_at>clock_timestamp())) OR EXISTS(SELECT 1 FROM private.kalshi_owner_topups WHERE execution_account_id=$1 AND state='active') OR EXISTS(SELECT 1 FROM private.strata_auto_withdrawal_maintenance WHERE execution_account_id=$1 AND state<>'completed')`,[accountId]);
      if(financial.rows.length)return reject('stake_change_blocked_by_cash_transfer');
    }
    if (a.commissioned !== true || a.cash_precision_verified !== true || asText(a.policy_id).length===0) {
      return reject("account_not_commissioned");
    }
    // An exact replay of the already-approved amount AND saved preset is a
    // status acknowledgement, not an amendment. Serialize with the owner row
    // and stored risk row, and validate the approved policy hash. Avoid all
    // lease, signed-cash freshness, policy-version, and release mutations in
    // this strict no-op. In particular, do NOT revoke exact-SHA approvals or
    // replace a reviewed-API V2 policy with V4 just because the browser
    // clicked Confirm & Save a second time.
    if (presetSelection) {
      const existing = await tx.query(`SELECT configured_stake_cents,revision,
          risk_preset_id,risk_preset_revision,risk_capital_cents
        FROM public.strata_configured_stake
        WHERE execution_account_id=$1 FOR UPDATE`,[accountId]);
      if (existing.rows.length>1) return reject("stake_row_not_unique");
      if (existing.rows.length===1) {
        const stored=existing.rows[0]!;
        const storedRevision=int(stored.revision);
        if (storedRevision!==expectedRevision)return reject("stake_revision_conflict");
        if (int(stored.configured_stake_cents)===stakeCents &&
            asText(stored.risk_preset_id)===presetSelection.presetId &&
            int(stored.risk_preset_revision)===presetSelection.presetRevision &&
            int(stored.risk_capital_cents)===presetSelection.capitalBudgetCents) {
          const policies=await tx.query(`SELECT * FROM public.v13_live_money_policy
            WHERE id=$1 AND execution_account_id=$2 AND created_by=$3
              AND state='APPROVED' FOR UPDATE`,[a.policy_id,accountId,ownerId]);
          if (policies.rows.length!==1) return reject("approved_policy_missing");
          const policy=approvedFromRow(policies.rows[0]!);
          if (!policy || policy.policyHash!==computeV13LiveMoneyPolicyHash(policy))
            return reject("approved_policy_hash_invalid");
          if (policy.maxEntryStakeCents<stakeCents ||
              policy.maxEntryAllInCents<stakeCents)
            return reject("saved_stake_exceeds_approved_policy");
          if (original) return reject("original_save_already_committed");
          await tx.query("COMMIT");
          committed=true;
          return {ok:true,policyId:policy.id,policyVersion:policy.version,
            stakeRevision:storedRevision!,unchanged:true};
        }
      }
    }
    // execution_enabled is a durable *eligibility* permission, not an ARM
    // request. DISARM only clears the account-worker's arm_requested flag.
    // A disarmed account must be able to amend its risk policy without a
    // privileged operator toggling its durable eligibility or kill switch.
    // Lock this lease with the account row: never allow policy mutation while
    // a worker owns a lease (even if its heartbeat is stale), while an ARM
    // request is active, or when lease safety state is unknown.
    if(presetSelection){
      const lease=await tx.query(`SELECT state,arm_requested,account_kill
        FROM private.kalshi_account_worker_lease
        WHERE execution_account_id=$1 AND owner_user_id=$2::uuid FOR UPDATE`,
        [accountId,ownerId]);
      if(lease.rows.length>1)return reject("worker_lease_not_unique");
      if(lease.rows.length===1){
        const l=lease.rows[0]!;
        if(l.arm_requested!==false)return reject("disarm_account_before_risk_preset_change");
        if(l.state==="owned")return reject("worker_lease_recovery_required");
        // A KILLED lease with both kill switches active is the safe
        // stopped state for an owner risk-policy SAVE. This does not clear
        // the lease or permit an entry; ARM/START remain forbidden.
        const safelyKilled=l.state==="killed"&&l.account_kill===true&&
          a.kill_switch===true;
        const safelyReleased=l.state==="released"&&l.account_kill===false;
        if(!safelyKilled&&!safelyReleased)
          return reject("worker_lease_state_not_editable");
      }
    }
    const cash = int(a.cash_micros), reserved = int(a.reserved_micros);
    const reconciliationAgeMs=Date.now()-new Date(String(a.reconciled_at??"")).getTime();
    // Fail closed on absent, malformed, future-dated or expired signed cash.
    // A stale display balance is not authority for a versioned live stake.
    if (cash===null || reserved===null || reserved>cash ||
        !Number.isFinite(reconciliationAgeMs) || reconciliationAgeMs<0 ||
        reconciliationAgeMs>15*60_000) {
      return reject("fresh_spendable_cash_unverified");
    }
    if ((presetSelection?.presetId===FIXED_FIFTEEN_DOLLAR_PRESET_ID ||
         presetSelection?.presetId===FIXED_FIFTEEN_NO_LOSS_CAP_PRESET_ID ||
         presetSelection?.presetId===PROPORTIONAL_TWENTY_NO_LOSS_CAP_PRESET_ID ||
         cashAllocationPercentFromPresetId(presetSelection?.presetId)!==null) &&
        (a.reserved_micros==null || reserved!==0))
      return reject("stake_exposure_or_worker_active");
    if (BigInt(stakeCents)*10000n > BigInt(cash-reserved)) return reject("stake_exceeds_available_cash");
    // A named preset is never authoritative just because the browser selected
    // it. Resolve its saved revision from the database inside this transaction.
    let proportional: ReturnType<typeof resolveStrictPresetStake> | null=null;
    if(presetSelection){
      if(!presetSelection.presetId || typeof presetSelection.presetId!=="string" ||
          presetSelection.presetId.length>120)
        return reject("selected_risk_preset_invalid");
      let preset:SharedPreset;
      if(presetSelection.presetId===STANDARD_PROPORTIONAL_PRESET_ID){
        preset=STANDARD_PROPORTIONAL_PRESET;
      }else if(presetSelection.presetId===TEST_TWENTY_PERCENT_PRESET_ID){
        preset=TEST_TWENTY_PERCENT_PRESET;
      }else if(presetSelection.presetId===FULL_BALANCE_ALL_IN_PRESET_ID){
        preset=FULL_BALANCE_ALL_IN_PRESET;
      }else if(presetSelection.presetId===FIXED_FIFTEEN_DOLLAR_PRESET_ID){
        preset=FIXED_FIFTEEN_DOLLAR_PRESET;
      }else if(presetSelection.presetId===FIXED_FIFTEEN_NO_LOSS_CAP_PRESET_ID){
        preset=FIXED_FIFTEEN_NO_LOSS_CAP_PRESET;
      }else if(presetSelection.presetId===PROPORTIONAL_TWENTY_NO_LOSS_CAP_PRESET_ID){
        preset=PROPORTIONAL_TWENTY_NO_LOSS_CAP_PRESET;
      }else if(presetSelection.presetId===CASH_ALL_IN_NO_LOSS_CAP_PRESET_ID){
        preset=CASH_ALL_IN_NO_LOSS_CAP_PRESET;
      }else if(cashAllocationPercentFromPresetId(presetSelection.presetId)!==null){
        preset=makeCashAllInAllocationPreset(cashAllocationPercentFromPresetId(presetSelection.presetId)!);
      }else{
        const named=await tx.query(`SELECT * FROM public.v13_shared_preset
          WHERE id=$1 FOR SHARE`,[presetSelection.presetId]);
        if(named.rows.length!==1)return reject("selected_risk_preset_missing");
        const row=named.rows[0]!;
        const num=(x:unknown)=>int(x)??-1;
        preset={
          id:asText(row.id),name:asText(row.name),description:asText(row.description),
          creatorUserId:asText(row.creator_user_id),
          creatorDisplayName:row.creator_display_name==null?null:asText(row.creator_display_name),
          capitalLimitCents:num(row.capital_limit_cents),
          maxEntryStakeCents:num(row.max_entry_stake_cents),
          maxEntryAllInCents:num(row.max_entry_all_in_cents),
          maxDailyLossCents:num(row.max_daily_loss_cents),
          maxTotalLossCents:num(row.max_total_loss_cents),
          maxQuoteAgeMs:num(row.max_quote_age_ms),
          maxFeeEvidenceAgeMs:num(row.max_fee_evidence_age_ms),
          minimumExitMicros:num(row.minimum_exit_micros),
          revision:num(row.revision),
          createdAt:String(row.created_at??""),
          updatedAt:String(row.updated_at??""),
        };
      }
      proportional=resolveStrictPresetStake(preset,presetSelection,
        Math.floor((cash-reserved)/10000),stakeCents);
      if(!proportional.ok)return reject(proportional.reason);
    }
    const count = await tx.query(`SELECT
      (SELECT count(*)::int FROM public.v13_production_position WHERE account_id=$1 AND quantity_hundredths>0) positions,
      (SELECT count(*)::int FROM public.v13_production_intent i WHERE i.account_id=$1 AND i.state NOT IN ('TERMINAL','BLOCKED')
        ${fixedStakeExposureFilter(presetSelection)}) unresolved,
      (SELECT count(*)::int FROM private.kalshi_account_worker_lease WHERE execution_account_id=$1 AND state='owned' AND heartbeat_at > now()-interval '30 seconds') running`,[accountId]);
    const x = count.rows[0];
    if (count.rows.length!==1 || int(x?.positions)!==0 || int(x?.unresolved)!==0 || int(x?.running)!==0) {
      return reject("stake_exposure_or_worker_active");
    }
    const previousStake = await tx.query(`SELECT revision FROM public.strata_configured_stake
      WHERE execution_account_id=$1 FOR UPDATE`,[accountId]);
    const actualRevision=previousStake.rows.length===1?int(previousStake.rows[0]?.revision):null;
    if (actualRevision !== expectedRevision) return reject("stake_revision_conflict");
    const policies=await tx.query(`SELECT * FROM public.v13_live_money_policy
      WHERE id=$1 AND execution_account_id=$2 AND created_by=$3 AND state='APPROVED' FOR UPDATE`,
      [a.policy_id,accountId,ownerId]);
    if (policies.rows.length!==1) return reject("approved_policy_missing");
    const old=approvedFromRow(policies.rows[0]!);
    if (!old || old.policyHash!==computeV13LiveMoneyPolicyHash(old)) return reject("approved_policy_hash_invalid");
    // The new fixed-dollar preset may NEVER reset or silently amend an
    // owner's previously approved cumulative loss ceiling. If different,
    // require a separate explicit policy approval path (not this stake API).
    if(presetSelection?.presetId===FIXED_FIFTEEN_DOLLAR_PRESET_ID &&
       old.maxTotalLossCents!==FIXED_FIFTEEN_DOLLAR_PRESET.maxTotalLossCents)
      return reject("fixed_dollar_cumulative_limit_requires_explicit_review");
    // A genuine change to an approved reviewed-API V2 policy must use a
    // dedicated versioned reviewed-API risk amendment with renewed owner
    // authority. This legacy amendment path otherwise silently converts V2
    // into V4 and invalidates existing release evidence. Fail closed rather
    // than downgrade fees or mutate the owner's standing authorization.
    if (old.feePolicyVersion===API_POLICY_SIGNED_REVIEW_V1)
      return reject("reviewed_api_v2_stake_change_requires_versioned_review");
    // Historical fee terms remain immutable. For an explicitly selected risk
    // preset, transactionally bind a NEW immutable fee model to the NEW policy
    // hash, retaining the same verified PDF/formula and original history.
    // Any new risk needs its own independent exact-build release authority.
    // Other legacy/durable versions stay disabled until their own migration.
    let durable:DurableStakeFeeSnapshot|null=null;
    if(old.feePolicyVersion==="owner_attested_historical_terms_v1"){
      if(!old.feeSourceUrl?.startsWith("strata-durable-owner-fee://"))
        return reject("historical_fee_model_source_reference_invalid");
      if(!presetSelection||policyConfirmation!==OWNER_STAKE_POLICY_CONFIRM)
        return reject("durable_fee_owner_preset_and_exact_consent_required");
      const checked=await verifyDurableStakeSource(tx,{
       ownerId,accountId,feeSourceUrl:old.feeSourceUrl,policyHash:old.policyHash!,
       feeVersion:old.feePolicyVersion,feeFormulaVersion:old.feeFormulaVersion??"",
       accountFeeDigest:asText(a.fee_artifact_digest),
      });
      if(!checked.ok)return reject(checked.reason);
      if(!/^[a-f0-9]{64}$/.test(asText(a.key_fingerprint))) return reject('historical_fee_signer_fingerprint_invalid');
      durable=checked.model;
    }else if(old.feePolicyVersion==="owner_approved_canonical_terms_v1"||
      old.feeSourceUrl?.startsWith("strata-durable-owner-fee://")){
      return reject("durable_fee_stake_change_requires_versioned_owner_reauthorization");
    }
    // Existing clients may lower a stake inside an already approved policy.
    // Raising the policy limit must NEVER use the legacy preset-less path.
    // Otherwise a bare amount + confirmation could silently bypass a 6% cap.
    if(!presetSelection && stakeCents > old.maxEntryStakeCents)
      return reject("named_risk_preset_required_for_increase");
    let next: V13ApprovedLiveMoneyPolicy=old;
    const target=proportional?.ok?proportional.limits:null;
    const revisesPolicy=target
      ? old.feePolicyVersion!==DYNAMIC_FEE_POLICY_VERSION_V4 ||
        old.capitalLimitCents!==target.capitalLimitCents ||
        old.maxEntryStakeCents!==target.maxEntryStakeCents ||
        old.maxEntryAllInCents!==target.maxEntryAllInCents ||
        old.maxDailyLossCents!==target.maxDailyLossCents ||
        old.maxTotalLossCents!==target.maxTotalLossCents ||
        old.maxQuoteAgeMs!==target.maxQuoteAgeMs ||
        old.maxFeeEvidenceAgeMs!==target.maxFeeEvidenceAgeMs
      : stakeCents > old.maxEntryStakeCents;
    let revisedCommissioningDigest:string|null=null;
    if (revisesPolicy) {
    if (policyConfirmation !== OWNER_STAKE_POLICY_CONFIRM) return reject("explicit_owner_risk_policy_consent_required");
    // A held Champion revision must be signed by the restricted owner service.
    // Detect it under the same locks before attempting an ordinary policy write.
    // The public request cannot supply the binding, select a bot or act as consent
    // for the private service. Preserve the authenticated no-op replay above.
    if (!original && durable && old.entryLimitSource===CLASS_IOC_V2 &&
        old.strategyParameterSetId===CLASS_SET && old.strategyParameterHash===CLASS_HASH &&
        /^class-v2-[a-f0-9]{40}-[a-f0-9]{64}$/.test(old.id) && a.owner_held_policy!=null) {
      const hold=a.owner_held_policy as Row;
      if(hold.name!=="HOLD_TO_SETTLEMENT_V1" || hold.ownerId!==ownerId || hold.accountId!==accountId ||
         hold.policyId!==old.id || hold.policyHash!==old.policyHash)
        return reject("held_policy_binding_invalid");
      let bot;
      try { bot=await ownedRuntimeBot(tx,ownerId,accountId); }
      catch { return reject("stake_bot_selection_unverified"); }
      if (bot===CLASS_SET) return reject("c52_53_owner_stake_review_required");
    }
    // Existing drafts can occupy the next version: never overwrite or reuse
    // their revision numbers when increasing a commissioned policy.
    const versions=await tx.query(`SELECT COALESCE(MAX(version),0)::int AS last_version
      FROM public.v13_live_money_policy WHERE execution_account_id=$1`,[accountId]);
    const lastVersion=int(versions.rows[0]?.last_version);
    if(lastVersion===null || lastVersion<old.version)return reject("policy_version_unverified");
    const when=new Date();
    next = {
      ...old, id: randomUUID(), supersedesPolicyId: old.id, version: lastVersion+1,
      maxEntryStakeCents: stakeCents,
      maxEntryAllInCents: target?target.maxEntryAllInCents:Math.max(old.maxEntryAllInCents,stakeCents),
      capitalLimitCents: target?target.capitalLimitCents:Math.max(old.capitalLimitCents,stakeCents),
      maxDailyLossCents: target?target.maxDailyLossCents:Math.max(old.maxDailyLossCents,stakeCents),
      maxTotalLossCents: target?target.maxTotalLossCents:Math.max(old.maxTotalLossCents,stakeCents),
      maxQuoteAgeMs: target?target.maxQuoteAgeMs:old.maxQuoteAgeMs,
      maxFeeEvidenceAgeMs: target?target.maxFeeEvidenceAgeMs:old.maxFeeEvidenceAgeMs,
      // Current policy snapshot changes to V4 only through explicit owner
      // consent. V4 exchange fee authority remains a separate approval.
      // DB-approved policies require nonempty source/formula metadata. Never
      // treat those string fields as the actual signed exchange fee receipt.
      feePolicyVersion:durable?old.feePolicyVersion:target?DYNAMIC_FEE_POLICY_VERSION_V4:old.feePolicyVersion,
      feeSourceUrl:durable?durable.feeSourceUrl:old.feeSourceUrl,
      feeFormulaVersion:durable?old.feeFormulaVersion:target?DYNAMIC_FEE_POLICY_VERSION_V4:old.feeFormulaVersion,
      approvedBy: ownerId, approvedAt: when, createdBy: ownerId,
    };
    // Preserve retirement across a new policy revision, including a V4 label
    // carrying the original retired provider URL. No writes precede this guard.
    if(isRetiredLegacyOperatorFee(old.feePolicyVersion,old.feeSourceUrl)||
       isRetiredLegacyOperatorFee(next.feePolicyVersion,next.feeSourceUrl))
      return reject(LEGACY_OPERATOR_FEE_ACTIVATION_RETIRED);
    if(next.maxEntryAllInCents>next.capitalLimitCents) next.capitalLimitCents=next.maxEntryAllInCents;
    next.policyHash=computeV13LiveMoneyPolicyHash(next);
    const revoked=await tx.query(`UPDATE public.v13_live_money_policy SET state='REVOKED'
      WHERE id=$1 AND execution_account_id=$2 AND state='APPROVED' AND policy_hash=$3 RETURNING id`,
      [old.id,accountId,old.policyHash]);
    if(revoked.rows.length!==1)return reject("policy_concurrency_conflict");
    const inserted=await tx.query(`INSERT INTO public.v13_live_money_policy
      (id,version,supersedes_policy_id,state,execution_account_id,created_by,
       strategy_version,strategy_parameter_set_id,strategy_parameter_hash,entry_policy_version,
       champion_selection_review_id,champion_selection_evidence_hash,champion_selected_by,champion_selected_at,
       capital_limit_cents,max_entry_stake_cents,max_entry_all_in_cents,max_open_positions,
       max_daily_loss_cents,max_total_loss_cents,max_quote_age_ms,max_fee_evidence_age_ms,
       fee_policy_version,fee_source_url,fee_formula_version,require_full_depth,
       entry_time_in_force,entry_limit_source,policy_hash,approved_by,approved_at)
      SELECT $1,$2,p.id,'APPROVED',p.execution_account_id,$3,
       p.strategy_version,p.strategy_parameter_set_id,p.strategy_parameter_hash,p.entry_policy_version,
       p.champion_selection_review_id,p.champion_selection_evidence_hash,p.champion_selected_by,p.champion_selected_at,
       $4,$5,$6,p.max_open_positions,$7,$8,$13,$14,
       $15,$16,$17,p.require_full_depth,
       p.entry_time_in_force,p.entry_limit_source,$9,$3,$10::timestamptz
      FROM public.v13_live_money_policy p WHERE p.id=$11 AND p.state='REVOKED'
       AND p.execution_account_id=$12 RETURNING id`,[
       next.id,next.version,ownerId,next.capitalLimitCents,next.maxEntryStakeCents,next.maxEntryAllInCents,
       next.maxDailyLossCents,next.maxTotalLossCents,next.policyHash,when.toISOString(),old.id,accountId,
        next.maxQuoteAgeMs,next.maxFeeEvidenceAgeMs,
        next.feePolicyVersion,next.feeSourceUrl,next.feeFormulaVersion]);
    if(inserted.rows.length!==1)return reject("policy_revision_not_inserted");
    if(durable){
      const issued=await recordDurableStakeSource(tx,ownerId,accountId,durable,next.policyHash!);
      if(!issued.ok)return reject(issued.reason);
    }
    const amendment={ownerId,accountId,oldPolicyId:old.id,newPolicyId:next.id,
      previousFeeModelId:durable?.oldModelId??null,newFeeModelId:durable?.newModelId??null,
      previousFeeSourceDigest:durable?.digest??null,
      previousMaxStakeCents:old.maxEntryStakeCents,newMaxStakeCents:stakeCents,
      policyVersion:next.version,confirmation:OWNER_STAKE_POLICY_CONFIRM,
      presetSelection:presetSelection??null};
    await tx.query(`INSERT INTO public.v13_production_observation(id,account_id,kind,payload,digest)
      VALUES($1,$2,'OWNER_STAKE_POLICY_AMENDMENT',$3::jsonb,$4)`,
      [randomUUID(),accountId,JSON.stringify(amendment),v13Digest(amendment)]);
    // An immutable historical fee model is attached to this account via
    // the commissioning digest. An updated policy ID requires an updated
    // digest using that same signed source, signer, and approved policy ID.
    // This only changes account metadata in the SAME stopped, serializable
    // owner-authorized stake transaction; it never commissions or starts.
    const nextCommissioningDigest=durable?createHash("sha256").update(JSON.stringify({
      accountId,fingerprint:asText(a.key_fingerprint),fee:durable.digest,policyId:next.id
    })).digest("hex"):null;
    revisedCommissioningDigest=nextCommissioningDigest;
    const linked=await tx.query(`UPDATE public.v13_production_account SET policy_id=$1,
          commissioning_digest=COALESCE($5::text,commissioning_digest),
          revision=revision+1
      WHERE id=$2 AND owner_user_id=$3::uuid AND policy_id=$4 RETURNING id`,
      [next.id,accountId,ownerId,old.id,nextCommissioningDigest]);
    if(linked.rows.length!==1)return reject("policy_revision_link_failed");
    } // Existing smaller stake: retain the approved policy while refreshing owner activation proof.
    // Persist the selected versioned preset beside stake, so refreshes and
    // alternate clients cannot silently reinterpret a risk allocation.
    const saved=presetSelection
      ? await tx.query(`INSERT INTO public.strata_configured_stake
        (id,execution_account_id,configured_stake_cents,revision,updated_at,
         risk_preset_id,risk_preset_revision,risk_capital_cents)
        VALUES($1,$1,$2,$3,now(),$5,$6,$7)
        ON CONFLICT (execution_account_id) WHERE execution_account_id IS NOT NULL
        DO UPDATE SET configured_stake_cents=EXCLUDED.configured_stake_cents,
          revision=public.strata_configured_stake.revision+1,
          risk_preset_id=EXCLUDED.risk_preset_id,
          risk_preset_revision=EXCLUDED.risk_preset_revision,
          risk_capital_cents=EXCLUDED.risk_capital_cents,updated_at=now()
        WHERE ($4::int IS NOT NULL AND public.strata_configured_stake.revision=$4)
        RETURNING revision`,[accountId,stakeCents,actualRevision===null?1:actualRevision+1,
          expectedRevision,presetSelection.presetId,presetSelection.presetRevision,presetSelection.capitalBudgetCents])
      : await tx.query(`INSERT INTO public.strata_configured_stake(id,execution_account_id,configured_stake_cents,revision,updated_at)
      VALUES($1,$1,$2,$3,now()) ON CONFLICT (execution_account_id) WHERE execution_account_id IS NOT NULL
      DO UPDATE SET configured_stake_cents=EXCLUDED.configured_stake_cents,
        revision=public.strata_configured_stake.revision+1,updated_at=now()
      WHERE ($4::int IS NOT NULL AND public.strata_configured_stake.revision=$4)
      RETURNING revision`,[accountId,stakeCents,actualRevision===null?1:actualRevision+1,expectedRevision]);
    if(saved.rows.length!==1)return reject("stake_revision_conflict");
    // Any edited gross stake/policy envelope changes the owner's risk consent.
    // An earlier exact-SHA release is NOT authority for the new amount.
    // Exposure and worker zero-checks above make the revocation safe.
    const revokedOwnerRelease=await tx.query(`UPDATE private.strata_owner_sha_approvals
      SET revoked_at=now()
      WHERE owner_user_id=$1::uuid AND execution_account_id=$2
        AND revoked_at IS NULL
      RETURNING approval_id::text`,[ownerId,accountId]);
    const releaseAudit={ownerId,accountId,stakeCents,policyId:next.id,
      priorApprovalsRevoked:revokedOwnerRelease.rows.length,
      reason:"stake_or_risk_envelope_changed_requires_requalification"};
    const invalidationId = randomUUID();
    const invalidationDigest = v13Digest(releaseAudit);
    await tx.query(`INSERT INTO public.v13_production_observation(id,account_id,kind,payload,digest)
      VALUES($1,$2,'OWNER_STAKE_RELEASE_INVALIDATED',$3::jsonb,$4)`,
      [invalidationId,accountId,JSON.stringify(releaseAudit),invalidationDigest]);
    const activated=await tx.query(`SELECT EXISTS(SELECT 1 FROM public.v13_production_observation
       WHERE account_id=$1 AND kind='OWNER_ACTIVATION_REQUEST') AS requested`,[accountId]);
    if(activated.rows[0]?.requested===true) {
      const payload={accountId,policyId:next.id,feeDigest:asText(a.fee_artifact_digest),
        stakeCents,commissioningDigest:revisedCommissioningDigest??asText(a.commissioning_digest),
        minimumExitMicros:int(a.minimum_exit_micros)};
      await tx.query(`INSERT INTO public.v13_production_observation(id,account_id,kind,payload,digest)
        VALUES($1,$2,'OWNER_ACTIVATION_REQUEST',$3::jsonb,$4)`,
        [randomUUID(),accountId,JSON.stringify(payload),v13Digest(payload)]);
    }
    if(typeof __STRATA_OFFLINE_OWNER_CHAIN__!=='undefined'&&__STRATA_OFFLINE_OWNER_CHAIN__){
      const {captureInertOwnerSave}=await import('./flexShadow');
      await captureInertOwnerSave(tx,ownerId,accountId,stakeCents,expectedRevision);
    }
    if (collectSavedTerms) {
      await collectSavedTerms(tx, next.id, next.policyHash, int(saved.rows[0]?.revision),
        invalidationId, invalidationDigest, JSON.stringify(releaseAudit), policyConfirmation === OWNER_STAKE_POLICY_CONFIRM);
    }
    if (original) {
      await original.append(tx,next.id,next.policyHash,int(saved.rows[0]?.revision),
        invalidationId,invalidationDigest,releaseAudit);
      original.current();
    }
    await tx.query("COMMIT");
    committed=true;
    return {ok:true,policyId:next.id,policyVersion:next.version,stakeRevision:int(saved.rows[0]?.revision)!};
  } catch {
    return reject("stake_policy_transaction_failed");
  } finally {
    if(tx){if(!committed)try{await tx.query("ROLLBACK");}catch{} tx.release();}
  }
}
