import { V13_MAX_ENTRY_STAKE_CENTS, V13_MIN_ENTRY_STAKE_CENTS, evaluateV13LiveMoneyRisk, type V13LiveMoneyRiskInput } from "../v13LiveMoneyRisk";
import {cashAllocationPercentFromPresetId} from "./sharedPresets";
import { BOT_EXCHANGE_INDEX, BOT_SUBACCOUNT } from "./kalshiUserRead";
import { applyPresetToDraft, type PolicyDraft, type SharedPreset } from "./sharedPresets";

export interface ScopedAccount {
  workerHolder?: string | null;
  workerFence?: string | null;
  id: string;
  ownerUserId: string | null;
  connectionId: string | null;
  subaccount: number;
  exchangeIndex: number;
  commissioned: boolean;
  executionEnabled: boolean;
  /** Account hold and worker fencing are not the same as execution eligibility. */
  financialHoldReason?: string | null;
  workerAccountKill?: boolean | null;
  workerArmRequested?: boolean | null;
  workerLeaseState?: string | null;
  workerHeartbeatAt?: string | null;
  killSwitch: boolean;
  cashCents: number | null;
  reservedCents: number | null;
  capitalRemainingCents: number | null;
  configuredStakeCents: number | null;
  stakeRevision: number | null;
  riskPresetId?: string | null;
  riskPresetRevision?: number | null;
  riskCapitalCents?: number | null;
  approvedMaxEntryStakeCents: number | null;
  policyApproved: boolean;
  policyVersion: number | null;
  workerRunning: boolean;
  openPositionCount: number;
  preparedIntentCount: number;
  dispatchedIntentCount: number;
  unknownIntentCount: number;
  unresolvedOrderCount: number;
  realizedDailyLossCents: number;
  realizedTotalLossCents: number;
  realizedPnlCents: number | null;
  realizedPnlMicros?: string | null;
  settledTradingBalanceCents?: number | null;
  settledTradingBalanceMicros?: string | null;
  pendingTradeCount?: number | null;
  minimumExitApproved: boolean;
  primaryCashCents: number | null;
  primaryPortfolioValueCents: number | null;
  portfolioValueCents: number | null;
  positions: unknown[];
  orders: unknown[];
  fills: unknown[];
  settlements: unknown[];
  reconciledAt: string | null;
  commissioningState: string | null;
}

export interface UserExecutionView {
  executionAccountExists: boolean;
  ownerUserId: string;
  legacyUnassigned: false;
  botCashCents: number | null;
  reservedBotCashCents: number | null;
  capitalRemainingCents: number | null;
  configuredStakeCents: number | null;
  stakeRevision: number | null;
  riskPresetId?: string | null;
  riskPresetRevision?: number | null;
  riskCapitalCents?: number | null;
  approvedMaxEntryStakeCents: number | null;
  policyApproved: boolean;
  policyVersion: number | null;
  workerRunning: boolean;
  workerPhase?: "SCHEDULED" | "EVALUATING" | "AWAITING_MARKET_DATA" | "RECOVERING" | "STALE" | "STOPPED" | "ERROR" | null;
  workerCycleCount?: number | null;
  workerHeartbeatAt?: string | null;
  gtbActivity?: {at:string|null;detail:string|null;historyDelayed:boolean};
  lastStrikeEvaluationAt?: string | null;
  lastStrikeDecisionReason?: string | null;
  strikeMarketData?: Record<string, unknown> | null;
  armed: boolean;
  workerArmRequested?: boolean | null;
  workerLeaseState?: string | null;
  executionEnabled?: boolean | null;
  financialHoldReason?: string | null;
  workerAccountKill?: boolean | null;
  /** Null only when the current release authority was verified; omitted when not checked. */
  startupReleaseBlockReason?: string | null;
  killSwitch: boolean | null;
  commissioningState: string | null;
  reconciledAt: string | null;
  primaryCashCents: number | null;
  primaryPortfolioValueCents: number | null;
  botPortfolioValueCents: number | null;
  realizedPnlCents: number | null;
  realizedPnlMicros?: string | null;
  settledTradingBalanceCents?: number | null;
  settledTradingBalanceMicros?: string | null;
  pendingTradeCount?: number | null;
  realizedDailyLossCents: number | null;
  realizedTotalLossCents: number | null;
  minimumExitApproved: boolean;
  maxOpenPositions: 1;
  positions: unknown[];
  orders: unknown[];
  fills: unknown[];
  settlements: unknown[];
  editableSettings: string[];
  readOnlyTelemetry: string[];
}

export const EDITABLE_SETTINGS = [
  "capitalLimitCents",
  "maxEntryStakeCents",
  "maxEntryAllInCents",
  "maxDailyLossCents",
  "maxTotalLossCents",
  "configuredStakeCents",
  "maxQuoteAgeMs",
  "maxFeeEvidenceAgeMs",
  "minimumExitMicros",
] as const;

