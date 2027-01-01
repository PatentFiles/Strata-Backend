import test from "node:test";
import assert from "node:assert/strict";
import { digest } from "../v13-production/types";
import { PARAMETER_HASH, STRIKE } from "../strike/v4/spec";
import { productionRequest } from "../strike/v4/wire";
import { productionRequest as legacyProductionRequest } from "../strike/v4_0/wire";
import { STRIKE as V40, PARAMETER_HASH as V40_HASH } from "../strike/v4_0/spec";
import type { LifecycleScope, OrderIntent } from "../strike/v4/lifecycle";
import { isStrikeExitNoSendCandidate, validateStrikeExitNoSend } from "./strikeExitNoSendEvidence";

type Row = Record<string, unknown>;
const AT = Date.parse("2026-12-22T03:20:00Z");
const originalOwner = "11111111-1111-4111-8111-111111111111";
const originalAccount = "strike-no-send-pure";
const policyHash = "a".repeat(64), feeFingerprint = "b".repeat(64);

function fixture() {
  const scope: Row = { accountBinding: digest({ accountId: originalAccount, ownerId: originalOwner }), policyHash };
  const intent: Row = {
    decisionDigest: digest({ fixture: "eligible-exit" }), decisionAtMs: AT, expiresAtMs: AT + 1,
    closeMs: AT + 60_000, market: "KXBTC15M-26DEC212030", side: "YES",
    action: "SELL", mode: "IOC", priceMicros: 450_000, centicontracts: 300,
  };
  const request: Row = { ...productionRequest(scope as LifecycleScope, intent as OrderIntent) };
  const decision: Row = {
    strategyId: STRIKE.id, version: STRIKE.version, parameterHash: PARAMETER_HASH,
    source: { evaluated_at: new Date(AT).toISOString(), bot_strategy_id: STRIKE.id,
      strategyId: STRIKE.id, parameterHash: PARAMETER_HASH },
    policy: { maxQuoteAgeMs: 3000 }, intent, scope,
  };
  const parentIntent = { ...intent, action: "BUY", decisionAtMs: AT - 1000 } as OrderIntent;
  const parentRequest: Row = { ...productionRequest(scope as LifecycleScope, parentIntent) };
  const parentDecision: Row = { strategyId: STRIKE.id, version: STRIKE.version,
    parameterHash: PARAMETER_HASH, intent: parentIntent, scope };
  const parent: Row = {
    id: String(parentRequest.clientOrderId).slice(5), account_id: originalAccount, kind: "ENTRY",
    state: "TERMINAL", terminal: true, market: request.market, side: request.side,
    exchange_order_id: "signed-parent-order", filled_hundredths: "300",
    client_order_id: parentRequest.clientOrderId, request: parentRequest, decision: parentDecision,
    policy_hash: policyHash, fee_fingerprint: feeFingerprint,
  };
  parent.capability_digest = digest({ id: parent.id, request: parentRequest, decision: parentDecision,
    policyHash: parent.policy_hash, fee: parent.fee_fingerprint });
  const i: Row = {
    id: String(request.clientOrderId).slice(5), account_id: originalAccount, kind: "EXIT",
    state: "BLOCKED", terminal: true, dispatch_at: new Date(AT + 40), exchange_order_id: null,
    cancel_attempted: false, filled_hundredths: "0", reserved_micros: "0", exit_fee_micros: "0",
    parent_id: parent.id, market: request.market, side: request.side, client_order_id: request.clientOrderId,
    request, decision, policy_hash: policyHash, fee_fingerprint: feeFingerprint,
  };
  const payload: Row = {};
  const observation: Row = {
    id: "70000000-0000-4000-8000-000000000001", account_id: originalAccount,
    kind: "PROVEN_NOT_POSTED", observed_at: new Date(AT + 50), payload,
  };
  const f = { account: originalAccount, owner: originalOwner, i, parent, parentRequest, parentDecision,
    scope, intent, request, decision, payload, observation,
    rows: [parent, i], observations: [observation], markers: [] as Row[], receipts: [] as Row[] };
  bindReceipt(f);
  return f;
}
type Fixture = ReturnType<typeof fixture>;

/** Rebuild ordinary content digests when a semantic field changes. This lets
 * the matrix test the actual identity and state contract, not only a mismatch
 * against the original digest. No provider signature or authority is created. */
