import type {ForwardTestFeeds} from "../kalshiForwardMarket";
import {isCurrentDecisionBrti,waitForDecisionBrti} from "../brtiDecisionEvents";

/** A new worker waits for a subsequent observed tick and cannot adopt a cached sample. */
export function createDecisionBrtiReader(): ForwardTestFeeds["btc"] {
  const bootedAt = Date.now();
  let lastProvider = bootedAt;
  let lastRelay = 0;
  let lastReceipt = 0;
  return async signal => {
    const requestedAt = Date.now();
    const event = await waitForDecisionBrti(requestedAt, signal);
    signal?.throwIfAborted();
    if (!isCurrentDecisionBrti(event) || event.sourceTimestampMs <= Math.max(requestedAt, lastProvider) ||
        event.upstreamReceivedAtMs <= lastRelay || event.receivedAtMs <= lastReceipt) {
      throw Error("brti_decision_stale_or_replayed");
    }
    lastProvider = event.sourceTimestampMs;
    lastRelay = event.upstreamReceivedAtMs;
    lastReceipt = event.receivedAtMs;
    return {price: Number(event.valueUsd), providerAt: new Date(lastProvider),
      receivedAt: new Date(lastReceipt), brti: event};
  };
}
