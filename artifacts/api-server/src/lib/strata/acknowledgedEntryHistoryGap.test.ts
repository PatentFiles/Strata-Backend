import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import test from "node:test";
import {runInNewContext} from "node:vm";
import ts from "typescript";
import {KalshiApiError} from "../kalshiAccountClient";
import {canonical, digest, type Request, type Snapshot} from "../v13-production/types";
import * as gapRecovery from "./acknowledgedEntryHistoryGap";
import {createBoundedUnknownEntryReadRunner} from "./boundedUnknownEntryReadRunner";
import {emptySnapshot, readOwnedKalshiFeeds} from "./personalExchangeRead";
import {historyMappingDiagnostic} from "./personalHistoryMappingDiagnostic";
import {readUnresolvedIntentMode} from "./workerUncertainOrderGate";

// Exercise the installed supervisor callbacks with GET responses injected at
// the signer boundary. Native worker fencing is outside this fixture.
const supervisor = readFileSync("src/lib/strata/personalExecutionSupervisor.ts", "utf8");
function section(start: string, end: string) {
  const from = supervisor.indexOf(start);
  const to = supervisor.indexOf(end, from);
  assert.ok(from >= 0 && to > from);
  return supervisor.slice(from, to);
}
const callbacks = ts.transpileModule(`
  ${section("    let heldReadAbort:", "    let protectivePreparationControl:")}
  ${section("    let recoveryAttempted=false;", "    session.executor.afterReconcile=")}
  session.exchange.snapshot=({
    ${section("      readSnapshot: async () => {", "      readMarket: async (")}
  }).readSnapshot;
`, {compilerOptions: {target: ts.ScriptTarget.ES2022}}).outputText;

const input = {accountId: "fixture-account", userId: "fixture-owner"};
const intentId = "fixture-intent";
const identity = {subaccount: 1, exchangeIndex: 2, keyFingerprint: "fixture-fingerprint"};
const request: Request = {market: "KXBTC15M-FIXTURE", side: "YES", action: "BUY", contracts: 1,
  limitMicros: 450000, timeInForce: "IOC", reduceOnly: false, clientOrderId: "fixture-client"};
const ack = {id: intentId, clientOrderId: request.clientOrderId, outcome: "GET_RECONCILIATION_REQUIRED",
  acknowledgedOrderId: "fixture-venue-order", wireEvidenceTiming: {elapsedMs: 4326}};
const now = 1796300000000;
const pair = {subaccount_number: 1, exchange_index: 2};
const order = {...pair, order_id: ack.acknowledgedOrderId, client_order_id: request.clientOrderId,
  ticker: request.market, status: "executed", side: "bid", price: "0.4500", initial_count_fp: "1.00", fill_count_fp: "1.00"};
const fill = {...pair, trade_id: "fixture-fill", order_id: order.order_id, ticker: request.market,
  count_fp: "1.00", yes_price_dollars: "0.440000", fee_cost: "0.010000", created_time: new Date(now - 100).toISOString()};

type Scan = {orders?: readonly unknown[]; fills?: readonly unknown[]; archive?: boolean; missingArchive?: boolean};
type AckRow = {payload?: unknown; digest?: string; request?: unknown; market?: string; client_order_id?: string;
  side?: string; exchange_order_id?: string | null};