function bindReceipt(f: Fixture) {
  f.i.capability_digest = digest({ id: f.i.id, request: f.request, decision: f.decision,
    policyHash: f.i.policy_hash, fee: f.i.fee_fingerprint });
  Object.assign(f.payload, {
    id: f.i.id, reason: "strike_final_order_changed_or_expired", protocol: "STRIKE_FINAL_CHECK_V1",
    strategyId: STRIKE.id, version: STRIKE.version, parameterHash: PARAMETER_HASH,
    ownerId: f.owner, accountId: f.account, clientOrderId: f.i.client_order_id,
    requestDigest: digest(f.request), capabilityDigest: f.i.capability_digest,
  });
  f.observation.digest = digest(f.payload);
}
function rebuildWire(f: Fixture) {
  const request = productionRequest(f.scope as LifecycleScope, f.intent as OrderIntent);
  for (const key of Object.keys(f.request)) delete f.request[key];
  Object.assign(f.request, request);
  Object.assign(f.i, { id: request.clientOrderId.slice(5), client_order_id: request.clientOrderId,
    market: request.market, side: request.side });
  bindReceipt(f);
}
const check = (f: Fixture) => validateStrikeExitNoSend(
  f.i, f.rows, f.observations, f.markers, f.receipts, f.account, f.owner);

test("STRIKE no-send validates the exact producer format without mutating history", () => {
  const f = fixture(), before = structuredClone(f);
  assert.equal(isStrikeExitNoSendCandidate(f.i), true);
  assert.equal(check(f), f.observation);
  assert.deepEqual(f, before);
});
test("archived V4.0 proven-not-posted exits keep their original client and parameter identities", () => {
  const f=fixture();
  const parentIntent=f.parentDecision.intent as OrderIntent;
  const parentRequest=legacyProductionRequest(f.scope as LifecycleScope,parentIntent);
  Object.assign(f.parentRequest,parentRequest);
  f.parent.id=parentRequest.clientOrderId.slice(5);
  f.parent.client_order_id=parentRequest.clientOrderId;
  f.parentDecision.version=V40.version;
  f.parentDecision.parameterHash=V40_HASH;
  f.parent.capability_digest=digest({id:f.parent.id,request:f.parentRequest,decision:f.parentDecision,
    policyHash:f.parent.policy_hash,fee:f.parent.fee_fingerprint});
  const oldRequest=legacyProductionRequest(f.scope as LifecycleScope,f.intent as OrderIntent);
  Object.assign(f.request,oldRequest);
  f.i.id=oldRequest.clientOrderId.slice(5);
  f.i.client_order_id=oldRequest.clientOrderId;
  f.i.parent_id=f.parent.id;
  f.decision.version=V40.version;
  f.decision.parameterHash=V40_HASH;
  (f.decision.source as Row).parameterHash=V40_HASH;
  bindReceipt(f);
  f.payload.version=V40.version;
  f.payload.parameterHash=V40_HASH;
  f.observation.digest=digest(f.payload);
  assert.equal(check(f),f.observation);
});
test("STRIKE no-send accepts JSON database representations and independent database clock skew", () => {
  const f = fixture();
  f.i.request = JSON.stringify(f.request);
  f.i.decision = JSON.stringify(f.decision);
  f.parent.request = JSON.stringify(f.parentRequest);
  f.parent.decision = JSON.stringify(f.parentDecision);
  f.observation.payload = JSON.stringify(f.payload);
  // App dispatch time and the database's immutable observation clock need not
  // be ordered. This historical proof does not confer live freshness.
  f.observation.observed_at = new Date(AT - 5000).toISOString();
  assert.equal(check(f), f.observation);
});
test("STRIKE no-send does not treat another client's protective evidence as a contradiction", () => {
  const f = fixture();
  f.markers.push({ client_order_id: "another-client" });
  f.receipts.push({ client_order_id: "another-client" });
  assert.equal(check(f), f.observation);
});

