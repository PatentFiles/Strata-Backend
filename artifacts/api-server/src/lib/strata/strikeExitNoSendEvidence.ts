import { canonical, digest, requireProof } from "../v13-production/types";
import { requestQuantityHundredths } from "../v13-production/requestQuantity";
import { PARAMETER_HASH, STRIKE } from "../strike/v4/spec";
import { PARAMETER_HASH as V40_PARAMETER_HASH, STRIKE as V40 } from "../strike/v4_0/spec";
import { productionRequest } from "../strike/v4/wire";
import { productionRequest as historicalProductionRequest } from "../strike/v4_0/wire";
import type { LifecycleScope, OrderIntent } from "../strike/v4/lifecycle";

type Row = Record<string, unknown>;
const object = (value: unknown): value is Row => !!value && typeof value === "object" && !Array.isArray(value);
const json = (value: unknown): unknown => typeof value === "string" ? JSON.parse(value) : value;
const at = (value: unknown) => value instanceof Date ? value.getTime() : Date.parse(String(value));
const fail = "release_strike_exit_no_send_evidence_invalid_or_contradictory";

export function isStrikeExitNoSendCandidate(intent: Row): boolean {
  const decision = json(intent.decision);
  return intent.kind === "EXIT" && object(decision) && decision.strategyId === STRIKE.id;
}

// V4.6 used the current IOC shape, but included its own version in the
// deterministic client ID. Reconstruct old receipts only in this reader.
const V46_HASH = "875ec39e11035ba038adc238cb662b4e19694f287c0aea1d3112827bf61ab4eb";
function recordedRequest(version: unknown, scope: LifecycleScope, intent: OrderIntent) {
  if (version === V40.version) return historicalProductionRequest(scope, intent);
  const request = productionRequest(scope, intent);
  if (version !== "4.6.0") return request;
  const hex = digest({ strategyId: STRIKE.id, version, scope, intent });
  return { ...request, clientOrderId: `v13p-${hex.slice(0,8)}-${hex.slice(8,12)}-${hex.slice(12,16)}-${hex.slice(16,20)}-${hex.slice(20,32)}` };
}

/** Recognize only the known STRIKE transports' durable pre-HTTP refusals.
 * This is historical accounting evidence, never permission to send or replay.
 * The caller separately proves the actual account owner and absence of any
 * financial event. Existing protective-marker and legacy proofs are unchanged. */