export const READ_ONLY_TELEMETRY = [
  "primaryCashCents",
  "primaryPortfolioValueCents",
  "botCashCents",
  "botPortfolioValueCents",
  "reservedBotCashCents",
  "capitalRemainingCents",
  "positions",
  "orders",
  "fills",
  "settlements",
  "realizedPnlCents",
  "realizedPnlMicros",
  "settledTradingBalanceCents",
  "settledTradingBalanceMicros",
  "pendingTradeCount",
  "realizedDailyLossCents",
  "realizedTotalLossCents",
  "workerRunning",
  "armed",
  "killSwitch",
  "commissioningState",
  "reconciledAt",
  "policyVersion",
  "stakeRevision",
  "maxOpenPositions",
] as const;

export function emptyUserExecutionView(ownerUserId: string): UserExecutionView {
  return {
    executionAccountExists: false,
    ownerUserId,
    legacyUnassigned: false,
    botCashCents: null,
    reservedBotCashCents: null,
    capitalRemainingCents: null,
    configuredStakeCents: null,
    stakeRevision: null,
    riskPresetId: null,
    riskPresetRevision: null,
    riskCapitalCents: null,
    approvedMaxEntryStakeCents: null,
    policyApproved: false,
    policyVersion: null,
    workerRunning: false,
    workerPhase: "STOPPED",
    workerCycleCount: null,
    workerHeartbeatAt: null,
    lastStrikeEvaluationAt: null,
    lastStrikeDecisionReason: null,
    strikeMarketData: null,
    armed: false,
    workerArmRequested:null,
    workerLeaseState:null,
    killSwitch: null,
    commissioningState: null,
    reconciledAt: null,
    primaryCashCents: null,
    primaryPortfolioValueCents: null,
    botPortfolioValueCents: null,
    realizedPnlCents: null,
    realizedPnlMicros: null,
    settledTradingBalanceCents: null, settledTradingBalanceMicros: null, pendingTradeCount: null,
    realizedDailyLossCents: null,
    realizedTotalLossCents: null,
    minimumExitApproved: false,
    maxOpenPositions: 1,
    positions: [],
    orders: [],
    fills: [],
    settlements: [],
    editableSettings: [...EDITABLE_SETTINGS],
    readOnlyTelemetry: [...READ_ONLY_TELEMETRY],
  };
}

export function accountBelongsTo(callerUserId: string, account: ScopedAccount): boolean {
  return account.ownerUserId === callerUserId &&
    account.subaccount === BOT_SUBACCOUNT &&
    account.exchangeIndex === BOT_EXCHANGE_INDEX;
}

export function viewForCaller(callerUserId: string, account: ScopedAccount | null): UserExecutionView {
  if (!account || !accountBelongsTo(callerUserId, account)) return emptyUserExecutionView(callerUserId);
  // The historical commissioned amount remains in the audit database, but
  // cannot be an *active* runtime stake below the current $5 entry floor.
  // Returning null requires a new owner-approved, versioned Dashboard SAVE;
  // it never mutates the historical policy or loosens the order POST guard.
  const pct=cashAllocationPercentFromPresetId(account.riskPresetId);
  const budget=account.riskCapitalCents;
  const dynamicValid=pct!==null&&typeof budget==="number"&&
    Number.isSafeInteger(budget)&&budget>=500&&budget<=V13_MAX_ENTRY_STAKE_CENTS&&
    account.riskPresetRevision===1 &&
    account.configuredStakeCents===Math.floor(budget*pct/100) &&
    account.configuredStakeCents>=1;
  const effectiveStake = account.configuredStakeCents !== null &&
    Number.isSafeInteger(account.configuredStakeCents) &&
    (dynamicValid||account.configuredStakeCents >= V13_MIN_ENTRY_STAKE_CENTS) &&
    account.configuredStakeCents <= V13_MAX_ENTRY_STAKE_CENTS &&
    account.approvedMaxEntryStakeCents !== null &&
    account.configuredStakeCents <= account.approvedMaxEntryStakeCents
      ? account.configuredStakeCents : null;
  return {
    ...emptyUserExecutionView(callerUserId),
    executionAccountExists: true,
    botCashCents: account.cashCents,
    reservedBotCashCents: account.reservedCents,
    capitalRemainingCents: account.capitalRemainingCents,
    configuredStakeCents: effectiveStake,
    stakeRevision: account.stakeRevision,
    riskPresetId: account.riskPresetId ?? null,
    riskPresetRevision: account.riskPresetRevision ?? null,
    riskCapitalCents: account.riskCapitalCents ?? null,
    approvedMaxEntryStakeCents: account.approvedMaxEntryStakeCents,
    policyApproved: account.policyApproved,
    policyVersion: account.policyVersion,
    workerRunning: account.workerRunning,
    armed: account.workerArmRequested===undefined
      ?account.executionEnabled === true && account.killSwitch === false
      :account.workerArmRequested===true && account.executionEnabled===true &&
       account.killSwitch===false,
    workerArmRequested:account.workerArmRequested??null,
    workerLeaseState:account.workerLeaseState??null,
    executionEnabled:account.executionEnabled,
    financialHoldReason:account.financialHoldReason,
    workerAccountKill:account.workerAccountKill??null,
    killSwitch: account.killSwitch,
    commissioningState: account.commissioningState,
    reconciledAt: account.reconciledAt,
    primaryCashCents: account.primaryCashCents,
    primaryPortfolioValueCents: account.primaryPortfolioValueCents,
    botPortfolioValueCents: account.portfolioValueCents,
    realizedPnlCents: account.realizedPnlCents,
    realizedPnlMicros: account.realizedPnlMicros ?? null,
    settledTradingBalanceCents: account.settledTradingBalanceCents ?? null,
    settledTradingBalanceMicros: account.settledTradingBalanceMicros ?? null,
    pendingTradeCount: account.pendingTradeCount ?? null,
    realizedDailyLossCents: account.realizedDailyLossCents,
    realizedTotalLossCents: account.realizedTotalLossCents,
    minimumExitApproved: account.minimumExitApproved,
    positions: account.positions,
    orders: account.orders,
    fills: account.fills,
    settlements: account.settlements,
  };
}

