import { V13_ENTRY_POLICY_VERSION } from '@workspace/v13-strategy';
import { CLASS_SET, CLASS_HASH, CLASS_IOC_V2, championCashTerms } from '../v13ClassIocTerms';
import { computeV13LiveMoneyPolicyHash } from '../v13MoneyPolicyCodec';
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

function readBase(p: Row): V13ApprovedLiveMoneyPolicy | null {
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

// A legacy SAVE or renewal cannot adopt a direction policy implicitly. A caller
// handling a direction-bound successor must supply its independently read scope.
function hasDirection(p: Row) {
  return p.champion_direction_mode != null || p.champion_direction_revision != null ||
    'championDirectionMode' in p || 'championDirectionRevision' in p ||
    ('champion_direction_mode' in p) !== ('champion_direction_revision' in p);
}

export function approvedFromRow(p: Row): V13ApprovedLiveMoneyPolicy | null {
  return hasDirection(p) ? null : readBase(p);
}

type DirectionScope = Readonly<{
  accountId: string;
  ownerId: string;
  policyId: string;
  policyHash: string;
  stakeCents: number;
  mode: NonNullable<V13ApprovedLiveMoneyPolicy['championDirectionMode']>;
  directionRevision: number;
  releaseSha: string;
}>;

// A typed database read, never an issuer or a source of owner consent.
// Deliberately reject lossy casts, partial tuples and synthetic default modes.
export function approvedDirectionFromRow(p: Row, scope: DirectionScope): V13ApprovedLiveMoneyPolicy | null {
  const mode = p.champion_direction_mode;
  const revision = p.champion_direction_revision;
  if (!scope || !Object.hasOwn(p, 'champion_direction_mode') ||
      !Object.hasOwn(p, 'champion_direction_revision') ||
      'championDirectionMode' in p || 'championDirectionRevision' in p ||
      (mode !== 'CHAMPION_ORIGINAL_OWNER_V1' && mode !== 'CHAMPION_REVERSED_OWNER_V1') ||
      typeof revision !== 'number' || !Number.isInteger(revision) || revision < 1 || revision > 2147483647 ||
      mode !== scope.mode || revision !== scope.directionRevision ||
      !scope.ownerId || !scope.accountId || p.execution_account_id !== scope.accountId ||
      p.created_by !== scope.ownerId || p.approved_by !== scope.ownerId || p.champion_selected_by !== scope.ownerId ||
      p.state !== 'APPROVED' || p.id !== scope.policyId ||
      !/^class-v2-[0-9a-f]{40}-[0-9a-f]{64}$/.test(scope.policyId) ||
      !/^[0-9a-f]{40}$/.test(scope.releaseSha) || !scope.policyId.startsWith('class-v2-' + scope.releaseSha + '-') ||
      !/^[0-9a-f]{64}$/.test(scope.policyHash) || p.policy_hash !== scope.policyHash ||
      typeof p.supersedes_policy_id !== 'string' || !p.supersedes_policy_id || p.supersedes_policy_id === p.id ||
      !Number.isSafeInteger(p.version) || Number(p.version) < 2 ||
      p.strategy_version !== 'V1.3' || p.strategy_parameter_set_id !== CLASS_SET ||
      p.strategy_parameter_hash !== CLASS_HASH || p.entry_limit_source !== CLASS_IOC_V2 ||
      p.entry_policy_version !== V13_ENTRY_POLICY_VERSION ||
      p.entry_time_in_force !== 'IOC' || p.require_full_depth !== true || p.max_open_positions !== 1 ||
      !championCashTerms(scope.stakeCents, scope.stakeCents, scope.stakeCents) ||
      [p.max_entry_stake_cents, p.max_entry_all_in_cents, p.capital_limit_cents,
       p.max_daily_loss_cents, p.max_total_loss_cents].some(v => v !== scope.stakeCents) ||
      [p.max_quote_age_ms, p.max_fee_evidence_age_ms].some(v =>
        typeof v !== 'number' || !Number.isInteger(v) || v < 1 || v > 5000)) return null;
  const policy = readBase(p);
  if (!policy?.approvedAt || !policy.championSelectedAt ||
      policy.championSelectedAt > policy.approvedAt || !policy.feeSourceUrl ||
      !policy.feePolicyVersion || !policy.feeFormulaVersion) return null;
  policy.championDirectionMode = mode;
  policy.championDirectionRevision = revision;
  return computeV13LiveMoneyPolicyHash(policy) === scope.policyHash ? policy : null;
}
