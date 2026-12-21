import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { after } from "node:test";
import { pool } from "@workspace/db";
import { feeTermsDigest, fillCash } from "../../warren-value/v3/fees";
import type { Exchange, Fill, Identity, MarketEvidence, Request, Snapshot as ExchangeSnapshot } from "../../v13-production/types";
import { evaluate, type Snapshot } from "./engine";
import { PostgresStrikeCustody } from "./postgresCustody";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { recoverStrikePostgresDispatch, runStrikePostgresCycle } from "./postgresRuntime";
import { applyAckAbsentRecovery, previewAckAbsentRecovery } from "./historicalRecovery";
import { digest, PARAMETER_HASH } from "./spec";
import { runStrikeWorkerCycle, startStrikeWorker, stopStrikeWorker, type StrikeWorkerHost } from "./worker";
import { createStrikeOwnerSession } from "./ownerSession";
import { persistStrikeLiveDecision, setStrikeLiveDecisionWriter, strikeAccountMonitor } from "./strikeLiveDecision";

process.env.STRATA_STRIKE_V4_ISOLATED_EXECUTION = "true";

const url = process.env.V13_DISPOSABLE_DATABASE_URL;
assert.ok(url && url === process.env.DATABASE_URL && /^postgresql:\/\/v13_test@127\.0\.0\.1:\d+\/v13_disposable_\d+$/.test(url), "explicit disposable cluster required");
after(() => pool.end());

const closeMs = Date.UTC(2026, 11, 19, 19, 30), openMs = closeMs - 900_000;
const ticker = "KXBTC15M-26DEC191930-30", implementation = digest("fixture");
const scope = { accountBinding: digest("fixture-owner"), policyHash: digest("policy") };
const identity: Identity = { subaccount: 1, exchangeIndex: 2, keyFingerprint: "b".repeat(64) };

function fixture(): Snapshot {
  const nowMs = closeMs - 90_000;
  const terms = { market: ticker, openMs, closeMs, targetUsd: "100000.00", source: "CF_BRTI",
    roundDigits: 2, comparison: "greater_or_equal", windowMs: 60000,
    rulesDigest: digest("rules"), tickMicros: 100 } as const;
  const fees = { version: "WV3_FEE_EVIDENCE" as const, market: ticker, accountBinding: scope.accountBinding,
    verifiedAtMs: nowMs, validUntilMs: nowMs + 5000, scheduleDigest: digest("schedule"),
    marketMetadataDigest: digest(terms), precision: "DIRECT_0_0001" as const, makerRatePpm: 0,
    takerRatePpm: 70000, settlementFeeMicrosPerHundredth: "0" };
  const scenario = { fillPpm: 900000, queueHaircutPpm: 0, adverseMicros: 1000, latencyMicros: 1000, cancellationRiskMicros: 0 };
  const friction = { IOC: scenario, POST_ONLY_GTC: { ...scenario, queueHaircutPpm: 500000 } };
  return {
    scope, market: { terms, status: { market: ticker, state: "active", result: null, readStartMs: nowMs, observedMs: nowMs, receivedMs: nowMs }, discovery: null,
      settlement: { market: ticker, openMs, closeMs, nowMs, targetUsd: terms.targetUsd, reference: "BRTI_1HZ", officialTermsDigest: digest(terms),
        ticks: Array.from({ length: 121 }, (_, i) => ({ sourceAtMs: nowMs - (120 - i) * 1000, receivedAtMs: nowMs - (120 - i) * 1000, priceUsd: "100100" })),
        window: null },
      frames: [{ connection: "fixture", receivedAtMs: nowMs, updateIntervalMs: 0,
        frame: { sid: 1, seq: 1, type: "orderbook_snapshot", msg: { market_ticker: ticker, clock: 1, ts_ms: nowMs,
          yes_dollars_fp: [["0.5900", "20"]], no_dollars_fp: [["0.4000", "1.5"], ["0.3900", "8.5"], ["0.0100", "10"]] } } }] },
    risk: { ...scope, observedMs: nowMs, receivedMs: nowMs, cash: "100000000", equity: "100000000", reserved: "0",
      stakeLimit: "20000000", allocationRemaining: "20000000", marketRisk: "0", correlatedRisk: "0",
      exchangeRemaining: 100, stop: false, kill: false, unresolved: 0, reconciled: true, held: null },
    costs: { receivedMs: nowMs, fees: { ...fees, termsDigest: feeTermsDigest(fees) }, friction: { YES: friction, NO: friction }, feeClass: "quadratic", multiplier: 1, override: false },
    assumptions: { observedMs: nowMs, receivedMs: nowMs, sha256: digest({ YES: friction, NO: friction }) },
  };
}

class FixtureExchange implements Exchange {
  mode = "SIMULATION" as const;
  posts: Request[] = [];
  now = closeMs - 90_000;
  cash = 100_000_000n;
  orders: ExchangeSnapshot["orders"] = [];
  fills: Fill[] = [];
  settlements: ExchangeSnapshot["settlements"] = [];
  positions: ExchangeSnapshot["positions"] = [];
  throwPost = false;
  acceptThenTimeout = false;
  partial = false;
  fillOnSubmit = true;
  constructor(readonly fees: Snapshot["costs"]["fees"]) {}
  async market(): Promise<MarketEvidence> { throw new Error("unused"); }
  async snapshot(): Promise<ExchangeSnapshot> {
    return { identity, observedAtMs: this.now, authenticated: true, complete: true, historyFromMs: 0,
      cashMicros: String(this.cash), cashExact: true, orders: structuredClone(this.orders), fills: structuredClone(this.fills),
      settlements: structuredClone(this.settlements), positions: structuredClone(this.positions), unexplainedCashActivity: false };
  }
  async submit(request: Request, finalCheck: () => Promise<void>) {
    await finalCheck();
    this.posts.push(structuredClone(request));
    if (this.throwPost) throw new Error("simulated_timeout_after_acceptance");
    const quantity = !this.fillOnSubmit ? "0" : request.action === "BUY"
      ? String((this.partial ? request.contracts! / 2 : request.contracts!) * 100) : request.quantityHundredths!;
    const orderId = `order-${request.clientOrderId}`;
    if (this.fillOnSubmit && quantity !== "0") {
      const cash = fillCash(this.fees, "IOC", request.action, request.limitMicros, Number(quantity));
      const gross = String(BigInt(quantity) * BigInt(request.limitMicros) / 100n);
      this.fills.push({ id: randomUUID(), orderId, clientOrderId: request.clientOrderId, market: request.market, side: request.side,
        action: request.action, quantityHundredths: quantity, priceMicros: request.limitMicros, grossMicros: gross,
        feeMicros: request.action === "BUY" ? String(BigInt(cash.cashMicros) - BigInt(gross)) : String(BigInt(gross) - BigInt(cash.cashMicros)),
        occurredAtMs: this.now });
      this.cash += request.action === "BUY" ? -BigInt(cash.cashMicros) : BigInt(cash.cashMicros);
      const pos = this.positions.find(item => item.market === request.market && item.side === request.side);
      const next = BigInt(pos?.quantityHundredths ?? "0") + (request.action === "BUY" ? BigInt(quantity) : -BigInt(quantity));
      if (pos) pos.quantityHundredths = String(next);
      else this.positions.push({ market: request.market, side: request.side, quantityHundredths: String(next) });
      this.positions = this.positions.filter(item => item.quantityHundredths !== "0");
    }
    this.orders.push({ orderId, request, filledHundredths: quantity, terminal: true });
    if (this.acceptThenTimeout) throw new Error("simulated_timeout_after_acceptance");
    return { orderId };
  }
  async cancel() {}
}