function fixture(scans: Scan[], options: {acks?: readonly AckRow[]; ownerMatches?: boolean; fenceMatches?: boolean;
  ackChangesAtCommit?: boolean; otherUnresolved?: boolean; recoveryEnabled?:string} = {}) {
  let scan = -1, held = false, finished = false, commitStarted = false;
  const commits: Snapshot[] = [];
  const mappingStages: string[] = [];
  const state = {entriesAuthorized: true, armRequested: true, fencingToken: 4, presentedToken: 4};
  const ackRows = options.acks ?? [{payload: ack, digest: digest(ack)}];
  const query = async (sql: string, params: unknown[]) => {
    if (sql.startsWith("WITH unresolved_intents")) return {rows: [{n: finished ? "0" : "1"}]};
    if (sql.startsWith("SELECT request FROM")) return {rows: [{request}]};
    if (sql.startsWith("SELECT id FROM public.v13_production_intent")) {
      assert.deepEqual([...params], [input.accountId]);
      return {rows: [{id: intentId}]};
    }
    if (sql.startsWith("SELECT a.id FROM")) {
      assert.equal(held, true);
      assert.equal(params[1], input.userId);
      return {rows: options.fenceMatches === false ? [] : [{id: input.accountId}]};
    }
    if (sql.startsWith("SELECT i.request,")) {
      assert.equal(held, true);
      assert.deepEqual([...params], [input.accountId, intentId, input.userId, identity.keyFingerprint]);
      const visible = options.ackChangesAtCommit && commitStarted || options.ownerMatches === false || options.otherUnresolved;
      return {rows: visible ? [] : ackRows.map(value => ({request, client_order_id: request.clientOrderId,
        market: request.market, side: request.side, exchange_order_id: null, ...value}))};
    }
    assert.fail("unexpected query: " + sql);
  };
  const db = {query, connect: () => assert.fail("fixture uses an injected hold")};
  const get: Parameters<typeof readOwnedKalshiFeeds>[2] = async (_unused, path, query) => {
    const params = new URLSearchParams(query);
    assert.equal(params.get("subaccount"), "1");
    assert.equal(params.get("exchange_index"), "2");
    if (path.endsWith("/balance")) {
      scan++;
      assert.ok(scan === 0 || (held && !state.entriesAuthorized && !state.armRequested));
      return {...pair, balance_dollars: "24.5500"};
    }
    const response = scans[scan] ?? scans.at(-1);
    assert.ok(response);
    const archive = path.includes("/historical/");
    if (response.missingArchive && path.endsWith("/historical/orders")) throw new KalshiApiError("HTTP_ERROR", 404);
    if (path.endsWith("/orders")) return {orders: archive === !!response.archive ? response.orders ?? [] : []};
    if (path.endsWith("/fills")) return {fills: archive ? [] : response.fills ?? [fill]};
    if (path.endsWith("/positions")) return {market_positions: [{...pair, ticker: request.market, position_fp: "1.00"}]};
    assert.equal(path, "/trade-api/v2/portfolio/settlements");
    return {settlements: []};
  };
  const session = {
    worker: {} as {recoverUnreconciledEntry(error: unknown): Promise<boolean>; heldRecoveryActive(): boolean},
    exchange: {} as {snapshot(...unused: unknown[]): Promise<Snapshot>},
    executor: {ledger: {
      readReconcileAccount: async () => ({account: {revision: "7"}, earliest: null}),
      reconcileHeld: async (snapshot: Snapshot, revision: string, fence: {lock(tx: typeof db, account: object): Promise<void>}) => {
        assert.equal(revision, "7");
        assert.equal(held, true);
        assert.equal(state.armRequested, false);
        assert.equal(state.entriesAuthorized, false);
        commitStarted = true;
        await fence.lock(db, {});
        commits.push(snapshot);
        finished = true;
      },
    }},
  };
  runInNewContext(callbacks, {
    ...gapRecovery, canonical, readUnresolvedIntentMode, createBoundedUnknownEntryReadRunner,
    emptySnapshot, readOwnedKalshiFeeds, historyMappingDiagnostic: (result: unknown) => {
      const diagnostic = historyMappingDiagnostic(result);
      if (diagnostic) mappingStages.push(diagnostic.stage);
      return diagnostic;
    }, input, session, state, db, get, identity,
    material: {keyId: "", privateKey: ""}, now: () => now, fingerprint: identity.keyFingerprint,
    process: {env: {STRATA_UNKNOWN_ENTRY_PROTECTIVE_RECOVERY_ENABLED: options.recoveryEnabled}},
    claimed: {fencingToken: 4}, holderId: "fixture-holder", policyHash: "fixture-policy", leaseIds: {},
    held: undefined, heldOpening: undefined, heldRecoveryScope: null, recoveryAbort: null,
    finalLedger: null, activeMetadata: null, finalPublicMetadata: null, directRounding: null,
    // Older disarmed recovery is intentionally exercised without entry authority
    // for the distinct post-ACK retry in a currently armed Champion session.
    selectedBot: "CHAMPION", CHAMPION_BOT: "CHAMPION", directAllowed: false, directSource: null, championAckRetryAbort: null,
    options: {}, apiSource: false, durableSource: false, workerLeaseReportedDisarmed: false,
    technicalRelease: {beginReconciliation() {}},
    createOwnedSnapshotTiming: () => ({mark() {}, finish() {}}),
    createOwnedFeedReadTiming: (get: unknown) => ({get, finish() {}}), recordOwnedFeedReadTiming() {},
    heartbeatLease: async () => ({ok: true, armRequested: !held}),
    loadRequests: async () => [request],
    holdUnknownEntryRecovery: async () => {
      assert.equal(state.entriesAuthorized, false);
      held = true;
      return {held, uncertain: false};
    },
    createUnknownEntryHeldFence: () => ({lock: async () => assert.equal(held, true)}),
    AbortController, AbortSignal, Error,
  });
  return {session, state, commits, mappingStages, reads: () => scan + 1, acks: () => structuredClone(ackRows)};
}

