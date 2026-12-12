import type {V13ApprovedLiveMoneyPolicy} from '../v13LiveMoneyRisk';

// Shared, pure mapping: keep historical policy hash reconstruction identical
// across the explicit risk SAVE and read-only ARM approval verification.
type Row = Record<string, unknown>;
const int = (v: unknown): number | null => {
  const n = Number(v);
  return Number.isSafeInteger(n) && n >= 0 ? n : null;
};
const asText = (v: unknown): string => typeof v === 'string' ? v : '';
const asDate = (v: unknown): Date | null => {
  const d = v instanceof Date ? v : new Date(String(v ?? ''));
  return Number.isFinite(d.getTime()) ? d : null;
};

export function approvedFromRow(p: Row): V13ApprovedLiveMoneyPolicy | null {
  const required = [
    "version", "capital_limit_cents", "max_entry_stake_cents", "max_entry_all_in_cents",
    "max_open_positions", "max_daily_loss_cents", "max_total_loss_cents",
    "max_quote_age_ms", "max_fee_evidence_age_ms",
  ];
  if (required.some(key => int(p[key]) === null)) return null;
  const r: V13ApprovedLiveMoneyPolicy = {
    id: asText(p.id), version: int(p.version)!, supersedesPolicyId: p.supersedes_policy_id == null ? null : asText(p.supersedes_policy_id),
    state: "APPROVED", strategyVersion: asText(p.strategy_version),
    strategyParameterSetId: asText(p.strategy_parameter_set_id), strategyParameterHash: asText(p.strategy_parameter_hash),
    entryPolicyVersion: p.entry_policy_version == null ? null : asText(p.entry_policy_version),
    championSelectionReviewId: p.champion_selection_review_id == null ? null : asText(p.champion_selection_review_id),
    championSelectionEvidenceHash: p.champion_selection_evidence_hash == null ? null : asText(p.champion_selection_evidence_hash),
    championSelectedBy: p.champion_selected_by == null ? null : asText(p.champion_selected_by),
    championSelectedAt: asDate(p.champion_selected_at),
    capitalLimitCents: int(p.capital_limit_cents)!, maxEntryStakeCents: int(p.max_entry_stake_cents)!,
    maxEntryAllInCents: int(p.max_entry_all_in_cents)!, maxOpenPositions: int(p.max_open_positions)!,
    maxDailyLossCents: int(p.max_daily_loss_cents)!, maxTotalLossCents: int(p.max_total_loss_cents)!,
    maxQuoteAgeMs: int(p.max_quote_age_ms)!, maxFeeEvidenceAgeMs: int(p.max_fee_evidence_age_ms)!,
    feePolicyVersion: p.fee_policy_version == null ? null : asText(p.fee_policy_version),
    feeSourceUrl: p.fee_source_url == null ? null : asText(p.fee_source_url),
    feeFormulaVersion: p.fee_formula_version == null ? null : asText(p.fee_formula_version),
    requireFullDepth: p.require_full_depth === true,
    entryTimeInForce: asText(p.entry_time_in_force), entryLimitSource: asText(p.entry_limit_source),
    policyHash: p.policy_hash == null ? null : asText(p.policy_hash),
    createdBy: asText(p.created_by), approvedBy: p.approved_by == null ? null : asText(p.approved_by),
    approvedAt: asDate(p.approved_at),
  };
  return r;
}

