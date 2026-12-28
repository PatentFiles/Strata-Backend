import { cashReservation } from "./cashReservation";
import { fillCash, verifyFees, type FeeEvidence } from "../../warren-value/v3/fees";
import { ceilDiv, dollars, fresh, hash, int, minMoney } from "../../warren-value/v3/spec";
import type { Intelligence } from "./market";
import type { LifecycleScope } from "./lifecycle";
import { check, PARAMETER_HASH, STRIKE as S } from "./spec";

type Side = "YES" | "NO";
export type Risk = LifecycleScope & {
  observedMs: number; receivedMs: number; cash: string; reserved: string; equity: string;
  stakeLimit: string; allocationRemaining: string; marketRisk: string; correlatedRisk: string;
  exchangeRemaining: number; stop: boolean; kill: boolean; reconciled: boolean; unresolved: number;
  held: null | (LifecycleScope & {
    strategyId: string; parameterHash: string; market: string; side: Side; centicontracts: number;
  });
};
type Friction = {
  fillPpm: number; queueHaircutPpm: number; adverseMicros: number;
  latencyMicros: number; cancellationRiskMicros: number;
};
export type Assumptions = { IOC: Friction; POST_ONLY_GTC: Friction };
export type Costs = { fees: FeeEvidence; receivedMs: number; feeClass: "quadratic"; multiplier: 1; override: false;
  friction: Record<Side, Assumptions> };
const unit = 1_000_000n;

export function capital(scope: LifecycleScope, risk: Risk, costs: Costs, m: Intelligence, now: number) {
  const { market } = m.book;
  check(hash(scope.accountBinding) && hash(scope.policyHash) && scope.accountBinding === risk.accountBinding &&
    scope.policyHash === risk.policyHash && risk.reconciled === true && risk.unresolved === 0 &&
    risk.kill === false && typeof risk.stop === "boolean" && fresh(risk.observedMs, now, S.maxRiskAgeMs) &&
    int(risk.receivedMs, risk.observedMs, now) &&
    int(risk.exchangeRemaining, 0, 1_000_000), "risk_unverified");
  const h = risk.held;
  check(h === null || (h.strategyId === S.id && h.parameterHash === PARAMETER_HASH &&
    h.accountBinding === scope.accountBinding && h.policyHash === scope.policyHash && h.market === market &&
    (h.side === "YES" || h.side === "NO") && int(h.centicontracts, 1, 100_000_000)), "position_scope");
  const f = verifyFees(costs.fees, market, scope.accountBinding, now);
  check(int(costs.receivedMs, f.verifiedAtMs, now) &&
    costs.feeClass === "quadratic" && costs.multiplier === 1 && costs.override === false &&
    f.makerRatePpm === S.makerRatePpm && f.takerRatePpm === S.takerRatePpm &&
    f.settlementFeeMicrosPerHundredth === "0", "schedule_changed");
  const equity = dollars(risk.equity);
  // Owner-approved fee-inclusive stake is the maximum debit for this entry.
  // Do not silently apply an additional 1%-of-equity cap or quarter-Kelly.
  // Existing reservations and aggregate exposure still reduce the budget.
  const limit = minMoney(dollars(risk.cash) - dollars(risk.reserved), dollars(risk.stakeLimit),
    dollars(risk.allocationRemaining), dollars(risk.stakeLimit) - dollars(risk.marketRisk),
    dollars(risk.stakeLimit) - dollars(risk.correlatedRisk));
  return { limit: limit > 0n ? limit : 0n, equity };
}

// Conservative effective fill assumption; a queue haircut is not measured queue priority.
function friction(x: Friction) {
  check([x.fillPpm, x.queueHaircutPpm, x.adverseMicros, x.latencyMicros, x.cancellationRiskMicros]
    .every(n => int(n, 0, 1e6)), "execution_inputs");
  return {
    fill: BigInt(x.fillPpm) * (unit - BigInt(x.queueHaircutPpm)) / unit,
    cost: BigInt(x.adverseMicros + x.latencyMicros + S.slippageMicros),
    risk: BigInt(x.cancellationRiskMicros),
  };
}

function quotes(m: Intelligence, side: Side) {
  const yes = side === "YES";
  const { yesBids, noBids } = m.book;
  const probability = yes ? m.yesProbability : m.noProbability;
  return {
    bids: yes ? yesBids : noBids,
    asks: (yes ? noBids : yesBids).map(l => ({ ...l, priceMicros: 1e6 - l.priceMicros })),
    fair: BigInt(Math.floor(probability * 1e6)),
    lower: BigInt(Math.floor(Math.max(0, probability - m.uncertainty) * 1e6)),
    upper: BigInt(Math.ceil(Math.min(1, probability + m.uncertainty) * 1e6)),
  };
}

