/** Independent exit-only replay. No strategy selection, worker, signer, database or network. */
import { marketStrikeEvidence } from "../../rolloverStrikeDiagnostics";
import {
  OrderBooks,
  bestBid,
  copyBook,
  freshBook,
  visible,
  type Book,
} from "./book";
import {
  digest,
  parseEvent,
  parseFees,
  feesCurrent,
  fillCash,
  object,
  type Experiment,
  type FeeTerms,
  type FeeMode,
  type Side,
} from "./schema";
import {
  EXIT_LANES,
  RecrossPolicy,
  type FrozenEntry,
  type ExitLane,
  type ExitReason,
  type EntryManifest,
  type ExitStudyPlan,
} from "./exitStudyPolicy";

type Attempt = {
  atMs: number;
  reason: ExitReason;
  quoteAgeMs: number;
  displayedHundredths: number;
  filledHundredths: number;
  feeMicros: string;
  status: string;
};
type Pending = {
  due: number;
  book: Book;
  limit: number;
  oldest: number;
  version: string;
  reason: ExitReason;
};
type Lane = {
  name: ExitLane;
  mode: FeeMode;
  lag: number;
  policy: RecrossPolicy;
  left: number;
  cash: bigint;
  fees: bigint;
  spent: Map<number, number>;
  pending?: Pending;
  firstSignal?: ExitReason;
  signal?: ExitReason;
  bad: Set<string>;
  attempts: Attempt[];
  signals: Partial<Record<ExitReason, number>>;
};
type Window = {
  entry: FrozenEntry;
  lanes: Lane[];
  target: number | null;
  open: number;
  close: number;
  meta: number;
  lastSource: number;
  lastReceipt: number;
  history: { t: number; p: number }[];
  result?: Side;
  lastBook: number;
  bad: Set<string>;
  controls: EntryManifest["controls"];
};
const version = (f: FeeTerms) =>
  digest([
    f.publicationDigest,
    f.market,
    f.mode,
    f.exitRatePpm,
    f.exitMultiplierPpm,
    f.settlementFeeMicrosPerHundredth,
    f.rounding,
  ]);
