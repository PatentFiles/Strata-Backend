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
  // Only a terminal, filled sale in this account and market qualifies.
  // Missing on older archived inputs. Never use an intent as a fill.
  // Absent for older evidence and every START without express consent.
  sizing?: "SAVED_ALLOCATION";
  /** Optional, owner-selected range for one run. Absent means standard V4. */
  entryRange?: "ONE_TO_FIFTEEN";
  previousSale?: { market: string; side: Side; filledAtMs: number } | null;
  held: null | (LifecycleScope & {
    strategyId: string; parameterHash: string; market: string; side: Side; centicontracts: number;
    // Fee-inclusive remaining position basis, amortized after partial fills.
    basisMicros?: string;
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
  check(risk.sizing===undefined || risk.sizing==="SAVED_ALLOCATION","risk_sizing");
  check(risk.entryRange === undefined || risk.entryRange === "ONE_TO_FIFTEEN", "entry_range");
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
  const sale = risk.previousSale;
  check(!sale || (sale.market === market && (sale.side === "YES" || sale.side === "NO") &&
    int(sale.filledAtMs, 1, now)), "sale_scope");
  const spendable = minMoney(equity, dollars(risk.cash) - dollars(risk.reserved));
  return { limit: limit > 0n ? limit : 0n, equity, spendable: spendable > 0n ? spendable : 0n };
}

/** Binary payout Kelly in integer micros. With all-in cost c, optimal
 * fraction of cash risked is (p-c)/(1-c). Size against the worst allowed
 * limit, including fees and stress. Fund the full custody debit separately.
 * Fractional Kelly is a risk ceiling, not a calibration or profit claim. */
export function growthBudget(cash: bigint, fair: bigint, cost: bigint) {
  if (cash <= 0n || cost <= 0n || cost >= unit || fair <= cost || fair > unit) return 0n;
  return cash * (fair - cost) * BigInt(S.kellyFractionPpm) / ((unit - cost) * unit);
}

export function payout(cost: bigint, count: bigint) {
  const win = count * unit - cost;
  check(cost > 0n && win > 0n, "payout_invalid");
  return {
    allInEntryMicros: String(cost), winProfitMicros: String(win),
    breakEvenPpm: Number(ceilDiv(cost, count)), rewardRiskPpm: Number(win * unit / cost),
    payoutBand: win >= 3n * cost ? "3+" : win >= 2n * cost ? "2-3" :
      2n * win >= 3n * cost ? "1.5-2" : "BELOW_1.5",
  };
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
  // In the low-price profile, qualification is relative to the executable
  // price. The same net edge, uncertainty, trend and liquidity math applies
  // on each side. A quote alone never implies a profitable opportunity.
  const ranged = risk.entryRange === "ONE_TO_FIFTEEN";
  const top = asks[0]!;
  const outside = ranged && (top.priceMicros < S.lowPrice.minMicros || top.priceMicros > S.lowPrice.maxMicros);
  const targetMet = ranged || winProbability * 1_000_000 >= S.targetWinProbabilityPpm;
  const f = costs.fees;
  const ioc = friction(costs.friction[side].IOC);
  const passive = friction(costs.friction[side].POST_ONLY_GTC);
  const bid = bids[0]!.priceMicros;
  const passiveCost = BigInt(fillCash(f, "POST_ONLY_GTC", "BUY", bid, 100).cashMicros);
  const passiveValue = (confidenceFair - passiveCost - passive.cost) * passive.fill / unit - passive.risk;
  let depth = 0;
  // Charge a fresh round-trip stress on same-side reentry. Prior fees are
  // sunk. Use current spread and sale fees, never the previous realized loss.
  const repeat = S.reentrySpreadGuard && risk.previousSale?.side === side;
  const sellNow = repeat ? BigInt(fillCash(f, "IOC", "SELL", bid, 100).cashMicros) - ioc.cost : 0n;
  // Keep the signed distance to the gate even when no order qualifies.
  // Use conditional dollars here so the band has the same scale as an ask.
  let topShortfallMicros: number | null = null;
  let repeatRejected=false;
  // A favorable last tick may be transient. Require positive marginal EV
  // at the actual limit even if that move disappears. An adverse move
  // never improves qualification, ranking, or sizing.
  const tickPenalty = BigInt(Math.ceil(Math.max(0, side === "YES" ? m.lastTickYesDelta : -m.lastTickYesDelta) * 1e6));
  const adversePenalty = BigInt(Math.ceil(Math.max(0,
    side === "YES" ? -m.continuationYesDelta : m.continuationYesDelta) * 1e6));
  let continuationRejected = false;
  let tickRejected = false;
  let edgeQualified=false;
  let quantityAffordable=false;
  const levels = asks.map(({ priceMicros: px, quantityHundredths: q }) => {
    // A marketable IOC consumes the cheapest offers first. Never skip a
    // sub-cent best ask to justify a deeper level, or sweep above 15 cents.
    if (outside || (ranged && px > S.lowPrice.maxMicros)) return null;
    const prior = depth;
    depth += q;
    // Minimum IOC edge from the model after uncertainty and costs. For a
    // binary payout of $1, do not infer a guaranteed win from p.
    if (!ioc.fill) return null;
    const conditionalCost = BigInt(fillCash(f, "IOC", "BUY", px, 100).cashMicros) + ioc.cost;
    // Charge unconditional cancellation risk even on a nonfill; check the
    // marginal net value of the actual executable price and fill assumptions.
    const extra = repeat && BigInt(px) > sellNow ? BigInt(px) - sellNow : 0n;
    const marginal = (confidenceFair - conditionalCost - extra) * ioc.fill / unit - ioc.risk;
    if (prior === 0) {
      const required = ceilDiv((BigInt(S.minEdgeMicros) + ioc.risk) * unit, ioc.fill);
      topShortfallMicros = Number(required + conditionalCost + extra - confidenceFair);
    }
    if (marginal < BigInt(S.minEdgeMicros)) {
      if (extra && marginal + extra * ioc.fill / unit >= BigInt(S.minEdgeMicros)) repeatRejected=true;
      return null;
    }
    if ((confidenceFair - tickPenalty - conditionalCost - extra) * ioc.fill / unit - ioc.risk <= 0n) {
      tickRejected = true;
      return null;
    }
    // Require positive marginal value at the actual limit after costs in
    // BOTH scenarios. Do not double-count overlapping price moves or use
    // the favorable direction to increase Kelly size or excuse a repeat.
    if ((confidenceFair - adversePenalty - conditionalCost - extra) * ioc.fill / unit - ioc.risk <= 0n) {
      continuationRejected = true;
      return null;
    }
    edgeQualified=true;
    const reservation = cashReservation(f, "IOC", px, 100);
    const reserve = BigInt(reservation.allInMicros);
    const budget = growthBudget(funds.spendable, confidenceFair, conditionalCost + extra + ceilDiv(ioc.risk * unit, ioc.fill));
    const quantity = targetMet ? Number(minMoney(minMoney(funds.limit, budget) / reserve,
      BigInt(Math.floor(depth / 100)), BigInt(risk.exchangeRemaining))) : 0;
    // Do not pay a higher limit for an amount already available more cheaply.
    if (quantity * 100 <= prior || !quantity) return null;
    quantityAffordable=true;
    const levelDepth = depth;
    function priceSize(quantity: number, allocated=false) {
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
      const conditional = (confidenceFair - ioc.cost - extra) * n - gross - fee;
      const expected = conditional * ioc.fill / unit - ioc.risk * n;
      if (expected < BigInt(S.minEdgeMicros) * n) return null;
      // Stress a full fill at the limit separately from the observed-depth
      // sweep. Quotes never acquire receipt or realized P&L status.
      const limitCost = BigInt(fillCash(f, "IOC", "BUY", px, 100).cashMicros) * n;
      const sweep = payout(gross + fee, n);
      // An IOC may fill entirely at its limit after cheaper depth vanishes.
      // Rank by that outcome under the same fees, haircut and friction. Keep
      // sweep EV and the fragmented custody ceiling as separate evidence.
      const limitExpected = ((confidenceFair - ioc.cost - extra) * n - limitCost) * ioc.fill / unit - ioc.risk * n;
      const stressed = limitExpected < expected ? limitExpected : expected;
      return { ...sweep,
        ...(ranged ? { priceBand: px < S.lowPrice.splitMicros ? "EXTREME" : "HIGH_REWARD" } : {}),
        limitLossMicros: String(limitCost), stressedNetMicros: Number(stressed),
        maximumLossMicros: String(BigInt(reservation.entryCashMicros) * n),
        riskBudgetMicros: String(allocated ? funds.limit : minMoney(funds.limit, budget)), repeat,
        sizing: allocated ? "SAVED_ALLOCATION" : "FRACTIONAL_KELLY",
        kellyBudgetMicros: String(minMoney(funds.limit,budget)),
        reentryHurdleMicros: Number(extra), returnOnRiskPpm: Number(expected * unit / (gross + fee)),
        depthHundredths: levelDepth, side, quantity, priceMicros: px, reserveMicros: String(reserve * n),
        grossMicros: String(gross), feesMicros: String(fee), grossEdgeMicros: Number(fair - ceilDiv(gross, n)),
        feeMicros: Number(ceilDiv(fee, n)), sweepCostMicros: String(gross - BigInt(asks[0]!.priceMicros) * n),
        netEdgeMicros: Number(expected / n), expectedNetMicros: Number(expected) };
    }
    // Rank exactly the quantities that passed the original round-trip
    // budget screen. An extra contract cannot rescue a pass, cross to a
    // worse ask, or change the winning side. Freeze cumulative depth here.
    const base = priceSize(quantity);
    if (!base) return null;
    return { base, expand() {
      // No incremental size if the original uncertainty haircut already
      // puts this side below its probability target.
      if (!ranged && S.expansionRequiresHaircutTarget && confidenceFair < BigInt(S.targetWinProbabilityPpm)) return base;
      if (f.precision !== "DIRECT_0_0001" || reservation.settlementCashMicros !== "0") return base;
      // A fragmented BUY at the limit bounds the possible loss. Any SELL
      // returns nonnegative cash after fees on this grid. Still lock the
      // entire exit fee separately for custody, even on a partial fill.
      const loss = BigInt(reservation.entryCashMicros);
      // Only the quantity can change. Keep the exact approved price and
      // depth, the original Kelly qualification, and the haircut gate.
      // Full allocation must still fund purchase, fees and exit reserves.
      const allocated = risk.sizing === "SAVED_ALLOCATION";
      const count = Number(minMoney((allocated ? funds.limit : budget) / loss, funds.limit / reserve,
        BigInt(Math.floor(levelDepth / 100)), BigInt(risk.exchangeRemaining), BigInt(S.maxContractsPerOrder)));
      if (count <= quantity) return base;
      const larger = priceSize(count, allocated);
      if (!larger || larger.stressedNetMicros <= base.stressedNetMicros ||
          larger.expectedNetMicros <= base.expectedNetMicros ||
          BigInt(larger.winProfitMicros) <= BigInt(base.winProfitMicros)) return base;
      check(BigInt(larger.maximumLossMicros) <= BigInt(larger.riskBudgetMicros) &&
        BigInt(larger.reserveMicros) <= funds.limit, "size_exceeds_budget");
      return larger;
    } };
  });
  // Prefer greater payout at the limit only for equal stressed net EV.
  // A larger advertised payout cannot override a better risk-adjusted bid.
  const limitWin = (q: number, loss: string) => q * 1_000_000 - Number(loss);
  const selected = levels.filter(x => x !== null).sort((a, b) =>
    b.base.stressedNetMicros - a.base.stressedNetMicros ||
    limitWin(b.base.quantity, b.base.maximumLossMicros) - limitWin(a.base.quantity, a.base.maximumLossMicros) ||
    a.base.priceMicros - b.base.priceMicros)[0];
  const best = selected?.expand() ?? null;
  // Only adjust the sleep following a clean, flat check. At lower asks
  // retain the original probability OR economic gate before watching a
  // narrow miss on the other gate. Never carry a quote into the next cycle.
  const lowerPrice = !outside && top.priceMicros <= S.payoutWatchAskMicros;
  const gap = lowerPrice ? S.payoutWatchEdgeGapMicros : S.nearEdgeBandMicros;
  const priceMiss = targetMet && !edgeQualified && topShortfallMicros !== null &&
    topShortfallMicros > 0 && topShortfallMicros <= gap;
  const probabilityMiss = lowerPrice && !targetMet && edgeQualified &&
    winProbability * 1_000_000 >= S.targetWinProbabilityPpm - S.payoutWatchProbabilityGapPpm &&
    topShortfallMicros !== null && topShortfallMicros <= 0;
  const nearEdge = !best && (priceMiss || probabilityMiss) && !risk.held && !risk.stop && !risk.previousSale &&
    risk.exchangeRemaining > 0 && top.quantityHundredths >= 100 &&
    funds.limit >= BigInt(cashReservation(f, "IOC", top.priceMicros, 100).allInMicros);
  return { side, levelsEvaluated: levels.length, best, topShortfallMicros, nearEdge,
    rejection: best ? null : outside ? "OUTSIDE_ENTRY_RANGE" : !targetMet ? "WIN_PROBABILITY_BELOW_TARGET" : !funds.limit ? "NO_STAKE_BUDGET" :
      !ioc.fill ? "NO_FILL_PROBABILITY" : asks.length===0 ? "NO_EXECUTABLE_DEPTH" :
      !edgeQualified && tickRejected ? "LATEST_TICK_DEPENDENT" :
      !edgeQualified && continuationRejected ? "ADVERSE_CONTINUATION" :
      !edgeQualified && repeatRejected ? "REENTRY_COST" :
      !edgeQualified ? "NEGATIVE_FEE_ADJUSTED_EDGE" :
      !quantityAffordable ? "MINIMUM_WHOLE_CONTRACT_UNAFFORDABLE" : "AGGREGATE_DEPTH_OR_EDGE_FAILED",
    adversePenaltyMicros: Number(adversePenalty), lastTickPenaltyMicros: Number(tickPenalty), modeledWinProbability: winProbability,confidenceFairMicros:Number(confidenceFair),
    passive: { priceMicros: bid, modeledUnitValueMicros: Number(passiveValue), eligible: false as const } };
}

export function manage(m: Intelligence, costs: Costs, h: NonNullable<Risk["held"]>, stopping = false) {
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
  // A marginal model disagreement can crystallize a loss during a brief
  // reversal. Before averaging starts, require the sale to beat the
  // optimistic hold case too. Keep the original STOP, final minute and
  // profitable exit paths. Never treat a partial ladder as a full sale.
  const basis = h.basisMicros === undefined ? null : dollars(h.basisMicros);
  const earlyLoss = !stopping && !unavailable && m.remainingMs > S.windowMs &&
    basis !== null && cash <= basis;
  const stressPpm = earlyLoss ? S.earlyLossExitUncertaintyPpm : S.exitUncertaintyPpm;
  const buffer = ceilDiv(BigInt(S.exitBufferMicros) * size, 100n);
  const stress = stopping ? 0n : ceilDiv((holdUpper - holdFair) * BigInt(stressPpm) * ioc.fill, unit * unit);
  const threshold = buffer + stress;
  const exit = !unavailable && advantage > threshold;
  return { reason: unavailable ? "MONITOR" : exit ? "EXIT" : "HOLD", priceMicros: exit ? priceMicros : null,
    positionBasisMicros: h.basisMicros ?? null, earlyLossGuard: earlyLoss,
    advantageMicros: unavailable ? null : String(advantage), thresholdMicros: String(threshold),
    uncertaintyBufferMicros: String(stress), remainingDepthShortfallHundredths: left,
    netSaleMicros: left ? null : String(net), exitFeesMicros: left ? null : String(fees),
    downsideVsSaleMicros: left ? null : String(net > 0n ? net : 0n),
    holdMicros: String(fair * size / 100n), holdLowMicros: String(lower * size / 100n),
    holdHighMicros: String(holdUpper) };
}
