/** Local, synthetic research only. No transport, execution capability or cash ledger. */
import { randomUUID } from "node:crypto";
import {
  closeSync, fsyncSync, linkSync, mkdirSync, openSync, readdirSync, readFileSync,
  unlinkSync, writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { digest, PARAMETER_HASH, STRIKE } from "./spec";

export type LifecycleScope = Readonly<{ accountBinding: string; policyHash: string }>;
export type Lease = { holder: string; fence: number; expiresAtMs: number };
type Worker = Pick<Lease, "holder" | "fence">;
export type OrderIntent = Readonly<{
  decisionDigest: string;
  decisionAtMs: number;
  expiresAtMs: number;
  closeMs: number;
  market: string;
  side: "YES" | "NO";
  action: "BUY" | "SELL";
  mode: "IOC" | "POST_ONLY_GTC";
  priceMicros: number;
  centicontracts: number;
}>;

/** A complete synthetic observation, never an authentication assertion. */
export type Fixture = LifecycleScope & {
  strategyId: string;
  version: string;
  parameterHash: string;
  complete: true;
  observedAtMs: number;
};
export type FixtureFill = {
  id: string;
  clientOrderId: string;
  orderId: string;
  occurredAtMs: number;
  priceMicros: number;
  feeMicros: number;
  centicontracts: number;
  maker: boolean;
};
export type OrderFixture = Fixture & {
  clientOrderId: string;
  orderId: string | null;
  market: string;
  side: OrderIntent["side"];
  action: OrderIntent["action"];
  status: "OPEN" | "FILLED" | "CANCELED" | "EXPIRED" | "REJECTED";
  filledCenticontracts: number;
  fills: readonly FixtureFill[];
};
export type FlatFixture = Fixture & {
  terminalClientOrderId: string;
  openOrders: number;
  unresolvedOrders: number;
  centicontracts: number;
  reservedMicros: number;
};
export type SettlementFixture = Fixture & {
  entryClientOrderId: string;
  market: string;
  side: OrderIntent["side"];
  centicontracts: number;
  payoutMicros: number;
  feeMicros: number;
};

export type LifecycleEvent = { id: string; atMs: number } & (
  | ({ type: "LEASE" } & Lease)
  | { type: "STOP" | "KILL" }
  | (Worker & (
    | { type: "PLAN"; intent: OrderIntent; reserveMicros?: string }
    | { type: "CLAIM"; clientOrderId: string; bookAtMs: number; bestOppositeMicros: number;
        sweep?: { priceMicros: number; centicontracts: number }[] }
    | { type: "ACK" | "CANCEL_ACK"; clientOrderId: string; orderId: string }
    | { type: "UNKNOWN" | "CANCEL" | "CANCEL_UNKNOWN"; clientOrderId: string }
    | { type: "TICK"; clientOrderId: string; stillValuable: boolean }
    | { type: "OBSERVE"; fixture: OrderFixture }
    | { type: "SETTLE"; fixture: SettlementFixture }
    | { type: "FLAT"; fixture: FlatFixture }
  ))
);

type ActiveOrder = {
  clientOrderId: string;
  intent: OrderIntent;
  orderId: string | null;
  claimedAtMs: number | null;
  cancelAtMs: number | null;
  cancelRequired: boolean;
  filledCenticontracts: number;
  fills: readonly FixtureFill[];
  baseCenticontracts: number;
  baseEntryClientOrderId: string | null;
};
type Position = Pick<OrderIntent, "market" | "side" | "closeMs" | "centicontracts"> & {
  entryClientOrderId: string;
};
export type LifecycleState = {
  executionAuthority: "NONE";
  revision: number;
  head: string;
  lastAtMs: number;
  phase: "FLAT" | "PREPARED" | "UNKNOWN" | "RESTING" | "PARTIAL" | "CANCEL_PENDING" | "HELD" | "AWAITING_FLAT";
  stopped: boolean;
  killed: boolean;
  lease: Lease | null;
  order: ActiveOrder | null;
  position: Position | null;
  // Synthetic upper bound, held through an unknown result until full flat proof.
  // null denotes legacy transition-only fixtures without a cash scenario.
  scenarioReserveMicros: string | null;
  terminalClientOrderId: string | null;
  flatAtMs: number | null;
};
export type LifecycleResult = {
  state: LifecycleState;
  /** Only the winning append, never replay or duplicate delivery. Simulation only. */
  claimed: boolean;
  cancelClaimed: boolean;
  duplicate: boolean;
};

function check(ok: unknown, reason: string): asserts ok {
  if (!ok) throw new Error(`strike_lifecycle_${reason}`);
}
const uint = (x: number, min = 0) => Number.isSafeInteger(x) && x >= min;
const token = (x: string) => typeof x === "string" && /^[A-Za-z0-9_.:-]{1,128}$/.test(x);
const hash = (x: string) => typeof x === "string" && /^[0-9a-f]{64}$/.test(x);
const price = (x: number) => uint(x, 100) && x < 1_000_000 && x % 100 === 0;

function binding(scope: LifecycleScope) {
  check(hash(scope.accountBinding) && hash(scope.policyHash) && hash(PARAMETER_HASH), "scope");
  return {
    format: "STRIKE_OFFLINE_1", strategyId: STRIKE.id, version: STRIKE.version,
    parameterHash: PARAMETER_HASH, accountBinding: scope.accountBinding, policyHash: scope.policyHash,
  };
}

function validateIntent(p: OrderIntent) {
  check(Object.keys(p).length === 10 && hash(p.decisionDigest) &&
    uint(p.decisionAtMs) && uint(p.expiresAtMs) && uint(p.closeMs) &&
    p.decisionAtMs < p.expiresAtMs &&
    ((p.mode === "IOC" && p.expiresAtMs <= p.closeMs) ||
      (p.mode === "POST_ONLY_GTC" && p.expiresAtMs < p.closeMs)) &&
    typeof p.market === "string" && /^KXBTC15M-[A-Z0-9-]{1,80}$/.test(p.market) &&
    (p.side === "YES" || p.side === "NO") && (p.action === "BUY" || p.action === "SELL") &&
    price(p.priceMicros) && uint(p.centicontracts, 1), "intent");
}

function quoteMatches(p: OrderIntent, opposite: number, sweep?: {priceMicros: number; centicontracts: number}[]) {
  if (!price(opposite)) return false;
  if (sweep !== undefined) {
    if (p.mode !== "IOC" || !Array.isArray(sweep) || sweep.length > 1000 ||
      sweep[0]?.priceMicros !== opposite || sweep.at(-1)?.priceMicros !== p.priceMicros) return false;
    let remaining = p.centicontracts;
    for (const [i, l] of sweep.entries()) {
      if (remaining <= 0 || !price(l.priceMicros) || !uint(l.centicontracts, 1)) return false;
      if (i && (p.action === "BUY" ? l.priceMicros <= sweep[i-1]!.priceMicros :
        l.priceMicros >= sweep[i-1]!.priceMicros)) return false;
      remaining -= l.centicontracts;
    }
    return remaining <= 0;
  }
  if (p.mode === "IOC") return p.priceMicros === opposite;
  return p.action === "BUY" ? p.priceMicros < opposite : p.priceMicros > opposite;
}

/** Independent of worker, event id, retry time and journal path. */
export function clientOrderId(scope: LifecycleScope, intent: OrderIntent): string {
  validateIntent(intent);
  return `sv4-${digest({ ...binding(scope), intent }).slice(0, 36)}`;
}

// Ephemeral indexes rebuilt only from the immutable chain. Never accept caller state.
function initial(scope: LifecycleScope) {
  const state: LifecycleState = {
    executionAuthority: "NONE", revision: 0, head: digest(binding(scope)), lastAtMs: 0,
    phase: "FLAT", stopped: false, killed: false, lease: null, order: null, position: null,
    terminalClientOrderId: null, flatAtMs: null, scenarioReserveMicros: null,
  };
  return {
    scope, state, events: new Map<string, string>(), decisions: new Set<string>(),
    orders: new Map<string, string>(), fills: new Map<string, string>(), closes: new Map<string, number>(),
  };
}
type History = ReturnType<typeof initial>;

function finish(s: LifecycleState, client: string) {
  s.order = null;
  s.terminalClientOrderId = client;
  s.flatAtMs = null;
  s.phase = s.position ? "HELD" : "AWAITING_FLAT";
}

function withdraw(s: LifecycleState) {
  const o = s.order;
  if (!o) return;
  if (o.claimedAtMs === null) finish(s, o.clientOrderId);
  else if (o.intent.mode === "POST_ONLY_GTC") o.cancelRequired = true;
  // A claimed IOC can only await terminal evidence, never cancel or repost.
}

function bindOrder(h: History, o: ActiveOrder, id: string) {
  const previous = h.orders.get(id);
  check(token(id) && (!previous || previous === o.clientOrderId) &&
    (!o.orderId || o.orderId === id), "order_identity");
  h.orders.set(id, o.clientOrderId);
  o.orderId = id;
}

function observe(h: History, f: OrderFixture) {
  const s = h.state, o = s.order;
  check(o && o.claimedAtMs !== null && f.clientOrderId === o.clientOrderId, "unclaimed_or_foreign");
  const p = o.intent;
  const passive = p.mode === "POST_ONLY_GTC";
  // IOC expiry is a claim deadline, not a bound on exchange processing or observation.
  const fillBeforeMs = passive ? p.expiresAtMs : p.closeMs;
  check(f.market === p.market && f.side === p.side && f.action === p.action &&
    ["OPEN", "FILLED", "CANCELED", "EXPIRED", "REJECTED"].includes(f.status) &&
    (passive || f.status !== "OPEN") &&
    uint(f.filledCenticontracts, o.filledCenticontracts) && f.filledCenticontracts <= p.centicontracts &&
    Array.isArray(f.fills), "order_fixture");
  if (f.status === "REJECTED") {
    check(!o.orderId && f.orderId === null && !f.filledCenticontracts, "rejection_conflict");
  } else {
    check(f.orderId !== null, "missing_order");
    bindOrder(h, o, f.orderId);
  }
  check((f.status === "FILLED") === (f.filledCenticontracts === p.centicontracts) &&
    (!passive || f.status !== "EXPIRED" || f.observedAtMs >= p.expiresAtMs), "terminal_conflict");
  const ids = new Set<string>();
  let total = 0;
  for (const row of f.fills) {
    check(Object.keys(row).length === 8 && token(row.id) && !ids.has(row.id) && row.clientOrderId === o.clientOrderId &&
      row.orderId === o.orderId && row.maker === passive && uint(row.centicontracts, 1) &&
      uint(row.feeMicros) && price(row.priceMicros) &&
      (p.action === "BUY" ? row.priceMicros <= p.priceMicros : row.priceMicros >= p.priceMicros) &&
      uint(row.occurredAtMs, o.claimedAtMs) && row.occurredAtMs <= f.observedAtMs &&
      row.occurredAtMs < fillBeforeMs, "fill");
    const fingerprint = digest(row);
    check(!h.fills.has(row.id) || h.fills.get(row.id) === fingerprint, "changed_fill");
    ids.add(row.id);
    h.fills.set(row.id, fingerprint);
    total += row.centicontracts;
  }
  check(total === f.filledCenticontracts && o.fills.every(row => ids.has(row.id)), "coverage");
  const delta = total - o.filledCenticontracts;
  if (delta && p.action === "BUY") {
    s.position = { entryClientOrderId: o.baseEntryClientOrderId ?? o.clientOrderId, market: p.market, side: p.side,
      closeMs: p.closeMs, centicontracts: o.baseCenticontracts + total };
  } else if (delta) {
    check(s.position && delta <= s.position.centicontracts, "over_exit");
    const remaining = s.position.centicontracts - delta;
    s.position = remaining ? { ...s.position, centicontracts: remaining } : null;
  }
  o.filledCenticontracts = total;
  o.fills = f.fills;
  if (f.status !== "OPEN") finish(s, o.clientOrderId);
  else s.phase = o.cancelAtMs !== null ? "CANCEL_PENDING" : total ? "PARTIAL" : "RESTING";
}

function apply(h: History, e: LifecycleEvent) {
  const s = h.state, o = s.order, now = e.atMs;
  check(token(e.id) && !h.events.has(e.id) && uint(now, s.lastAtMs), "event_or_clock");
  h.events.set(e.id, digest(e));
  if (e.type === "STOP" || e.type === "KILL") {
    s.stopped = true;
    if (e.type === "KILL") s.killed = true;
    if (s.killed || o?.intent.action === "BUY") withdraw(s);
  } else if (e.type === "LEASE") {
    check(token(e.holder) && uint(e.fence, 1) && e.fence > (s.lease?.fence ?? 0) &&
      uint(e.expiresAtMs, now + 1), "lease");
    s.lease = { holder: e.holder, fence: e.fence, expiresAtMs: e.expiresAtMs };
    withdraw(s);
    if (s.order) s.phase = "UNKNOWN";
  } else {
    check("holder" in e && s.lease && e.holder === s.lease.holder &&
      e.fence === s.lease.fence && now < s.lease.expiresAtMs, "fenced");
    if (e.type === "OBSERVE" || e.type === "SETTLE" || e.type === "FLAT") {
      const f = e.fixture;
      check(f.complete === true && f.strategyId === STRIKE.id && f.version === STRIKE.version &&
        f.parameterHash === PARAMETER_HASH && f.accountBinding === h.scope.accountBinding &&
        f.policyHash === h.scope.policyHash && uint(f.observedAtMs, s.lastAtMs) &&
        f.observedAtMs <= now, "incomplete_stale_or_foreign");
    } else if (e.type !== "PLAN") check(o && o.clientOrderId === e.clientOrderId, "wrong_client");
    switch (e.type) {
      case "PLAN": {
        const p = e.intent, client = clientOrderId(h.scope, p);
        check(!o && !s.killed && !(s.stopped && p.action === "BUY") &&
          p.decisionAtMs <= now && now < p.expiresAtMs && !h.decisions.has(p.decisionDigest) &&
          (!h.closes.has(p.market) || h.closes.get(p.market) === p.closeMs), "plan_blocked");
        if (p.action === "BUY") {
          const scale = s.phase === "HELD" && s.position && p.market === s.position.market &&
            p.side === s.position.side && p.decisionAtMs >= s.lastAtMs + STRIKE.cooldownMs;
          check(scale || (s.phase === "FLAT" && !s.position && (s.flatAtMs === null ||
            (p.decisionAtMs > s.flatAtMs && p.decisionAtMs - s.flatAtMs >= STRIKE.cooldownMs))), "reentry");
          if (e.reserveMicros !== undefined) {
            check(typeof e.reserveMicros === "string" && /^[1-9]\d{0,15}$/.test(e.reserveMicros) &&
              BigInt(e.reserveMicros) * 100n >= BigInt(p.priceMicros) * BigInt(p.centicontracts), "reserve");
            s.scenarioReserveMicros = scale && s.scenarioReserveMicros
              ? String(BigInt(s.scenarioReserveMicros) + BigInt(e.reserveMicros)) : e.reserveMicros;
          }
        } else {
          check(e.reserveMicros === undefined && s.position && p.market === s.position.market && p.side === s.position.side &&
            p.centicontracts <= s.position.centicontracts, "not_reduce_only");
        }
        h.closes.set(p.market, p.closeMs);
        h.decisions.add(p.decisionDigest);
        s.order = { clientOrderId: client, intent: p, orderId: null, claimedAtMs: null,
          cancelAtMs: null, cancelRequired: false, filledCenticontracts: 0, fills: [],
          baseCenticontracts: p.action === "BUY" ? (s.position?.centicontracts ?? 0) : 0,
          baseEntryClientOrderId: p.action === "BUY" ? (s.position?.entryClientOrderId ?? null) : null };
        s.phase = "PREPARED";
        break;
      }
      case "CLAIM":
        check(o && o.claimedAtMs === null && !s.killed && !(s.stopped && o.intent.action === "BUY") &&
          now < o.intent.expiresAtMs && e.bookAtMs === now &&
          quoteMatches(o.intent, e.bestOppositeMicros, e.sweep), "claim_blocked");
        o.claimedAtMs = now;
        s.phase = "UNKNOWN"; // includes crash immediately after durable claim
        break;
      case "ACK":
      case "CANCEL_ACK":
        check(o && o.claimedAtMs !== null && (e.type === "ACK" || o.cancelAtMs !== null), "ack");
        bindOrder(h, o, e.orderId);
        break;
      case "UNKNOWN":
      case "CANCEL_UNKNOWN":
        check(o && o.claimedAtMs !== null && (e.type === "UNKNOWN" || o.cancelAtMs !== null), "unknown");
        s.phase = "UNKNOWN";
        break;
      case "CANCEL":
        check(o && o.intent.mode === "POST_ONLY_GTC" && o.orderId && o.cancelAtMs === null, "cancel_blocked");
        o.cancelAtMs = now;
        o.cancelRequired = true;
        s.phase = "CANCEL_PENDING";
        break;
      case "TICK":
        check(o && typeof e.stillValuable === "boolean", "tick");
        if (!e.stillValuable) withdraw(s);
        break;
      case "OBSERVE":
        observe(h, e.fixture);
        break;
      case "SETTLE": {
        const f = e.fixture, p = s.position;
        check(!o && p && f.entryClientOrderId === p.entryClientOrderId && f.market === p.market &&
          f.side === p.side && f.centicontracts === p.centicontracts && f.observedAtMs >= p.closeMs &&
          uint(f.feeMicros) && uint(f.payoutMicros) &&
          (f.payoutMicros === 0 || f.payoutMicros === p.centicontracts * 10_000), "settlement");
        s.position = null;
        finish(s, p.entryClientOrderId);
        break;
      }
      case "FLAT": {
        const f = e.fixture;
        check(!o && !s.position && s.phase === "AWAITING_FLAT" &&
          f.terminalClientOrderId === s.terminalClientOrderId && f.openOrders === 0 &&
          f.unresolvedOrders === 0 && f.reservedMicros === 0 && f.centicontracts === 0, "not_flat");
        s.flatAtMs = now;
        s.scenarioReserveMicros = null;
        s.phase = "FLAT";
        break;
      }
      default: throw new Error("strike_lifecycle_unknown_event");
    }
  }
  if (s.order && now >= s.order.intent.expiresAtMs) withdraw(s);
  s.lastAtMs = now;
  s.revision++;
}

// A flushed staging file becomes visible in one non-replacing hard-link operation.
// Each sequence number is its own compare-and-set; no process-local mutex or stale lock.
const slot = (n: number) => `${String(n).padStart(10, "0")}.json`;
function publish(dir: string, n: number, value: unknown): boolean {
  const temp = join(dir, `.pending-${randomUUID()}`);
  const fd = openSync(temp, "wx", 0o600);
  try {
    try {
      writeFileSync(fd, JSON.stringify(value));
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    try {
      linkSync(temp, join(dir, slot(n)));
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "EEXIST") return false;
      throw err;
    }
    // A second name for the same inode detects accidental deletion of even the
    // final slot. A crash before this point still leaves the claim consumed.
    linkSync(temp, join(dir, `.seal-${slot(n)}`));
    if (process.platform !== "win32") {
      const parent = openSync(dir, "r");
      try { fsyncSync(parent); } finally { closeSync(parent); }
    }
    return true;
  } finally {
    unlinkSync(temp);
  }
}

export function createLifecycle(dir: string, scope: LifecycleScope): LifecycleState {
  const { state } = initial(scope);
  mkdirSync(dir, { mode: 0o700 }); // creation must never reopen or replace a journal
  check(publish(dir, 0, { ...binding(scope), head: state.head }), "already_exists");
  return state;
}

function load(dir: string, scope: LifecycleScope) {
  const h = initial(scope), s = h.state;
  const names = new Set(readdirSync(dir));
  const files: string[] = [];
  for (const name of names) {
    if (name.startsWith(".seal-")) check(names.has(name.slice(6)), "gap");
    else if (!name.startsWith(".pending-")) files.push(name);
  }
  files.sort();
  check(files[0] === slot(0), "missing_genesis");
  const read = (i: number) => JSON.parse(readFileSync(join(dir, slot(i)), "utf8"));
  check(digest(read(0)) === digest({ ...binding(scope), head: s.head }), "genesis_mismatch");
  for (let i = 1; i < files.length; i++) {
    check(files[i] === slot(i), "gap");
    const { revision, previous, event, head } = read(i);
    check(revision === i && previous === s.head && head === digest({ revision, previous, event }), "chain");
    apply(h, event);
    s.head = head;
  }
  return h;
}

export function replayLifecycle(dir: string, scope: LifecycleScope): LifecycleState {
  return load(dir, scope).state;
}

export function appendLifecycle(dir: string, scope: LifecycleScope, input: LifecycleEvent): LifecycleResult {
  const event: LifecycleEvent = JSON.parse(JSON.stringify(input));
  const fingerprint = digest(event);
  check(fingerprint === digest(input), "not_json");
  for (;;) {
    const h = load(dir, scope), state = h.state;
    const seen = h.events.get(event.id);
    if (seen) {
      check(seen === fingerprint, "event_reused");
      return { state, duplicate: true, claimed: false, cancelClaimed: false };
    }
    const previous = state.head;
    apply(h, event);
    const body = { revision: state.revision, previous, event };
    state.head = digest(body);
    if (!publish(dir, state.revision, { ...body, head: state.head })) continue;
    return { state, duplicate: false, claimed: event.type === "CLAIM", cancelClaimed: event.type === "CANCEL" };
  }
}