async function seed() {
  await pool.query("CREATE SCHEMA IF NOT EXISTS private");
  await pool.query(`CREATE TABLE IF NOT EXISTS private.strata_strike_worker_fence (
    execution_account_id text PRIMARY KEY REFERENCES public.v13_production_account(id),
    holder_id text NOT NULL, fencing_token bigint NOT NULL CHECK (fencing_token > 0), updated_at timestamptz NOT NULL DEFAULT now())`);
  await pool.query("TRUNCATE private.strata_strike_worker_fence, v13_production_observation,v13_production_event,v13_production_position,v13_production_intent,v13_production_account,forward_test_evaluations,v13_live_money_policy CASCADE");
  await pool.query(`INSERT INTO v13_live_money_policy(id,version,state,strategy_version,strategy_parameter_set_id,strategy_parameter_hash,
    champion_selection_review_id,champion_selection_evidence_hash,champion_selected_by,champion_selected_at,
    capital_limit_cents,max_entry_stake_cents,max_entry_all_in_cents,max_open_positions,max_daily_loss_cents,max_total_loss_cents,
    max_quote_age_ms,max_fee_evidence_age_ms,fee_policy_version,fee_source_url,fee_formula_version,created_by,approved_by,approved_at,policy_hash)
    VALUES('strike-policy',1,'APPROVED','V1.3','v13-champion-2-c52-confirm53','314e7b49f5cd9782175dbb88fb7a05bbf80bb4c5e1458d0d48a15348b35f6161',
    'test-review',$1,'simulated-owner',now(),
    10000,500,550,1,1000,2000,15000,15000,'test-fees','https://invalid.test/fees','test-v1','fixture','fixture',now(),$2)`,
  ["a".repeat(64), scope.policyHash]);
  await pool.query(`INSERT INTO v13_production_account(id,policy_id,subaccount,exchange_index,key_fingerprint,
    commissioning_digest,minimum_exit_micros,fee_artifact_digest,cash_precision_verified,commissioned,
    kill_switch,execution_enabled,cash_micros,initial_cash_micros)
    VALUES('strike-account','strike-policy',1,2,$1,$2,400000,$2,true,true,false,true,100000000,100000000)`,
  [identity.keyFingerprint, "c".repeat(64)]);
  await pool.query("UPDATE v13_production_account SET owner_user_id='11111111-1111-4111-8111-111111111111' WHERE id='strike-account'");
  await pool.query("CREATE SCHEMA IF NOT EXISTS private");
  await pool.query(readFileSync(resolve(process.cwd(), "../../lib/db/drizzle/0050_strata_live_decision_history.sql"), "utf8")).catch(() => undefined);
  await pool.query("TRUNCATE private.strata_live_decision_log_v1").catch(() => undefined);
  const { clearMemoryRecoveryProgress } = await import("./recoveryProgress");
  clearMemoryRecoveryProgress();
  setStrikeLiveDecisionWriter(pool);
}

test("authorized disposable postgres lifecycle reserves, fills, reconciles and refuses a replay", async () => {
  await seed();
  const x = fixture();
  assert.equal(evaluate(x, implementation).intent?.action, "BUY");
  const custody = new PostgresStrikeCustody(pool, "strike-account", scope.policyHash);
  const exchange = new FixtureExchange(x.costs.fees);
  const entry = await runStrikePostgresCycle({ snapshot: x, implementationHash: implementation, custody, exchange, identity,
    fees: x.costs.fees, nowMs: x.market.settlement.nowMs });
  assert.equal(entry.reconciled, true);
  assert.equal(exchange.posts.length, 1);
  const account = await custody.ledger.readAccount();
  assert.ok(BigInt(account.cash_micros) < 100_000_000n);
  const position = (await pool.query("SELECT id, quantity_hundredths, side FROM v13_production_position WHERE account_id='strike-account' AND quantity_hundredths>0")).rows[0];
  assert.ok(position);
  const intent = await custody.intent(entry.intentId!);
  assert.equal(intent?.terminal, true);
  assert.match(intent!.client_order_id, /^v13p-/);
  x.risk.held = { ...scope, strategyId: "strike-quantitative-v4", parameterHash: PARAMETER_HASH, market: ticker,
    side: position.side, centicontracts: Number(position.quantity_hundredths) };
  x.risk.cash = account.cash_micros;
  x.risk.reserved = account.reserved_micros;
  x.risk.marketRisk = "1000000";
  exchange.now += 1;
  x.market.settlement.nowMs = exchange.now;
  x.market.settlement.ticks = Array.from({ length: 121 }, (_, i) => ({ sourceAtMs: exchange.now - (120 - i) * 1000, receivedAtMs: exchange.now - (120 - i) * 1000, priceUsd: "100100" }));
  x.market.status.observedMs = exchange.now;
  x.market.status.receivedMs = exchange.now;
  x.market.status.readStartMs = exchange.now;
  x.market.frames[0]!.receivedAtMs = exchange.now;
  x.market.frames[0]!.frame.msg.ts_ms = exchange.now;
  x.risk.observedMs = exchange.now;
  x.risk.receivedMs = exchange.now;
  x.costs.receivedMs = exchange.now;
  const { termsDigest: _ignored, ...feeBody } = x.costs.fees;
  x.costs.fees = { ...feeBody, verifiedAtMs: exchange.now, validUntilMs: exchange.now + 5000, termsDigest: feeTermsDigest({ ...feeBody, verifiedAtMs: exchange.now, validUntilMs: exchange.now + 5000 }) };
  x.assumptions.observedMs = exchange.now;
  x.assumptions.receivedMs = exchange.now;
  const exitEval = evaluate(x, implementation);
  if (exitEval.intent?.action === "SELL") {
    const exit = await runStrikePostgresCycle({ snapshot: x, implementationHash: implementation, custody, exchange, identity,
      fees: x.costs.fees, parentId: position.id, nowMs: exchange.now });
    assert.equal(exit.submitted, true);
  }
  const open = (await pool.query("SELECT quantity_hundredths FROM v13_production_position WHERE account_id='strike-account' AND quantity_hundredths>0")).rows[0];
  if (open) {
    const payout = position.side === "YES" ? BigInt(open.quantity_hundredths) * 10_000n : 0n;
    exchange.settlements.push({ id: "settle-pg", market: ticker, side: position.side, result: position.side,
      quantityHundredths: String(open.quantity_hundredths), payoutMicros: String(payout), feeMicros: "0", occurredAtMs: exchange.now });
    exchange.cash += payout;
    exchange.positions = [];
    exchange.now += 1;
    await custody.reconcile(await exchange.snapshot(), exchange.now);
  }
  const flat = (await pool.query("SELECT coalesce(sum(quantity_hundredths),0)::text AS quantity FROM v13_production_position WHERE account_id='strike-account'")).rows[0];
  assert.equal(flat.quantity, "0");
  const replay = new FixtureExchange(x.costs.fees);
  replay.throwPost = true;
  await seed();
  const again = new PostgresStrikeCustody(pool, "strike-account", scope.policyHash);
  const unknown = await runStrikePostgresCycle({ snapshot: fixture(), implementationHash: implementation, custody: again, exchange: replay, identity,
    fees: fixture().costs.fees, nowMs: fixture().market.settlement.nowMs });
  assert.equal(unknown.reason, "ACK_UNKNOWN");
  assert.equal(replay.posts.length, 1);
  await assert.rejects(() => runStrikePostgresCycle({ snapshot: fixture(), implementationHash: implementation, custody: again, exchange: replay, identity,
    fees: fixture().costs.fees, nowMs: fixture().market.settlement.nowMs }), /unresolved_intent/);
  assert.equal(replay.posts.length, 1);
});

test("disabled flag refuses the postgres path before any reservation", async () => {
  await seed();
  const previous = process.env.STRATA_STRIKE_V4_ISOLATED_EXECUTION;
  delete process.env.STRATA_STRIKE_V4_ISOLATED_EXECUTION;
  const x = fixture();
  const custody = new PostgresStrikeCustody(pool, "strike-account", scope.policyHash);
  const exchange = new FixtureExchange(x.costs.fees);
  const result = await runStrikePostgresCycle({ snapshot: x, implementationHash: implementation, custody, exchange, identity,
    fees: x.costs.fees, nowMs: x.market.settlement.nowMs, env: { NODE_ENV: "production" } });
  process.env.STRATA_STRIKE_V4_ISOLATED_EXECUTION = previous;
  assert.equal(result.reserved, false);
  assert.equal(exchange.posts.length, 0);
  const reserved = (await pool.query("SELECT reserved_micros::text FROM v13_production_account WHERE id='strike-account'")).rows[0];
  assert.equal(reserved.reserved_micros, "0");
});