const rowCases: Array<[string, (f: Fixture) => void]> = [
  ["foreign account", f => { f.i.account_id = "foreign"; }],
  ["foreign owner argument", f => { f.owner = "22222222-2222-4222-8222-222222222222"; }],
  ["foreign account argument", f => { f.account = "foreign"; }],
  ["ENTRY instead of EXIT", f => { f.i.kind = "ENTRY"; }],
  ...["PREPARED", "DISPATCHED", "UNKNOWN", "TERMINAL"].map(state =>
    [state + " state", (f: Fixture) => { f.i.state = state; }] as [string, (f: Fixture) => void]),
  ["nonterminal state", f => { f.i.terminal = false; }],
  ["acknowledged exchange order", f => { f.i.exchange_order_id = "provider-order"; }],
  ["cancel attempted", f => { f.i.cancel_attempted = true; }],
  ...["filled_hundredths", "reserved_micros", "exit_fee_micros"].map(key =>
    [key + " nonzero", (f: Fixture) => { f.i[key] = "1"; }] as [string, (f: Fixture) => void]),
  ["missing dispatch", f => { f.i.dispatch_at = null; }],
  ["malformed dispatch", f => { f.i.dispatch_at = "not-a-time"; }],
  ["different local intent ID", f => { f.i.id = "other"; }],
  ["different client ID", f => { f.i.client_order_id = "v13p-00000000-0000-4000-8000-000000000000"; }],
  ["request identity change", f => { f.request.clientOrderId = "foreign"; }],
  ["capability digest change", f => { f.i.capability_digest = "0".repeat(64); }],
  ["request price without new capability", f => { f.request.limitMicros = 460_000; }],
  ["receipt digest change", f => { f.observation.digest = "0".repeat(64); }],
  ["malformed receipt timestamp", f => { f.observation.observed_at = "not-a-time"; }],
  ["foreign receipt account", f => { f.observation.account_id = "foreign"; }],
  ["missing receipt", f => { f.observations.length = 0; }],
  ["duplicate receipt", f => { f.observations.push({ ...f.observation }); }],
  ["protective-marker conflict", f => { f.markers.push({ client_order_id: f.i.client_order_id }); }],
  ["protective-receipt conflict", f => { f.receipts.push({ client_order_id: f.i.client_order_id }); }],
  ...["POST_ATTEMPT", "POST_UNCERTAIN", "CANCEL_ATTEMPT", "UNKNOWN"].map(kind =>
    [kind + " contradiction", (f: Fixture) => { f.observations.push({ kind, payload: { id: f.i.id } }); }] as [string, (f: Fixture) => void]),
];
for (const [label, change] of rowCases) test("STRIKE no-send refuses " + label, () => {
  const f = fixture(); change(f); assert.throws(() => check(f));
});

const payloadCases: Array<[string, unknown]> = [
  ["id", "foreign"], ["protocol", "UNRECOGNIZED"], ["strategyId", "legacy-delayed-cross"],
  ["version", "3.0.0"], ["parameterHash", "c".repeat(64)], ["ownerId", "foreign"],
  ["accountId", "foreign"], ["clientOrderId", "foreign"], ["requestDigest", "c".repeat(64)],
  ["capabilityDigest", "c".repeat(64)], ["reason", ""], ["reason", "unbounded diagnostic / data"],
];
for (const [key, value] of payloadCases) test("STRIKE no-send refuses digest-consistent protocol " + key + "=" + String(value), () => {
  const f = fixture();
  f.payload[key] = value;
  f.observation.digest = digest(f.payload);
  assert.throws(() => check(f));
});

const semanticCases: Array<[string, (f: Fixture) => void]> = [
  ["different strategy", f => { f.decision.strategyId = "legacy-delayed-cross"; }],
  ["different strategy version", f => { f.decision.version = "4.0.0"; }],
  ["different parameter hash", f => { f.decision.parameterHash = "c".repeat(64); }],
  ["foreign owner in account binding", f => { f.scope.accountBinding = digest({ accountId: f.account, ownerId: "foreign" }); }],
  ["foreign account in account binding", f => { f.scope.accountBinding = digest({ accountId: "foreign", ownerId: f.owner }); }],
  ["scope policy mismatch", f => { f.scope.policyHash = "c".repeat(64); }],
  ["malformed policy hash", f => { f.i.policy_hash = f.scope.policyHash = "policy"; }],
  ["malformed fee identity", f => { f.i.fee_fingerprint = "fee"; }],
  ["BUY wire for EXIT", f => { f.intent.action = "BUY"; }],
  ["price outside contract bounds", f => { f.intent.priceMicros = 1_000_000; }],
  ["off-grid price", f => { f.intent.priceMicros = 450_001; }],
  ["malformed decision digest", f => { f.intent.decisionDigest = "bad"; }],
  ["decision after dispatch", f => { f.intent.decisionAtMs = AT + 100; f.intent.expiresAtMs = AT + 101; }],
  ["empty intent lifetime", f => { f.intent.expiresAtMs = AT; }],
  ["market closed at decision", f => { f.intent.closeMs = AT; }],
];
for (const [label, change] of semanticCases) test("STRIKE no-send refuses fully rebound " + label, () => {
  const f = fixture(); change(f); rebuildWire(f); assert.throws(() => check(f));
});

