import {FIXED_HASH,FIXED_RULE} from "./spec";
import { inspectRebound, REBOUND, type ReboundMarket, type ReboundQuote } from "./confirmedRebound";
import { createHash } from "node:crypto";
import { cashReservation } from "../v4/cashReservation";
import { fillCash, verifyFees, type FeeEvidence } from "../../warren-value/v3/fees";
import { calibratedYesProbability, type CalibrationArtifact } from "./probability";

/**
 * Warren V5 strategy-only decision planner. No network calls, credential access,
 * database writes or exchange submission. The existing order authority must
 * independently approve any future executable intent.
 */
export const V5_VERSION = "5.0.0-candidate" as const;
export const V5_EXECUTION_AUTHORITY = "NONE" as const;

type Side = "YES" | "NO";
type Mode = "IOC" | "POST_ONLY_GTC";
type Quote = { bidMicros: number; askMicros: number; bidDepthContracts: number; askDepthContracts: number };
export type ExecutionEstimate = {
  verified: boolean;
  observedAtMs: number;
  fillProbabilityPpm: number;
  adverseMicrosPerContract: number;
  latencyMicrosPerContract: number;
  nonFillCostMicrosPerOrder: number;
};
export type V5Input = {
  reversal?: { bars: ReboundMarket; publishedMs: number; book: ReboundQuote };
  market: string;
  nowMs: number;
  closeMs: number;
  sourceObservedAtMs: number;
  bookObservedAtMs: number;
  tickMicros: number;
  quoteSequence: number;
  rawYesProbability: number;
  modelUncertainty: number;
  calibration: CalibrationArtifact;
  fees: FeeEvidence;
  accountBinding: string;
  yes: Quote;
  no: Quote;
  cashMicros: string;
  reservedMicros: string;
  stakeLimitMicros: string;
  allocationRemainingMicros: string;
  exchangeRemainingContracts: number;
  tradesInMarket: number;
  lastSubmittedAtMs: number | null;
  held: null | { side: Side; contracts: number };
  activeMaker: null | { side: Side; priceMicros: number; orderId: string };
  unresolvedOrder: boolean;
  kill: boolean;
  stop: boolean;
  taker: ExecutionEstimate;
  maker: ExecutionEstimate;
};
export type FixedInput=Omit<V5Input,"calibration"|"taker"|"maker"> & {fixedHash:string};
export type OrderSnapshot=V5Input|FixedInput;
export type V5Plan =
  | { action: "ABSTAIN"; reason: string; pYes: number | null; candidates: number; target85Met: boolean }
  | { action: "CANCEL_MAKER"; reason: string; orderId: string; pYes: number | null; candidates: number; target85Met: boolean }
  | { action: "BUY_IOC" | "QUOTE_MAKER" | "SELL_IOC"; reason?: never;
      side: Side; market: string; quantityContracts: number; priceMicros: number;
      clientOrderId: string; expectedNetMicros: number|null; conservativeWinProbability: number|null;
      pYes: number|null; candidates: number; target85Met: boolean };

const MICRO = 1_000_000n;
const isMoney = (v: string) => /^(0|[1-9]\d{0,17})$/.test(v);
const numeric = (v: number) => Number.isSafeInteger(v) && v >= 0;
const id = (data: readonly (string | number)[]) =>
  "w5-" + createHash("sha256").update(JSON.stringify(data)).digest("hex").slice(0,32);