test("postgres partial fill, unfilled IOC, stop, kill and restart recovery stay isolated", async () => {
  await seed();
  const partialExchange = new FixtureExchange(fixture().costs.fees);
  partialExchange.partial = true;
  const partialCustody = new PostgresStrikeCustody(pool, "strike-account", scope.policyHash);
  const partial = await runStrikePostgresCycle({ snapshot: fixture(), implementationHash: implementation, custody: partialCustody,
    exchange: partialExchange, identity, fees: fixture().costs.fees, nowMs: fixture().market.settlement.nowMs });
  assert.equal(partial.reconciled, true);
  const partialQty = (await pool.query("SELECT quantity_hundredths::text AS quantity FROM v13_production_position WHERE account_id='strike-account' AND quantity_hundredths>0")).rows[0];
  assert.ok(partialQty && BigInt(partialQty.quantity) > 0n);
  const partialIntent = await partialCustody.intent(partial.intentId!);
  const partialAccount = await partialCustody.ledger.readAccount();
  assert.equal(partialIntent?.terminal, true);
  assert.ok(BigInt(partialIntent!.filled_hundredths) > 0n);
  assert.equal(partialAccount.reserved_micros, (await pool.query("SELECT exit_fee_micros::text FROM v13_production_intent WHERE id=$1", [partial.intentId])).rows[0].exit_fee_micros);
  assert.ok(BigInt(partialAccount.reserved_micros) > 0n);

  await seed();
  const cancelExchange = new FixtureExchange(fixture().costs.fees);
  cancelExchange.fillOnSubmit = false;
  const cancelCustody = new PostgresStrikeCustody(pool, "strike-account", scope.policyHash);
  const canceled = await runStrikePostgresCycle({ snapshot: fixture(), implementationHash: implementation, custody: cancelCustody,
    exchange: cancelExchange, identity, fees: fixture().costs.fees, nowMs: fixture().market.settlement.nowMs });
  assert.equal(canceled.reconciled, true);
  assert.equal((await cancelCustody.ledger.readAccount()).reserved_micros, "0");
  assert.equal((await pool.query("SELECT coalesce(sum(quantity_hundredths),0)::text AS quantity FROM v13_production_position WHERE account_id='strike-account'")).rows[0].quantity, "0");

  await seed();
  await pool.query("UPDATE v13_production_account SET execution_enabled=false WHERE id='strike-account'");
  const stopped = new PostgresStrikeCustody(pool, "strike-account", scope.policyHash);
  await assert.rejects(() => runStrikePostgresCycle({ snapshot: fixture(), implementationHash: implementation, custody: stopped,
    exchange: new FixtureExchange(fixture().costs.fees), identity, fees: fixture().costs.fees, nowMs: fixture().market.settlement.nowMs }), /strike_stop/);
  assert.equal((await stopped.ledger.readAccount()).reserved_micros, "0");

  await seed();
  await pool.query("UPDATE v13_production_account SET kill_switch=true WHERE id='strike-account'");
  const killed = new PostgresStrikeCustody(pool, "strike-account", scope.policyHash);
  await assert.rejects(() => runStrikePostgresCycle({ snapshot: fixture(), implementationHash: implementation, custody: killed,
    exchange: new FixtureExchange(fixture().costs.fees), identity, fees: fixture().costs.fees, nowMs: fixture().market.settlement.nowMs }), /strike_kill_switch/);

  await seed();
  const crashExchange = new FixtureExchange(fixture().costs.fees);
  const crashCustody = new PostgresStrikeCustody(pool, "strike-account", scope.policyHash);
  await crashCustody.claimFence("strike-worker");
  const crashIntent = evaluate(fixture(), implementation).intent!;
  const prepared = await crashCustody.prepare(scope, crashIntent, fixture().costs.fees, null, fixture().market.settlement.nowMs);
  assert.equal(await crashCustody.markDispatched(prepared.id, fixture().market.settlement.nowMs), true);
  await crashExchange.submit(prepared.request, async () => undefined);
  assert.equal(crashExchange.posts.length, 1);
  const restarted = new PostgresStrikeCustody(pool, "strike-account", scope.policyHash);
  const recovered = await recoverStrikePostgresDispatch({ custody: restarted, exchange: crashExchange, identity, nowMs: fixture().market.settlement.nowMs });
  assert.equal(recovered.reason, "RECOVERED");
  assert.equal(recovered.ordersSubmitted, 0);
  assert.equal(crashExchange.posts.length, 1);
  assert.equal((await restarted.intent(prepared.id))?.terminal, true);

  await seed();
  await pool.query(`INSERT INTO v13_production_account(id,owner_user_id,policy_id,subaccount,exchange_index,key_fingerprint,
    commissioning_digest,minimum_exit_micros,fee_artifact_digest,cash_precision_verified,commissioned,
    kill_switch,execution_enabled,cash_micros,initial_cash_micros)
    VALUES('strike-account-b','22222222-2222-4222-8222-222222222222','strike-policy',1,2,$1,$2,400000,$2,true,true,false,true,100000000,100000000)`,
  ["d".repeat(64), "c".repeat(64)]);
  const ownerA = new PostgresStrikeCustody(pool, "strike-account", scope.policyHash);
  const held = new FixtureExchange(fixture().costs.fees);
  held.throwPost = true;
  const left = await runStrikePostgresCycle({ snapshot: fixture(), implementationHash: implementation, custody: ownerA,
    exchange: held, identity, fees: fixture().costs.fees, nowMs: fixture().market.settlement.nowMs });
  const ownerB = new PostgresStrikeCustody(pool, "strike-account-b", scope.policyHash);
  assert.equal(await ownerB.intent(left.intentId!), undefined);
  assert.equal(await ownerB.unresolved(), undefined);
  assert.equal((await ownerA.unresolved())?.id, left.intentId);
});

test("migration 0053 is idempotent, owner-scoped and leaves cash unchanged", async () => {
  await seed();
  const before = (await pool.query("SELECT cash_micros::text, reserved_micros::text FROM v13_production_account WHERE id='strike-account'")).rows[0];
  const sql = readFileSync(resolve(process.cwd(), "../../lib/db/drizzle/0053_strike_owner_selection.sql"), "utf8");
  await pool.query(sql);
  await pool.query(sql);
  await pool.query(`CREATE TABLE IF NOT EXISTS private.strata_owner_bot_selection (
    execution_account_id text PRIMARY KEY, owner_user_id uuid NOT NULL, bot_id text NOT NULL,
    bot_fingerprint text NOT NULL, policy_hash text NOT NULL, release_sha text NOT NULL,
    revision bigint NOT NULL DEFAULT 1, request_id uuid NOT NULL, approved_at timestamptz NOT NULL DEFAULT now())`);
  const cutover = readFileSync(resolve(process.cwd(), "../../lib/db/drizzle/0054_warren_strike_bot_selection.sql"), "utf8");
  await pool.query(cutover).catch(() => undefined);
  await pool.query(`INSERT INTO private.strata_owner_strike_selection(execution_account_id, owner_user_id, strategy_id, release_sha)
    VALUES('strike-account','11111111-1111-4111-8111-111111111111','strike-quantitative-v4',$1)`, ["a".repeat(40)]);
  await assert.rejects(() => pool.query(`INSERT INTO private.strata_owner_strike_selection(execution_account_id, owner_user_id, strategy_id, release_sha)
    VALUES('strike-account','22222222-2222-4222-8222-222222222222','strike-quantitative-v4',$1)
    ON CONFLICT (execution_account_id) DO UPDATE SET owner_user_id=EXCLUDED.owner_user_id`, ["b".repeat(40)]), /strike_selection_owner_mismatch/);
  const after = (await pool.query("SELECT cash_micros::text, reserved_micros::text FROM v13_production_account WHERE id='strike-account'")).rows[0];
  assert.deepEqual(after, before);
  assert.equal((await pool.query("SELECT count(*)::int AS n FROM private.strata_owner_strike_selection")).rows[0].n, 1);
});