export type ControlAction = "ARM" | "DISARM" | "START" | "STOP" | "KILL" | "STAKE" | "POLICY" | "READ";

export function controlAccount(callerUserId: string, account: ScopedAccount | null, action: ControlAction):
  | { ok: true; account: ScopedAccount }
  | { ok: false; reason: string } {
  if (!account) return { ok: false, reason: "execution_account_missing" };
  if (account.ownerUserId === null) {
    return { ok: false, reason: action === "START" ? "legacy_unassigned_not_startable" : "legacy_unassigned_not_controllable" };
  }
  if (!accountBelongsTo(callerUserId, account)) return { ok: false, reason: "foreign_execution_account" };
  return { ok: true, account };
}

export function stakeEditBlockers(account: ScopedAccount): string[] {
  const blockers: string[] = [];
  if (account.workerRunning) blockers.push("worker_running");
  if (account.openPositionCount > 0) blockers.push("open_production_position");
  if (account.preparedIntentCount > 0) blockers.push("prepared_intent");
  if (account.dispatchedIntentCount > 0) blockers.push("dispatched_intent");
  if (account.unknownIntentCount > 0) blockers.push("unknown_intent");
  if (account.unresolvedOrderCount > 0) blockers.push("unresolved_production_order");
  return blockers;
}

export function changeConfiguredStake(callerUserId: string, account: ScopedAccount, cents: number):
  | { ok: true; cents: number; requiresPolicyApproval: false }
  | { ok: false; reason: string } {
  const control = controlAccount(callerUserId, account, "STAKE");
  if (!control.ok) return control;
  if (!Number.isSafeInteger(cents) || cents < 1) return { ok: false, reason: "stake_cents_not_positive" };
  if (cents > V13_MAX_ENTRY_STAKE_CENTS) return { ok: false, reason: "above_hard_stake_ceiling" };
  if (account.approvedMaxEntryStakeCents === null) return { ok: false, reason: "approved_max_entry_stake_unknown" };
  if (cents > account.approvedMaxEntryStakeCents) return { ok: false, reason: "above_approved_max_entry_stake" };
  const blockers = stakeEditBlockers(account);
  if (blockers.length > 0) return { ok: false, reason: blockers[0]! };
  return { ok: true, cents, requiresPolicyApproval: false };
}

export function policyAuthorityChange(callerUserId: string, account: ScopedAccount, preset: SharedPreset):
  | { ok: true; draft: PolicyDraft; approved: false; armed: false; started: false }
  | { ok: false; reason: string } {
  const control = controlAccount(callerUserId, account, "POLICY");
  if (!control.ok) return control;
  const draft = applyPresetToDraft(callerUserId, preset, account.id);
  return { ok: true, draft, approved: false, armed: false, started: false };
}

export function legacyClaimPreconditions(account: ScopedAccount): { executable: false; reason: "legacy_claim_not_executed"; ready: boolean } {
  const ready = account.ownerUserId === null &&
    account.executionEnabled === false &&
    account.killSwitch === true &&
    account.openPositionCount === 0 &&
    account.preparedIntentCount === 0 &&
    account.dispatchedIntentCount === 0 &&
    account.unknownIntentCount === 0;
  return { executable: false, reason: "legacy_claim_not_executed", ready };
}

export function independentRiskDecisions(inputs: V13LiveMoneyRiskInput[]) {
  return inputs.map((input) => evaluateV13LiveMoneyRisk(input));
}

export function grossSpendWithinConfiguredStake(configuredStakeCents: number, plannedGrossCents: number): boolean {
  return Number.isSafeInteger(configuredStakeCents) &&
    Number.isSafeInteger(plannedGrossCents) &&
    plannedGrossCents >= 1 &&
    plannedGrossCents <= configuredStakeCents &&
    configuredStakeCents <= V13_MAX_ENTRY_STAKE_CENTS;
}