const parentCases: Array<[string, (f: Fixture) => void]> = [
  ["missing parent", f => { f.rows.splice(0, 1); }],
  ["duplicate parent", f => { f.rows.push({ ...f.parent }); }],
  ["self parent", f => { f.i.parent_id = f.i.id; }],
  ["foreign parent account", f => { f.parent.account_id = "foreign"; }],
  ["EXIT parent", f => { f.parent.kind = "EXIT"; }],
  ["unresolved parent", f => { f.parent.terminal = false; }],
  ["nonterminal parent state", f => { f.parent.state = "UNKNOWN"; }],
  ["unacknowledged parent", f => { f.parent.exchange_order_id = null; }],
  ["another parent market", f => { f.parent.market = "KXBTC15M-OTHER"; }],
  ["another parent side", f => { f.parent.side = "NO"; }],
  ["unfilled parent", f => { f.parent.filled_hundredths = "0"; }],
  ["insufficient parent fill", f => { f.parent.filled_hundredths = "200"; }],
  ["parent fill above request", f => { f.parent.filled_hundredths = "400"; }],
  ["parent request identity mismatch", f => { f.parentRequest.clientOrderId = "foreign"; }],
  ["parent capability mismatch", f => { f.parent.capability_digest = "0".repeat(64); }],
];
for (const [label, change] of parentCases) test("STRIKE no-send refuses " + label, () => {
  const f = fixture(); change(f); assert.throws(() => check(f));
});
test("STRIKE no-send rejects a digest-consistent parent SELL request", () => {
  const f = fixture();
  f.parentRequest.action = "SELL";
  f.parent.capability_digest = digest({ id: f.parent.id, request: f.parentRequest, decision: f.parentDecision,
    policyHash: f.parent.policy_hash, fee: f.parent.fee_fingerprint });
  assert.throws(() => check(f));
});
test("STRIKE candidate routing leaves legacy EXIT records on their existing proof path", () => {
  const f = fixture();
  f.decision.strategyId = null;
  assert.equal(isStrikeExitNoSendCandidate(f.i), false);
  assert.throws(() => check(f));
  f.i.decision = JSON.stringify({ strategyId: "legacy-delayed-cross" });
  assert.equal(isStrikeExitNoSendCandidate(f.i), false);
  assert.throws(() => check(f));
});
test("malformed current STRIKE protocol stays in the strict candidate path", () => {
  const f = fixture();
  delete f.payload.protocol;
  f.observation.digest = digest(f.payload);
  assert.equal(isStrikeExitNoSendCandidate(f.i), true);
  assert.throws(() => check(f));
});

test("archived V4.6 exit receipts retain the exact pre-upgrade client ID",()=>{
  const f=fixture();
  const version="4.6.0", parameterHash="875ec39e11035ba038adc238cb662b4e19694f287c0aea1d3112827bf61ab4eb";
  const hex=digest({strategyId:STRIKE.id,version,scope:f.scope,intent:f.intent});
  const id=[hex.slice(0,8),hex.slice(8,12),hex.slice(12,16),hex.slice(16,20),hex.slice(20,32)].join("-");
  f.request.clientOrderId="v13p-"+id;
  f.i.id=id;
  f.i.client_order_id=f.request.clientOrderId;
  Object.assign(f.decision,{version,parameterHash});
  (f.decision.source as Row).parameterHash=parameterHash;
  bindReceipt(f);
  Object.assign(f.payload,{version,parameterHash});
  f.observation.digest=digest(f.payload);
  assert.equal(check(f),f.observation);
  f.decision.parameterHash=PARAMETER_HASH;
  assert.throws(()=>check(f));
});