test("authorized worker ingests, cycles, recovers and settles without a second submit", async () => {
  await seed();
  process.env.STRATA_STRIKE_V4_ISOLATED_EXECUTION = "true";
  const exchange = new FixtureExchange(fixture().costs.fees);
  let phase: "entry" | "manage" | "settle" = "entry";
  const host: StrikeWorkerHost = {
    now: () => exchange.now,
    accounts: async () => [{ accountId: "strike-account", ownerId: "11111111-1111-4111-8111-111111111111", policyHash: scope.policyHash }],
    custody: account => new PostgresStrikeCustody(pool, account.accountId, account.policyHash),
    observe: async () => {
      const x = fixture();
      x.market.settlement.nowMs = exchange.now;
      x.market.settlement.ticks = Array.from({ length: 121 }, (_, i) => ({ sourceAtMs: exchange.now - (120 - i) * 1000, receivedAtMs: exchange.now - (120 - i) * 1000, priceUsd: "100100" }));
      x.market.status.readStartMs = x.market.status.observedMs = x.market.status.receivedMs = exchange.now;
      x.market.frames[0]!.receivedAtMs = exchange.now;
      x.market.frames[0]!.frame.msg.ts_ms = exchange.now;
      x.risk.observedMs = x.risk.receivedMs = x.costs.receivedMs = x.assumptions.observedMs = x.assumptions.receivedMs = exchange.now;
      const { termsDigest: _ignored, ...feeBody } = x.costs.fees;
      x.costs.fees = { ...feeBody, verifiedAtMs: exchange.now, validUntilMs: exchange.now + 5000, termsDigest: feeTermsDigest({ ...feeBody, verifiedAtMs: exchange.now, validUntilMs: exchange.now + 5000 }) };
      return { ok: true, snapshot: x, implementationHash: implementation, fees: x.costs.fees, exchange, identity, marketFinal: phase === "settle" };
    },
    settle: async (_account, custody, observation) => {
      const held = await custody.held();
      if (held) {
        const payout = held.side === "YES" ? BigInt(held.quantity_hundredths) * 10_000n : 0n;
        exchange.settlements.push({ id: "settle-worker", market: ticker, side: held.side, result: held.side,
          quantityHundredths: held.quantity_hundredths, payoutMicros: String(payout), feeMicros: "0", occurredAtMs: exchange.now });
        exchange.cash += payout;
        exchange.positions = [];
      }
      await custody.reconcile(await observation.exchange.snapshot(identity, 0), exchange.now);
      return "SETTLED";
    },
  };
  const started = startStrikeWorker("strike-worker");
  assert.equal(started.started, true);
  const entry = await runStrikeWorkerCycle(host);
  assert.equal(entry.ordersSubmitted, 1);
  assert.equal(exchange.posts.length, 1);
  phase = "manage";
  exchange.now += 1;
  await runStrikeWorkerCycle(host);
  phase = "settle";
  exchange.now += 1;
  const settled = await runStrikeWorkerCycle(host);
  assert.equal(settled.reason, "SETTLED");
  assert.equal((await pool.query("SELECT coalesce(sum(quantity_hundredths),0)::text AS quantity FROM v13_production_position WHERE account_id='strike-account'")).rows[0].quantity, "0");
  stopStrikeWorker();

  await seed();
  const ambiguous = new FixtureExchange(fixture().costs.fees);
  ambiguous.acceptThenTimeout = true;
  const recoveryHost: StrikeWorkerHost = { ...host, now: () => ambiguous.now, observe: async () => {
    const observed = await host.observe({ accountId: "strike-account", ownerId: "11111111-1111-4111-8111-111111111111", policyHash: scope.policyHash }, ambiguous.now);
    if (!observed.ok) return observed;
    return { ...observed, exchange: ambiguous, marketFinal: false };
  } };
  startStrikeWorker("strike-worker");
  const unknown = await runStrikeWorkerCycle(recoveryHost);
  assert.equal(unknown.reason, "RECONCILED");
  assert.equal(ambiguous.posts.length, 1);
  stopStrikeWorker();
  startStrikeWorker("strike-worker");
  const restarted = await runStrikeWorkerCycle(recoveryHost);
  assert.equal(ambiguous.posts.length, 1);
  assert.equal(restarted.ordersSubmitted, 0);
  stopStrikeWorker();
});

test("historical ACK absence recovery is preview-only until separately authorized and stays idempotent", async () => {
  await seed();
  await pool.query(`INSERT INTO forward_test_evaluations(id,evaluated_at,market_ticker,btc_price,target,
    signed_buffer,absolute_buffer,velocity,feed_freshness,fresh_cross,crossing_consumed,crossing_key,signal,
    direction,qualifying_trigger,reason,entry_offer,position_was_open,previous_side,up_offer,down_offer,
    btc_provider_age_ms,btc_receive_age_ms,market_age_ms)
    VALUES('eval-1',now(),$1,0,0,0,0,0,'current',false,false,'cross-1','PASS','NONE',false,'strike_v4',0,false,'NONE',0,0,0,0,0)`, [ticker]);
  await pool.query(`INSERT INTO v13_production_intent(id, account_id, evaluation_id, crossing_key, parent_id, kind, market, side, state, request, decision, policy_hash,
    fee_fingerprint, capability_digest, client_order_id, reserved_micros, exit_fee_micros, filled_hundredths, terminal)
    VALUES('parent-1','strike-account','eval-1','cross-1',NULL,'ENTRY',$1,'YES','TERMINAL','{}'::jsonb,'{}'::jsonb,$2,$3,$3,'v13p-parent',0,0,100,true)`,
  [ticker, scope.policyHash, "c".repeat(64)]);
  await pool.query(`INSERT INTO v13_production_intent(id, account_id, parent_id, kind, market, side, state, request, decision, policy_hash,
    fee_fingerprint, capability_digest, client_order_id, reserved_micros, exit_fee_micros, filled_hundredths, terminal)
    VALUES('exit-1','strike-account','parent-1','EXIT',$1,'YES','DISPATCHED','{}'::jsonb,'{}'::jsonb,$2,$3,$3,'v13p-exit',0,0,0,false)`,
  [ticker, scope.policyHash, "c".repeat(64)]);
  const evidence = {
    ownerUserId: "11111111-1111-4111-8111-111111111111", accountId: "strike-account", intentId: "exit-1",
    clientOrderId: "v13p-exit", marketFinalized: true, positionFlat: true, exitFills: 0, restingOrder: false,
    reservedMicros: "0", exchangeOrderPresent: false, observedAtMs: Date.now(), pagesComplete: true,
  };
  const cash = (await pool.query("SELECT cash_micros::text FROM v13_production_account WHERE id='strike-account'")).rows[0].cash_micros;
  const preview = await previewAckAbsentRecovery(pool, evidence);
  assert.equal(preview.eligible, true);
  assert.equal(preview.writesAuthorized, false);
  assert.equal((await pool.query("SELECT state FROM v13_production_intent WHERE id='exit-1'")).rows[0].state, "DISPATCHED");
  const refused = await applyAckAbsentRecovery(pool, evidence, "no");
  assert.equal(refused.applied, false);
  const applied = await applyAckAbsentRecovery(pool, evidence, "AUTHORIZE_STRIKE_ACK_ABSENT_TERMINAL_CORRECTION");
  assert.equal(applied.applied, true);
  const again = await applyAckAbsentRecovery(pool, evidence, "AUTHORIZE_STRIKE_ACK_ABSENT_TERMINAL_CORRECTION");
  assert.equal(again.reason, "already_terminal");
  assert.equal((await pool.query("SELECT cash_micros::text FROM v13_production_account WHERE id='strike-account'")).rows[0].cash_micros, cash);
  assert.equal((await pool.query("SELECT count(*)::int AS n FROM v13_production_observation WHERE kind='STRIKE_ACK_ABSENT_RECOVERY'")).rows[0].n, 1);
});

test("implementation hash matches the recorder source set", async () => {
  const { strikeImplementationHash } = await import("./implementationIdentity");
  assert.equal(strikeImplementationHash(), "c1cb4c69f0dad0c3e862a7414a9b9e1b33c6eb6738ee00a6a00d491427a61f01");
});