export function validateStrikeExitNoSend(i: Row, rows: Row[], observations: Row[], markers: Row[],
  receipts: Row[], account: string, owner: string): Row {
  const r = json(i.request), d = json(i.decision);
  requireProof(object(r) && object(d) && object(d.scope) && object(d.intent), fail);
  const scope = d.scope, intent = d.intent;
  const knownVersion = (d.version === STRIKE.version && d.parameterHash === PARAMETER_HASH) ||
    (d.version === "4.6.0" && d.parameterHash === V46_HASH) ||
    (d.version === V40.version && d.parameterHash === V40_PARAMETER_HASH);
  requireProof(i.account_id === account && i.kind === "EXIT" && i.state === "BLOCKED" &&
    i.terminal === true && i.exchange_order_id === null && i.cancel_attempted === false &&
    ["filled_hundredths", "reserved_micros", "exit_fee_micros"].every(key => String(i[key]) === "0") &&
    i.dispatch_at !== null && Number.isSafeInteger(at(i.dispatch_at)) &&
    d.strategyId === STRIKE.id && knownVersion &&
    scope.accountBinding === digest({ accountId: account, ownerId: owner }) &&
    scope.policyHash === i.policy_hash && /^[a-f0-9]{64}$/.test(String(i.policy_hash)) &&
    /^[a-f0-9]{64}$/.test(String(i.fee_fingerprint)) &&
    typeof i.id === "string" && /^v13p-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(String(i.client_order_id)) &&
    i.client_order_id === `v13p-${i.id}` && r.clientOrderId === i.client_order_id &&
    r.market === i.market && /^KXBTC15M-[A-Za-z0-9-]+$/.test(String(i.market)) &&
    r.side === i.side && ["YES", "NO"].includes(String(i.side)) &&
    r.action === "SELL" && r.reduceOnly === true && r.timeInForce === "IOC" &&
    r.quantityVersion === "EXIT_HUNDREDTHS_V1" && r.contracts === undefined &&
    /^[1-9][0-9]*$/.test(String(r.quantityHundredths)) && BigInt(String(r.quantityHundredths)) % 100n === 0n &&
    Number.isSafeInteger(r.limitMicros) && Number(r.limitMicros) >= 100 && Number(r.limitMicros) <= 999900 &&
    Number(r.limitMicros) % 100 === 0 &&
    /^[a-f0-9]{64}$/.test(String(intent.decisionDigest)) &&
    Number.isSafeInteger(intent.centicontracts) && Number(intent.centicontracts) >= 100 &&
    Number(intent.centicontracts) <= 99_999_999_900 &&
    Number.isSafeInteger(intent.decisionAtMs) && Number.isSafeInteger(intent.expiresAtMs) &&
    Number.isSafeInteger(intent.closeMs) && Number(intent.decisionAtMs) <= at(i.dispatch_at) &&
    Number(intent.expiresAtMs) > Number(intent.decisionAtMs) && Number(intent.closeMs) > Number(intent.decisionAtMs) &&
    canonical(recordedRequest(d.version, scope as LifecycleScope, intent as OrderIntent)) === canonical(r) &&
    i.capability_digest === digest({ id: i.id, request: r, decision: d, policyHash: i.policy_hash, fee: i.fee_fingerprint }), fail);
  requireProof(!markers.some(marker => marker.client_order_id === i.client_order_id) &&
    !receipts.some(receipt => receipt.client_order_id === i.client_order_id), fail);
  const parents = rows.filter(parent => parent.id === i.parent_id), parent = parents[0];
  const parentRequest = parent && json(parent.request), parentDecision = parent && json(parent.decision);
  const quantity = requestQuantityHundredths(r as Parameters<typeof requestQuantityHundredths>[0]);
  requireProof(parents.length === 1 && parent && parent.id !== i.id && parent.account_id === account &&
    parent.kind === "ENTRY" && parent.terminal === true && parent.state === "TERMINAL" &&
    parent.market === i.market && parent.side === i.side &&
    typeof parent.exchange_order_id === "string" && parent.exchange_order_id.length > 0 &&
    /^[1-9][0-9]*$/.test(String(parent.filled_hundredths)) && BigInt(String(parent.filled_hundredths)) >= quantity &&
    object(parentRequest) && object(parentDecision) && parentRequest.action === "BUY" &&
    parentRequest.market === i.market && parentRequest.side === i.side &&
    parentRequest.clientOrderId === parent.client_order_id &&
    requestQuantityHundredths(parentRequest as Parameters<typeof requestQuantityHundredths>[0]) >= BigInt(String(parent.filled_hundredths)) &&
    parent.capability_digest === digest({ id: parent.id, request: parentRequest, decision: parentDecision,
      policyHash: parent.policy_hash, fee: parent.fee_fingerprint }), fail);
  const observation = observations[0], payload = observation && json(observation.payload);
  requireProof(observations.length === 1 && observation && observation.account_id === account &&
    observation.kind === "PROVEN_NOT_POSTED" && typeof observation.id === "string" &&
    // Database audit time and application dispatch time can have clock skew.
    // Provenance comes from the exact immutable one-use refusal, not ordering
    // independent clocks. Signed and market freshness are checked at dispatch.
    Number.isSafeInteger(at(observation.observed_at)) &&
    object(payload) && digest(payload) === observation.digest && payload.id === i.id &&
    payload.protocol === "STRIKE_FINAL_CHECK_V1" && payload.strategyId === STRIKE.id &&
    payload.version === d.version && payload.parameterHash === d.parameterHash &&
    payload.ownerId === owner && payload.accountId === account && payload.clientOrderId === i.client_order_id &&
    payload.requestDigest === digest(r) && payload.capabilityDigest === i.capability_digest &&
    typeof payload.reason === "string" && /^[a-zA-Z0-9_]{1,160}$/.test(payload.reason), fail);
  return observation;
}