test("fill before acknowledged order row enters one bounded disarmed recovery episode", async t => {
  const recover = async (f: ReturnType<typeof fixture>) => {
    const first = await f.session.exchange.snapshot().catch(error => error as Error);
    assert.ok(first instanceof Error);
    assert.equal(first.message, "personal_exchange_history_unreconciled");
    assert.equal(f.commits.length, 0);
    const result = await f.session.worker.recoverUnreconciledEntry(first);
    assert.equal(await f.session.worker.recoverUnreconciledEntry(first), false);
    assert.equal(f.state.entriesAuthorized, false);
    assert.equal(f.state.armRequested, false);
    return result;
  };
  for (const archive of [false, true]) await t.test(archive ? "order appears in historical list" : "order appears in current list", async () => {
    const f = fixture([{}, {}, {orders: [order], archive}]);
    const before = f.acks();
    assert.equal(await recover(f), true);
    assert.deepEqual(f.mappingStages, ["fill_order", "fill_order"]);
    assert.equal(f.reads(), 3);
    assert.equal(f.session.worker.heldRecoveryActive(), true);
    assert.equal(f.commits.length, 1);
    assert.deepEqual(f.commits[0]?.orders, [{orderId: order.order_id, request, terminal: true, filledHundredths: "100"}]);
    assert.equal(f.commits[0]?.fills[0]?.orderId, order.order_id);
    assert.equal(f.commits[0]?.cashMicros, "24550000");
    assert.deepEqual(f.acks(), before);
  });
  for (const [name, initial, retry, options, reads] of [
    ["no durable acknowledgment", {}, {}, {acks: []}, 1],
    ["duplicate acknowledgment", {}, {}, {acks: [{payload: ack}, {payload: ack}]}, 1],
    ["acknowledgment digest mismatch", {}, {}, {acks: [{payload: ack, digest: "invalid"}]}, 1],
    ["different client ID in acknowledgment", {}, {},
      {acks: [{payload: {...ack, clientOrderId: "another-client"}, digest: digest({...ack, clientOrderId: "another-client"})}]}, 1],
    ["foreign owner", {}, {}, {ownerMatches: false}, 1],
    ["changed worker fence", {}, {}, {fenceMatches: false}, 1],
    ["other unresolved intent", {}, {}, {otherUnresolved: true}, 1],
    ["different orphan ID", {fills: [{...fill, order_id: "other-order"}]}, {}, {}, 1],
    ["multiple orphan IDs", {fills: [fill, {...fill, trade_id: "other", order_id: "other-order"}]}, {}, {recoveryEnabled:"true"}, 1],
    ["wrong order ID for matching client", {},
      {orders: [{...order, order_id: "other-order"}], fills: [{...fill, order_id: "other-order"}]}, {}, 2],
    ["wrong market on order", {}, {orders: [{...order, ticker: "other-market"}]}, {}, 2],
    ["wrong request limit", {}, {orders: [{...order, price: "0.4600"}]}, {}, 2],
    ["wrong exchange index", {}, {orders: [{...order, exchange_index: 1}]}, {}, 2],
    ["conflicting subaccount fields", {}, {orders: [{...order, subaccount: 1, subaccount_number: 0}]}, {}, 2],
    ["missing pair echo on target order", {}, {orders: [{...order, exchange_index: undefined}]}, {}, 2],
    ["additional target fill has conflicting subaccount", {},
      {orders: [order], fills: [fill, {...fill, trade_id: "additional", subaccount: 1, subaccount_number: 0}]}, {}, 2],
    ["incomplete archive", {}, {orders: [order], missingArchive: true}, {}, 2],
    ["duplicate client under another order ID", {}, {orders: [order, {...order, order_id: "another-order"}]}, {}, 2],
    ["original fill disappears", {}, {orders: [order], fills: []}, {}, 2],
    ["acknowledgment changes before commit", {}, {orders: [order]}, {ackChangesAtCommit: true}, 2],
    ["persistent list gap exhausts the read budget", {}, {}, {}, 4],
  ] as const) await t.test(name, async () => {
    const f = fixture([initial, retry, {orders: [order]}].slice(0, reads === 4 ? 2 : 3), options);
    const before = f.acks();
    if ("ackChangesAtCommit" in options) {
      const error = await f.session.exchange.snapshot().catch(error => error as Error);
      await assert.rejects(f.session.worker.recoverUnreconciledEntry(error), /acknowledged_entry_history_gap_unverified/);
      assert.equal(f.state.entriesAuthorized, false);
      assert.equal(f.state.armRequested, false);
    } else assert.equal(await recover(f), false);
    assert.equal(f.reads(), reads);
    assert.equal(f.commits.length, 0);
    assert.deepEqual(f.acks(), before);
  });
});

test('unrelated mapper failure remains closed without opt-in',async()=>{
 const f=fixture([{orders:[order]}]);
 assert.equal(await f.session.worker.recoverUnreconciledEntry(new Error('personal_exchange_history_unreconciled')),false);
 assert.equal(f.commits.length,0);assert.equal(f.reads(),0);
});
test('Champion and independent Warren use the same bounded gap admission guards',()=>{
 const frozen=readFileSync('src/lib/warren-runtime/v1/strata/personalExecutionSupervisor.ts','utf8');
 const start='    let recoveryAttempted=false;',end='    session.executor.afterReconcile=';
 assert.equal(frozen.slice(frozen.indexOf(start),frozen.indexOf(end,frozen.indexOf(start))),section(start,end));
});