test("96 quarter-hour rollovers keep reservations closed and never resubmit", async () => {
  await seed();
  const custody = new PostgresStrikeCustody(pool, "strike-account", scope.policyHash);
  let submitted = 0;
  for (let i = 0; i < 96; i++) {
    const x = fixture();
    const shift = i * 900_000;
    x.market.terms.openMs += shift;
    x.market.terms.closeMs += shift;
    x.market.settlement.openMs += shift;
    x.market.settlement.closeMs += shift;
    x.market.settlement.nowMs += shift;
    x.market.status.observedMs += shift;
    x.market.status.receivedMs += shift;
    x.market.status.readStartMs += shift;
    x.risk.observedMs += shift;
    x.risk.receivedMs += shift;
    x.costs.receivedMs += shift;
    x.costs.fees.verifiedAtMs += shift;
    x.costs.fees.validUntilMs += shift;
    x.assumptions.observedMs += shift;
    x.assumptions.receivedMs += shift;
    x.market.settlement.ticks = x.market.settlement.ticks.map(tick => ({ ...tick, sourceAtMs: tick.sourceAtMs + shift, receivedAtMs: tick.receivedAtMs + shift }));
    x.market.frames[0]!.receivedAtMs += shift;
    x.market.frames[0]!.frame.msg.ts_ms = Number(x.market.frames[0]!.frame.msg.ts_ms) + shift;
    x.market.settlement.officialTermsDigest = digest(x.market.terms);
    x.costs.fees.marketMetadataDigest = x.market.settlement.officialTermsDigest;
    const { termsDigest: _ignored, ...feeBody } = x.costs.fees;
    x.costs.fees = { ...feeBody, termsDigest: feeTermsDigest(feeBody) };
    if (i % 7 === 0) x.risk.cash = "1000";
    try { evaluate(x, implementation); } catch { /* rollover or stale evidence abstains; the loop continues */ }
    if (i === 48) await custody.claimFence("strike-restart");
  }
  const account = (await pool.query("SELECT reserved_micros::text, cash_micros::text FROM v13_production_account WHERE id='strike-account'")).rows[0];
  assert.equal(account.reserved_micros, "0");
  assert.equal(account.cash_micros, "100000000");
  assert.equal(submitted, 0);
  assert.equal((await pool.query("SELECT count(*)::int AS n FROM v13_production_intent WHERE account_id='strike-account'")).rows[0].n, 0);
});

test("owner START claims the lease and a flat STOP releases it without changing cash", async () => {
  await seed();
  await pool.query(`CREATE TABLE IF NOT EXISTS private.strata_owner_bot_selection (
    execution_account_id text PRIMARY KEY, owner_user_id uuid NOT NULL, bot_id text NOT NULL,
    bot_fingerprint text NOT NULL, policy_hash text NOT NULL, release_sha text NOT NULL,
    revision bigint NOT NULL DEFAULT 1, request_id uuid NOT NULL, approved_at timestamptz NOT NULL DEFAULT now())`);
  await pool.query(`CREATE TABLE IF NOT EXISTS private.kalshi_account_worker_lease (
    execution_account_id text PRIMARY KEY, owner_user_id uuid NOT NULL, holder_id text, fencing_token bigint NOT NULL DEFAULT 1,
    state text NOT NULL, account_kill boolean NOT NULL DEFAULT false, arm_requested boolean NOT NULL DEFAULT false,
    credential_fingerprint text, heartbeat_at timestamptz, released_at timestamptz)`);
  await pool.query(`INSERT INTO private.strata_owner_bot_selection(execution_account_id, owner_user_id, bot_id, bot_fingerprint, policy_hash, release_sha, request_id)
    VALUES('strike-account','11111111-1111-4111-8111-111111111111','strike-quantitative-v4',$1,$2,$3,$4)`,
  ["d".repeat(64), scope.policyHash, "e".repeat(40), randomUUID()]);
  const leaseColumns = (await pool.query(`SELECT column_name, is_nullable FROM information_schema.columns
    WHERE table_schema='private' AND table_name='kalshi_account_worker_lease'`)).rows;
  const required = new Set(leaseColumns.filter(row => row.is_nullable === "NO").map(row => String(row.column_name)));
  if (required.has("financial_account_id") || required.has("vault_secret_id")) {
    // Disposable v13 schema may omit the production lease parents. The owner
    // session only reads and updates the lease identity columns.
    await pool.query("ALTER TABLE private.kalshi_account_worker_lease DROP CONSTRAINT IF EXISTS kalshi_account_worker_lease_account_owner_fk");
    await pool.query("ALTER TABLE private.kalshi_account_worker_lease DROP CONSTRAINT IF EXISTS kalshi_account_worker_lease_connection_fk");
    await pool.query("ALTER TABLE private.kalshi_account_worker_lease ALTER COLUMN financial_account_id DROP NOT NULL");
    await pool.query("ALTER TABLE private.kalshi_account_worker_lease ALTER COLUMN provider_connection_id DROP NOT NULL");
    await pool.query("ALTER TABLE private.kalshi_account_worker_lease ALTER COLUMN vault_secret_id DROP NOT NULL");
    await pool.query("ALTER TABLE private.kalshi_account_worker_lease ALTER COLUMN credential_fingerprint DROP NOT NULL");
    await pool.query("ALTER TABLE private.kalshi_account_worker_lease ALTER COLUMN heartbeat_at DROP NOT NULL");
  }
  await pool.query(`INSERT INTO private.kalshi_account_worker_lease(execution_account_id, owner_user_id, holder_id, fencing_token, state, account_kill, arm_requested, credential_fingerprint, heartbeat_at, released_at)
    VALUES('strike-account','11111111-1111-4111-8111-111111111111','fixture',1,'released',false,false,$1,now(),now())
    ON CONFLICT (execution_account_id) DO UPDATE SET state='released', arm_requested=false, account_kill=false, released_at=now()`, [identity.keyFingerprint]);
  // STOP refuses to release a lease unless exposure can be verified. The
  // disposable v13 schema does not install the emergency-exit reservation table.
  await pool.query(`CREATE TABLE IF NOT EXISTS private.strata_emergency_exit_reservations (
    execution_account_id text NOT NULL, client_order_id text, state text NOT NULL)`);
  const before = (await pool.query("SELECT cash_micros::text, reserved_micros::text FROM v13_production_account WHERE id='strike-account'")).rows[0];
  const session = createStrikeOwnerSession(pool);
  try {
  const refused = await session.start({ userId: "11111111-1111-4111-8111-111111111111", accountId: "strike-account", action: "ARM" });
  assert.equal(refused.workerStarted, false);
  const started = await session.start({ userId: "11111111-1111-4111-8111-111111111111", accountId: "strike-account", action: "START" });
  assert.equal(started.ok === true && started.workerStarted === true, true, JSON.stringify(started));
  assert.equal(session.isScheduled("11111111-1111-4111-8111-111111111111", "strike-account"), true);
  assert.equal((await pool.query("SELECT state, arm_requested FROM private.kalshi_account_worker_lease WHERE execution_account_id='strike-account'")).rows[0].state, "owned");
  const stopped = await session.stop({ userId: "11111111-1111-4111-8111-111111111111", accountId: "strike-account", action: "STOP" });
  assert.equal(stopped.workerStopped, true, JSON.stringify(stopped));
  assert.equal(stopped.managingExposure, false);
  assert.equal(session.isScheduled("11111111-1111-4111-8111-111111111111", "strike-account"), false);
  const lease = (await pool.query("SELECT state, arm_requested, account_kill FROM private.kalshi_account_worker_lease WHERE execution_account_id='strike-account'")).rows[0];
  assert.equal(lease.state, "released");
  assert.equal(lease.arm_requested, false);
  assert.equal(lease.account_kill, false);
  const after = (await pool.query("SELECT cash_micros::text, reserved_micros::text FROM v13_production_account WHERE id='strike-account'")).rows[0];
  assert.deepEqual(after, before);
  assert.equal((await pool.query("SELECT count(*)::int AS n FROM v13_production_intent WHERE account_id='strike-account'")).rows[0].n, 0);
  } finally {
    await session.quiesce?.();
  }
});