function validEstimate(e: ExecutionEstimate, now: number) {
  return e.verified && numeric(e.observedAtMs) && e.observedAtMs <= now &&
    now - e.observedAtMs <= 86_400_000 &&
    [e.fillProbabilityPpm,e.adverseMicrosPerContract,e.latencyMicrosPerContract,
      e.nonFillCostMicrosPerOrder].every(numeric) &&
    e.fillProbabilityPpm <= 1_000_000;
}
function refuse(reason: string, pYes: number | null = null, candidates = 0): V5Plan {
  return { action: "ABSTAIN", reason, pYes, candidates, target85Met: false };
}
function checkBook(x: OrderSnapshot) {
  if (!Number.isSafeInteger(x.tickMicros) || x.tickMicros < 100 ||
    x.tickMicros > 100_000 || !numeric(x.quoteSequence) ||
    [x.yes,x.no].some(q => !numeric(q.bidMicros) || !numeric(q.askMicros) ||
      !numeric(q.askDepthContracts) || !numeric(q.bidDepthContracts) || q.bidMicros <= 0 || q.bidMicros >= q.askMicros ||
      q.askMicros >= 1_000_000 || q.bidMicros % x.tickMicros !== 0 ||
      q.askMicros % x.tickMicros !== 0) ||
    x.yes.askMicros + x.no.bidMicros !== 1_000_000 ||
    x.no.askMicros + x.yes.bidMicros !== 1_000_000) {
    throw new Error("v5_invalid_or_inconsistent_book");
  }
}
// Direct price rule with no inferred probability, modeled profit or manufactured
// execution estimate. Every price, depth, freshness and fee check still applies.
function fixedEntry(x:FixedInput):V5Plan {
  const q=x.yes, r=x.reversal;
  if(x.fixedHash!==FIXED_HASH||!r||x.unresolvedOrder||x.held||x.activeMaker||
     x.tradesInMarket!==0||x.lastSubmittedAtMs!==null||x.tickMicros!==1000||
     r.book.yesAskMicros>FIXED_RULE.maxPriceMicros||x.nowMs>=x.closeMs-58_000||
     x.sourceObservedAtMs<=0||x.fees.precision!=="DIRECT_0_0001"||
     x.fees.takerRatePpm!==70000||x.fees.settlementFeeMicrosPerHundredth!=="0"||
     "calibration" in x || "maker" in x || "taker" in x)return refuse("FIXED_RULE_SCOPE_INVALID");
  verifyFees(x.fees,x.market,x.accountBinding,x.nowMs);
  const available=[BigInt(x.cashMicros)-BigInt(x.reservedMicros),BigInt(x.stakeLimitMicros),
    BigInt(x.allocationRemainingMicros),BigInt(FIXED_RULE.orderLimitMicros)].reduce((a,b)=>a<b?a:b);
  const unit=BigInt(cashReservation(x.fees,"IOC",q.askMicros,100).allInMicros);
  if(available<unit||unit<=0n)return refuse("FIXED_FUNDS_INSUFFICIENT");
  const n=Math.min(FIXED_RULE.maximumContracts,x.exchangeRemainingContracts,q.askDepthContracts,Number(available/unit));
  if(!Number.isSafeInteger(n)||n<1)return refuse("FIXED_DEPTH_INSUFFICIENT");
  return {action:"BUY_IOC",side:"YES",market:x.market,priceMicros:q.askMicros,quantityContracts:n,
    clientOrderId:id([FIXED_HASH,x.accountBinding,x.market]),expectedNetMicros:null,
    conservativeWinProbability:null,pYes:null,target85Met:false,candidates:1};
}
export function planV5(input: OrderSnapshot): V5Plan {
  const x = input;
  if (!/^KXBTC15M-/.test(x.market) || !numeric(x.nowMs) || !numeric(x.closeMs) ||
    !numeric(x.sourceObservedAtMs) || !numeric(x.bookObservedAtMs) ||
    !numeric(x.exchangeRemainingContracts) || !numeric(x.tradesInMarket) ||
    (x.lastSubmittedAtMs !== null && (!numeric(x.lastSubmittedAtMs) || x.lastSubmittedAtMs > x.nowMs)) ||
    ![x.cashMicros,x.reservedMicros,x.stakeLimitMicros,x.allocationRemainingMicros].every(isMoney) ||
    !Number.isFinite(x.rawYesProbability) || x.rawYesProbability < 0 || x.rawYesProbability > 1 ||
    !Number.isFinite(x.modelUncertainty) || x.modelUncertainty < 0 || x.modelUncertainty > 1) {
    throw new Error("v5_invalid_input");
  }
  checkBook(x);
  if (x.reversal) {
    const { bars, publishedMs, book } = x.reversal;
    const boundary = x.closeMs - 60_000;
    if (x.activeMaker || x.held || x.tradesInMarket !== 0 || x.lastSubmittedAtMs !== null ||
        bars.ticker !== x.market || bars.closeMs !== x.closeMs ||
        !Number.isSafeInteger(publishedMs) || publishedMs < boundary ||
        publishedMs >= boundary + REBOUND.entryDelayMs ||
        book.receivedMs !== x.bookObservedAtMs || book.yesAskMicros !== x.yes.askMicros ||
        book.yesBidMicros !== x.yes.bidMicros ||
        Math.floor(book.yesAskDepthHundredths / 100) !== x.yes.askDepthContracts ||
        inspectRebound(bars, book, x.nowMs).status !== "ASK_OBSERVED")
      return refuse("REVERSAL_EVIDENCE_UNVERIFIED");
  }
  if (x.nowMs < x.closeMs - 900_000 || x.nowMs >= x.closeMs - 5_000 ||
    x.nowMs - x.sourceObservedAtMs > 3_000 ||
    x.nowMs - x.bookObservedAtMs > 1_000 ||
    x.sourceObservedAtMs > x.nowMs || x.bookObservedAtMs > x.nowMs) {
    return refuse("STALE_OR_CLOSING_MARKET");
  }
  if (x.kill || x.stop) return refuse("ACCOUNT_STOPPED");
  if ("fixedHash" in x) return fixedEntry(x);
  if (x.calibration.version !== "WARREN_V5_CALIBRATION_1" ||
    !x.calibration.admittedForOpportunityScreening ||
    x.calibration.evaluatedThroughMs >= x.nowMs ||
    x.calibration.sampleCounts.test < 80) return refuse("MODEL_NOT_CHRONOLOGICALLY_QUALIFIED");
  const pYes = calibratedYesProbability(x.rawYesProbability, x.calibration);
  // A model's uncertainty is not evidence of alpha. Apply the full conservative
  // uncertainty to BOTH sides rather than selecting whichever looks better.
  const p: Record<Side, number> = {
    YES: Math.max(0, pYes - x.modelUncertainty),
    NO: Math.max(0, 1 - pYes - x.modelUncertainty),
  };
  if (x.unresolvedOrder) return refuse("UNRESOLVED_ORDER_RECONCILIATION", pYes);
  verifyFees(x.fees, x.market, x.accountBinding, x.nowMs);
  const cash = BigInt(x.cashMicros), reserved = BigInt(x.reservedMicros);
  const budget = [cash - reserved, BigInt(x.stakeLimitMicros), BigInt(x.allocationRemainingMicros)]
    .reduce((a,b) => a < b ? a : b);
  if (x.held) {
    // No doubling the stake on a held position. Evaluate protective exits
    // against expected settlement, never against original entry cost.
    if (x.activeMaker || !numeric(x.held.contracts) || x.held.contracts < 1 ||
      x.held.contracts > 1_000_000) {
      return refuse("HELD_POSITION_REQUIRES_RECONCILIATION", pYes);
    }
    const heldBook = x[x.held.side.toLowerCase() as "yes" | "no"];
    const bid = heldBook.bidMicros, n = x.held.contracts;
    if (n > heldBook.bidDepthContracts) return refuse("EXIT_DEPTH_INSUFFICIENT", pYes);
    if (!validEstimate(x.taker, x.nowMs)) return refuse("EXECUTION_COSTS_NOT_VERIFIED", pYes);
    const sale = fillCash(x.fees, "IOC", "SELL", bid, n * 100);
    const hold = p[x.held.side] * n * Number(MICRO);
    const netSale = Number(sale.cashMicros) - n *
      (x.taker.adverseMicrosPerContract + x.taker.latencyMicrosPerContract);
    if (netSale <= hold + 10_000 * n) return refuse("HOLD_HIGHER_VALUE_THAN_EXIT", pYes);
    return { action: "SELL_IOC", side: x.held.side, market: x.market, priceMicros: bid,
      quantityContracts: n, clientOrderId: id([x.market,x.quoteSequence,"SELL",x.held.side,n,bid]),
      expectedNetMicros: Math.floor(netSale - hold),
      conservativeWinProbability: p[x.held.side], pYes,
      candidates: 1, target85Met: p[x.held.side] >= 0.85 };
  }
  // Multiple entries require full reconciliation and a bounded cooldown.
  if (x.tradesInMarket >= 4) return refuse("MARKET_TRADE_LIMIT", pYes);
  if (x.lastSubmittedAtMs !== null && x.nowMs - x.lastSubmittedAtMs < 5_000)
    return refuse("TRADE_COOLDOWN", pYes);
  type Candidate = { side: Side; mode: Mode; price: number; n: number; ev: number; p: number };
  const opportunities: Candidate[] = [];
  for (const side of ["YES","NO"] as const) {
    const q = x[side.toLowerCase() as "yes" | "no"];
    if (p[side] <= 0.5) continue; // Do not claim a win bias absent evidence.
    for (const mode of ["IOC","POST_ONLY_GTC"] as const) {
      if (x.reversal && (mode !== "IOC" || side !== "YES")) continue;
      const execution = mode === "IOC" ? x.taker : x.maker;
      if (!validEstimate(execution, x.nowMs)) continue;
      const price = mode === "IOC" ? q.askMicros : Math.min(q.bidMicros + x.tickMicros, q.askMicros - x.tickMicros);
      if (price < x.tickMicros || price >= 1_000_000 || price % x.tickMicros !== 0) continue;
      const worstCash = BigInt(cashReservation(x.fees, mode, price, 100).allInMicros);
      if (worstCash <= 0n || budget <= 0n) continue;
      const quantity = Math.min(Number(budget / worstCash),
        x.reversal ? REBOUND.maxContracts : 10_000, x.exchangeRemainingContracts, mode === "IOC" ? q.askDepthContracts : 10, 10_000);
      if (!Number.isSafeInteger(quantity) || quantity <= 0) continue;
      const allIn = fillCash(x.fees, mode, "BUY", price, quantity * 100);
      // Worst-case entry debit accounts for per-fill rounding and fragmentation.
      const worstFragmented = BigInt(cashReservation(x.fees, mode, price, 100).entryCashMicros) * BigInt(quantity);
      const conditionalDebit = Number(worstFragmented > BigInt(allIn.cashMicros) ? worstFragmented : BigInt(allIn.cashMicros));
      const fillProb = execution.fillProbabilityPpm / 1_000_000;
      const conditional = p[side] * quantity * 1_000_000 - conditionalDebit -
        (execution.adverseMicrosPerContract + execution.latencyMicrosPerContract) * quantity;
      const expected = fillProb * conditional -
        (1 - fillProb) * execution.nonFillCostMicrosPerOrder;
      // Require meaningful, net positive edge under conservative probability.
      if (expected >= 20_000 * quantity) opportunities.push({
        side, mode, price, n: quantity, ev: Math.floor(expected), p: p[side],
      });
    }
  }
  opportunities.sort((a,b) => b.ev - a.ev);
  const best = opportunities[0];
  if (x.activeMaker) {
    if (!best || best.mode !== "POST_ONLY_GTC" || x.activeMaker.side !== best.side ||
      x.activeMaker.priceMicros !== best.price) {
      return { action: "CANCEL_MAKER", reason: "REPRICE_OR_WITHDRAW_RESTING_ORDER",
        orderId: x.activeMaker.orderId, pYes, candidates: opportunities.length,
        target85Met: Boolean(best && best.p >= 0.85) };
    }
    return refuse("RESTING_ORDER_ALREADY_ACTIVE", pYes, opportunities.length);
  }
  if (!best) return refuse("NO_CONSERVATIVE_FEE_ADJUSTED_EDGE", pYes);
  return {
    action: best.mode === "IOC" ? "BUY_IOC" : "QUOTE_MAKER",
    side: best.side, market: x.market, priceMicros: best.price, quantityContracts: best.n,
    clientOrderId: id([x.market,x.quoteSequence,"BUY",best.mode,best.side,best.n,best.price]),
    expectedNetMicros: best.ev, conservativeWinProbability: best.p, pYes,
    candidates: opportunities.length, target85Met: best.p >= 0.85,
  };
}
