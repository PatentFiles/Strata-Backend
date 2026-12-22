import { dollars, fresh, hash, int } from "../../warren-value/v3/spec";
import { capital, entries, manage, type Costs, type Risk } from "./economics";
import { candidates } from "./models";
import { appendLifecycle, clientOrderId, replayLifecycle, type LifecycleScope, type OrderIntent } from "./lifecycle";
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
  const exit = risk.held ? manage(m, costs, risk.held) : null;
  // Incremental same-side exposure is a new qualification, not an automatic add.
  // Recorded market risk must already include the open position.
  // Fixed stake: no second BUY while a position is held. The remaining
  // cash budget is never allowed to expand account/market exposure.
  const candidate = risk.held ? null : [yes.best, no.best].filter(c => c !== null)
    .sort((a, b) => b.expectedNetMicros - a.expectedNetMicros)[0] ?? null;
  const reason = risk.held ? exit!.reason : risk.stop ? "STOP" :
    m.remainingMs <= S.minRemainingMs ? "CLOSE_GUARD" : !funds.limit ? "NO_BUDGET" :
    candidate ? `${candidate.side}_IOC` :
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
  return { executionAuthority: S.executionAuthority, decisionDigest, intent, observation, estimate, exit,
    sides: [yes, no], reserveMicros: buy?.reserveMicros ?? "0",
    diagnostics: { ...diagnostics, candidates: candidates(m) }, profitabilityEstablished: false };
}

// Re-evaluate from the exact, still-current evidence before a simulated claim.
// A changed snapshot requires a new plan. This is NOT a venue order payload.
export function claimQuote(x: Snapshot, implementationHash: string, intent: OrderIntent, atMs: number) {
  const current = evaluate(x, implementationHash);
  check(current.intent && digest(current.intent) === digest(intent) &&
    fresh(intent.decisionAtMs, atMs, 0), "decision_changed");
  const book = intelligence(x.market).book;
  // Evaluation may use a book up to 1 s old. A claim still requires the book
  // observed at the claim millisecond, matching the one-ms IOC custody rule.
  check(book.observedAtMs === atMs, "refresh_book_before_claim");
  const takeYes = (intent.action === "SELL") === (intent.side === "YES");
  const ladder = takeYes ? book.yesBids : book.noBids;
  const sweep = [];
  let left = intent.centicontracts;
  for (const l of ladder) {
    sweep.push({ priceMicros: intent.action === "BUY" ? 1e6 - l.priceMicros : l.priceMicros,
      centicontracts: l.quantityHundredths });
    left -= l.quantityHundredths;
    if (left <= 0) break;
  }
  check(left <= 0 && sweep.at(-1)?.priceMicros === intent.priceMicros, "depth_changed");
  return { bookAtMs: book.observedAtMs, bestOppositeMicros: sweep[0]!.priceMicros, sweep };
}

/** Single research admission path. No claim can escape the caller's journal,
 * and no response ever contains a signing handle or permission to transmit. */
export function admit(dir: string, x: Snapshot, implementationHash: string,
  worker: { holder: string; fence: number }, atMs: number) {
  const decision = evaluate(x, implementationHash);
  const { intent } = decision;
  if (!intent) return { decision, claimed: false };
  const quote = claimQuote(x, implementationHash, intent, atMs);
  const client = clientOrderId(x.scope, intent);
  const event = { holder: worker.holder, fence: worker.fence, atMs };
  const prior = replayLifecycle(dir, x.scope);
  if (prior.order?.clientOrderId === client && prior.order.claimedAtMs !== null) return { decision, claimed: false };
  if (!prior.order) {
    const plan = appendLifecycle(dir, x.scope, { ...event, type: "PLAN", id: `plan:${client}`, intent,
      ...(intent.action === "BUY" ? { reserveMicros: decision.reserveMicros } : {}) });
    if (plan.duplicate && replayLifecycle(dir, x.scope).order?.claimedAtMs !== null) return { decision, claimed: false };
  } else if (prior.order.clientOrderId !== client || prior.phase !== "PREPARED") {
    return { decision, claimed: false };
  }
  const result = appendLifecycle(dir, x.scope, { ...event, type: "CLAIM", id: `claim:${client}`,
    clientOrderId: client, ...quote });
  return { decision, claimed: result.claimed };
}