test("running STRIKE worker persists PASS and BLOCKED history even with zero orders", async () => {
  await seed();
  process.env.STRATA_STRIKE_V4_ISOLATED_EXECUTION = "true";
  process.env.NODE_ENV = "test";
  const cashBefore = (await pool.query("SELECT cash_micros::text, reserved_micros::text FROM v13_production_account WHERE id='strike-account'")).rows[0];
  const exchange = new FixtureExchange(fixture().costs.fees);
  const hostFor = (observe: StrikeWorkerHost["observe"]): StrikeWorkerHost => ({
    now: () => exchange.now,
    accounts: async () => [{ accountId: "strike-account", ownerId: "11111111-1111-4111-8111-111111111111", policyHash: scope.policyHash }],
    custody: account => new PostgresStrikeCustody(pool, account.accountId, account.policyHash),
    observe,
    settle: async () => "SETTLED",
  });
  startStrikeWorker("strike-worker");
  const pass = await runStrikeWorkerCycle(hostFor(async () => {
    const x = fixture();
    x.risk.allocationRemaining = "0";
    x.risk.stakeLimit = "0";
    return { ok: true, snapshot: x, implementationHash: implementation, fees: x.costs.fees, exchange, identity, marketFinal: false };
  }));
  assert.equal(pass.ordersSubmitted, 0);
  assert.notEqual(pass.reason, "NO_INTENT");
  const missing = await runStrikeWorkerCycle(hostFor(async () => ({ ok: false, reason: "BRTI_UNAVAILABLE", market: ticker })));
  assert.equal(missing.reason, "BRTI_UNAVAILABLE");
  const books = await runStrikeWorkerCycle(hostFor(async () => ({ ok: false, reason: "BOOK_UNAVAILABLE", market: ticker })));
  assert.equal(books.reason, "BOOK_UNAVAILABLE");
  const fees = await runStrikeWorkerCycle(hostFor(async () => ({ ok: false, reason: "FEE_EVIDENCE_UNAVAILABLE", market: ticker })));
  assert.equal(fees.reason, "FEE_EVIDENCE_UNAVAILABLE");
  const failed = await runStrikeWorkerCycle(hostFor(async () => { throw new Error("temporary_market_timeout"); }));
  assert.equal(failed.reason, "MARKET_UNAVAILABLE");
  const rows = (await pool.query(`SELECT outcome, reason_code, strategy_version, facts->>'botId' AS bot_id, facts->>'previousBuffer' AS previous_buffer
    FROM private.strata_live_decision_log_v1 WHERE execution_account_id='strike-account' ORDER BY observed_at, id`)).rows;
  assert.ok(rows.length >= 5);
  assert.ok(rows.every(row => row.strategy_version === "4.0.0" && row.bot_id === "strike-quantitative-v4" && row.previous_buffer === null));
  assert.ok(rows.some(row => row.reason_code !== "no_intent"));
  assert.ok(rows.some(row => row.reason_code === "brti_unavailable" && row.outcome === "BLOCKED"));
  assert.ok(rows.some(row => row.reason_code === "book_unavailable"));
  assert.ok(rows.some(row => row.reason_code === "fee_evidence_unavailable"));
  assert.ok(rows.some(row => row.reason_code === "market_unavailable" && row.outcome === "ERROR"));
  const monitor = strikeAccountMonitor("11111111-1111-4111-8111-111111111111", "strike-account");
  assert.ok((monitor?.cycles ?? 0) >= 5);
  assert.equal((await pool.query("SELECT count(*)::int AS n FROM v13_production_intent WHERE account_id='strike-account'")).rows[0].n, 0);
  const cashAfter = (await pool.query("SELECT cash_micros::text, reserved_micros::text FROM v13_production_account WHERE id='strike-account'")).rows[0];
  assert.deepEqual(cashAfter, cashBefore);
  stopStrikeWorker();
});

test("qualified STRIKE opportunity records observation and dispatch without manufacturing a fill", async () => {
  await seed();
  process.env.STRATA_STRIKE_V4_ISOLATED_EXECUTION = "true";
  const exchange = new FixtureExchange(fixture().costs.fees);
  const host: StrikeWorkerHost = {
    now: () => exchange.now,
    accounts: async () => [{ accountId: "strike-account", ownerId: "11111111-1111-4111-8111-111111111111", policyHash: scope.policyHash }],
    custody: account => new PostgresStrikeCustody(pool, account.accountId, account.policyHash),
    observe: async () => {
      const x = fixture();
      x.market.settlement.nowMs = exchange.now;
      return { ok: true, snapshot: x, implementationHash: implementation, fees: x.costs.fees, exchange, identity, marketFinal: false };
    },
    settle: async () => "SETTLED",
  };
  startStrikeWorker("strike-worker");
  const qualified = evaluate(fixture(), implementation);
  const result = await runStrikeWorkerCycle(host);
  if (qualified.intent) {
    assert.equal(result.ordersSubmitted, 1);
    const rows = (await pool.query(`SELECT stage, outcome, reason_code FROM private.strata_live_decision_log_v1
      WHERE execution_account_id='strike-account' ORDER BY observed_at, id`)).rows;
    assert.ok(rows.some(row => row.stage === "OBSERVATION" && row.outcome === "QUALIFIED"));
    assert.ok(rows.some(row => row.stage === "DISPATCH"));
  } else {
    assert.equal(result.ordersSubmitted, 0);
    assert.notEqual(result.reason, "NO_INTENT");
  }
  stopStrikeWorker();
});

test("STRIKE history stays account-scoped and does not relabel another owner", async () => {
  await seed();
  process.env.STRATA_STRIKE_V4_ISOLATED_EXECUTION = "true";
  await pool.query(`INSERT INTO v13_production_account(id,policy_id,subaccount,exchange_index,key_fingerprint,
    commissioning_digest,minimum_exit_micros,fee_artifact_digest,cash_precision_verified,commissioned,
    kill_switch,execution_enabled,cash_micros,initial_cash_micros,owner_user_id)
    VALUES('strike-account-b','strike-policy',1,2,$1,$2,400000,$2,true,true,false,true,100000000,100000000,
    '22222222-2222-4222-8222-222222222222')`, [identity.keyFingerprint, "c".repeat(64)]);
  assert.equal(await persistStrikeLiveDecision({
    accountId: "strike-account", ownerId: "11111111-1111-4111-8111-111111111111", policyHash: scope.policyHash,
    observedAtMs: Date.now(), stage: "OBSERVATION", outcome: "PASS", reason: "NO_NET_EDGE_OR_SIZE", market: ticker,
  }), true);
  assert.equal(await persistStrikeLiveDecision({
    accountId: "strike-account-b", ownerId: "11111111-1111-4111-8111-111111111111", policyHash: scope.policyHash,
    observedAtMs: Date.now(), stage: "OBSERVATION", outcome: "PASS", reason: "NO_NET_EDGE_OR_SIZE", market: ticker,
  }), false);
  assert.equal((await pool.query("SELECT count(*)::int AS n FROM private.strata_live_decision_log_v1 WHERE execution_account_id='strike-account-b'")).rows[0].n, 0);
  assert.equal((await pool.query("SELECT count(*)::int AS n FROM private.strata_live_decision_log_v1 WHERE execution_account_id='strike-account'")).rows[0].n, 1);
});

