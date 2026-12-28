import {randomUUID} from "node:crypto";
import {deployedGitSha, DEPLOYED_SHA_RUNTIME_UNAVAILABLE} from "./strata/deployedGitSha";
import type {parseKalshiFastBrtiTick, FastBrtiTick} from "./cfBenchmarksFastReference";

export type DecisionBrtiEvent = Readonly<FastBrtiTick & {
  generation: string;
  continuity: number;
  sid: number;
  seq: number;
}>;

const MAX_AGE_MS = 3000;
const MAX_WAITERS = 128;
const MAX_RETAINED = 64;
type Waiter = {
  after: number;
  expires: number;
  finish: (result: DecisionBrtiEvent | Error) => void;
};
const pending = new Set<Waiter>();
const delivered = new Map<number, DecisionBrtiEvent>();
let active: {generation: string; continuity: number; eligible: boolean} | null = null;
// Preserve provider time across a gap or a socket restart. Sequence numbers are per subscription.
let lastProviderMs = 0;
let lastUpstreamMs = 0;
let lastReceiptMs = 0;
// Advisory only: this snapshot cannot satisfy a waiter or any order gate.
const publisherBootId = randomUUID();
const publisherBootedAtMs = Math.floor(performance.timeOrigin);
const publisherReleaseSha = deployedGitSha();
let lastEligibleDecisionTick: DecisionBrtiEvent | null = null;

export function readDecisionBrtiDisplaySnapshot() {
  const event = lastEligibleDecisionTick;
  const now = Date.now();
  if (!event || !active?.eligible || event.generation !== active.generation ||
      event.continuity !== active.continuity ||
      publisherReleaseSha === DEPLOYED_SHA_RUNTIME_UNAVAILABLE ||
      event.sourceTimestampMs < publisherBootedAtMs || now < event.receivedAtMs ||
      now - event.sourceTimestampMs > MAX_AGE_MS) return null;
  const proof = {scope:"PRODUCTION_DECISION_PUBLISHER_ONLY", channel:"cfbenchmarks_value_5hz",
    bootId:publisherBootId, bootedAtMs:publisherBootedAtMs, releaseSha:publisherReleaseSha,
    generation:event.generation, continuity:event.continuity, sid:event.sid, seq:event.seq,
    providerAtMs:event.sourceTimestampMs, upstreamAtMs:event.upstreamReceivedAtMs,
    receivedAtMs:event.receivedAtMs, observedAtMs:now, accountWorkerConsumptionProven:false,
    tradingAuthority:false} as const;
  const {generation, continuity, sid, seq, ...fastIndex} = event;
  return {fastIndex, proof};
}

export function readDecisionBrtiPublisherProof() {
  return readDecisionBrtiDisplaySnapshot()?.proof ?? null;
}

function invalidate() {
  if (active) active.continuity++;
  delivered.clear();
  lastEligibleDecisionTick = null;
  for (const waiter of pending) waiter.finish(Error("brti_decision_continuity_lost"));
}

export function waitForDecisionBrti(requestedAtMs: number, signal?: AbortSignal): Promise<DecisionBrtiEvent> {
  const now = Date.now();
  if (signal?.aborted) return Promise.reject(signal.reason);
  if (!active?.eligible) return Promise.reject(Error("brti_decision_unavailable"));
  if (!Number.isSafeInteger(requestedAtMs) || requestedAtMs <= 0 || requestedAtMs > now ||
      now - requestedAtMs >= MAX_AGE_MS || pending.size >= MAX_WAITERS)
    return Promise.reject(Error("brti_decision_request_refused"));
  return new Promise((resolve, reject) => {
    const expires = requestedAtMs + MAX_AGE_MS;
    const abort = () => waiter.finish(Error("brti_decision_aborted"));
    const timer = setTimeout(() => waiter.finish(Error("brti_decision_timeout")), expires - now);
    const waiter: Waiter = {after: now, expires, finish(result) {
      pending.delete(waiter);
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
      if (result instanceof Error) reject(result);
      else resolve(result);
    }};
    pending.add(waiter);
    signal?.addEventListener("abort", abort, {once: true});
  });
}

export function decisionBrtiStatus(event: DecisionBrtiEvent): "invalid" | "expired" | "current" {
  if (!event || !active?.eligible || event.generation !== active.generation ||
      event.continuity !== active.continuity) return "invalid";
  const original = delivered.get(event.seq);
  if (!original || !(Object.keys(original) as Array<keyof DecisionBrtiEvent>).every(key => original[key] === event[key]))
    return "invalid";
  const now = Date.now();
  if (now < original.receivedAtMs) return "invalid";
  return now - original.sourceTimestampMs > MAX_AGE_MS ? "expired" : "current";
}

