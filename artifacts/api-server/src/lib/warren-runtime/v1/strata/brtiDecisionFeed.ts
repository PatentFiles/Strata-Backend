import type { ForwardTestFeeds } from "../forwardTestFeeds";
import { isCurrentDecisionBrti, waitForDecisionBrti } from "../../../brtiDecisionEvents";

/**
 * Order-source BRTI reader. The socket is authenticated by the backend and
 * publication occurs only after Kalshi's BRTI 5Hz entitlement and continuity
 * checks succeed. This reader never performs a Coinbase request or fabricates
 * a tick from the read-only browser snapshot.
 *
 * Each read waits for a NEW in-process event after request start. A recycled
 * or out-of-order tick cannot reset a strategy's crossing/velocity history.
 */
export function createDecisionBrtiReader(): ForwardTestFeeds["btc"] {
  const bootedAt = Date.now();
  let lastProviderMs = bootedAt;
  let lastUpstreamMs = 0;
  let lastReceiptMs = 0;
  return async (signal?: AbortSignal) => {
    const requestedAt = Date.now();
    const event = await waitForDecisionBrti(requestedAt, signal);
    signal?.throwIfAborted();
    if (!isCurrentDecisionBrti(event) ||
        event.sourceTimestampMs <= Math.max(requestedAt, lastProviderMs) ||
        event.upstreamReceivedAtMs <= lastUpstreamMs ||
        event.receivedAtMs <= lastReceiptMs) {
      throw new Error("brti_decision_stale_or_replayed");
    }
    const price = Number(event.valueUsd);
    if (!Number.isFinite(price) || price <= 0) throw new Error("brti_decision_price_invalid");
    lastProviderMs = event.sourceTimestampMs;
    lastUpstreamMs = event.upstreamReceivedAtMs;
    lastReceiptMs = event.receivedAtMs;
    return {
      price,
      providerAt: new Date(lastProviderMs),
      receivedAt: new Date(lastReceiptMs),
      brti: event,
    };
  };
}
