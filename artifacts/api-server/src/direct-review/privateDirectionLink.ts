// Request-scoped private half. No route, bearer relay, DB writer or run authority.
// The server transport must authenticate both process peers separately. An HTTP
// client may not supply a frame. A second AAL2 request must already be open.
import type { Pool } from "pg";
import type { IssuerScope } from "./config";
import { directionPins } from "./directionProbeProfile";
import { inspectStoppedPreference } from "./stoppedDirectionReader";
import { authenticatedArmSession } from "../lib/strata/supabaseAuth";
import type {
  ConfirmedDirection,
  DirectionComparison,
} from "../lib/strata/ownerChampionDirection";
import {
  checkLink,
  validateFrame,
  type PrivateChannel,
} from "../lib/strata/committedDirectionLink";
import { digest } from "../lib/v13-production/types";

type Slot = {
  ready: (value: { proof: ConfirmedDirection; signal: AbortSignal }) => void;
  result: Promise<DirectionComparison>;
};
const keyFor = (
  owner: string,
  session: string,
  expires: number,
  review: string,
  release: string,
) =>
  digest([
    "private-direction-link-v1",
    owner,
    session,
    expires,
    review,
    release,
  ]);

export function privateDirectionLink(pool: Pool, scope: IssuerScope) {
  // In-flight requests only. No persistence, reattachment, polling or retries.
  const claimable = new WeakSet<Slot>();
  const waiting = new Map<string, Slot>();
  // A duplicate subscription in this process cannot reuse a frame during
  // its proof window. This is not a durable grant or cross-process nonce.
  const consumed = new Map<string, number>();
  function purge(now: number) {
    for (const [key, until] of consumed) if (now >= until) consumed.delete(key);
  }
  const release = scope.binding.issuerRevision;
  function subscribe(owner: string, reviewId: string, closed: AbortSignal) {
    const id = authenticatedArmSession(owner);
    const key = keyFor(owner, id.digest, id.expires, reviewId, release);
    const start = Date.now();
    const until = Math.min(id.expires, start + 5000);
    purge(start);
    checkLink(
      !closed.aborted &&
        start < until &&
        typeof reviewId === "string" &&
        /^[a-f0-9]{64}$/.test(reviewId) &&
        waiting.size < 16 &&
        !waiting.has(key) &&
        consumed.size < 128 &&
        !consumed.has(key) &&
        scope.runMode === true &&
        Object.isFrozen(scope) &&
        Object.isFrozen(scope.binding) &&
        scope.binding.mode === "OWNER_ONLY",
    );
    let accept!: Slot["ready"], refuse!: (error: Error) => void;
    const message = new Promise<Parameters<Slot["ready"]>[0]>(
      (resolve, reject) => {
        accept = resolve;
        refuse = reject;
      },
    );
    const ttl = new AbortController();
    const cancel = AbortSignal.any([closed, ttl.signal]);
    const timer = setTimeout(() => ttl.abort(), until - start);
    const end = () => refuse(Error("private_direction_comparison_unavailable"));
    cancel.addEventListener("abort", end, { once: true });
    const current = () => {
      const active = authenticatedArmSession(owner);
      const now = Date.now();
      checkLink(
        !cancel.aborted &&
          now >= start &&
          now < until &&
          active.digest === id.digest &&
          active.expires === id.expires,
      );
    };
    // Await inside the independent request so its original authentication
    // context is checked even when a different process delivers the frame.
    const result = (async () => {
      try {
        const { proof, signal } = await message;
        current();
        const both = AbortSignal.any([cancel, signal]);
        checkLink(!both.aborted);
        // Close the owner response promptly even if a pool checkout or a
        // read is pending. The read-only probe discards an aborted connection
        // on return. Its late completion can no longer publish a result.
        const stop = new AbortController();
        const rejectOnClose = new Promise<never>((_, reject) => {
          both.addEventListener(
            "abort",
            () => reject(Error("private_direction_comparison_unavailable")),
            { once: true, signal: stop.signal },
          );
        });
        let answer: DirectionComparison;
        try {
          answer = await Promise.race([
            rejectOnClose,
            inspectStoppedPreference(pool, scope, proof, both, directionPins),
          ]);
        } finally {
          stop.abort();
        }
        current();
        checkLink(!both.aborted);
        return answer;
      } finally {
        clearTimeout(timer);
        cancel.removeEventListener("abort", end);
        waiting.delete(key);
      }
    })();
    const slot = { ready: accept, result };
    claimable.add(slot);
    waiting.set(key, slot);
    // The owner channel never sees the private receipt or a usable capability.
    return result.then(
      () => true,
      () => false,
    );
  }
  const deliver: PrivateChannel = async (frame, signal) => {
    checkLink(
      typeof frame === "string" &&
        Buffer.byteLength(frame) <= 4096 &&
        !signal.aborted,
    );
    const parsed = JSON.parse(frame) as ConfirmedDirection;
    checkLink(JSON.stringify(parsed) === frame);
    validateFrame(parsed);
    Object.freeze(parsed.input.request);
    Object.freeze(parsed.input);
    Object.freeze(parsed);
    const r = parsed.input.request;
    checkLink(r.release === release);
    const key = keyFor(
      r.owner,
      parsed.sessionDigest,
      parsed.sessionExpires,
      r.reviewId,
      release,
    );
    const slot = waiting.get(key);
    if (!slot) throw Error("private_direction_comparison_unavailable");
    // Claim synchronously. A simultaneous replay must never reach the probe.
    if (!claimable.has(slot))
      throw Error("private_direction_comparison_unavailable");
    purge(Date.now());
    checkLink(consumed.size < 128 && !consumed.has(key));
    claimable.delete(slot);
    consumed.set(key, parsed.observedAt + 5000);
    slot.ready({ proof: parsed, signal });
    return slot.result;
  };
  return Object.freeze({ subscribe, deliver });
}
