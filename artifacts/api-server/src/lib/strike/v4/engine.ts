import { dollars, fresh, hash, int } from "../../warren-value/v3/spec";
import { capital, entries, manage, type Costs, type Risk } from "./economics";
import { candidates } from "./models";
import { type LifecycleScope, type OrderIntent } from "./lifecycle";
import { classifyRead, intelligence, type MarketInput } from "./market";
import { check, digest, PARAMETER_HASH, STRIKE as S } from "./spec";

export type Snapshot = {
  scope: LifecycleScope;
  market: MarketInput;
  costs: Costs;
  risk: Risk;
  // Original receipt and content digest for the friction scenario, not a fitted alpha.
  assumptions: { observedMs: number; receivedMs: number; sha256: string };
};

/** Pure, one observation per call. Failure invalidates the whole candidate;
 * callers must never reuse the prior decision after a gap or thrown refusal. */
export function evaluate(x: Snapshot, implementationHash: string) {
  const { scope, risk, market, costs, assumptions } = x;
  const { settlement: s, status, discovery } = market;
  const { nowMs: now, market: ticker, closeMs } = s;
  const disposition = classifyRead("direct_entry_exact_market_expired_during_read",
    s.openMs, status.readStartMs, status.receivedMs);
  check(disposition !== "ROLLOVER_DISCARD" || status.market !== s.market ||
    s.closeMs !== s.openMs + S.durationMs, "rollover_discard");
  check(hash(implementationHash) && int(assumptions.observedMs, 1, assumptions.receivedMs) &&
    int(assumptions.receivedMs, 1, now) && fresh(assumptions.observedMs, now, S.maxAgeMs) &&
    fresh(assumptions.receivedMs, now, S.maxAgeMs) && digest(costs.friction) === assumptions.sha256, "assumptions");
  check(costs.fees.marketMetadataDigest === s.officialTermsDigest, "fee_market_terms");
  const m = intelligence(market);
  const funds = capital(scope, risk, costs, m, now);
  const yes = entries(m, costs, risk, funds, "YES");
  const no = entries(m, costs, risk, funds, "NO");
  const exit = risk.held ? manage(m, costs, risk.held, risk.stop) : null;
  // Incremental same-side exposure is a new qualification, not an automatic add.
  // Recorded market risk must already include the open position.
  // Fixed stake: no second BUY while a position is held. The remaining
  // cash budget is never allowed to expand account/market exposure.
  const candidate = risk.held ? null : [yes.best, no.best].filter(c => c !== null)
    .sort((a, b) => b.stressedNetMicros - a.stressedNetMicros)[0] ?? null;
  const reason = risk.held ? exit!.reason : risk.stop ? "STOP" :
    m.remainingMs <= S.minRemainingMs ? "CLOSE_GUARD" : !funds.limit ? "NO_BUDGET" :
    candidate ? `${candidate.side}_IOC` :
    yes.rejection === "OUTSIDE_ENTRY_RANGE" && no.rejection === "OUTSIDE_ENTRY_RANGE"
      ? "OUTSIDE_ENTRY_RANGE" :
    yes.rejection === "WIN_PROBABILITY_BELOW_TARGET" && no.rejection === "WIN_PROBABILITY_BELOW_TARGET"
      ? "WIN_PROBABILITY_BELOW_TARGET" : "NO_NET_EDGE_OR_SIZE";
  const buy = !risk.stop && m.remainingMs > S.minRemainingMs ? candidate : null;
  const identity = { strategyId: S.id, version: S.version, parameterHash: PARAMETER_HASH, implementationHash };
  const decisionDigest = digest({ ...identity, snapshot: x });
  const common = { decisionDigest, decisionAtMs: now, expiresAtMs: now + 1, closeMs, market: ticker,
    mode: "IOC" as const };
  const intent: OrderIntent | null = buy ? { ...common, side: buy.side, action: "BUY",
    priceMicros: buy.priceMicros, centicontracts: buy.quantity * 100 } :
    risk.held && exit?.priceMicros ? { ...common, side: risk.held.side, action: "SELL",
      priceMicros: exit.priceMicros, centicontracts: risk.held.centicontracts } : null;
  const estimate = {
    market: ticker, observedAtMs: now, remainingMs: m.remainingMs, yesProbability: m.yesProbability,
    noProbability: m.noProbability, uncertainty: m.uncertainty, regime: m.regime,
    yesAskMicros: m.yesAskMicros, noAskMicros: m.noAskMicros, grossEdgeMicros: buy?.grossEdgeMicros ?? null,
    netEdgeMicros: buy?.netEdgeMicros ?? null, feeMicros: buy?.feeMicros ?? null,
    entryReason: buy ? `${buy.side}_IOC` : "PASS",
    exitReason: risk.held ? exit!.reason : "FLAT",
  };
  const tick = s.ticks.at(-1)!;
  const source = (kind: string, data: unknown, observedMs: number, receivedMs = observedMs) =>
    ({ kind, sha256: digest(data), observedMs, receivedMs });
  const sources = [
    source("BRTI_1HZ", s, tick.sourceAtMs, tick.receivedAtMs),
    source("MARKET", { terms: market.terms, status }, status.observedMs, status.receivedMs),
    source("BOOK", market.frames, m.book.providerAtMs, m.book.observedAtMs),
    source("FEES", costs.fees, costs.fees.verifiedAtMs, costs.receivedMs),
    source("RISK", risk, risk.observedMs, risk.receivedMs),
    { kind: "FRICTION", ...assumptions },
  ];
  if (discovery) sources.push(source(discovery.venue, discovery, discovery.observedMs, discovery.receivedMs));
  const observation = {
    ...identity, ticker, decisionMs: now, regime: m.regime, reason, pYes: m.yesProbability,
    action: buy?.side ?? "ABSTAIN", sources,
    ...(buy ? { entryCents: (buy.side === "YES" ? m.yesAskMicros : m.noAskMicros) / 10_000,
      quantity: buy.quantity, expectedNetCents: buy.expectedNetMicros / 10_000 } : {}),
  };
  const { book: _book, ...diagnostics } = m;
  const decisionEconomics = {
    evaluatedAtMs: now, uncertainty: m.uncertainty, pYes: m.yesProbability, regime: m.regime,
    entry: buy, exit, previousSaleAtMs: risk.previousSale?.filledAtMs ?? null,
  };
  return { executionAuthority: S.executionAuthority, decisionDigest, intent, observation, estimate, exit, decisionEconomics,
    nearEdge: (reason === "NO_NET_EDGE_OR_SIZE" || reason === "WIN_PROBABILITY_BELOW_TARGET") &&
      (yes.nearEdge || no.nearEdge) &&
      m.remainingMs > S.minRemainingMs + S.maxBookAgeMs,
    sides: [yes, no], reserveMicros: buy?.reserveMicros ?? "0",
    diagnostics: { ...diagnostics, candidates: candidates(m) }, profitabilityEstablished: false };
}