export function entries(m: Intelligence, costs: Costs, risk: Risk, funds: ReturnType<typeof capital>, side: Side) {
  const { bids, asks, fair } = quotes(m, side);
  // A 67% modeled win probability is a research objective, not a guaranteed
  // 2:1 win/loss ratio. Require the price and costs to justify the trade too.
  const winProbability = side === "YES" ? m.yesProbability : m.noProbability;
  const confidenceFair = BigInt(Math.floor(Math.max(0, winProbability -
    m.uncertainty * S.uncertaintyHaircutPpm / 1_000_000) * 1_000_000));
  const targetMet = winProbability * 1_000_000 >= S.targetWinProbabilityPpm;
  const f = costs.fees;
  const ioc = friction(costs.friction[side].IOC);
  const passive = friction(costs.friction[side].POST_ONLY_GTC);
  const bid = bids[0]!.priceMicros;
  const passiveCost = BigInt(fillCash(f, "POST_ONLY_GTC", "BUY", bid, 100).cashMicros);
  const passiveValue = (confidenceFair - passiveCost - passive.cost) * passive.fill / unit - passive.risk;
  let depth = 0;
  let edgeQualified=false;
  let quantityAffordable=false;
  const levels = asks.map(({ priceMicros: px, quantityHundredths: q }) => {
    const prior = depth;
    depth += q;
    // Minimum IOC edge from the model after uncertainty and costs. For a
    // binary payout of $1, do not infer a guaranteed win from p.
    if (!ioc.fill) return null;
    const conditionalCost = BigInt(fillCash(f, "IOC", "BUY", px, 100).cashMicros) + ioc.cost;
    // Charge unconditional cancellation risk even on a nonfill; check the
    // marginal net value of the actual executable price and fill assumptions.
    const marginal = (confidenceFair - conditionalCost) * ioc.fill / unit - ioc.risk;
    if (marginal < BigInt(S.minEdgeMicros)) return null;
    edgeQualified=true;
    const reserve = BigInt(cashReservation(f, "IOC", px, 100).allInMicros);
    // Fixed-stake mode: use the affordable quantity within the saved budget,
    // available order-book depth and the bounded order capacity. No Kelly
    // multiplier or hidden equity percentage reduces the owner's choice.
    const quantity = targetMet ? Number(minMoney(funds.limit / reserve,
      BigInt(Math.floor(depth / 100)), BigInt(risk.exchangeRemaining))) : 0;
    // Do not pay a higher limit for an amount already available more cheaply.
    if (quantity * 100 <= prior || !quantity) return null;
    quantityAffordable=true;
    let remaining = quantity * 100;
    let gross = 0n, fee = 0n;
    for (const l of asks) {
      const take = Math.min(remaining, l.quantityHundredths);
      const fill = fillCash(f, "IOC", "BUY", l.priceMicros, take);
      gross += BigInt(fill.grossMicros);
      fee += BigInt(fill.netFeeMicros);
      remaining -= take;
      if (!remaining) break;
    }
    const n = BigInt(quantity);
    const conditional = (confidenceFair - ioc.cost) * n - gross - fee;
    const expected = conditional * ioc.fill / unit - ioc.risk * n;
    if (expected < BigInt(S.minEdgeMicros) * n) return null;
    return { side, quantity, priceMicros: px, reserveMicros: String(reserve * n),
      grossMicros: String(gross), feesMicros: String(fee), grossEdgeMicros: Number(fair - ceilDiv(gross, n)),
      feeMicros: Number(ceilDiv(fee, n)), sweepCostMicros: String(gross - BigInt(asks[0]!.priceMicros) * n),
      netEdgeMicros: Number(expected / n), expectedNetMicros: Number(expected) };
  });
  const best = levels.filter(x => x !== null).sort((a, b) => b.expectedNetMicros - a.expectedNetMicros)[0] ?? null;
  return { side, levelsEvaluated: levels.length, best,
    rejection: best ? null : !targetMet ? "WIN_PROBABILITY_BELOW_TARGET" : !funds.limit ? "NO_STAKE_BUDGET" :
      !ioc.fill ? "NO_FILL_PROBABILITY" : asks.length===0 ? "NO_EXECUTABLE_DEPTH" :
      !edgeQualified ? "NEGATIVE_FEE_ADJUSTED_EDGE" :
      !quantityAffordable ? "MINIMUM_WHOLE_CONTRACT_UNAFFORDABLE" : "AGGREGATE_DEPTH_OR_EDGE_FAILED",
    modeledWinProbability: winProbability,confidenceFairMicros:Number(confidenceFair),
    passive: { priceMicros: bid, modeledUnitValueMicros: Number(passiveValue), eligible: false as const } };
}

export function manage(m: Intelligence, costs: Costs, h: NonNullable<Risk["held"]>) {
  const { bids, upper, lower, fair } = quotes(m, h.side);
  const ioc = friction(costs.friction[h.side].IOC);
  let left = h.centicontracts;
  let cash = 0n, fees = 0n, priceMicros = 0;
  for (const l of bids) {
    const take = Math.min(left, l.quantityHundredths);
    const fill = fillCash(costs.fees, "IOC", "SELL", l.priceMicros, take);
    cash += BigInt(fill.cashMicros);
    fees += BigInt(fill.netFeeMicros);
    priceMicros = l.priceMicros;
    left -= take;
    if (!left) break;
  }
  const size = BigInt(h.centicontracts);
  const net = cash - ceilDiv(ioc.cost * size, 100n);
  const holdFair = fair * size / 100n;
  const holdUpper = ceilDiv(upper * size, 100n);
  // Exit only when liquidation beats expected settlement after costs. A small
  // BTC reversal alone is not an exit. Do not hold solely to avoid a fee.
  const advantage = (net - holdFair) * ioc.fill / unit - ceilDiv(ioc.risk * size, 100n);
  const unavailable = left > 0 || m.remainingMs <= S.minRemainingMs || !ioc.fill;
  const exit = !unavailable && advantage > ceilDiv(BigInt(S.exitBufferMicros) * size, 100n);
  return { reason: unavailable ? "MONITOR" : exit ? "EXIT" : "HOLD", priceMicros: exit ? priceMicros : null,
    netSaleMicros: left ? null : String(net), exitFeesMicros: left ? null : String(fees),
    downsideVsSaleMicros: left ? null : String(net > 0n ? net : 0n),
    holdMicros: String(fair * size / 100n), holdLowMicros: String(lower * size / 100n),
    holdHighMicros: String(holdUpper) };
}