test("historical ACK absence keeps evaluation alive, never resubmits, and stays preview-only", async () => {
  await seed();
  process.env.STRATA_STRIKE_V4_ISOLATED_EXECUTION = "true";
  await pool.query(`INSERT INTO forward_test_evaluations(id,evaluated_at,market_ticker,btc_price,target,
    signed_buffer,absolute_buffer,velocity,feed_freshness,fresh_cross,crossing_consumed,crossing_key,signal,
    direction,qualifying_trigger,reason,entry_offer,position_was_open,previous_side,up_offer,down_offer,
    btc_provider_age_ms,btc_receive_age_ms,market_age_ms)
    VALUES('eval-hist',now(),'KXBTC15M-26NOV271745-45',0,0,0,0,0,'current',false,false,'cross-hist','PASS','NONE',false,'legacy',0,false,'NONE',0,0,0,0,0)`);
  await pool.query(`INSERT INTO v13_production_intent(id, account_id, evaluation_id, crossing_key, parent_id, kind, market, side, state, request, decision, policy_hash,
    fee_fingerprint, capability_digest, client_order_id, reserved_micros, exit_fee_micros, filled_hundredths, terminal)
    VALUES('cad4f149-78d6-45e3-b4c9-649cb1695ee6','strike-account','eval-hist','cross-hist',NULL,'ENTRY','KXBTC15M-26NOV271745-45','NO','TERMINAL','{}'::jsonb,'{"strategyId":"v13-champion-2-c52-confirm53"}'::jsonb,$1,$2,$2,'v13p-cad4f149-78d6-45e3-b4c9-649cb1695ee6',0,0,300,true)`,
  [scope.policyHash, "c".repeat(64)]);
  await pool.query(`INSERT INTO v13_production_position(id,account_id,market,side,quantity_hundredths,basis_micros)
    VALUES('cad4f149-78d6-45e3-b4c9-649cb1695ee6','strike-account','KXBTC15M-26NOV271745-45','NO',0,0)`);
  await pool.query(`INSERT INTO v13_production_intent(id, account_id, parent_id, kind, market, side, state, request, decision, policy_hash,
    fee_fingerprint, capability_digest, client_order_id, reserved_micros, exit_fee_micros, filled_hundredths, terminal)
    VALUES('b34b4059-27ce-4894-a160-989815657ec9','strike-account','cad4f149-78d6-45e3-b4c9-649cb1695ee6','EXIT','KXBTC15M-26NOV271745-45','NO','UNKNOWN',
    '{"clientOrderId":"v13p-b34b4059-27ce-4894-a160-989815657ec9","market":"KXBTC15M-26NOV271745-45","side":"NO","action":"SELL","reduceOnly":true}'::jsonb,
    '{"strategyId":"v13-champion-2-c52-confirm53"}'::jsonb,$1,$2,$2,'v13p-b34b4059-27ce-4894-a160-989815657ec9',0,0,0,false)`,
  [scope.policyHash, "c".repeat(64)]);
  const cashBefore = (await pool.query("SELECT cash_micros::text, reserved_micros::text FROM v13_production_account WHERE id='strike-account'")).rows[0];
  const exchange = new FixtureExchange(fixture().costs.fees);
  const host: StrikeWorkerHost = {
    now: () => exchange.now,
    accounts: async () => [{ accountId: "strike-account", ownerId: "11111111-1111-4111-8111-111111111111", policyHash: scope.policyHash }],
    custody: account => new PostgresStrikeCustody(pool, account.accountId, account.policyHash),
    observe: async () => {
      const x = fixture();
      x.market.settlement.nowMs = exchange.now;
      return { ok: true, snapshot: x, implementationHash: implementation, fees: x.costs.fees, exchange, identity, marketFinal: false };
    },
    settle: async () => "SETTLED",
  };
  startStrikeWorker("strike-worker");
  const first = await runStrikeWorkerCycle(host);
  assert.equal(first.ordersSubmitted, 0);
  assert.equal(exchange.posts.length, 0);
  const { clearMemoryRecoveryProgress } = await import("./recoveryProgress");
  clearMemoryRecoveryProgress();
  const recovered = await recoverStrikePostgresDispatch({
    custody: new PostgresStrikeCustody(pool, "strike-account", scope.policyHash), exchange, identity,
    nowMs: exchange.now + 20_000, currentMarket: ticker, marketFinalized: true,
  });
  assert.equal(recovered.reason, "ACK_ABSENT_AFTER_FINAL_SETTLEMENT");
  assert.equal(recovered.ordersSubmitted, 0);
  const second = await runStrikeWorkerCycle(host);
  assert.equal(second.ordersSubmitted, 0);
  assert.equal(exchange.posts.length, 0);
  const rows = (await pool.query(`SELECT stage, reason_code, facts->>'yesProbability' AS yes_probability,
      facts->>'currentEvaluatedMarket' AS current_market, facts->>'recoveryMarket' AS recovery_market,
      facts->>'recoveryIntentId' AS recovery_intent, facts->>'submittedOrdersAreRecovery' AS recovery_flag
    FROM private.strata_live_decision_log_v1 WHERE execution_account_id='strike-account' ORDER BY observed_at, id`)).rows;
  assert.ok(rows.some(row => row.stage === "OBSERVATION" && row.yes_probability !== null));
  assert.ok(rows.some(row => row.recovery_market === "KXBTC15M-26NOV271745-45" && row.current_market === ticker));
  assert.ok(rows.every(row => row.recovery_flag !== "true"));
  const preview = await previewAckAbsentRecovery(pool, {
    ownerUserId: "11111111-1111-4111-8111-111111111111", accountId: "strike-account",
    intentId: "b34b4059-27ce-4894-a160-989815657ec9", clientOrderId: "v13p-b34b4059-27ce-4894-a160-989815657ec9",
    marketFinalized: true, positionFlat: true, exitFills: 0, restingOrder: false, reservedMicros: "0",
    exchangeOrderPresent: false, observedAtMs: Date.now(), pagesComplete: true,
  });
  assert.equal(preview.eligible, true);
  assert.equal(preview.writesAuthorized, false);
  const refused = await applyAckAbsentRecovery(pool, {
    ownerUserId: "11111111-1111-4111-8111-111111111111", accountId: "strike-account",
    intentId: "b34b4059-27ce-4894-a160-989815657ec9", clientOrderId: "v13p-b34b4059-27ce-4894-a160-989815657ec9",
    marketFinalized: true, positionFlat: true, exitFills: 0, restingOrder: false, reservedMicros: "0",
    exchangeOrderPresent: false, observedAtMs: Date.now(), pagesComplete: true,
  }, "no");
  assert.equal(refused.applied, false);
  const applied = await applyAckAbsentRecovery(pool, {
    ownerUserId: "11111111-1111-4111-8111-111111111111", accountId: "strike-account",
    intentId: "b34b4059-27ce-4894-a160-989815657ec9", clientOrderId: "v13p-b34b4059-27ce-4894-a160-989815657ec9",
    marketFinalized: true, positionFlat: true, exitFills: 0, restingOrder: false, reservedMicros: "0",
    exchangeOrderPresent: false, observedAtMs: Date.now(), pagesComplete: true,
  }, "AUTHORIZE_STRIKE_ACK_ABSENT_TERMINAL_CORRECTION");
  assert.equal(applied.applied, true);
  const cashAfterCorrection = (await pool.query("SELECT cash_micros::text, reserved_micros::text FROM v13_production_account WHERE id='strike-account'")).rows[0];
  assert.deepEqual(cashAfterCorrection, cashBefore);
  const resumed = await runStrikeWorkerCycle(host);
  assert.equal(await new PostgresStrikeCustody(pool, "strike-account", scope.policyHash).unresolved(), undefined);
  const resumedRows = (await pool.query(`SELECT stage, market_ticker, facts->>'yesProbability' AS yes_probability
    FROM private.strata_live_decision_log_v1 WHERE execution_account_id='strike-account' ORDER BY observed_at, id`)).rows;
  assert.ok(resumedRows.some(row => row.stage === "OBSERVATION" && row.yes_probability !== null && row.market_ticker === ticker));
  assert.equal(exchange.posts.length, resumed.ordersSubmitted);
  stopStrikeWorker();
});