export class ExitStudy {
  private books = new OrderBooks();
  private fees = new Map<string, FeeTerms>();
  private windows = new Map<string, Window>();
  private active = new Set<Window>();
  constructor(
    readonly exp: Experiment,
    readonly plan: ExitStudyPlan,
    readonly manifest: EntryManifest,
  ) {
    for (const entry of manifest.entries) {
      const lanes: Lane[] = [];
      for (const mode of ["REVIEWED", "DURABLE"] as const)
        for (const lag of exp.latencyMs)
          for (const name of EXIT_LANES)
            lanes.push({
              name,
              mode,
              lag,
              policy: new RecrossPolicy(),
              left: entry.quantityHundredths,
              cash: -BigInt(entry.cashDebitMicros),
              fees: BigInt(entry.feeMicros),
              spent: new Map(),
              bad: new Set(),
              attempts: [],
              signals: {},
            });
      this.windows.set(entry.market, {
        entry,
        lanes,
        target: null,
        open: 0,
        close: 0,
        meta: 0,
        lastSource: 0,
        lastReceipt: 0,
        history: [],
        lastBook: 0,
        bad: new Set(),
        controls: manifest.controls.filter((c) => c.market === entry.market),
      });
    }
  }
  // Any recorded operational intervention censors the entire paired window.
  // No hypothetical close can be treated as authority to trade through STOP/KILL.
  push(raw: unknown) {
    const e = parseEvent(raw),
      now = e.availableAtMs;
    for (const w of this.active) {
      for (const l of w.lanes)
        if (l.pending && l.pending.due <= now) {
          this.dispatch(w, l, l.pending);
          l.pending = undefined;
        }
      if (now >= w.close) {
        if (w.lastBook < w.close - 5000) w.bad.add("BOOK_TAIL_MISSING");
        this.active.delete(w);
      }
    }
    if (e.kind === "MARKET") {
      const m = object(e.payload.market),
        w = this.windows.get(String(m.ticker));
      if (!w) return;
      const start = Date.parse(String(m.open_time)),
        end = Date.parse(String(m.close_time));
      const strike = marketStrikeEvidence(m).value;
      if (
        w.open &&
        (w.open !== start ||
          w.close !== end ||
          (strike !== null && w.target !== null && strike !== w.target))
      )
        w.bad.add("IDENTITY_CHANGED");
      w.open = start;
      w.close = end;
      w.meta = e.receivedAtMs;
      if (strike !== null) w.target = strike;
      if (w.entry.filledAtMs < start || w.entry.availableAtMs >= end)
        w.bad.add("FILL_OUTSIDE_MARKET");
      if (now < end) this.active.add(w);
      const settled = Date.parse(String(m.settlement_ts));
      if (
        m.status === "finalized" &&
        (m.result === "yes" || m.result === "no") &&
        settled >= end &&
        settled <= e.receivedAtMs
      ) {
        if (w.result && m.result !== w.result) w.bad.add("SETTLEMENT_CHANGED");
        w.result = m.result;
        this.settle(w, now);
      }
      return;
    }
    if (e.kind === "FEE") {
      const f = parseFees(e.payload, now);
      this.fees.set(f.market + ":" + f.mode, f);
      return;
    }
    if (e.kind === "GAP") {
      this.books.invalidateAll();
      for (const w of this.active) w.bad.add("RECORDED_GAP");
      return;
    }
    if (e.kind === "WS") {
      const u = this.books.apply(e.payload, e.receivedAtMs, now);
      for (const t of u.invalidated)
        this.windows.get(t)?.bad.add("BROKEN_BOOK_SEQUENCE");
      if (!u.market) return;
      const w = this.windows.get(u.market),
        b = this.books.books.get(u.market);
      if (!w || !b) return;
      if (
        w.lastBook &&
        now - w.lastBook > 5000 &&
        now >= w.open &&
        now <= w.close
      )
        w.bad.add("BOOK_GAP_OVER_FIVE_SECONDS");
      w.lastBook = now;
      if (this.active.has(w)) this.schedule(w, now);
      return;
    }
    if (e.kind !== "BTC") return;
    for (const w of this.active) {
      if (now < w.open || now >= w.close) continue;
      const price = Number(e.payload.price),
        source = Number(e.payload.providerAtMs);
      const fresh =
        Number.isFinite(price) &&
        price > 0 &&
        w.target !== null &&
        source <= e.receivedAtMs &&
        now - source <= 5000 &&
        now - w.meta <= 5000;
      if (!fresh || !freshBook(this.books.books.get(w.entry.market), now)) {
        w.bad.add("STALE_FEED_OR_BOOK");
        continue;
      }
      if (
        w.lastSource &&
        source !== w.lastSource &&
        (source < w.lastSource ||
          source - w.lastSource > 5000 ||
          e.receivedAtMs - w.lastReceipt > 5000)
      )
        w.bad.add("BTC_CONTINUITY");
      if (w.lastSource === source) continue;
      w.lastSource = source;
      w.lastReceipt = e.receivedAtMs;
      w.history = w.history.filter((p) => e.receivedAtMs - p.t <= 30000);
      w.history.push({ p: price, t: e.receivedAtMs });
      w.history = w.history.slice(-180);
      const first = w.history[0]!,
        elapsed = e.receivedAtMs - first.t;
      const velocity =
        elapsed > 0 ? ((price - first.p) * 60000) / elapsed : null;
      if (now < w.entry.availableAtMs) continue;
      for (const l of w.lanes) {
        if (!l.left) continue;
        const d = l.policy.observe({
          lane: l.name,
          side: w.entry.side,
          buffer: price - w.target!,
          velocity,
          atMs: e.receivedAtMs,
          providerAtMs: source,
          fresh,
        });
        if (d.recross) l.signals.RECROSS = (l.signals.RECROSS ?? 0) + 1;
        if (d.momentum) l.signals.MOMENTUM = (l.signals.MOMENTUM ?? 0) + 1;
        if (d.reason) {
          l.firstSignal ??= d.reason;
          l.signal = d.reason;
        }
      }
      this.schedule(w, now);
    }
  }
  private schedule(w: Window, now: number) {
    if (
      now < w.entry.availableAtMs ||
      now < w.open ||
      now >= w.close ||
      w.bad.size ||
      w.controls.some((c) => c.atMs <= now)
    )
      return;
    const b = this.books.books.get(w.entry.market);
    if (!freshBook(b, now) || now - w.lastSource > 5000 || now - w.meta > 5000)
      return;
    for (const l of w.lanes) {
      if (!l.left || !l.signal || l.pending) continue;
      const f = this.fees.get(w.entry.market + ":" + l.mode);
      if (!feesCurrent(f, now)) {
        l.bad.add("DECISION_FEE_UNAVAILABLE");
        continue;
      }
      const bid = bestBid(b, w.entry.side);
      if (bid === null || bid < w.entry.minimumExitPriceTick) continue;
      l.pending = {
        due: now + l.lag,
        oldest: Math.min(w.lastSource, w.meta, b.providerAtMs),
        book: copyBook(b),
        limit: bid,
        version: version(f),
        reason: l.signal,
      };
    }
  }
  private dispatch(w: Window, l: Lane, p: Pending) {
    const now = p.due,
      b = this.books.books.get(w.entry.market),
      f = this.fees.get(w.entry.market + ":" + l.mode);
    if (w.controls.some((c) => c.atMs <= now) || w.bad.size) return;
    const a: Attempt = {
      atMs: now,
      reason: p.reason,
      quoteAgeMs: now - p.book.providerAtMs,
      displayedHundredths: 0,
      filledHundredths: 0,
      feeMicros: "0",
      status: "EXPIRED",
    };
    if (l.attempts.length >= 5000) {
      l.bad.add("ATTEMPT_BUDGET");
      return;
    }
    l.attempts.push(a);
    if (now >= w.close || now - p.oldest > 5000 || !freshBook(b, now)) return;
    if (!feesCurrent(f, now) || version(f) !== p.version) {
      l.bad.add("WIRE_FEE_UNAVAILABLE_OR_CHANGED");
      return;
    }
    const orig = p.book[w.entry.side];
    let fees = 0n;
    for (const level of visible(b, w.entry.side, "SELL", p.limit)) {
      const size = Math.max(
        0,
        Math.floor(
          (Math.min(level.quantityHundredths, orig.get(level.tick) ?? 0) *
            this.exp.liquidityHaircutPpm) /
            1e6,
        ) - (l.spent.get(level.tick) ?? 0),
      );
      a.displayedHundredths += size;
      const q = Math.min(l.left, size);
      if (!q) continue;
      const fill = fillCash(f, "SELL", level.tick, q);
      l.spent.set(level.tick, (l.spent.get(level.tick) ?? 0) + q);
      l.cash += fill.cashMicros;
      l.fees += fill.feeMicros;
      fees += fill.feeMicros;
      l.left -= q;
      a.filledHundredths += q;
    }
    a.status = !a.filledHundredths
      ? "ZERO_FILL"
      : l.left
        ? "PARTIAL_FILL"
        : "FILLED";
    a.feeMicros = String(fees);
  }
  private settle(w: Window, now: number) {
    for (const l of w.lanes) {
      if (!l.left) continue;
      const f = this.fees.get(w.entry.market + ":" + l.mode);
      if (!feesCurrent(f, now)) {
        l.bad.add("SETTLEMENT_FEES_UNAVAILABLE");
        continue;
      }
      const fee = BigInt(f.settlementFeeMicrosPerHundredth) * BigInt(l.left);
      l.cash +=
        (w.entry.side === w.result ? 10000n : 0n) * BigInt(l.left) - fee;
      l.fees += fee;
      l.left = 0;
      l.pending = undefined;
    }
  }
  finish(
    coverage: readonly {
      market: string;
      eligible: boolean;
      split: string;
      reasons: string[];
    }[],
  ) {
    const rows = [...this.windows.values()]
      .sort((a, b) => a.entry.filledAtMs - b.entry.filledAtMs)
      .map((w) => {
        const c = coverage.find((x) => x.market === w.entry.market);
        const bad = new Set([
          ...w.bad,
          ...(c?.reasons ?? ["MISSING_CAPTURE_WINDOW"]),
        ]);
        if (!c?.eligible) bad.add("INCOMPLETE_CAPTURE");
        if (!w.result) bad.add("OFFICIAL_OUTCOME_MISSING");
        if (w.controls.length) bad.add("OPERATIONAL_CONTROL_WINDOW_EXCLUDED");
        return {
          market: w.entry.market,
          split: c?.split ?? null,
          regressionOnly: this.plan.regressionOnlyMarkets.includes(
            w.entry.market,
          ),
          laterWinner: w.result ? w.result === w.entry.side : null,
          frozenEntry: w.entry,
          excluded: [...bad],
          lanes: w.lanes.map((l) => ({
            name: l.name,
            mode: l.mode,
            latencyMs: l.lag,
            remaining: l.left,
            netMicros: bad.size || l.bad.size || l.left ? null : String(l.cash),
            chargedFeesMicros: String(l.fees),
            firstSignal: l.firstSignal ?? null,
            signals: l.signals,
            attempts: l.attempts,
            excluded: [...l.bad],
          })),
        };
      });
    const comparisons = [];
    for (const mode of ["REVIEWED", "DURABLE"])
      for (const latencyMs of this.exp.latencyMs) {
        const totals = EXIT_LANES.map(() => ({
          net: 0n,
          peak: 0n,
          dd: 0n,
          avoided: 0n,
          forgone: 0n,
        }));
        let eligible = 0;
        for (const r of rows) {
          if (r.regressionOnly || r.split !== "HOLDOUT") continue;
          const lanes = EXIT_LANES.map((n) =>
            r.lanes.find(
              (l) =>
                l.name === n && l.mode === mode && l.latencyMs === latencyMs,
            )!,
          );
          if (lanes.some((l) => l.netMicros === null)) continue;
          eligible++;
          const hold = BigInt(lanes[2]!.netMicros!);
          lanes.forEach((l, i) => {
            const n = BigInt(l.netMicros!),
              x = totals[i]!;
            x.net += n;
            if (x.net > x.peak) x.peak = x.net;
            if (x.peak - x.net > x.dd) x.dd = x.peak - x.net;
            if (r.laterWinner && hold > n) x.forgone += hold - n;
            if (r.laterWinner === false && n > hold) x.avoided += n - hold;
          });
        }
        comparisons.push({
          mode,
          latencyMs,
          commonEligibleTrades: eligible,
          lanes: totals.map((x, i) => ({
            name: EXIT_LANES[i],
            netMicros: eligible ? String(x.net) : null,
            maxClosedTradeDrawdownMicros: eligible ? String(x.dd) : null,
            avoidedOnLaterLosersMicros: eligible ? String(x.avoided) : null,
            forgoneOnLaterWinnersMicros: eligible ? String(x.forgone) : null,
          })),
        });
      }
    return {
      rule: this.plan.rule,
      manifestDigest: this.manifest.manifestDigest,
      executionAuthority: "NONE",
      liveRolloutEnabled: false,
      rows,
      comparisons,
    };
  }
}