export function isCurrentDecisionBrti(event: DecisionBrtiEvent): boolean {
  return decisionBrtiStatus(event) === "current";
}

// The sole caller is the authenticated shadow's open socket. Old socket callbacks
// cannot publish into a later generation, even when the provider reuses its sid.
export function openDecisionBrtiConnection() {
  invalidate();
  const generation = {generation: randomUUID(), continuity: 0, eligible: false};
  active = generation;
  const openedAt = Date.now();
  let sid: number | null = null;
  let seq = 0;
  let prior: FastBrtiTick | null = null;
  // Per-connection watchdog clock only. This is never a reusable decision event.
  let lastVerifiedAtMs: number | null = null;

  const breakContinuity = () => {
    invalidate();
    prior = null;
  };
  const close = () => {
    if (active !== generation) return;
    invalidate();
    active = null;
  };
  const observe = (frame: Record<string, unknown>, receivedAtMs: number, parsed?: ReturnType<typeof parseKalshiFastBrtiTick>) => {
    if (active !== generation) return;
    const msg = frame.msg as Record<string, unknown> | undefined;
    if (frame.type === "error" || (frame.type === "unsubscribed" &&
        (frame.sid === sid || msg?.sid === sid))) { close(); return; }
    if (frame.type === "subscribed" && msg?.channel === "cfbenchmarks_value_5hz") {
      if (sid !== null || frame.id !== 3 || typeof msg.sid !== "number" ||
          !Number.isSafeInteger(msg.sid) || msg.sid < 1) { close(); return; }
      sid = msg.sid;
      return;
    }
    if (frame.type === "cfbenchmarks_value_5hz_indexlist") {
      if (sid === null || frame.id !== 4 || frame.sid !== sid || generation.eligible ||
          !Array.isArray(msg?.index_ids) || !msg.index_ids.includes("BRTI")) { close(); return; }
      generation.eligible = true;
      return;
    }
    if (frame.type !== "cfbenchmarks_value_5hz" || !generation.eligible || sid === null) return;
    if (frame.sid !== sid || typeof frame.seq !== "number" || !Number.isSafeInteger(frame.seq) || frame.seq < 1) {
      breakContinuity(); return;
    }
    const sequence = frame.seq;
    if (sequence <= seq) { breakContinuity(); return; }
    const gap = seq > 0 && sequence !== seq + 1;
    seq = sequence;
    if (!parsed?.ok) { breakContinuity(); return; }
    const tick = parsed.tick;
    if (tick.receivedAtMs !== receivedAtMs || tick.sourceTimestampMs < openedAt || tick.sourceTimestampMs <= lastProviderMs ||
        tick.sourceTimestampMs > tick.upstreamReceivedAtMs || tick.upstreamReceivedAtMs > receivedAtMs ||
        receivedAtMs > Date.now() || tick.upstreamReceivedAtMs <= lastUpstreamMs ||
        receivedAtMs <= lastReceiptMs) {
      breakContinuity(); return;
    }
    lastProviderMs = tick.sourceTimestampMs;
    lastUpstreamMs = tick.upstreamReceivedAtMs;
    lastReceiptMs = receivedAtMs;
    if (gap) { breakContinuity(); return; }
    if (prior && (tick.sourceTimestampMs - prior.sourceTimestampMs > MAX_AGE_MS ||
        tick.receivedAtMs - prior.receivedAtMs > MAX_AGE_MS)) {
      breakContinuity();
    }
    const primed = prior !== null;
    prior = tick;
    if (!primed) return;
    const event: DecisionBrtiEvent = Object.freeze({...tick, generation: generation.generation,
      continuity: generation.continuity, sid, seq: sequence});
    const now = Date.now();
    if (now - event.sourceTimestampMs <= MAX_AGE_MS) {
      lastEligibleDecisionTick = event;
      lastVerifiedAtMs = receivedAtMs;
    }
    for (const waiter of pending) {
      if (now >= waiter.expires) { waiter.finish(Error("brti_decision_timeout")); continue; }
      if (event.sourceTimestampMs <= waiter.after || now - event.sourceTimestampMs > MAX_AGE_MS) continue;
      delivered.set(sequence, event);
      if (delivered.size > MAX_RETAINED) delivered.delete(delivered.keys().next().value!);
      waiter.finish(event);
    }
  };
  return {observe, close, get closed() { return active !== generation; },
    get lastVerifiedAtMs() { return lastVerifiedAtMs; }};
}