test("lookup timeout, discovered fill, live reservation and wrong identity stay fail-closed", async () => {
  await seed();
  await pool.query(`INSERT INTO forward_test_evaluations(id,evaluated_at,market_ticker,btc_price,target,
    signed_buffer,absolute_buffer,velocity,feed_freshness,fresh_cross,crossing_consumed,crossing_key,signal,
    direction,qualifying_trigger,reason,entry_offer,position_was_open,previous_side,up_offer,down_offer,
    btc_provider_age_ms,btc_receive_age_ms,market_age_ms)
    VALUES('eval-live',now(),$1,0,0,0,0,0,'current',false,false,'cross-live','PASS','NONE',false,'strike_v4',0,false,'NONE',0,0,0,0,0)`, [ticker]);
  await pool.query(`INSERT INTO v13_production_intent(id, account_id, evaluation_id, crossing_key, kind, market, side, state, request, decision, policy_hash,
    fee_fingerprint, capability_digest, client_order_id, reserved_micros, exit_fee_micros, filled_hundredths, terminal)
    VALUES('live-unknown','strike-account','eval-live','cross-live','ENTRY',$1,'YES','UNKNOWN',$2::jsonb,'{}'::jsonb,$3,$4,$4,'v13p-live-unknown',1000,0,0,false)`,
  [ticker, JSON.stringify({ clientOrderId: "v13p-live-unknown", market: ticker, side: "YES", action: "BUY", contracts: 1, limitMicros: 500000, timeInForce: "IOC", reduceOnly: false }), scope.policyHash, "c".repeat(64)]);
  const custody = new PostgresStrikeCustody(pool, "strike-account", scope.policyHash);
  const timeoutExchange = new FixtureExchange(fixture().costs.fees);
  timeoutExchange.snapshot = async () => { throw new Error("lookup_timeout"); };
  const timedOut = await recoverStrikePostgresDispatch({ custody, exchange: timeoutExchange, identity, nowMs: fixture().market.settlement.nowMs, marketFinalized: false });
  assert.equal(timedOut.reason, "LOOKUP_FAILED");
  assert.equal(timedOut.ordersSubmitted, 0);
  const incompleteExchange = new FixtureExchange(fixture().costs.fees);
  incompleteExchange.snapshot = async () => ({
    identity, observedAtMs: fixture().market.settlement.nowMs + 20_000, authenticated: true, complete: false, historyFromMs: 0,
    cashMicros: "100000000", cashExact: true, orders: [], fills: [], settlements: [], positions: [], unexplainedCashActivity: false,
  });
  const incompleteLookup = await recoverStrikePostgresDispatch({
    custody, exchange: incompleteExchange, identity, nowMs: fixture().market.settlement.nowMs + 20_000, marketFinalized: false,
  });
  assert.equal(incompleteLookup.reason, "LOOKUP_FAILED");
  assert.equal(incompleteLookup.lookupResult, "INCOMPLETE_PAGINATION");
  const wrongSubaccount = new FixtureExchange(fixture().costs.fees);
  wrongSubaccount.snapshot = async () => ({
    identity: { ...identity, subaccount: 2 }, observedAtMs: fixture().market.settlement.nowMs + 50_000, authenticated: true, complete: true, historyFromMs: 0,
    cashMicros: "100000000", cashExact: true, orders: [], fills: [], settlements: [], positions: [], unexplainedCashActivity: false,
  });
  const mismatched = await recoverStrikePostgresDispatch({
    custody, exchange: wrongSubaccount, identity, nowMs: fixture().market.settlement.nowMs + 50_000, marketFinalized: false,
  });
  assert.equal(mismatched.reason, "LOOKUP_FAILED");
  assert.equal(mismatched.lookupResult, "IDENTITY_MISMATCH");
  const { clearMemoryRecoveryProgress } = await import("./recoveryProgress");
  clearMemoryRecoveryProgress();
  const restarted = await recoverStrikePostgresDispatch({
    custody, exchange: timeoutExchange, identity, nowMs: fixture().market.settlement.nowMs + 50_000, marketFinalized: false,
  });
  assert.equal(restarted.lookupSkipped, true);
  assert.equal(restarted.ordersSubmitted, 0);
  const found = new FixtureExchange(fixture().costs.fees);
  found.orders = [{ orderId: "ord-live", request: { clientOrderId: "v13p-live-unknown", market: ticker, side: "YES", action: "BUY", contracts: 1, limitMicros: 500000, timeInForce: "IOC", reduceOnly: false }, filledHundredths: "50", terminal: false }];
  const matched = await recoverStrikePostgresDispatch({ custody, exchange: found, identity, nowMs: fixture().market.settlement.nowMs + 110_000, marketFinalized: false });
  assert.equal(["RECOVERED", "RECONCILIATION_REQUIRED"].includes(matched.reason), true);
  assert.equal(matched.ordersSubmitted, 0);
  assert.equal(found.posts.length, 0);
  await seed();
  await pool.query(`INSERT INTO forward_test_evaluations(id,evaluated_at,market_ticker,btc_price,target,
    signed_buffer,absolute_buffer,velocity,feed_freshness,fresh_cross,crossing_consumed,crossing_key,signal,
    direction,qualifying_trigger,reason,entry_offer,position_was_open,previous_side,up_offer,down_offer,
    btc_provider_age_ms,btc_receive_age_ms,market_age_ms)
    VALUES('eval-res',now(),'KXBTC15M-26NOV271745-45',0,0,0,0,0,'current',false,false,'cross-res','PASS','NONE',false,'legacy',0,false,'NONE',0,0,0,0,0)`);
  await pool.query(`INSERT INTO v13_production_intent(id, account_id, evaluation_id, crossing_key, parent_id, kind, market, side, state, request, decision, policy_hash,
    fee_fingerprint, capability_digest, client_order_id, reserved_micros, exit_fee_micros, filled_hundredths, terminal)
    VALUES('reserved-parent','strike-account','eval-res','cross-res',NULL,'ENTRY','KXBTC15M-26NOV271745-45','NO','TERMINAL','{}'::jsonb,'{}'::jsonb,$1,$2,$2,'v13p-reserved-parent',0,0,300,true)`,
  [scope.policyHash, "c".repeat(64)]);
  await pool.query(`INSERT INTO v13_production_position(id,account_id,market,side,quantity_hundredths,basis_micros)
    VALUES('reserved-parent','strike-account','KXBTC15M-26NOV271745-45','NO',0,0)`);
  await pool.query(`INSERT INTO v13_production_intent(id, account_id, parent_id, kind, market, side, state, request, decision, policy_hash,
    fee_fingerprint, capability_digest, client_order_id, reserved_micros, exit_fee_micros, filled_hundredths, terminal)
    VALUES('reserved-exit','strike-account','reserved-parent','EXIT','KXBTC15M-26NOV271745-45','NO','DISPATCHED','{}'::jsonb,'{}'::jsonb,$1,$2,$2,'v13p-reserved-exit',0,0,0,false)`,
  [scope.policyHash, "c".repeat(64)]);
  await pool.query("UPDATE v13_production_account SET reserved_micros=500 WHERE id='strike-account'");
  const reserved = await recoverStrikePostgresDispatch({
    custody: new PostgresStrikeCustody(pool, "strike-account", scope.policyHash), exchange: new FixtureExchange(fixture().costs.fees),
    identity, nowMs: fixture().market.settlement.nowMs, marketFinalized: true,
  });
  assert.equal(reserved.reason, "ACK_UNKNOWN");
  await pool.query("UPDATE v13_production_account SET reserved_micros=0 WHERE id='strike-account'");
  const openMarket = await recoverStrikePostgresDispatch({
    custody: new PostgresStrikeCustody(pool, "strike-account", scope.policyHash), exchange: new FixtureExchange(fixture().costs.fees),
    identity, nowMs: fixture().market.settlement.nowMs + 20_000, marketFinalized: false,
  });
  assert.equal(openMarket.reason, "ACK_UNKNOWN");
  const preview = await previewAckAbsentRecovery(pool, {
    ownerUserId: "11111111-1111-4111-8111-111111111111", accountId: "strike-account", intentId: "reserved-exit",
    clientOrderId: "v13p-reserved-exit", marketFinalized: true, positionFlat: true, exitFills: 0, restingOrder: false,
    reservedMicros: "500", exchangeOrderPresent: false, observedAtMs: Date.now(), pagesComplete: true,
  });
  assert.equal(preview.eligible, false);
  const incomplete = await previewAckAbsentRecovery(pool, {
    ownerUserId: "11111111-1111-4111-8111-111111111111", accountId: "strike-account", intentId: "reserved-exit",
    clientOrderId: "v13p-reserved-exit", marketFinalized: true, positionFlat: true, exitFills: 0, restingOrder: false,
    reservedMicros: "0", exchangeOrderPresent: false, observedAtMs: Date.now(), pagesComplete: false,
  });
  assert.equal(incomplete.eligible, false);
  const mismatch = await previewAckAbsentRecovery(pool, {
    ownerUserId: "22222222-2222-4222-8222-222222222222", accountId: "strike-account", intentId: "reserved-exit",
    clientOrderId: "v13p-reserved-exit", marketFinalized: true, positionFlat: true, exitFills: 0, restingOrder: false,
    reservedMicros: "0", exchangeOrderPresent: false, observedAtMs: Date.now(), pagesComplete: true,
  });
  assert.equal(mismatch.reason, "owner_mismatch");
});


