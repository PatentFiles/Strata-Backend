import { type FeeEvidence } from "../../warren-value/v3/fees";
import { cashReservation } from "./cashReservation";
import { clientOrderId, type LifecycleScope, type OrderIntent } from "./lifecycle";
import { PARAMETER_HASH, STRIKE } from "./spec";

/** Default production binding stays closed. The live-capable runtime is separate
 * and remains disabled until explicit activation authorization. */
export const STRIKE_PRODUCTION = Object.freeze({
  strategyId: STRIKE.id,
  version: STRIKE.version,
  selectionEnabled: false,
  liveActivationReady: false,
  executionAuthority: "NONE" as const,
  reason: "STRIKE_LIVE_QUALIFICATION_INCOMPLETE",
});

export function refuseStrikeSelection(botId: string) {
  if (botId !== STRIKE.id) return null;
  return {
    ok: false as const,
    reason: STRIKE_PRODUCTION.reason,
    selectionChanged: false as const,
    workerStarted: false as const,
    ordersSubmitted: false as const,
  };
}

export function productionDispatch() {
  return {
    ...STRIKE_PRODUCTION,
    ordersSubmitted: 0,
    financialWrites: 0,
    workerStarted: false,
  };
}

/** Prepare the identifiers the existing custody path would use, then refuse
 * before any reservation, dispatch or ledger write. */
export function closedProductionBinding(scope: LifecycleScope, intent: OrderIntent, fees: FeeEvidence) {
  const clientOrderIdValue = clientOrderId(scope, intent);
  const reserve = intent.action === "BUY"
    ? cashReservation(fees, "IOC", intent.priceMicros, intent.centicontracts)
    : null;
  return {
    ...productionDispatch(),
    parameterHash: PARAMETER_HASH,
    clientOrderId: clientOrderIdValue,
    modeledReserveMicros: reserve?.allInMicros ?? "0",
    reusedInfrastructure: [
      "account_ownership", "durable_reservations", "order_custody", "client_order_id",
      "worker_fencing", "exchange_dispatch", "ack_recovery", "partial_fills",
      "cancellation_reconciliation", "settlement", "financial_ledger",
    ],
    dispatched: false as const,
  };
}

export function readinessReport(input: {
  recorderFresh?: boolean;
  matchedMarkets?: number;
  implementationHash?: string | null;
}) {
  const markets = input.matchedMarkets ?? 0;
  return {
    softwareImplementation: "COMPLETE_RESEARCH_PATH",
    database: "NO_STRIKE_MIGRATION_REQUIRED",
    marketData: input.recorderFresh ? "RECORDING" : "RECORDER_NOT_FRESH",
    executionInfrastructure: "IMPLEMENTED_DISABLED",
    account: "UNCHANGED",
    quantitativeEvidence: markets >= 200 ? "SAMPLE_PRESENT_NOT_ADOPTED" : "INSUFFICIENT_MARKETS",
    liveActivation: "DISABLED",
    liveActivationReady: false as const,
    profitabilityEstablished: false as const,
    implementationHash: input.implementationHash ?? null,
  };
}

/** Fixed-risk size uses the same reservation, without Kelly escalation. */
export function fixedRiskContracts(limitMicros: bigint, reserveMicros: bigint, cap: number) {
  if (limitMicros <= 0n || reserveMicros <= 0n || cap <= 0) return 0;
  const sized = limitMicros / reserveMicros;
  return Number(sized > BigInt(cap) ? BigInt(cap) : sized);
}

/** Compare uncertainty-adjusted size with a fixed-risk cap. Losses never raise the next stake. */
export function sizingComparison(kellyContracts: number, fixedContracts: number, previousLoss: boolean) {
  const kelly = Number.isSafeInteger(kellyContracts) && kellyContracts > 0 ? kellyContracts : 0;
  const fixed = Number.isSafeInteger(fixedContracts) && fixedContracts > 0 ? fixedContracts : 0;
  const chosen = Math.min(kelly, fixed);
  return {
    kellyContracts: kelly,
    fixedContracts: fixed,
    chosenContracts: chosen,
    martingale: false as const,
    escalatedAfterLoss: false as const,
    previousLoss,
  };
}

/** Controlled live-trial gate. Preparation is local. Activation stays refused. */
export function closedLiveTrial(input: { ownerId?: string; capitalMicros?: string; marketCapMicros?: string } = {}) {
  return {
    ...productionDispatch(),
    ownerSpecific: Boolean(input.ownerId),
    explicitStrategySelectionRequired: true,
    boundedPerMarketExposure: input.marketCapMicros ?? null,
    ownerConfiguredCapital: input.capitalMicros ?? null,
    orderSubmissionVerified: false,
    automaticReconciliation: "READ_ONLY_UNTIL_AUTHORIZED",
    stopAndKill: "REQUIRED",
    activated: false as const,
    reason: STRIKE_PRODUCTION.reason,
  };
}

/** Restart recovery may replay custody state. It never transmits or writes cash. */
export function closedRestartRecovery(phase: string) {
  return {
    ...productionDispatch(),
    phase,
    dispatched: false as const,
    recovered: true as const,
  };
}
