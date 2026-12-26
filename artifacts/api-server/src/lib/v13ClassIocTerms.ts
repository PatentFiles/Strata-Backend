import {
  V13_CHAMPION_PARAMETER_HASH, V13_CHAMPION_PARAMETER_SET, V13_ENTRY_POLICY_VERSION,
} from "@workspace/v13-strategy";
import type { V13ApprovedLiveMoneyPolicy } from "./v13LiveMoneyRisk";
import type { V13ExecutionSignal } from "./v13ExecutionPlanner";

// This string is part of the canonical account policy hash. It is deliberately
// incompatible with every existing SIGNAL_REFERENCE_OFFER decision. Only these
// two reviewed per-class limits exist in this version. No generic signalCap.
export const CLASS_IOC_V2 = "DIRECT_CHAMPION_IOC_V2:SCOUT=520000:CONFIRM=530000:NATIVE_ZERO=1";
export const CLASS_SET = "v13-champion-2-c52-confirm53";
export const CLASS_HASH = "314e7b49f5cd9782175dbb88fb7a05bbf80bb4c5e1458d0d48a15348b35f6161";
export type ClassExecutionCeiling = Readonly<{
  approvedCashCents?:number;
  version: typeof CLASS_IOC_V2;
  signal: V13ExecutionSignal;
  observedOffer: number;
  executionCeilingMicros: number;
  scoutMicros: number;
  confirmMicros: number;
  parameterSetId: string;
  parameterHash: string;
  ownerId: string;
  accountId: string;
  policyId: string;
  policyHash: string;
  releaseSha: string;
  runId: string;
  controlEpoch: string;
  generation: number;
  rulesDigest: string;
  ownerDecisionDigest: string;
  cashModel: string;
}>;

// The depth planner may never infer a new class, clip an ineligible reference,
// or treat an unrecognized parameter revision as compatible.
export function matchesClassTerms(c: ClassExecutionCeiling, signal: V13ExecutionSignal, offer: number): boolean {
  const params = V13_CHAMPION_PARAMETER_SET.parameters;
  if (!c || c.version !== CLASS_IOC_V2 || c.signal !== signal ||
      c.observedOffer !== offer || !Number.isFinite(offer) || offer <= 0 ||
      c.parameterSetId !== CLASS_SET || V13_CHAMPION_PARAMETER_SET.id !== CLASS_SET ||
      c.parameterHash !== CLASS_HASH || V13_CHAMPION_PARAMETER_HASH !== CLASS_HASH ||
      params.scoutMaxOffer !== .52 || params.confirmMaxOffer !== .53 ||
      c.scoutMicros !== 520000 || c.confirmMicros !== 530000) return false;
  const cap = signal === "SCOUT" ? Math.min(c.scoutMicros, params.scoutMaxOffer * 1e6)
    : signal === "CONFIRM" ? Math.min(c.confirmMicros, params.confirmMaxOffer * 1e6) : 0;
  return c.executionCeilingMicros === cap && offer <= cap / 1e6;
}

export function championCashTerms(cents:number,capital:number,allIn:number){
 return Number.isSafeInteger(cents)&&cents>=500&&cents<=2500000&&capital===cents&&allIn===cents;
}
export function championBudget(c:ClassExecutionCeiling|undefined){
 if(c?.approvedCashCents===undefined)return 1500;
 const x=c.approvedCashCents;
 if(!championCashTerms(x,x,x))throw Error("invalid_champion_cash_budget");
 return x;
}
export function matchesClassPolicy(c: ClassExecutionCeiling | undefined, p: V13ApprovedLiveMoneyPolicy): boolean {
  return !!c && matchesClassTerms(c, c.signal, c.observedOffer) && p.state === "APPROVED" &&
    p.version >= 2 && !!p.supersedesPolicyId && p.supersedesPolicyId !== p.id &&
    // The ID retains the original approval's provenance. Deployment identity
    // belongs to the current execution evidence, not the saved financial terms.
    // The locked registry independently verifies the original policy receipt.
    /^class-v2-[0-9a-f]{40}-[0-9a-f]{64}$/.test(p.id) &&
    p.entryLimitSource === CLASS_IOC_V2 && p.entryPolicyVersion === V13_ENTRY_POLICY_VERSION &&
    p.strategyVersion === "V1.3" && p.strategyParameterSetId === c.parameterSetId &&
    p.strategyParameterHash === c.parameterHash && p.entryTimeInForce === "IOC" && p.requireFullDepth &&
    p.createdBy === c.ownerId && p.approvedBy === c.ownerId && p.championSelectedBy === c.ownerId &&
    p.id === c.policyId && !!p.policyHash && p.policyHash === c.policyHash &&
    (c.approvedCashCents===undefined
      ? p.capitalLimitCents===4500 && p.maxEntryStakeCents===1500 && p.maxEntryAllInCents===1500
      : c.approvedCashCents===p.maxEntryStakeCents && championCashTerms(c.approvedCashCents,p.capitalLimitCents,p.maxEntryAllInCents)) &&
    p.maxOpenPositions === 1 && p.maxQuoteAgeMs > 0 && p.maxQuoteAgeMs <= 5000 &&
    p.maxFeeEvidenceAgeMs > 0 && p.maxFeeEvidenceAgeMs <= 5000;
}
