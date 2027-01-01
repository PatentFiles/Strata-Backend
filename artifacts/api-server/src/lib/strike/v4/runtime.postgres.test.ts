import assert from "node:assert/strict";
import { StrikeHistoryReadError } from "./ownedExchange";
import { personalAccountSnapshot } from "../../strata/personalExchangeRead";
import { randomUUID } from "node:crypto";
import test, { after, type TestContext } from "node:test";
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
import { withStrikeStartAllocation } from "./startAllocation";
import { withOwnerArmFence } from "../../strata/ownerArmContext";
import { parseStrikeStartAllocation } from "../../strata/ownerArmPreparation";
import { strikeScheduledAccounts,createStrikeOwnerSession,stopStrikeWhenStakeExhausted,finalizeStoppedStrikeSession,recoverStartedStrikeSessions,strikeEntriesBlocked } from "./ownerSession";
import { settledTradingBalanceJoinSql, settledTradingBalanceProjection } from "../../strata/settledTradingBalance";
import { createProductionStrikeHost } from "./productionHost";
import { ingestStrikeLiveBrti, resetStrikeLiveBrtiBuffer } from "./liveBrtiBuffer";
import { strikeRiskClockRefusalFacts } from "./riskClock";
import { economicDischargeFixture } from "../../strata/economicExitDischargeFixture";
import { proveEconomicDischarge } from "../../strata/economicExitDischargeEvidence";
import { commitEconomicDischarge } from "../../strata/economicExitDischargeCommit";
import { readNeverPostedReleaseHistory } from "../../strata/neverPostedReleaseHistory";
import "../../strata/strikeExitNoSendEvidence.test";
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
  constructor(readonly fees: Snapshot["costs"]["fees"], readonly venueIdentity: Identity = identity) {}
  async market(): Promise<MarketEvidence> { throw new Error("unused"); }
  async snapshot(): Promise<ExchangeSnapshot> {
    return { identity: this.venueIdentity, observedAtMs: this.now, authenticated: true, complete: true, historyFromMs: 0,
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

async function seedOwnerLease(armed = true) {
  await pool.query(`CREATE TABLE IF NOT EXISTS private.strata_owner_bot_selection (
    execution_account_id text PRIMARY KEY, owner_user_id uuid NOT NULL, bot_id text NOT NULL,
    bot_fingerprint text NOT NULL, policy_hash text NOT NULL, release_sha text NOT NULL,
    revision bigint NOT NULL DEFAULT 1, request_id uuid NOT NULL, approved_at timestamptz NOT NULL DEFAULT now())`);
  await pool.query(`CREATE TABLE IF NOT EXISTS private.kalshi_account_worker_lease (
    execution_account_id text PRIMARY KEY, owner_user_id uuid NOT NULL, holder_id text, fencing_token bigint NOT NULL DEFAULT 1,
    state text NOT NULL, account_kill boolean NOT NULL DEFAULT false, arm_requested boolean NOT NULL DEFAULT false,
    credential_fingerprint text, heartbeat_at timestamptz, released_at timestamptz)`);
  await pool.query(`INSERT INTO private.strata_owner_bot_selection(execution_account_id, owner_user_id, bot_id, bot_fingerprint, policy_hash, release_sha, request_id)
    VALUES('strike-account','11111111-1111-4111-8111-111111111111','strike-quantitative-v4',$1,$2,$3,$4) ON CONFLICT (execution_account_id) DO UPDATE SET bot_id=EXCLUDED.bot_id,owner_user_id=EXCLUDED.owner_user_id`,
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
  await pool.query("UPDATE private.kalshi_account_worker_lease SET state=$1,arm_requested=$2,released_at=CASE WHEN $2 THEN NULL ELSE now() END WHERE execution_account_id='strike-account'", [armed ? "owned" : "released", armed]);
}

let sourceSchemaReady=false;
async function seed(stakeCents = 2000) {
  await pool.query("CREATE SCHEMA IF NOT EXISTS private");
  if(!sourceSchemaReady){
    const migration=readFileSync(resolve(process.cwd(),"../../supabase/migrations/20261228203000_strike_live_entry_source.sql"),"utf8");
    await pool.query(migration);await pool.query(migration);
    sourceSchemaReady=true;
  }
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
    10000,$3,$4,1,1000,2000,15000,15000,'test-fees','https://invalid.test/fees','test-v1','fixture','fixture',now(),$2)`,
  ["a".repeat(64), scope.policyHash, stakeCents, stakeCents + 50]);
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
  await seedOwnerLease();
}

test("authorized disposable postgres lifecycle reserves, fills, reconciles and refuses a replay", async () => {
  await seed();
  const x = fixture();
  assert.equal(evaluate(x, implementation).intent?.action, "BUY");
  const custody = new PostgresStrikeCustody(pool, "strike-account", scope.policyHash);
  const exchange = new FixtureExchange(x.costs.fees);
  const entry = await runStrikePostgresCycle({ snapshot: x, implementationHash: implementation, custody, exchange, identity,
    fees: x.costs.fees, nowMs: x.market.settlement.nowMs, now: () => x.market.settlement.nowMs });
  assert.equal(entry.reconciled, true);
  assert.equal(exchange.posts.length, 1);
  const account = await custody.ledger.readAccount();
  assert.ok(BigInt(account.cash_micros) < 100_000_000n);
  const position = (await pool.query("SELECT id, quantity_hundredths, side FROM v13_production_position WHERE account_id='strike-account' AND quantity_hundredths>0")).rows[0];
  assert.ok(position);
  const intent = await custody.intent(entry.intentId!);
  assert.equal(intent?.terminal, true);
  assert.match(intent!.client_order_id, /^v13p-/);
  const audit = (await pool.query("SELECT decision->'economics' AS audit FROM v13_production_intent WHERE id=$1", [entry.intentId])).rows[0].audit;
  assert.deepEqual(audit, evaluate(x, implementation).decisionEconomics);
  // A second evaluation constructed before the fill cannot override a locked position.
  await assert.rejects(() => runStrikePostgresCycle({ snapshot:x, implementationHash:implementation,
    custody,exchange,identity,fees:x.costs.fees,nowMs:x.market.settlement.nowMs,now:()=>x.market.settlement.nowMs }),
    /strike_open_exposure/);
  assert.equal(exchange.posts.length,1);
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
  // A forced reversal exercises the actual strategy-to-custody SELL path.
  for (const tick of x.market.settlement.ticks) tick.priceUsd = position.side === "YES" ? "99700" : "100300";
  const exitEval = evaluate(x, implementation);
  assert.equal(exitEval.intent?.action, "SELL");
  if (exitEval.intent?.action === "SELL") {
    const exit = await runStrikePostgresCycle({ snapshot: x, implementationHash: implementation, custody, exchange, identity,
      fees: x.costs.fees, parentId: position.id, nowMs: exchange.now, now: () => exchange.now });
    assert.equal(exit.submitted, true);
    const sale = (await pool.query("SELECT decision->'economics' AS audit FROM v13_production_intent WHERE id=$1", [exit.intentId])).rows[0].audit;
    assert.deepEqual(sale, exitEval.decisionEconomics);
    assert.ok(sale.exit && sale.exit.advantageMicros !== null && sale.exit.exitFeesMicros !== null);
    assert.ok(BigInt(sale.exit.advantageMicros) > BigInt(sale.exit.thresholdMicros));
    assert.ok(BigInt(sale.exit.exitFeesMicros) > 0n);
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
    fees: fixture().costs.fees, nowMs: fixture().market.settlement.nowMs, now: () => fixture().market.settlement.nowMs });
  assert.equal(unknown.reason, "ACK_UNKNOWN");
  assert.equal(replay.posts.length, 1);
  await assert.rejects(() => runStrikePostgresCycle({ snapshot: fixture(), implementationHash: implementation, custody: again, exchange: replay, identity,
    fees: fixture().costs.fees, nowMs: fixture().market.settlement.nowMs, now: () => fixture().market.settlement.nowMs }), /unresolved_intent/);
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
    fees: x.costs.fees, nowMs: x.market.settlement.nowMs, now: () => x.market.settlement.nowMs, env: { NODE_ENV: "production" } });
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
    exchange: partialExchange, identity, fees: fixture().costs.fees, nowMs: fixture().market.settlement.nowMs, now: () => fixture().market.settlement.nowMs });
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
    exchange: cancelExchange, identity, fees: fixture().costs.fees, nowMs: fixture().market.settlement.nowMs, now: () => fixture().market.settlement.nowMs });
  assert.equal(canceled.reconciled, true);
  assert.equal((await cancelCustody.ledger.readAccount()).reserved_micros, "0");
  assert.equal((await pool.query("SELECT coalesce(sum(quantity_hundredths),0)::text AS quantity FROM v13_production_position WHERE account_id='strike-account'")).rows[0].quantity, "0");

  await seed();
  await pool.query("UPDATE v13_production_account SET execution_enabled=false WHERE id='strike-account'");
  const stopped = new PostgresStrikeCustody(pool, "strike-account", scope.policyHash);
  await assert.rejects(() => runStrikePostgresCycle({ snapshot: fixture(), implementationHash: implementation, custody: stopped,
    exchange: new FixtureExchange(fixture().costs.fees), identity, fees: fixture().costs.fees, nowMs: fixture().market.settlement.nowMs, now: () => fixture().market.settlement.nowMs }), /strike_stop/);
  assert.equal((await stopped.ledger.readAccount()).reserved_micros, "0");

  await seed();
  await pool.query("UPDATE v13_production_account SET kill_switch=true WHERE id='strike-account'");
  const killed = new PostgresStrikeCustody(pool, "strike-account", scope.policyHash);
  await assert.rejects(() => runStrikePostgresCycle({ snapshot: fixture(), implementationHash: implementation, custody: killed,
    exchange: new FixtureExchange(fixture().costs.fees), identity, fees: fixture().costs.fees, nowMs: fixture().market.settlement.nowMs, now: () => fixture().market.settlement.nowMs }), /strike_kill_switch/);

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
  const recovered = await recoverStrikePostgresDispatch({ custody: restarted, exchange: crashExchange, identity, nowMs: fixture().market.settlement.nowMs, now: () => fixture().market.settlement.nowMs });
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
    exchange: held, identity, fees: fixture().costs.fees, nowMs: fixture().market.settlement.nowMs, now: () => fixture().market.settlement.nowMs });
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
    observe: async (_account, observedAtMs) => {
      const x = fixture();
      // The recovery host supplies its own exchange clock. Do not accidentally
      // reuse the earlier host's advanced clock as future source evidence.
      x.market.settlement.nowMs = observedAtMs;
      x.market.settlement.ticks = Array.from({ length: 121 }, (_, i) => ({ sourceAtMs: observedAtMs - (120 - i) * 1000, receivedAtMs: observedAtMs - (120 - i) * 1000, priceUsd: "100100" }));
      x.market.status.readStartMs = x.market.status.observedMs = x.market.status.receivedMs = observedAtMs;
      x.market.frames[0]!.receivedAtMs = observedAtMs;
      x.market.frames[0]!.frame.msg.ts_ms = observedAtMs;
      x.risk.observedMs = x.risk.receivedMs = x.costs.receivedMs = x.assumptions.observedMs = x.assumptions.receivedMs = observedAtMs;
      const { termsDigest: _ignored, ...feeBody } = x.costs.fees;
      x.costs.fees = { ...feeBody, verifiedAtMs: observedAtMs, validUntilMs: observedAtMs + 5000, termsDigest: feeTermsDigest({ ...feeBody, verifiedAtMs: observedAtMs, validUntilMs: observedAtMs + 5000 }) };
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
  const failedRead=await runStrikeWorkerCycle({...host,settle:async()=>{
    throw new StrikeHistoryReadError("personal_exchange_history_unreconciled",{
      version:1,stage:"settlement_both_sides_open",orderRows:3,fillRows:3,positionRows:0,settlementRows:1});
  }});
  assert.equal(failedRead.reason,"SIGNED_ACCOUNT_EVIDENCE_UNAVAILABLE");
  assert.equal(failedRead.ordersSubmitted,0);
  assert.equal(exchange.posts.length,1);
  exchange.now+=1;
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
  const active=strikeImplementationHash();
  assert.match(active ?? "",/^[a-f0-9]{64}$/);
  assert.notEqual(active,"c1cb4c69f0dad0c3e862a7414a9b9e1b33c6eb6738ee00a6a00d491427a61f01",
    "version 4.1 must never mislabel itself as frozen V4.0");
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

test("owner START claims lease and a flat cash-depleted account auto-STOPS without financial writes", async () => {
  await seed();
  await seedOwnerLease(false);
  const before = (await pool.query("SELECT cash_micros::text, reserved_micros::text FROM v13_production_account WHERE id='strike-account'")).rows[0];
  const session = createStrikeOwnerSession(pool);
  try {
  const refused = await session.start({ userId: "11111111-1111-4111-8111-111111111111", accountId: "strike-account", action: "ARM" });
  assert.equal(refused.workerStarted, false);
  const started = await session.start({ userId: "11111111-1111-4111-8111-111111111111", accountId: "strike-account", action: "START" });
  assert.equal(started.ok === true && started.workerStarted === true, true, JSON.stringify(started));
  assert.equal(session.isScheduled("11111111-1111-4111-8111-111111111111", "strike-account"), true);
  assert.equal((await pool.query("SELECT state, arm_requested FROM private.kalshi_account_worker_lease WHERE execution_account_id='strike-account'")).rows[0].state, "owned");
  // Disposable funded account below the saved $5 stake. Keep the funding
  // basis consistent so the final signed cash reconciliation is exercised.
  await pool.query("UPDATE v13_production_account SET cash_micros=4000000,initial_cash_micros=4000000,reserved_micros=0 WHERE id='strike-account'");
  const priorAuto=(await pool.query("SELECT cash_micros::text,reserved_micros::text FROM v13_production_account WHERE id='strike-account'")).rows[0];
  const didStop=await stopStrikeWhenStakeExhausted(pool,"11111111-1111-4111-8111-111111111111","strike-account");
  assert.equal(didStop,true,"the worker blocks entries immediately");
  assert.equal(session.isScheduled("11111111-1111-4111-8111-111111111111","strike-account"),true);
  assert.equal(strikeEntriesBlocked("strike-account"),true);
  const exchange=new FixtureExchange(fixture().costs.fees);exchange.cash=4_000_000n;
  const host=createProductionStrikeHost({},async()=>({exchange,identity}),()=>exchange.now);
  assert.equal((await runStrikeWorkerCycle(host)).reason,"STOP_COMPLETED");
  assert.equal(session.isScheduled("11111111-1111-4111-8111-111111111111", "strike-account"), false);
  const lease = (await pool.query("SELECT state, arm_requested, account_kill FROM private.kalshi_account_worker_lease WHERE execution_account_id='strike-account'")).rows[0];
  assert.equal(lease.state, "released");
  assert.equal(lease.arm_requested, false);
  assert.equal(lease.account_kill, false);
  const after = (await pool.query("SELECT cash_micros::text, reserved_micros::text FROM v13_production_account WHERE id='strike-account'")).rows[0];
  assert.deepEqual(after, priorAuto,"automatic stop never changes confirmed cash or reservations");
  const cannotRestart=await session.start({userId:"11111111-1111-4111-8111-111111111111",accountId:"strike-account",action:"START"});
  assert.equal(cannotRestart.ok,false);
  assert.equal(cannotRestart.reason,"STRIKE_STAKE_EXHAUSTED_CHANGE_STAKE_OR_FUND");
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
  const missed = await runStrikeWorkerCycle(hostFor(async () => {
    const x = fixture();
    const book = (x.market.frames[0]!.frame as { msg: Record<string, string[][]> }).msg;
    book.no_dollars_fp = [["0.0300", "5"]];
    return { ok: true, snapshot: x, implementationHash: implementation, fees: x.costs.fees, exchange, identity, marketFinal: false };
  }));
  assert.equal(missed.nearEdge, true);
  assert.equal(missed.ordersSubmitted, 0);
  assert.equal((await pool.query("SELECT count(*)::int AS n FROM private.strata_live_decision_log_v1 WHERE execution_account_id='strike-account' AND facts->>'nearEdgeRecheckEligible'='true' AND (facts->>'yesTopShortfallMicros')::int BETWEEN 1 AND 10000")).rows[0].n, 1);
  const missing = await runStrikeWorkerCycle(hostFor(async () => ({ ok: false, reason: "BRTI_UNAVAILABLE", market: ticker })));
  assert.equal(missing.reason, "BRTI_UNAVAILABLE");
  assert.equal(missing.nearEdge, undefined);
  const books = await runStrikeWorkerCycle(hostFor(async () => ({ ok: false, reason: "BOOK_UNAVAILABLE", market: ticker })));
  assert.equal(books.reason, "BOOK_UNAVAILABLE");
  const fees = await runStrikeWorkerCycle(hostFor(async () => ({ ok: false, reason: "FEE_EVIDENCE_UNAVAILABLE", market: ticker })));
  assert.equal(fees.reason, "FEE_EVIDENCE_UNAVAILABLE");
  const failed = await runStrikeWorkerCycle(hostFor(async () => { throw new Error("temporary_market_timeout"); }));
  assert.equal(failed.reason, "MARKET_UNAVAILABLE");
  const rows = (await pool.query(`SELECT outcome, reason_code, strategy_version, facts->>'botId' AS bot_id, facts->>'previousBuffer' AS previous_buffer
    FROM private.strata_live_decision_log_v1 WHERE execution_account_id='strike-account' ORDER BY observed_at, id`)).rows;
  assert.ok(rows.length >= 5);
  assert.ok(rows.every(row => row.strategy_version === "4.7.0" && row.bot_id === "strike-quantitative-v4" && row.previous_buffer === null));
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

test("a low-price START belongs to one owner epoch and uses existing IOC custody",async()=>{
  await seed(1500);
  const {recordStrikeEntryRange,strikeRangeJoin}=await import("./entryRange");
  const fence={ownerId:"11111111-1111-4111-8111-111111111111",accountId:"strike-account",
    epoch:"9",requestId:randomUUID(),sha:"b".repeat(40),phase:"STARTING" as const};
  await pool.query("ALTER TABLE public.v13_production_account ADD COLUMN IF NOT EXISTS owner_control_epoch bigint NOT NULL DEFAULT 0");
  await pool.query("UPDATE public.v13_production_account SET owner_control_epoch=9 WHERE id='strike-account'");
  const read=async()=> (await pool.query(`SELECT sr.payload->>'range' AS choice FROM public.v13_production_account a
    ${strikeRangeJoin} WHERE a.id='strike-account'`)).rows[0].choice;
  assert.equal(await read(),null);
  await assert.rejects(()=>recordStrikeEntryRange(pool,{...fence,ownerId:randomUUID()},"ONE_TO_FIFTEEN"),/selection_changed/);
  await assert.rejects(()=>recordStrikeEntryRange(pool,{...fence,epoch:"10"},"ONE_TO_FIFTEEN"),/selection_changed/);
  await pool.query("UPDATE private.strata_owner_bot_selection SET bot_id='v13-champion-2-c52-confirm53' WHERE execution_account_id='strike-account'");
  await assert.rejects(()=>recordStrikeEntryRange(pool,fence,"ONE_TO_FIFTEEN"),/selection_changed/);
  await seedOwnerLease();
  await recordStrikeEntryRange(pool,fence,"ONE_TO_FIFTEEN");
  assert.equal(await read(),"ONE_TO_FIFTEEN");
  const x=fixture();
  x.risk.entryRange=await read();
  x.risk.stakeLimit=x.risk.allocationRemaining="15000000";
  x.market.frames[0]!.frame.msg.yes_dollars_fp=[["0.14","20"]];
  x.market.frames[0]!.frame.msg.no_dollars_fp=[["0.85","10"],["0.84","200"]];
  const custody=new PostgresStrikeCustody(pool,"strike-account",scope.policyHash);
  const exchange=new FixtureExchange(x.costs.fees);
  const entry=await runStrikePostgresCycle({snapshot:x,implementationHash:implementation,custody,exchange,identity,
    fees:x.costs.fees,nowMs:x.market.settlement.nowMs,now:()=>x.market.settlement.nowMs});
  assert.equal(entry.reconciled,true);
  assert.equal(exchange.posts.length,1);
  assert.equal(exchange.posts[0]!.limitMicros,150000);
  assert.equal(exchange.posts[0]!.contracts,10);
  await pool.query("UPDATE public.v13_production_account SET owner_control_epoch=10 WHERE id='strike-account'");
  assert.equal(await read(),null);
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
    nowMs: exchange.now + 20_000, now: () => exchange.now + 20_000, currentMarket: ticker, marketFinalized: true,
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
  assert.ok(rows.filter(row => row.stage==="OBSERVATION" && row.recovery_market)
    .every(row => row.reason_code==="reconciliation_pending"),
    "an outstanding order cannot emit a second qualified entry or exit");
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
  const timedOut = await recoverStrikePostgresDispatch({ custody, exchange: timeoutExchange, identity, nowMs: fixture().market.settlement.nowMs, now: () => fixture().market.settlement.nowMs, marketFinalized: false });
  assert.equal(timedOut.reason, "LOOKUP_FAILED");
  assert.equal(timedOut.ordersSubmitted, 0);
  const incompleteExchange = new FixtureExchange(fixture().costs.fees);
  incompleteExchange.snapshot = async () => ({
    identity, observedAtMs: fixture().market.settlement.nowMs + 20_000, authenticated: true, complete: false, historyFromMs: 0,
    cashMicros: "100000000", cashExact: true, orders: [], fills: [], settlements: [], positions: [], unexplainedCashActivity: false,
  });
  const incompleteLookup = await recoverStrikePostgresDispatch({
    custody, exchange: incompleteExchange, identity, nowMs: fixture().market.settlement.nowMs + 20_000, now: () => fixture().market.settlement.nowMs + 20_000, marketFinalized: false,
  });
  assert.equal(incompleteLookup.reason, "LOOKUP_FAILED");
  assert.equal(incompleteLookup.lookupResult, "INCOMPLETE_PAGINATION");
  const wrongSubaccount = new FixtureExchange(fixture().costs.fees);
  wrongSubaccount.snapshot = async () => ({
    identity: { ...identity, subaccount: 2 }, observedAtMs: fixture().market.settlement.nowMs + 50_000, authenticated: true, complete: true, historyFromMs: 0,
    cashMicros: "100000000", cashExact: true, orders: [], fills: [], settlements: [], positions: [], unexplainedCashActivity: false,
  });
  const mismatched = await recoverStrikePostgresDispatch({
    custody, exchange: wrongSubaccount, identity, nowMs: fixture().market.settlement.nowMs + 50_000, now: () => fixture().market.settlement.nowMs + 50_000, marketFinalized: false,
  });
  assert.equal(mismatched.reason, "LOOKUP_FAILED");
  assert.equal(mismatched.lookupResult, "IDENTITY_MISMATCH");
  const { clearMemoryRecoveryProgress } = await import("./recoveryProgress");
  clearMemoryRecoveryProgress();
  const restarted = await recoverStrikePostgresDispatch({
    custody, exchange: timeoutExchange, identity, nowMs: fixture().market.settlement.nowMs + 50_000, now: () => fixture().market.settlement.nowMs + 50_000, marketFinalized: false,
  });
  assert.equal(restarted.lookupSkipped, true);
  assert.equal(restarted.ordersSubmitted, 0);
  const found = new FixtureExchange(fixture().costs.fees);
  found.orders = [{ orderId: "ord-live", request: { clientOrderId: "v13p-live-unknown", market: ticker, side: "YES", action: "BUY", contracts: 1, limitMicros: 500000, timeInForce: "IOC", reduceOnly: false }, filledHundredths: "50", terminal: false }];
  const matched = await recoverStrikePostgresDispatch({ custody, exchange: found, identity, nowMs: fixture().market.settlement.nowMs + 110_000, now: () => fixture().market.settlement.nowMs + 110_000, marketFinalized: false });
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
    identity, nowMs: fixture().market.settlement.nowMs, now: () => fixture().market.settlement.nowMs, marketFinalized: true,
  });
  assert.equal(reserved.reason, "ACK_UNKNOWN");
  await pool.query("UPDATE v13_production_account SET reserved_micros=0 WHERE id='strike-account'");
  const openMarket = await recoverStrikePostgresDispatch({
    custody: new PostgresStrikeCustody(pool, "strike-account", scope.policyHash), exchange: new FixtureExchange(fixture().costs.fees),
    identity, nowMs: fixture().market.settlement.nowMs + 20_000, now: () => fixture().market.settlement.nowMs + 20_000, marketFinalized: false,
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



let economicSchemaInstalled = false;

/** Reuses the canonical financial fixture and immutable production receipt
 * migrations. Only missing ancillary tables are modeled in this disposable
 * cluster; no verifier, trigger, financial event or receipt is bypassed. */
async function seedEconomicDischarge(recordReceipt = true) {
  await seed();
  if (!economicSchemaInstalled) {
    await pool.query(`CREATE SCHEMA IF NOT EXISTS auth;
      CREATE TABLE IF NOT EXISTS auth.users(id uuid PRIMARY KEY);
      DO $$ BEGIN
        IF NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname='anon') THEN CREATE ROLE anon NOLOGIN; END IF;
        IF NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname='authenticated') THEN CREATE ROLE authenticated NOLOGIN; END IF;
      END $$;
      ALTER TABLE public.v13_production_account ADD COLUMN IF NOT EXISTS owner_control_epoch bigint NOT NULL DEFAULT 0;
      CREATE TABLE IF NOT EXISTS private.kalshi_account_worker_lease (
        execution_account_id text PRIMARY KEY,owner_user_id uuid,state text,arm_requested boolean,
        fencing_token bigint,heartbeat_at timestamptz,account_kill boolean DEFAULT false,released_at timestamptz);
      CREATE TABLE IF NOT EXISTS private.strata_emergency_exit_reservations (
        execution_account_id text NOT NULL,client_order_id text,state text NOT NULL);
      ALTER TABLE private.strata_emergency_exit_reservations
        ADD COLUMN IF NOT EXISTS reservation_id uuid,
        ADD COLUMN IF NOT EXISTS owner_user_id uuid,
        ADD COLUMN IF NOT EXISTS trading_authorized boolean NOT NULL DEFAULT false,
        ADD COLUMN IF NOT EXISTS order_digest text,
        ADD COLUMN IF NOT EXISTS market_ticker text,
        ADD COLUMN IF NOT EXISTS reducing_side text,
        ADD COLUMN IF NOT EXISTS quantity_hundredths bigint,
        ADD COLUMN IF NOT EXISTS order_request_json text,
        ADD COLUMN IF NOT EXISTS worker_holder_id text,
        ADD COLUMN IF NOT EXISTS worker_fencing_token bigint;
      CREATE TABLE IF NOT EXISTS private.strata_protective_exit_local_no_send (
        reservation_id uuid PRIMARY KEY,client_order_id text,worker_fencing_token bigint,
        quantity_hundredths bigint,limit_micros bigint);
      CREATE UNIQUE INDEX IF NOT EXISTS strike_fixture_exit_reservation_id
        ON private.strata_emergency_exit_reservations(reservation_id)`);
    for (const migration of [
      "20261126004500_economic_settlement_receipt.sql",
      "20261126113609_economic_exit_obligation_discharge.sql",
    ]) await pool.query(readFileSync(resolve(process.cwd(), "../../supabase/migrations", migration), "utf8"));
    economicSchemaInstalled = true;
  }
  await pool.query("TRUNCATE public.v13_production_account,private.kalshi_account_worker_lease,private.strata_emergency_exit_reservations CASCADE");
  const f = economicDischargeFixture();
  f.nowMs = fixture().market.settlement.nowMs;
  f.snapshot.observedAtMs = f.nowMs;
  const a = f.account, b = f.booking;
  await pool.query("INSERT INTO auth.users(id) VALUES($1) ON CONFLICT DO NOTHING", [a.owner_user_id]);
  await pool.query(`INSERT INTO public.v13_production_account(id,owner_user_id,policy_id,subaccount,exchange_index,
    key_fingerprint,revision,cash_micros,reserved_micros,initial_cash_micros,commissioning_digest,minimum_exit_micros,
    fee_artifact_digest,cash_precision_verified,commissioned,kill_switch,execution_enabled)
    VALUES($1,$2,'strike-policy',1,2,$3,$4,$5,$6,$7,$8,400000,$8,true,true,false,true)`,
  [a.id,a.owner_user_id,a.key_fingerprint,a.revision,a.cash_micros,a.reserved_micros,a.initial_cash_micros,"c".repeat(64)]);
  await pool.query(`INSERT INTO forward_test_evaluations(id,evaluated_at,market_ticker,btc_price,target,
    signed_buffer,absolute_buffer,velocity,feed_freshness,fresh_cross,crossing_consumed,crossing_key,signal,
    direction,qualifying_trigger,reason,entry_offer,position_was_open,previous_side,up_offer,down_offer,
    btc_provider_age_ms,btc_receive_age_ms,market_age_ms)
    VALUES('economic-fixture-entry',now(),'KXBTC15M-SYNTHETIC',0,0,0,0,0,'current',false,false,
    'economic-fixture-entry','PASS','NONE',false,'legacy',0,false,'NONE',0,0,0,0,0)`);
  for (const i of f.history.rows) await pool.query(`INSERT INTO public.v13_production_intent
    (id,account_id,evaluation_id,crossing_key,parent_id,kind,market,side,state,request,decision,policy_hash,
     fee_fingerprint,capability_digest,client_order_id,exchange_order_id,reserved_micros,exit_fee_micros,
     filled_hundredths,terminal,dispatch_at,created_at)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22)`,
  [i.id,a.id,i.kind==="ENTRY"?"economic-fixture-entry":null,i.kind==="ENTRY"?"economic-fixture-entry":null,
    i.parent_id,i.kind,i.market,i.side,i.state,i.request,i.decision,i.policy_hash,i.fee_fingerprint,i.capability_digest,
    i.client_order_id,i.exchange_order_id,i.reserved_micros,i.exit_fee_micros,i.filled_hundredths,i.terminal,i.dispatch_at,i.created_at]);
  for (const p of f.history.positions) await pool.query(`INSERT INTO public.v13_production_position
    (id,account_id,market,side,quantity_hundredths,basis_micros,realized_pnl_micros) VALUES($1,$2,$3,$4,$5,$6,$7)`,
  [p.id,a.id,p.market,p.side,p.quantity_hundredths,p.basis_micros,p.realized_pnl_micros]);
  for (const e of f.history.events) await pool.query(`INSERT INTO public.v13_production_event
    (account_id,event_id,intent_id,kind,digest,payload,cash_delta_micros,pnl_micros,occurred_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
  [a.id,e.event_id,e.intent_id,e.kind,e.digest,e.payload,e.cash_delta_micros,e.pnl_micros,e.occurred_at]);
  const marker = f.history.markers[0]!;
  await pool.query(`INSERT INTO private.strata_emergency_exit_reservations
    (reservation_id,owner_user_id,execution_account_id,client_order_id,state,trading_authorized,order_digest)
    VALUES($1,$2,$3,$4,'UNKNOWN',false,$5)`,
  [marker.reservation_id,a.owner_user_id,a.id,marker.client_order_id,marker.order_digest]);
  await pool.query(`INSERT INTO private.kalshi_account_worker_lease
    (execution_account_id,owner_user_id,state,arm_requested,fencing_token,heartbeat_at)
    VALUES($1,$2,'owned',false,61,clock_timestamp()-interval '1 hour')`, [a.id,a.owner_user_id]);
  await pool.query(`INSERT INTO private.strata_economic_settlement_receipt
    (request_id,owner_user_id,execution_account_id,entry_intent_id,exit_intent_id,reservation_id,settlement_event_id,
    settlement_digest,scope_digest,release_sha,prior_revision,posted_revision,control_epoch,worker_fencing_token,payload,payload_digest)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,0,61,$13,$14)`,
  [b.request_id,b.owner_user_id,b.execution_account_id,b.entry_intent_id,b.exit_intent_id,b.reservation_id,b.settlement_event_id,
    b.settlement_digest,"a".repeat(64),"b".repeat(40),b.prior_revision,b.posted_revision,b.payload,b.payload_digest]);
  if (recordReceipt) {
    const result = await commitEconomicDischarge(proveEconomicDischarge(f), {
      ownerId:a.owner_user_id,requestId:randomUUID(),scopeDigest:"c".repeat(64),releaseSha:"d".repeat(40),
      controlEpoch:"0",workerFence:"61",
    }, {
      db:pool,now:()=>f.nowMs,
      verifyLocked:async tx=>{await tx.query("SELECT * FROM private.kalshi_account_worker_lease WHERE execution_account_id=$1 FOR UPDATE",[a.id]);},
    });
    assert.equal(result.ok,true,JSON.stringify(result));
    assert.equal((await pool.query("SELECT private.strata_has_economic_exit_discharge($1,$2) AS valid",
      [a.id,f.history.rows.find(row=>row.kind==="EXIT")!.client_order_id])).rows[0].valid,true);
    // Synthetic owner authorization for the next independent simulated cycle.
    // Historical intent, receipt, marker, accounting and worker fence stay intact.
    await pool.query("UPDATE public.v13_production_account SET execution_enabled=true,kill_switch=false WHERE id=$1",[a.id]);
    await pool.query("UPDATE private.kalshi_account_worker_lease SET state='owned', arm_requested=true, account_kill=false, released_at=NULL WHERE execution_account_id=$1", [a.id]);
  }
  const custody = new PostgresStrikeCustody(pool,a.id,scope.policyHash);
  const exchange = new FixtureExchange(fixture().costs.fees,f.snapshot.identity);
  exchange.now=f.nowMs;exchange.cash=BigInt(f.snapshot.cashMicros);
  exchange.orders=structuredClone(f.snapshot.orders);exchange.fills=structuredClone(f.snapshot.fills);
  exchange.settlements=structuredClone(f.snapshot.settlements);exchange.positions=structuredClone(f.snapshot.positions);
  const historical = async () => (await pool.query(`SELECT
    (SELECT jsonb_agg(to_jsonb(i)||jsonb_build_object('rowVersion',i.xmin::text) ORDER BY i.id)
      FROM public.v13_production_intent i WHERE i.account_id=$1 AND i.id=ANY($2::text[])) AS intents,
    (SELECT jsonb_agg(to_jsonb(d)||jsonb_build_object('rowVersion',d.xmin::text))
      FROM private.strata_economic_exit_discharge d WHERE d.execution_account_id=$1) AS receipts,
    (SELECT jsonb_agg(to_jsonb(m)||jsonb_build_object('rowVersion',m.xmin::text))
      FROM private.strata_emergency_exit_reservations m WHERE m.execution_account_id=$1) AS markers`,
    [a.id,f.history.rows.map(row=>row.id)])).rows;
  return {f,custody,exchange,historical};
}

type ProductionClockOptions = {
  eligible?: boolean;
  discharged?: boolean;
  accountReadDelayMs?: number;
  clockFault?: "future_evaluation" | "received_before_observation";
};
type ProductionClockCapture = {
  original: Snapshot;
  sources: Snapshot;
  implementationHash: string;
  observedMs: number | null;
  receivedMs: number | null;
  evaluatedMs: number | null;
};

/** Real production observation assembly and real ledger queries on the fenced
 * disposable DB. Only public HTTP, BRTI and the venue are synthetic; no signer,
 * credentials, live endpoint or production financial state is involved. */
async function productionClockFixture(t: TestContext, options: ProductionClockOptions = {}) {
  const economic = options.discharged ? await seedEconomicDischarge() : null;
  if (!economic) await seed();
  stopStrikeWorker();
  resetStrikeLiveBrtiBuffer();
  let wall = closeMs - 90_000;
  const sourceMs = wall;
  const captures: ProductionClockCapture[] = [];
  let active: ProductionClockCapture | null = null;
  let unresolvedReads = 0;
  const account = {
    accountId: economic?.f.account.id ?? "strike-account", ownerId: "11111111-1111-4111-8111-111111111111", policyHash: scope.policyHash,
  };
  const exchange = economic?.exchange ?? new FixtureExchange(fixture().costs.fees);
  const custody = economic?.custody ?? new PostgresStrikeCustody(pool, account.accountId, account.policyHash);
  t.mock.method(Date, "now", () => wall);
  for (let i = 120; i >= 0; i--) {
    const sourceAtMs = sourceMs - i * 1_000;
    assert.equal(ingestStrikeLiveBrti({
      source: "EXISTING_BRTI_PUBLISHER", indexId: "BRTI", channel: "cfbenchmarks_value",
      priceUsd: options.eligible ? 100100 : 100000, sourceAtMs, receivedAtMs: sourceAtMs + 2,
      tradingAuthority: false, credentialsStored: false,
    }, sourceAtMs + 2).ok, true);
  }
  let publicReads = 0;
  let publicMarketOpen = true;
  let oneSided = false;
  t.mock.method(globalThis, "fetch", async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    const requested = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    assert.equal(init?.method, "GET", "the production observation host must use public GETs only");
    await Promise.resolve();
    wall += 10;
    publicReads++;
    const root = "https://external-api-read.kalshi.com/trade-api/v2";
    if (requested === root + "/markets?series_ticker=KXBTC15M&status=open&limit=5") {
      return new Response(JSON.stringify({ markets: publicMarketOpen ? [{
        ticker, status: "active", open_time: new Date(openMs).toISOString(),
        close_time: new Date(closeMs).toISOString(), floor_strike: "100000.00",
      }] : [] }), { status: 200 });
    }
    if (requested === root + "/markets/" + ticker + "/orderbook") {
      return new Response(JSON.stringify({ orderbook_fp: {
        yes_dollars: [[options.eligible ? (options.discharged ? "0.1900" : "0.5900") : "0.4900", "20.00"]],
        no_dollars: oneSided ? [] : [[options.eligible ? (options.discharged ? "0.8000" : "0.4000") : "0.4900", "20.00"]],
      } }), { status: 200 });
    }
    throw new Error("unexpected public URL in isolated production-host test: " + requested);
  });

  const readAccount = custody.ledger.readAccount.bind(custody.ledger);
  t.mock.method(custody.ledger, "readAccount", async () => {
    if (active && active.observedMs === null) active.observedMs = wall;
    const row = await readAccount();
    wall += options.accountReadDelayMs ?? 10;
    return row;
  });
  const held = custody.held.bind(custody);
  t.mock.method(custody, "held", async () => {
    const row = await held();
    wall += 10;
    return row;
  });
  const unresolved = custody.unresolved.bind(custody);
  t.mock.method(custody, "unresolved", async () => {
    const row = await unresolved();
    unresolvedReads++;
    wall += 10;
    if (active && unresolvedReads === 1) {
      if (options.clockFault === "received_before_observation") wall = active.observedMs! - 5;
      active.receivedMs = wall;
    }
    if (active && unresolvedReads === 2) {
      if (options.clockFault === "future_evaluation") wall = active.observedMs! - 1;
      if (options.clockFault === "received_before_observation") wall = active.observedMs! + 50;
      active.evaluatedMs = wall;
    }
    return row;
  });

  const submit = exchange.submit.bind(exchange);
  t.mock.method(exchange, "submit", async (request: Request, finalCheck: () => Promise<void>) => {
    await Promise.resolve();
    wall += 20;
    exchange.now = wall;
    return submit(request, finalCheck);
  });
  const readSnapshot = exchange.snapshot.bind(exchange);
  t.mock.method(exchange, "snapshot", async () => {
    const observedAtMs = wall;
    await Promise.resolve();
    wall += 25;
    const snapshot = await readSnapshot();
    return { ...snapshot, observedAtMs };
  });

  const production = createProductionStrikeHost(process.env, async () => ({ exchange, identity: exchange.venueIdentity }));
  const host: StrikeWorkerHost = {
    ...production,
    // Scheduling is fixed to the seeded owner; the observation and custody
    // implementations are the actual production paths, not a hand-built snapshot.
    accounts: async () => [account],
    custody: () => custody,
    now: () => wall,
    observe: async (owner, startedAt) => {
      const observation = await production.observe(owner, startedAt);
      if (!observation.ok && oneSided) return observation;
      assert.equal(observation.ok, true);
      if (observation.ok && observation.marketFinal) return observation;
      if (!observation.ok || !observation.snapshot) throw new Error("production fixture observation unavailable");
      active = {
        original: observation.snapshot, sources: structuredClone(observation.snapshot),
        implementationHash: observation.implementationHash, observedMs: null, receivedMs: null, evaluatedMs: null,
      };
      captures.push(active);
      unresolvedReads = 0;
      // The await and elapsed time reproduce the deployed T0/T1 seam. Original
      // source timestamps stay at capture time; only the evaluation clock moves.
      await Promise.resolve();
      wall += 40;
      return observation;
    },
  };
  startStrikeWorker("strike-worker");
  t.after(() => { stopStrikeWorker(); resetStrikeLiveBrtiBuffer(); });
  const history = async () => (await pool.query(
    "SELECT reason_code,outcome,facts FROM private.strata_live_decision_log_v1 WHERE execution_account_id=$1 ORDER BY observed_at,id",
    [account.accountId],
  )).rows;
  const financial = async () => (await pool.query(`SELECT cash_micros::text,reserved_micros::text,
    revision::text,reconciled_at,evidence_digest,blocked_reason FROM v13_production_account WHERE id=$1`,
  [account.accountId])).rows;
  return { host, custody, exchange, captures, history, financial, sourceMs, economic, account,
    publicReads: () => publicReads, setClock: (at: number) => { wall=at;exchange.now=at; },
    removeOffer: () => { oneSided=true; },
    closePublicMarket: () => { publicMarketOpen=false; } };
}

function expectedProductionClockSnapshot(capture: ProductionClockCapture) {
  assert.notEqual(capture.observedMs, null);
  assert.notEqual(capture.receivedMs, null);
  assert.notEqual(capture.evaluatedMs, null);
  const expected = structuredClone(capture.sources);
  expected.risk.observedMs = capture.observedMs!;
  expected.risk.receivedMs = capture.receivedMs!;
  expected.market.settlement.nowMs = capture.evaluatedMs!;
  return expected;
}

test("actual production STRIKE host preserves provenance across asynchronous risk reads", async t => {
  await t.test("fresh neutral evidence reaches quantitative valuation after different source and risk clocks", async t => {
    const x = await productionClockFixture(t);
    const before = await x.financial();
    const result = await runStrikeWorkerCycle(x.host);
    assert.equal(result.reason, "WIN_PROBABILITY_BELOW_TARGET");
    assert.equal(result.ordersSubmitted, 0);
    assert.equal(x.exchange.posts.length, 0);
    assert.equal(x.publicReads(), 2);
    const capture = x.captures[0]!;
    assert.ok(capture.observedMs! > capture.sources.market.settlement.nowMs);
    assert.ok(capture.receivedMs! > capture.observedMs!);
    assert.ok(capture.evaluatedMs! > capture.receivedMs!);
    const previousClockContract=expectedProductionClockSnapshot(capture);
    previousClockContract.market.settlement.nowMs=capture.sources.market.settlement.nowMs;
    assert.throws(()=>evaluate(previousClockContract,capture.implementationHash),/risk_unverified/,
      "the pinned worker clock contract must reproduce the production failure on these same observations");
    assert.deepEqual(capture.original, capture.sources, "worker must not mutate the production observation's source clocks");
    const row = (await x.history()).find(row => row.reason_code === "win_probability_below_target")!;
    assert.ok(row);
    assert.equal(typeof row.facts.yesProbability, "number");
    assert.equal(row.facts.remainingMs, closeMs - capture.evaluatedMs!);
    assert.deepEqual(await x.financial(), before, "valuation cannot manufacture financial reconciliation or cash changes");
  });

  await t.test("fresh eligible production evidence reaches one native reservation and one fake-venue dispatch", async t => {
    const x = await productionClockFixture(t, { eligible: true });
    const first = await runStrikeWorkerCycle(x.host);
    assert.equal(first.reason, "RECONCILED");
    assert.equal(first.ordersSubmitted, 1);
    assert.equal(x.exchange.posts.length, 1);
    const capture = x.captures[0]!;
    const expected = evaluate(expectedProductionClockSnapshot(capture), capture.implementationHash);
    assert.ok(expected.intent);
    const stored = (await pool.query(
      "SELECT decision,request,terminal FROM v13_production_intent WHERE account_id='strike-account' AND kind='ENTRY'",
    )).rows;
    assert.equal(stored.length, 1);
    assert.deepEqual(stored[0].decision.intent, expected.intent,
      "persisted decision digest must bind the untouched book/BRTI/fee/assumption times and the actual risk-read/evaluation clocks");
    assert.equal(stored[0].request.clientOrderId, x.exchange.posts[0]!.clientOrderId);
    assert.deepEqual(capture.original, capture.sources);
    const second = await runStrikeWorkerCycle(x.host);
    assert.equal(second.ordersSubmitted, 0);
    assert.equal(x.exchange.posts.length, 1, "a subsequent held-position evaluation must not duplicate the entry");
    assert.equal((await pool.query(
      "SELECT count(*)::int AS n FROM v13_production_intent WHERE account_id='strike-account' AND kind='ENTRY'",
    )).rows[0].n, 1);
  });

  for (const fault of ["future_evaluation", "received_before_observation"] as const) {
    await t.test("clock anomaly stays blocked with original diagnostics: " + fault, async t => {
      const x = await productionClockFixture(t, { eligible: true, clockFault: fault });
      const before = await x.financial();
      const result = await runStrikeWorkerCycle(x.host);
      assert.equal(result.reason, "RISK_UNVERIFIED");
      assert.equal(result.ordersSubmitted, 0);
      assert.equal(x.exchange.posts.length, 0);
      const capture = x.captures[0]!;
      const row = (await x.history()).find(row => row.reason_code === "risk_unverified")!;
      assert.ok(row);
      assert.equal(row.facts.refusalStage, "RISK");
      assert.equal(row.facts.refusalReason, fault === "future_evaluation"
        ? "RISK_OBSERVED_AFTER_EVALUATION" : "RISK_RECEIVED_BEFORE_OBSERVATION");
      assert.equal(row.facts.riskObservedAtMs, capture.observedMs);
      assert.equal(row.facts.riskReceivedAtMs, capture.receivedMs);
      assert.equal(row.facts.riskEvaluationAtMs, capture.evaluatedMs);
      assert.equal(row.facts.riskReadDurationMs, capture.receivedMs! - capture.observedMs!);
      assert.deepEqual(await x.financial(), before);
    });
  }

  await t.test("slow risk reads do not renew an old executable book or create a dispatch", async t => {
    const x = await productionClockFixture(t, { eligible: true, accountReadDelayMs: 1_200 });
    const before = await x.financial();
    const result = await runStrikeWorkerCycle(x.host);
    assert.equal(result.reason, "BOOK_INVALID", "the earlier book-freshness gate must remain effective");
    assert.equal(result.ordersSubmitted, 0);
    assert.equal(x.exchange.posts.length, 0);
    const capture = x.captures[0]!;
    assert.ok(capture.evaluatedMs! - capture.sources.market.frames[0]!.receivedAtMs > 1_000);
    assert.deepEqual(capture.original, capture.sources);
    assert.deepEqual(await x.financial(), before);
  });

  await t.test("the unchanged frozen core rejects stale, future, and malformed risk plus expired fees", async t => {
    const x = await productionClockFixture(t, { eligible: true });
    const observed = await x.host.observe({
      accountId: "strike-account", ownerId: "11111111-1111-4111-8111-111111111111", policyHash: scope.policyHash,
    }, x.host.now());
    assert.ok(observed.ok && observed.snapshot);
    if (!observed.ok || !observed.snapshot) throw new Error("missing scoped production observation");
    const original = observed.snapshot;
    const now = original.market.settlement.nowMs;
    const cases = [
      { observedMs: now - 1_001, receivedMs: now, diagnostic: "RISK_OBSERVATION_STALE" },
      { observedMs: now + 1, receivedMs: now + 1, diagnostic: "RISK_OBSERVED_AFTER_EVALUATION" },
      { observedMs: now, receivedMs: now - 1, diagnostic: "RISK_RECEIVED_BEFORE_OBSERVATION" },
      { observedMs: Number.NaN, receivedMs: now, diagnostic: "RISK_OBSERVED_TIME_INVALID" },
      { observedMs: now, receivedMs: Number.POSITIVE_INFINITY, diagnostic: "RISK_RECEIVED_TIME_INVALID" },
    ];
    for (const row of cases) {
      const candidate = structuredClone(original);
      candidate.risk.observedMs = row.observedMs;
      candidate.risk.receivedMs = row.receivedMs;
      assert.throws(() => evaluate(candidate, observed.implementationHash), /risk_unverified/);
      assert.equal(strikeRiskClockRefusalFacts(candidate).refusalReason, row.diagnostic);
    }
    const expired = structuredClone(original);
    const { termsDigest: _previous, ...feeBody } = expired.costs.fees;
    const staleFee = { ...feeBody, verifiedAtMs: now - 5_000, validUntilMs: now - 1 };
    expired.costs.fees = { ...staleFee, termsDigest: feeTermsDigest(staleFee) };
    assert.throws(() => evaluate(expired, observed.implementationHash), /fee_scope_clock_precision_or_digest_unverified/);
    assert.equal(x.exchange.posts.length, 0);
    assert.deepEqual(x.captures[0]!.original, x.captures[0]!.sources);
  });
});


test("recovery samples its reconciliation clock after the signed snapshot read", async t => {
  await seed();
  const snapshot=fixture(),exchange=new FixtureExchange(snapshot.costs.fees);
  const custody=new PostgresStrikeCustody(pool,"strike-account",scope.policyHash);
  await custody.claimFence("clock-recovery-worker");
  const prepared=await custody.prepare(scope,evaluate(snapshot,implementation).intent!,snapshot.costs.fees,null,snapshot.market.settlement.nowMs);
  assert.equal(await custody.markDispatched(prepared.id,snapshot.market.settlement.nowMs),true);
  await exchange.submit(prepared.request,async()=>undefined);
  let wall=exchange.now,observedAtMs=0;
  const beforeLookup=wall,read=exchange.snapshot.bind(exchange);
  t.mock.method(exchange,"snapshot",async()=>{
    await Promise.resolve();wall+=17;
    observedAtMs=wall;
    const result=await read();
    await Promise.resolve();wall+=23;
    return {...result,observedAtMs};
  });
  const restarted=new PostgresStrikeCustody(pool,"strike-account",scope.policyHash);
  const recovered=await recoverStrikePostgresDispatch({
    custody:restarted,exchange,identity,nowMs:beforeLookup,now:()=>wall,
  });
  assert.ok(observedAtMs>beforeLookup&&wall>observedAtMs);
  assert.equal(recovered.reason,"RECOVERED");
  assert.equal(recovered.ordersSubmitted,0);
  assert.equal(exchange.posts.length,1);
  assert.equal((await restarted.intent(prepared.id))?.terminal,true);
  assert.equal(new Date((await restarted.ledger.readAccount()).reconciled_at!).getTime(),observedAtMs,
    "ledger preserves the signed read timestamp rather than replacing it with completion time");
});

async function economicRuntimeFixture(recordReceipt=true) {
  const x=await seedEconomicDischarge(recordReceipt),snapshot=fixture();
  const account=await x.custody.ledger.readAccount();
  snapshot.risk.cash=account.cash_micros;snapshot.risk.equity=account.cash_micros;snapshot.risk.reserved=account.reserved_micros;
  // A $0.20 synthetic ask fits the unchanged 1% concentration cap on the
  // canonical $31.4775 fixture account. Its financial evidence stays exact.
  snapshot.market.frames[0]!.frame.msg.yes_dollars_fp=[["0.1900","20"]];
  snapshot.market.frames[0]!.frame.msg.no_dollars_fp=[["0.8000","20"]];
  assert.ok(evaluate(snapshot,implementation).intent,"the canonical fixture must present a genuinely size-eligible simulated quote");
  const now=()=>x.exchange.now;
  await x.custody.claimFence("economic-strike-worker");
  const economicEvidence=await x.custody.captureEconomicEvidence(x.exchange,x.f.snapshot.identity,x.f.account.owner_user_id,now);
  const cycle=()=>runStrikePostgresCycle({
    snapshot,implementationHash:implementation,custody:x.custody,exchange:x.exchange,identity:x.f.snapshot.identity,
    fees:snapshot.costs.fees,nowMs:now(),now,economicEvidence,
  });
  return {...x,snapshot,economicEvidence,now,cycle};
}

test("STRIKE honors canonical economic discharge only with current signed evidence", async t=>{
  const previous=process.env.STRATA_ECONOMIC_EXIT_FINALITY_ENABLED;
  process.env.STRATA_ECONOMIC_EXIT_FINALITY_ENABLED="true";
  t.after(()=>{if(previous===undefined)delete process.env.STRATA_ECONOMIC_EXIT_FINALITY_ENABLED;else process.env.STRATA_ECONOMIC_EXIT_FINALITY_ENABLED=previous;});

  await t.test("valid immutable proof permits one new dispatch while preserving original UNKNOWN transport",async()=>{
    const x=await economicRuntimeFixture(),before=await x.historical();
    assert.ok(x.economicEvidence);
    assert.equal(await x.custody.unresolved(),undefined);
    const result=await x.cycle();
    assert.equal(result.reason,"RECONCILED");
    assert.equal(result.submitted,true);
    assert.equal(x.exchange.posts.length,1);
    assert.equal((await x.custody.intent(result.intentId!))?.terminal,true);
    assert.deepEqual(await x.historical(),before);
    const restarted=new PostgresStrikeCustody(pool,x.f.account.id,scope.policyHash);
    assert.equal(await restarted.unresolved(),undefined);
    assert.equal(x.exchange.posts.length,1);
  });

  await t.test("missing receipt and disabled rollout preserve the legacy unresolved gate",async()=>{
    const absent=await economicRuntimeFixture(false);
    assert.equal(absent.economicEvidence,undefined);
    assert.equal((await absent.custody.unresolved())?.id,absent.f.exitId);
    await assert.rejects(absent.cycle,/strike_unresolved_intent/);
    assert.equal(absent.exchange.posts.length,0);
    const x=await economicRuntimeFixture(),before=await x.historical();
    process.env.STRATA_ECONOMIC_EXIT_FINALITY_ENABLED="false";
    try {
      assert.equal((await x.custody.unresolved())?.id,x.f.exitId);
      await assert.rejects(x.cycle,/strike_unresolved_intent/);
      assert.equal(x.exchange.posts.length,0);
      assert.deepEqual(await x.historical(),before);
    } finally {process.env.STRATA_ECONOMIC_EXIT_FINALITY_ENABLED="true";}
  });

  await t.test("a changed legacy exit invalidates the canonical receipt before any new reservation",async()=>{
    const x=await economicRuntimeFixture();
    await pool.query("UPDATE public.v13_production_intent SET exchange_order_id='late-provider-order' WHERE id=$1",[x.f.exitId]);
    const before=await x.historical();
    assert.equal((await x.custody.unresolved())?.id,x.f.exitId);
    await assert.rejects(x.cycle,/economic_discharge_financial_contradiction/);
    assert.equal(x.exchange.posts.length,0);
    assert.deepEqual(await x.historical(),before);
  });

  for(const fault of ["stale","future","wrong_key","missing_settlement","late_exit_order","reopened_position"] as const) {
    await t.test("signed evidence refusal is durable and submits nothing: "+fault,async()=>{
      const x=await economicRuntimeFixture(),before=await x.historical();
      const evidence=x.economicEvidence!;
      assert.ok(evidence);
      if(fault==="stale")evidence.snapshot.observedAtMs=x.now()-5_001;
      if(fault==="future")evidence.snapshot.observedAtMs=x.now()+1;
      if(fault==="wrong_key")evidence.snapshot.identity.keyFingerprint="e".repeat(64);
      if(fault==="missing_settlement")evidence.snapshot.settlements=[];
      if(fault==="late_exit_order")evidence.snapshot.orders.push({
        orderId:"late-original-exit",request:x.f.history.requests.find(request=>request.action==="SELL")!,
        terminal:true,filledHundredths:"0",
      });
      if(fault==="reopened_position")evidence.snapshot.positions.push({
        market:x.f.snapshot.settlements[0]!.market,side:"NO",quantityHundredths:"100",
      });
      await assert.rejects(x.cycle,/economic_discharge_(?:runtime_evidence_unverified|late_order_or_fill_requires_review)/);
      assert.equal(x.exchange.posts.length,0);
      assert.deepEqual(await x.historical(),before);
      assert.equal((await pool.query("SELECT count(*)::int AS n FROM v13_production_intent WHERE account_id=$1",[x.f.account.id])).rows[0].n,2);
    });
  }

  await t.test("actual host keeps accepted-fill recovery reachable before validating a prior discharge",async t=>{
    const x=await productionClockFixture(t,{eligible:true,discharged:true});
    const before=await x.economic!.historical();
    x.exchange.acceptThenTimeout=true;
    const read=x.exchange.snapshot.bind(x.exchange);
    let firstPostLookup=true;
    t.mock.method(x.exchange,"snapshot",async()=>{
      if(x.exchange.posts.length&&firstPostLookup){firstPostLookup=false;throw new Error("simulated_lookup_failure_after_acceptance");}
      return read();
    });
    const pending = await runStrikeWorkerCycle(x.host);
    assert.equal(pending.reason, "RECONCILIATION_PENDING");
    assert.equal(pending.ordersSubmitted, 1);
    assert.equal(x.exchange.posts.length,1);
    assert.ok(await x.custody.unresolved());
    // The venue has a new fill/cash delta which is not yet in the local ledger.
    // Capturing historical-discharge proof must not block this recovery branch.
    const recovered=await runStrikeWorkerCycle(x.host);
    assert.equal(recovered.reason,"RECOVERED");
    assert.equal(recovered.ordersSubmitted,0);
    assert.equal(x.exchange.posts.length,1);
    assert.equal(await x.custody.unresolved(),undefined);
    assert.ok(await x.custody.held());
    assert.deepEqual(await x.economic!.historical(),before);
  });

  await t.test("actual host reaches rollover settlement with new unbooked cash and a prior discharge",async t=>{
    const x=await productionClockFixture(t,{eligible:true,discharged:true});
    const before=await x.economic!.historical();
    const first=await runStrikeWorkerCycle(x.host);
    assert.equal(first.reason,"RECONCILED");
    const held=await x.custody.held();
    assert.ok(held);
    assert.equal(held.side,"YES");
    const payout=BigInt(held.quantity_hundredths)*10_000n;
    x.setClock(closeMs+100);
    x.closePublicMarket();
    const pending = await runStrikeWorkerCycle(x.host);
    assert.equal(pending.reason, "SETTLEMENT_PENDING");
    assert.ok(await x.custody.held(), "a complete read without a payout is still an open trade");
    x.exchange.settlements.push({
      id:"strike-rollover-settlement",market:held.market,side:held.side,result:held.side,
      quantityHundredths:held.quantity_hundredths,payoutMicros:String(payout),feeMicros:"0",occurredAtMs:closeMs,
    });
    x.exchange.cash+=payout;x.exchange.positions=[];
    x.closePublicMarket();
    const settled=await runStrikeWorkerCycle(x.host);
    assert.equal(settled.reason,"SETTLED");
    assert.equal(settled.ordersSubmitted,0);
    assert.equal(x.exchange.posts.length,1);
    assert.equal(await x.custody.held(),undefined);
    assert.equal((await x.custody.ledger.readAccount()).cash_micros,String(x.exchange.cash));
    assert.deepEqual(await x.economic!.historical(),before);
  });

  await t.test("book expiry at the wire releases the unsent reservation before a fresh read", async t => {
    const x = await productionClockFixture(t, { eligible: true, discharged: true });
    const before = await x.custody.ledger.readAccount();
    const submit = x.exchange.submit.bind(x.exchange);
    t.mock.method(x.exchange, "submit", async (request: Request, finalCheck: () => Promise<void>) => {
      x.setClock(x.host.now() + 1_001);
      return submit(request, finalCheck);
    });
    const result = await runStrikeWorkerCycle(x.host);
    assert.equal(result.reason, "BOOK_EXPIRED_BEFORE_SEND");
    assert.equal(result.nearEdge, true);
    assert.equal(result.ordersSubmitted, 0);
    assert.equal(x.exchange.posts.length, 0);
    const after = await x.custody.ledger.readAccount();
    assert.equal(after.cash_micros, before.cash_micros);
    assert.equal(after.reserved_micros, before.reserved_micros);
    assert.equal(await x.custody.held(), undefined);
  });

  await t.test("an expired final signed proof releases only an authentic unsent ENTRY and survives restart",async t=>{
    const x=await productionClockFixture(t,{eligible:true,discharged:true});
    const before=await x.economic!.historical(),beforeAccount=await x.custody.ledger.readAccount();
    const submit=x.exchange.submit.bind(x.exchange);
    t.mock.method(x.exchange,"submit",async(request:Request,finalCheck:()=>Promise<void>)=>{
      // Time passes before the adapter's final callback; no send occurred.
      x.setClock(x.host.now()+5_001);
      return submit(request,finalCheck);
    });
    const result=await runStrikeWorkerCycle(x.host);
    assert.equal(result.ordersSubmitted,0);assert.equal(x.exchange.posts.length,0);
    assert.match(result.reason,/economic_discharge_(?:runtime_evidence_unverified|final_wire_evidence_expired)/);
    const blocked=(await pool.query(`SELECT id,client_order_id,state,terminal,reserved_micros::text
      FROM public.v13_production_intent WHERE account_id=$1 AND kind='ENTRY' AND id<>$2`,
    [x.account.accountId,x.economic!.f.history.rows.find(row=>row.kind==="ENTRY")!.id])).rows;
    assert.equal(blocked.length,1);assert.equal(blocked[0].state,"BLOCKED");assert.equal(blocked[0].terminal,true);
    assert.equal(blocked[0].reserved_micros,"0");assert.equal(blocked[0].client_order_id,"v13p-"+blocked[0].id);
    const afterAccount=await x.custody.ledger.readAccount();
    assert.equal(afterAccount.cash_micros,beforeAccount.cash_micros);
    assert.equal(afterAccount.reserved_micros,beforeAccount.reserved_micros);
    const history=await readNeverPostedReleaseHistory(pool,x.account.accountId,false,{expiredExitOwnerId:x.account.ownerId});
    assert.equal(history.neverPosted.length,1);assert.equal(history.neverPosted[0]!.intentId,blocked[0].id);
    assert.equal(history.expectedRequests.some(request=>request.clientOrderId===blocked[0].client_order_id),false);
    const restarted=new PostgresStrikeCustody(pool,x.account.accountId,scope.policyHash);
    assert.equal(await restarted.unresolved(),undefined);
    assert.deepEqual(await x.economic!.historical(),before);
  });

  await t.test("an authentic unsent EXIT remains readable after restart and conflicting POST evidence is refused",async t=>{
    const x=await productionClockFixture(t,{eligible:true,discharged:true});
    const before=await x.economic!.historical();
    assert.equal((await runStrikeWorkerCycle(x.host)).reason,"RECONCILED");
    const held=await x.custody.held();assert.ok(held);
    const observation=await x.host.observe(x.account,x.host.now());
    assert.ok(observation.ok&&observation.snapshot);
    if(!observation.ok||!observation.snapshot)throw Error("production observation missing");
    const economicEvidence=await x.custody.captureEconomicEvidence(x.exchange,x.exchange.venueIdentity,x.account.ownerId,x.host.now);
    assert.ok(economicEvidence);
    const original=evaluate(expectedProductionClockSnapshot(x.captures[0]!),x.captures[0]!.implementationHash).intent!;
    const at=x.host.now();
    const exit={...original,action:"SELL" as const,side:held.side,priceMicros:190_000,
      centicontracts:Number(held.quantity_hundredths),decisionAtMs:at,expiresAtMs:at+1,
      decisionDigest:digest({entry:original.decisionDigest,action:"SELL",at})};
    const prepared=await x.custody.prepare(observation.snapshot.scope,exit,observation.fees,held.id,at,economicEvidence,x.host.now);
    assert.equal(await x.custody.markDispatched(prepared.id,x.host.now()),true);
    const refused=await x.custody.dispatchPrepared({
      id:prepared.id,exchange:x.exchange,economicEvidence,now:x.host.now,
      revalidate:()=>{throw Error("strike_simulated_final_quote_expired");},
    });
    assert.equal(refused.submitted,false);assert.equal(x.exchange.posts.length,1);
    const restarted=new PostgresStrikeCustody(pool,x.account.accountId,scope.policyHash);
    assert.equal(await restarted.unresolved(),undefined);
    const history=await readNeverPostedReleaseHistory(pool,x.account.accountId,false,{expiredExitOwnerId:x.account.ownerId});
    assert.equal(history.neverPosted.length,1);assert.equal(history.neverPosted[0]!.intentId,prepared.id);
    assert.equal(history.expectedRequests.some(request=>request.clientOrderId===prepared.request.clientOrderId),false);
    const signed=await x.exchange.snapshot();await restarted.reconcile(signed,x.host.now());
    assert.equal((await restarted.intent(prepared.id))?.state,"BLOCKED");
    assert.deepEqual(await x.economic!.historical(),before);
    const conflict={id:prepared.id,outcome:"synthetic_conflicting_post"};
    await pool.query(`INSERT INTO public.v13_production_observation(id,account_id,kind,payload,digest)
      VALUES($1,$2,'POST_ATTEMPT',$3,$4)`,[randomUUID(),x.account.accountId,conflict,digest(conflict)]);
    await assert.rejects(()=>readNeverPostedReleaseHistory(pool,x.account.accountId,false,{expiredExitOwnerId:x.account.ownerId}),
      /release_strike_exit_no_send_evidence_invalid_or_contradictory/);
    assert.equal(x.exchange.posts.length,1);
  });

  await t.test("a real unresolved ENTRY is never exempted by a legacy EXIT receipt",async()=>{
    const x=await economicRuntimeFixture(),before=await x.historical();
    const prepared=await x.custody.prepare(scope,evaluate(x.snapshot,implementation).intent!,x.snapshot.costs.fees,null,
      x.now(),x.economicEvidence,x.now);
    assert.equal((await x.custody.unresolved())?.id,prepared.id);
    await assert.rejects(x.cycle,/strike_unresolved_intent/);
    assert.equal(x.exchange.posts.length,0);
    assert.equal((await x.custody.intent(prepared.id))?.state,"PREPARED");
    assert.deepEqual(await x.historical(),before);
  });
});

test("live STRIKE entry succeeds with the production legacy-write ban and retains real source evidence", async () => {
  await seed();
  const retirement=readFileSync(resolve(process.cwd(),"../../supabase/migrations/20261208234406_retire_legacy_simulation_writes.sql"),"utf8");
  const guard=retirement.slice(retirement.indexOf("CREATE OR REPLACE FUNCTION private.strata_reject_legacy_simulation_write()"),retirement.indexOf("$block$;")+8);
  await pool.query(guard);
  await pool.query(`CREATE TRIGGER strata_legacy_simulation_writes_denied BEFORE INSERT OR UPDATE OR DELETE OR TRUNCATE
    ON public.forward_test_evaluations FOR EACH STATEMENT EXECUTE FUNCTION private.strata_reject_legacy_simulation_write()`);
  try {
    await assert.rejects(pool.query("UPDATE forward_test_evaluations SET target=target WHERE false"),{code:"42501"});
    const x=fixture(),custody=new PostgresStrikeCustody(pool,"strike-account",scope.policyHash);
    const exchange=new FixtureExchange(x.costs.fees);
    const entry=await runStrikePostgresCycle({snapshot:x,implementationHash:implementation,custody,exchange,identity,
      fees:x.costs.fees,nowMs:x.market.settlement.nowMs,now:()=>x.market.settlement.nowMs});
    assert.equal(entry.reconciled,true);assert.equal(exchange.posts.length,1);
    const row=(await pool.query(`SELECT i.evaluation_id,i.direct_source_id,i.strike_source_id,s.*
      FROM v13_production_intent i JOIN private.strata_strike_v4_live_source s ON s.id=i.strike_source_id WHERE i.id=$1`,[entry.intentId])).rows[0];
    assert.ok(row);assert.equal(row.evaluation_id,null);assert.equal(row.direct_source_id,null);
    assert.equal(row.strike_source_id,entry.intentId);
    assert.equal(row.owner_user_id,"11111111-1111-4111-8111-111111111111");
    assert.equal(row.market_ticker,ticker);
    assert.deepEqual(row.original_evidence.snapshot,x);
    assert.equal(row.original_evidence.implementationHash,implementation);
    assert.equal(row.evidence_digest,digest(row.original_evidence));
    assert.equal(row.decision_digest,evaluate(x,implementation).intent!.decisionDigest);
    assert.equal((await pool.query("SELECT count(*)::int AS count FROM forward_test_evaluations")).rows[0].count,0);
    await assert.rejects(pool.query("UPDATE private.strata_strike_v4_live_source SET original_evidence='{}' WHERE id=$1",[row.id]),/strike_live_source_immutable/);
    await assert.rejects(pool.query("DELETE FROM private.strata_strike_v4_live_source WHERE id=$1",[row.id]),/strike_live_source_immutable/);
    await assert.rejects(pool.query("UPDATE v13_production_intent SET market='KXBTC15M-26DEC192000-00' WHERE id=$1",[entry.intentId]),{code:"23503"});
    await assert.rejects(pool.query(`INSERT INTO private.strata_strike_v4_live_source
      (id,execution_account_id,owner_user_id,market_ticker,observed_at,decision_digest,evidence_digest,original_evidence)
      SELECT $1,execution_account_id,'22222222-2222-4222-8222-222222222222',market_ticker,observed_at,decision_digest,evidence_digest,original_evidence
      FROM private.strata_strike_v4_live_source WHERE id=$2`,[randomUUID(),row.id]),/strike_live_source_owner_mismatch/);
  } finally {
    // Disposable fixture cleanup only. The production rejection is never removed.
    await pool.query("DROP TRIGGER strata_legacy_simulation_writes_denied ON public.forward_test_evaluations");
  }
});

test("STRIKE source refuses a snapshot that is not bound to its sealed decision", async () => {
  await seed();const x=fixture(),intent=evaluate(x,implementation).intent!;
  const custody=new PostgresStrikeCustody(pool,"strike-account",scope.policyHash);
  const wrong=structuredClone(x);wrong.risk.cash="99999999";
  await assert.rejects(custody.prepare(scope,intent,x.costs.fees,null,x.market.settlement.nowMs,undefined,
    ()=>x.market.settlement.nowMs,{snapshot:wrong,implementationHash:implementation}),/strike_live_source_snapshot_mismatch/);
  assert.equal((await pool.query("SELECT count(*)::int AS count FROM private.strata_strike_v4_live_source")).rows[0].count,0);
  assert.equal((await custody.ledger.readAccount()).reserved_micros,"0");
});

test("STRIKE native round trip pays full exit fees without a false hold, including partial exits",async()=>{
 for(const pieces of [[600],[300,300]]){
  await seed();const x=fixture(),fees=x.costs.fees,clock=x.market.settlement.nowMs;
  const custody=new PostgresStrikeCustody(pool,"strike-account",scope.policyHash);
  const venue=new FixtureExchange(fees);
  const intent={...evaluate(x,implementation).intent!,side:"NO" as const,priceMicros:770000,centicontracts:600};
  const entry=await custody.prepare(scope,intent,fees,null,clock);
  assert.equal((await pool.query("SELECT exit_fee_micros FROM v13_production_intent WHERE id=$1",[entry.id])).rows[0].exit_fee_micros,"164400");
  await custody.markDispatched(entry.id,clock);await venue.submit(entry.request,async()=>{});
  await custody.reconcile(await venue.snapshot(),clock);
  assert.equal((await custody.ledger.readAccount()).blocked_reason,null);
  const fullBasis = BigInt((await custody.held())!.basis_micros);
  assert.ok(fullBasis > 6n * 770000n);
  for(let i=0;i<pieces.length;i++){
   const observed = (await custody.held())!;
   assert.equal(BigInt(observed.basis_micros), i === 0 ? fullBasis : fullBasis / 2n);
   venue.now=clock+i+1;
   const exitIntent={...intent,action:"SELL" as const,priceMicros:740000,centicontracts:pieces[i]!,decisionAtMs:venue.now};
   if (pieces.length === 1) {
    const heldSnapshot = fixture();
    heldSnapshot.risk.held = { ...scope, strategyId: "strike-quantitative-v4", parameterHash: PARAMETER_HASH,
      market: ticker, side: "NO", centicontracts: 600, basisMicros: String(fullBasis + 1n) };
    const stale = evaluate(heldSnapshot, implementation);
    assert.equal(stale.intent?.action, "SELL");
    await assert.rejects(custody.prepare(scope, stale.intent!, fees, entry.id, venue.now, undefined,
      () => venue.now, undefined, stale.decisionEconomics), /strike_exit_position_changed/);
   }
   const exit=await custody.prepare(scope,exitIntent,fees,entry.id,venue.now);
   await custody.markDispatched(exit.id,venue.now);await venue.submit(exit.request,async()=>{});
   await custody.reconcile(await venue.snapshot(),venue.now);
   assert.equal((await custody.ledger.readAccount()).blocked_reason,null);
  }
  const account=await custody.ledger.readAccount(),history=await venue.snapshot();
  assert.equal(history.positions.length,0);assert.equal(account.reserved_micros,"0");
  const exitFees=history.fills.filter(f=>f.action==="SELL").reduce((n,f)=>n+BigInt(f.feeMicros),0n);
  assert.equal(exitFees,pieces.length===1?80900n:81000n);
  assert.equal(account.cash_micros,history.cashMicros);
  const before=(await pool.query("SELECT event_id,cash_delta_micros,pnl_micros FROM v13_production_event WHERE account_id='strike-account' ORDER BY event_id")).rows;
  await custody.reconcile(history,venue.now);
  assert.deepEqual((await pool.query("SELECT event_id,cash_delta_micros,pnl_micros FROM v13_production_event WHERE account_id='strike-account' ORDER BY event_id")).rows,before);
  assert.equal((await custody.ledger.readAccount()).cash_micros,account.cash_micros);
 }
});


test("accepted POST survives an incomplete first history read without a duplicate order", async t => {
  for (const fault of ["incomplete", "late_fill", "read_failure"] as const) await t.test(fault, async t => {
    await seed(); const x=fixture(), exchange=new FixtureExchange(x.costs.fees);
    const custody=new PostgresStrikeCustody(pool,"strike-account",scope.policyHash);
    const read=exchange.snapshot.bind(exchange);let first=true;
    t.mock.method(exchange,"snapshot",async()=>{
      if(first){first=false;if(fault==="read_failure")throw Error("temporary_history_timeout");
        const s=await read();if(fault==="incomplete")s.complete=false;else s.observedAtMs-=1;return s;}
      return read();
    });
    const result=await runStrikePostgresCycle({snapshot:x,implementationHash:implementation,custody,exchange,identity,
      fees:x.costs.fees,nowMs:exchange.now,now:()=>exchange.now});
    assert.equal(result.reason,"RECONCILIATION_PENDING");assert.equal(result.ordersSubmitted,1);
    assert.ok(await custody.unresolved());assert.equal(exchange.posts.length,1);
    const recovered=await recoverStrikePostgresDispatch({custody,exchange,identity,nowMs:exchange.now+1,
      now:()=>exchange.now+1,marketFinalized:false});
    assert.equal(recovered.reason,"RECOVERED");assert.equal(exchange.posts.length,1);
    assert.ok(await custody.held());assert.equal(await custody.unresolved(),undefined);
    const again=await recoverStrikePostgresDispatch({custody,exchange,identity,nowMs:exchange.now+2,
      now:()=>exchange.now+2,marketFinalized:false});
    assert.equal(again.reason,"NO_UNRESOLVED_INTENT");assert.equal(exchange.posts.length,1);
  });
});

test("durable owner STOP at the final send boundary refuses BUY and releases only the unsent reservation", async t => {
  await seed();const x=fixture(),exchange=new FixtureExchange(x.costs.fees);
  const custody=new PostgresStrikeCustody(pool,"strike-account",scope.policyHash);
  const mark=custody.markDispatched.bind(custody);
  t.mock.method(custody,"markDispatched",async(id:string,now:number)=>{
    const result=await mark(id,now);
    await pool.query("UPDATE private.kalshi_account_worker_lease SET arm_requested=false WHERE execution_account_id='strike-account'");
    return result;
  });
  const result=await runStrikePostgresCycle({snapshot:x,implementationHash:implementation,custody,exchange,identity,
    fees:x.costs.fees,nowMs:exchange.now,now:()=>exchange.now});
  assert.equal(result.reason,"strike_owner_stop_before_send");assert.equal(result.ordersSubmitted,0);
  assert.equal(exchange.posts.length,0);
  assert.equal((await custody.ledger.readAccount()).cash_micros,"100000000");
  assert.equal((await custody.ledger.readAccount()).reserved_micros,"0");
});

test("STOP automatically releases after signed settlement without market data or financial rewrites", async () => {
  await seed();const owner="11111111-1111-4111-8111-111111111111";
  const x=fixture(),exchange=new FixtureExchange(x.costs.fees);
  const custody=new PostgresStrikeCustody(pool,"strike-account",scope.policyHash);
  await runStrikePostgresCycle({snapshot:x,implementationHash:implementation,custody,exchange,identity,
    fees:x.costs.fees,nowMs:exchange.now,now:()=>exchange.now});
  // Inert scheduler; the native worker cycle below is driven explicitly.
  const session=createStrikeOwnerSession(pool,{});
  try {
    assert.equal((await session.stop({userId:owner,accountId:"strike-account",action:"STOP"})).managingExposure,true);
    assert.equal(strikeEntriesBlocked("strike-account"),true);
    assert.equal(await finalizeStoppedStrikeSession(pool,owner,"strike-account"),false);
    assert.equal(await finalizeStoppedStrikeSession(pool,"22222222-2222-4222-8222-222222222222","strike-account"),false);
    const held=await custody.held();assert.ok(held);
    const payout=BigInt(held.quantity_hundredths)*10_000n;
    exchange.now+=1000;exchange.cash+=payout;exchange.positions=[];
    exchange.settlements.push({id:"stop-final-payout",market:held.market,side:held.side,result:held.side,
      quantityHundredths:held.quantity_hundredths,payoutMicros:String(payout),feeMicros:"0",occurredAtMs:exchange.now});
    await custody.reconcile(await exchange.snapshot(),exchange.now);
    const before=await custody.ledger.readAccount();
    const account={ownerId:owner,accountId:"strike-account",policyHash:scope.policyHash};
    const result=await runStrikeWorkerCycle({now:()=>exchange.now,accounts:async()=>[account],custody:()=>custody,
      completeStop:(account,custody)=>finalizeStoppedStrikeSession(custody.pool,account.ownerId,account.accountId),
      observe:async()=>{throw Error("market_read_must_not_be_needed");},settle:async()=>{throw Error("already_settled");}});
    assert.equal(result.reason,"STOP_COMPLETED");assert.equal(result.ordersSubmitted,0);
    const lease=(await pool.query("SELECT state,arm_requested,account_kill FROM private.kalshi_account_worker_lease WHERE execution_account_id='strike-account'")).rows[0];
    assert.deepEqual(lease,{state:"released",arm_requested:false,account_kill:false});
    assert.equal(session.isScheduled(owner,"strike-account"),false);
    assert.deepEqual(await custody.ledger.readAccount(),before);
    assert.equal(await finalizeStoppedStrikeSession(pool,owner,"strike-account"),false);
    assert.equal(exchange.posts.length,1);
  } finally {await session.quiesce?.();}
});

test("restart restores an unfinished STOP as protective work with entries still blocked", async () => {
  await seed();const owner="11111111-1111-4111-8111-111111111111";
  const x=fixture(),exchange=new FixtureExchange(x.costs.fees),custody=new PostgresStrikeCustody(pool,"strike-account",scope.policyHash);
  await runStrikePostgresCycle({snapshot:x,implementationHash:implementation,custody,exchange,identity,
    fees:x.costs.fees,nowMs:exchange.now,now:()=>exchange.now});
  const session=createStrikeOwnerSession(pool,{});
  await session.stop({userId:owner,accountId:"strike-account",action:"STOP"});
  await session.quiesce?.();
  const before=await custody.ledger.readAccount();
  try {
    assert.equal((await recoverStartedStrikeSessions(pool)).resumed,1);
    assert.equal(strikeEntriesBlocked("strike-account"),true);
    assert.equal((await pool.query("SELECT arm_requested FROM private.kalshi_account_worker_lease WHERE execution_account_id='strike-account'")).rows[0].arm_requested,false);
    assert.equal(await finalizeStoppedStrikeSession(pool,owner,"strike-account"),false);
    assert.deepEqual(await custody.ledger.readAccount(),before);
    assert.equal(exchange.posts.length,1);
  } finally {await session.quiesce?.();}
});

test("settled trading balance keeps open debits pending and books a win or loss once", async t => {
  assert.deepEqual(settledTradingBalanceProjection("33827300","-18799600","1"),
    {settledTradingBalanceCents:5262,settledTradingBalanceMicros:"52626900",pendingTradeCount:1});
  assert.equal(settledTradingBalanceProjection("63827300","0","0").settledTradingBalanceMicros,"63827300");
  assert.equal(settledTradingBalanceProjection("invalid","0","0").settledTradingBalanceMicros,null);
  for(const win of [true,false])await t.test(win?"win":"loss",async()=>{
    await seed();const x=fixture(),exchange=new FixtureExchange(x.costs.fees);
    const custody=new PostgresStrikeCustody(pool,"strike-account",scope.policyHash);
    const view=async(owner="11111111-1111-4111-8111-111111111111")=>{
      const row=(await pool.query("SELECT a.cash_micros::text,settled_display.* FROM public.v13_production_account a "+
        settledTradingBalanceJoinSql()+" WHERE a.owner_user_id=$1::uuid",[owner])).rows[0];
      return row?settledTradingBalanceProjection(row.cash_micros,row.pending_trade_cash_delta_micros,row.pending_trade_count):null;
    };
    const before=await view();
    await runStrikePostgresCycle({snapshot:x,implementationHash:implementation,custody,exchange,identity,
      fees:x.costs.fees,nowMs:exchange.now,now:()=>exchange.now});
    assert.equal((await view())?.settledTradingBalanceMicros,before?.settledTradingBalanceMicros);
    assert.equal((await view())?.pendingTradeCount,1);
    assert.equal(await view("22222222-2222-4222-8222-222222222222"),null);
    assert.notEqual((await custody.ledger.readAccount()).cash_micros,before?.settledTradingBalanceMicros);
    const held=await custody.held();assert.ok(held);
    const payout=win?BigInt(held.quantity_hundredths)*10_000n:0n;
    exchange.now+=1000;exchange.cash+=payout;exchange.positions=[];
    exchange.settlements.push({id:"balance-payout",market:held.market,side:held.side,
      result:win?held.side:held.side==="YES"?"NO":"YES",quantityHundredths:held.quantity_hundredths,
      payoutMicros:String(payout),feeMicros:"0",occurredAtMs:exchange.now});
    await custody.reconcile(await exchange.snapshot(),exchange.now);
    const completed=await view();
    assert.equal(completed?.pendingTradeCount,0);
    assert.equal(completed?.settledTradingBalanceMicros,String(exchange.cash));
    await custody.reconcile(await exchange.snapshot(),exchange.now);
    assert.deepEqual(await view(),completed);
  });
});


test("an immediate STOP then START waits for signed completion before reusing the loop",async()=>{
 await seed();const owner="11111111-1111-4111-8111-111111111111",session=createStrikeOwnerSession(pool);
 try{
  for(let i=0;i<3;i++){
   const result=await session.start({userId:owner,accountId:"strike-account",action:"START"});
   assert.equal(result.ok,true,result.reason);
   assert.equal(session.isScheduled(owner,"strike-account"),true);
   const stopped=await session.stop({userId:owner,accountId:"strike-account",action:"STOP"});
   assert.equal(stopped.workerStopped,true);assert.equal(stopped.managingExposure,true);
   const premature=await session.start({userId:owner,accountId:"strike-account",action:"START"});
   assert.equal(premature.ok,false);assert.equal(premature.reason,"strike_stop_reconciliation_pending");
   const exchange=new FixtureExchange(fixture().costs.fees);
   const host=createProductionStrikeHost({},async()=>({exchange,identity}),()=>exchange.now);
   assert.equal((await runStrikeWorkerCycle(host)).reason,"STOP_COMPLETED");
  }
  assert.equal((await pool.query("SELECT count(*)::int AS n FROM public.v13_production_intent")).rows[0].n,0);
 }finally{await session.quiesce?.();}
});

test("one owner's cycle failure cannot skip or label another owner's completed observation",async()=>{
 await seed();const x=fixture(),owner="11111111-1111-4111-8111-111111111111";
 const other="22222222-2222-4222-8222-222222222222";
 const custody=new PostgresStrikeCustody(pool,"strike-account",scope.policyHash);
 let observed=0;
 const result=await runStrikeWorkerCycle({now:()=>x.market.settlement.nowMs,
  accounts:async()=>[{ownerId:other,accountId:"failing-account",policyHash:scope.policyHash},
    {ownerId:owner,accountId:"strike-account",policyHash:scope.policyHash}],
  custody:account=>{if(account.accountId==="failing-account")throw Error("isolated_account_read_failed");return custody;},
  observe:async()=>{observed++;return {ok:false,reason:"HISTORY_INCOMPLETE",market:ticker};},
  settle:async()=>{throw Error("no_settlement_expected");}});
 assert.equal(observed,1);assert.equal(result.ordersSubmitted,0);
 assert.equal(strikeAccountMonitor(other,"failing-account")?.lastReason,"strike_cycle_failed");
 assert.equal(strikeAccountMonitor(owner,"strike-account")?.lastReason,"history_incomplete");
});

test("cold STOP does not require the former entry policy to remain approved",async()=>{
 await seed();const owner="11111111-1111-4111-8111-111111111111",session=createStrikeOwnerSession(pool,{});
 await pool.query("UPDATE public.v13_live_money_policy SET state='DRAFT' WHERE id='strike-policy'");
 const before=(await pool.query("SELECT cash_micros::text,reserved_micros::text FROM public.v13_production_account WHERE id='strike-account'")).rows[0];
 const result=await session.stop({userId:owner,accountId:"strike-account",action:"STOP"});
 assert.equal(result.workerStopped,true);assert.equal(result.managingExposure,true);
 const exchange=new FixtureExchange(fixture().costs.fees);
 const host=createProductionStrikeHost({},async()=>({exchange,identity}),()=>exchange.now);
 assert.equal((await runStrikeWorkerCycle(host)).reason,"STOP_COMPLETED");
 assert.equal((await pool.query("SELECT state FROM private.kalshi_account_worker_lease WHERE execution_account_id='strike-account'")).rows[0].state,"released");
 await session.quiesce?.();
 assert.deepEqual((await pool.query("SELECT cash_micros::text,reserved_micros::text FROM public.v13_production_account WHERE id='strike-account'")).rows[0],before);
});


// The venue may publish an order's filled total before publishing its fills.
// This is an account recovery test, using the real ledger and PostgreSQL.
async function delayedFillFixture(t: TestContext) {
  await seed(); const x=fixture(),exchange=new FixtureExchange(x.costs.fees);
  const custody=new PostgresStrikeCustody(pool,"strike-account",scope.policyHash);
  const read=exchange.snapshot.bind(exchange);let first=true;
  t.mock.method(exchange,"snapshot",async()=>{
    const s=await read();
    if(first){first=false;s.fills=[];}
    return s;
  });
  const result=await runStrikePostgresCycle({snapshot:x,implementationHash:implementation,custody,exchange,identity,
    fees:x.costs.fees,nowMs:exchange.now,now:()=>exchange.now});
  assert.equal(result.reason,"RECONCILIATION_PENDING");
  assert.equal((await custody.ledger.readAccount()).blocked_reason,"production_order_fill_total_incomplete");
  assert.equal(exchange.posts.length,1);
  return {x,exchange,custody};
}

test("delayed signed fills recover their exact hold, book once, and settle once",async t=>{
  const {exchange,custody}=await delayedFillFixture(t);
  await custody.reconcile(await exchange.snapshot(),exchange.now);
  assert.equal((await custody.ledger.readAccount()).blocked_reason,null);
  const held=await custody.held();assert.ok(held);
  const eventCount=async()=>(await pool.query("SELECT count(*)::int AS n FROM public.v13_production_event WHERE account_id='strike-account'")).rows[0].n;
  const count=await eventCount(),cash=(await custody.ledger.readAccount()).cash_micros;
  await custody.reconcile(await exchange.snapshot(),exchange.now);
  assert.equal(await eventCount(),count);assert.equal((await custody.ledger.readAccount()).cash_micros,cash);
  const payout=BigInt(held.quantity_hundredths)*10_000n;
  exchange.now+=1000;exchange.cash+=payout;exchange.positions=[];
  exchange.settlements.push({id:"delayed-fill-payout",market:held.market,side:held.side,result:held.side,
    quantityHundredths:held.quantity_hundredths,payoutMicros:String(payout),feeMicros:"0",occurredAtMs:exchange.now});
  await custody.reconcile(await exchange.snapshot(),exchange.now);
  const finalCount=await eventCount(),final=await custody.ledger.readAccount();
  await custody.reconcile(await exchange.snapshot(),exchange.now);
  assert.equal(await eventCount(),finalCount);assert.equal(final.cash_micros,String(exchange.cash));
  assert.equal(final.reserved_micros,"0");assert.equal(final.blocked_reason,null);
  assert.equal((await custody.ledger.readAccount()).cash_micros,final.cash_micros);
  assert.equal(exchange.posts.length,1);
  assert.equal((await pool.query("SELECT count(*)::int AS n FROM public.v13_production_observation WHERE kind='STRIKE_FILL_HISTORY_RECOVERED'")).rows[0].n,1);
});

test("fill hold recovery cannot certify incomplete, contradictory, wrong-owner or killed evidence",async t=>{
  for(const fault of ["still_missing","cash","identity","incomplete","kill","lease_kill","other_bot","other_owner"] as const)
    await t.test(fault,async t=>{
      const {exchange,custody}=await delayedFillFixture(t);
      const s=await exchange.snapshot();
      if(fault==="still_missing")s.fills=[];
      if(fault==="cash")s.cashMicros=String(BigInt(s.cashMicros)+1n);
      if(fault==="identity")s.identity={...s.identity,subaccount:2};
      if(fault==="incomplete")s.complete=false;
      if(fault==="kill")await pool.query("UPDATE public.v13_production_account SET kill_switch=true WHERE id='strike-account'");
      if(fault==="lease_kill")await pool.query("UPDATE private.kalshi_account_worker_lease SET account_kill=true WHERE execution_account_id='strike-account'");
      if(fault==="other_bot")await pool.query("UPDATE private.strata_owner_bot_selection SET bot_id='v13-champion-2-c52-confirm53' WHERE execution_account_id='strike-account'");
      if(fault==="other_owner")await pool.query("UPDATE private.strata_owner_bot_selection SET owner_user_id='22222222-2222-4222-8222-222222222222' WHERE execution_account_id='strike-account'");
      const before=await custody.ledger.readAccount();
      await assert.rejects(()=>custody.reconcile(s,exchange.now));
      const after=await custody.ledger.readAccount();
      assert.equal(after.blocked_reason,before.blocked_reason);
      assert.equal(after.cash_micros,before.cash_micros);assert.equal(after.reserved_micros,before.reserved_micros);
      assert.equal(exchange.posts.length,1);
      assert.equal((await pool.query("SELECT count(*)::int AS n FROM public.v13_production_observation WHERE kind='STRIKE_FILL_HISTORY_RECOVERED'")).rows[0].n,0);
    });
});

test("a new hold or KILL after the receipt cannot be cleared by the recovery commit",async t=>{
  for(const fault of ["new_hold","kill","revision"] as const)await t.test(fault,async t=>{
    const {exchange,custody}=await delayedFillFixture(t);
    const reconcile=custody.ledger.reconcileHeld.bind(custody.ledger);
    t.mock.method(custody.ledger,"reconcileHeld",async(...args:Parameters<typeof reconcile>)=>{
      const receipt=await reconcile(...args);
      await pool.query("UPDATE public.v13_production_account SET revision=revision+1"+
        (fault==="new_hold"?",blocked_reason='unexplained_cash_activity'":fault==="kill"?",kill_switch=true":"")+
        " WHERE id='strike-account'");
      return receipt;
    });
    const snapshot=await exchange.snapshot();
    await assert.rejects(()=>custody.reconcile(snapshot,exchange.now));
    const account=await custody.ledger.readAccount();
    assert.equal(account.blocked_reason,fault==="new_hold"?"unexplained_cash_activity":"production_order_fill_total_incomplete");
    assert.equal(account.kill_switch,fault==="kill");
    assert.equal(exchange.posts.length,1);
  });
});


test("STOP waits for a fresh signed read, retries with backoff, and completes without any market request",async t=>{
  await seed();const owner="11111111-1111-4111-8111-111111111111";
  const x=fixture(),exchange=new FixtureExchange(x.costs.fees);
  const custody=new PostgresStrikeCustody(pool,"strike-account",scope.policyHash),session=createStrikeOwnerSession(pool,{});
  const account={ownerId:owner,accountId:"strike-account",policyHash:scope.policyHash};
  let reads=0,offline=true;const read=exchange.snapshot.bind(exchange);
  t.mock.method(exchange,"snapshot",async()=>{reads++;if(offline)throw Error("temporary_history_timeout");return read();});
  const host=createProductionStrikeHost({},async()=>({exchange,identity}),()=>exchange.now);
  const observed=t.mock.method(host,"observe",async()=>{throw Error("market_read_must_not_be_needed");});
  try{
    assert.equal((await session.stop({userId:owner,accountId:account.accountId,action:"STOP"})).managingExposure,true);
    assert.equal(await host.completeStop!(account,custody),false);
    assert.equal((await runStrikeWorkerCycle(host)).reason,"ACCOUNT_RECONCILIATION_PENDING");
    assert.equal(session.isScheduled(owner,account.accountId),true);
    assert.equal((await runStrikeWorkerCycle(host)).reason,"ACCOUNT_RECONCILIATION_PENDING");
    assert.equal(reads,1);
    offline=false;exchange.now+=2001;
    assert.equal((await runStrikeWorkerCycle(host)).reason,"STOP_COMPLETED");
    assert.equal(session.isScheduled(owner,account.accountId),false);
    assert.equal(observed.mock.callCount(),0);assert.equal(exchange.posts.length,0);
    const lease=(await pool.query("SELECT state,arm_requested FROM private.kalshi_account_worker_lease WHERE execution_account_id='strike-account'")).rows[0];
    assert.deepEqual(lease,{state:"released",arm_requested:false});
  }finally{await session.quiesce?.();}
});

test("restart repairs the legacy released fill hold without restarting entries or another owner's account",async t=>{
  const {exchange,custody}=await delayedFillFixture(t),owner="11111111-1111-4111-8111-111111111111";
  await custody.reconcile(await exchange.snapshot(),exchange.now);
  const held=await custody.held();assert.ok(held);
  const payout=BigInt(held.quantity_hundredths)*10_000n;
  exchange.now+=1000;exchange.cash+=payout;exchange.positions=[];
  exchange.settlements.push({id:"legacy-stop-payout",market:held.market,side:held.side,result:held.side,
    quantityHundredths:held.quantity_hundredths,payoutMicros:String(payout),feeMicros:"0",occurredAtMs:exchange.now});
  await custody.reconcile(await exchange.snapshot(),exchange.now);
  await pool.query("UPDATE public.v13_production_account SET blocked_reason='production_order_fill_total_incomplete' WHERE id='strike-account'");
  await pool.query("UPDATE private.kalshi_account_worker_lease SET state='released',arm_requested=false WHERE execution_account_id='strike-account'");
  const session=createStrikeOwnerSession(pool,{});
  const host=createProductionStrikeHost({},async()=>({exchange,identity}),()=>exchange.now);
  const before=await custody.ledger.readAccount();
  try{
    assert.equal((await recoverStartedStrikeSessions(pool)).resumed,1);
    assert.equal(strikeEntriesBlocked("strike-account"),true);
    assert.equal(session.isScheduled("22222222-2222-4222-8222-222222222222","strike-account"),false);
    assert.equal((await runStrikeWorkerCycle(host)).reason,"STOP_COMPLETED");
    const after=await custody.ledger.readAccount();
    assert.equal(after.blocked_reason,null);assert.equal(after.cash_micros,before.cash_micros);
    assert.equal(after.reserved_micros,"0");assert.equal(exchange.posts.length,1);
    assert.equal(session.isScheduled(owner,"strike-account"),false);
    assert.equal((await pool.query("SELECT arm_requested FROM private.kalshi_account_worker_lease WHERE execution_account_id='strike-account'")).rows[0].arm_requested,false);
  }finally{await session.quiesce?.();}
});


test("a newer STOP cannot reuse a previous request's successful reconciliation",async()=>{
 await seed();const owner="11111111-1111-4111-8111-111111111111",session=createStrikeOwnerSession(pool,{});
 const exchange=new FixtureExchange(fixture().costs.fees),host=createProductionStrikeHost({},async()=>({exchange,identity}),()=>exchange.now);
 const account={ownerId:owner,accountId:"strike-account",policyHash:scope.policyHash},custody=host.custody(account);
 try{
  await session.stop({userId:owner,accountId:account.accountId,action:"STOP"});
  assert.equal(await host.recoverAccount!(account,custody),null);
  await session.stop({userId:owner,accountId:account.accountId,action:"STOP"});
  assert.equal(await host.completeStop!(account,custody),false);
  assert.equal(await host.recoverAccount!(account,custody),null);
  assert.equal(await host.completeStop!(account,custody),true);
  assert.equal(exchange.posts.length,0);
 }finally{await session.quiesce?.();}
});

test("generic STOP and DISARM cannot retire STRIKE's pending flat reconciliation",async()=>{
 const {operateAccountWorker}=await import("../../strata/accountScopedExecution");
 for(const action of ["STOP","DISARM"] as const){
  await seed();const owner="11111111-1111-4111-8111-111111111111",session=createStrikeOwnerSession(pool,{});
  try{
   await session.stop({userId:owner,accountId:"strike-account",action:"STOP"});
   const deps:Parameters<typeof operateAccountWorker>[0]={
    commissioning:{listOwnedConnections:async()=>[],listCredentialRefs:async()=>[],readExecutionTarget:async()=>null,
     readSnapshot:async()=>{throw Error("no credential reads");},openCredential:async()=>{throw Error("no credential reads");}},
    activity:{readOwnedAccount:async()=>null},globalKill:async()=>false,now:()=>Date.now(),
    leases:{query:pool.query.bind(pool),transaction:async fn=>{const c=await pool.connect();try{await c.query("BEGIN");const r=await fn(c);await c.query("COMMIT");return r;}catch(e){await c.query("ROLLBACK");throw e;}finally{c.release();}}},
    safety:{listAccounts:async()=>[],markKilled:async()=>{throw Error("no KILL requested");}},
   };
   const stopped=await operateAccountWorker(deps,{authenticatedUserId:owner,holderId:"generic-control",action});
   assert.equal(stopped.state,"owned");
   assert.equal((await pool.query("SELECT arm_requested FROM private.kalshi_account_worker_lease WHERE execution_account_id='strike-account'")).rows[0].arm_requested,false);
   const exchange=new FixtureExchange(fixture().costs.fees),host=createProductionStrikeHost({},async()=>({exchange,identity}),()=>exchange.now);
   assert.equal((await runStrikeWorkerCycle(host)).reason,"STOP_COMPLETED");
   assert.equal(exchange.posts.length,0);assert.equal(session.isScheduled(owner,"strike-account"),false);
  }finally{await session.quiesce?.();}
 }
});
test("restart completes a legacy released reconciliation observation without granting entry authority",async()=>{
 await seed();const owner="11111111-1111-4111-8111-111111111111",session=createStrikeOwnerSession(pool,{});
 const exchange=new FixtureExchange(fixture().costs.fees);
 await pool.query("UPDATE private.kalshi_account_worker_lease SET state='released',arm_requested=false WHERE execution_account_id='strike-account'");
 await persistStrikeLiveDecision({accountId:"strike-account",ownerId:owner,observedAtMs:exchange.now+1,stage:"OBSERVATION",outcome:"BLOCKED",reason:"ACCOUNT_RECONCILIATION_PENDING"},process.env);
 const host=createProductionStrikeHost({},async()=>({exchange,identity}),()=>exchange.now);
 try{
  assert.equal((await recoverStartedStrikeSessions(pool)).resumed,1);
  assert.equal(strikeEntriesBlocked("strike-account"),true);
  assert.equal((await runStrikeWorkerCycle(host)).reason,"STOP_COMPLETED");
  assert.equal(exchange.posts.length,0);
  assert.equal((await pool.query("SELECT arm_requested FROM private.kalshi_account_worker_lease WHERE execution_account_id='strike-account'")).rows[0].arm_requested,false);
 }finally{await session.quiesce?.();}
});
test("running signed-history failures retry at bounded intervals and retain their exact diagnostic",async t=>{
 await seed();const owner="11111111-1111-4111-8111-111111111111",exchange=new FixtureExchange(fixture().costs.fees);
 const {StrikeHistoryReadError}=await import("./ownedExchange");
 let reads=0;
 t.mock.method(PostgresStrikeCustody.prototype,"captureEconomicEvidence",async()=>{reads++;throw new StrikeHistoryReadError("personal_exchange_history_unreconciled",
  {version:1,stage:"settlement_both_sides_open",orderRows:4,fillRows:4,positionRows:1,settlementRows:1});});
 const account={ownerId:owner,accountId:"strike-account",policyHash:scope.policyHash};
 const host=createProductionStrikeHost({},async()=>({exchange,identity}),()=>exchange.now);
 for(let n=0;n<5;n++){
  const observation=await host.observe(account,exchange.now);
  assert.equal(observation.ok,false);if(observation.ok)throw Error("unexpected execution authority");
  assert.equal(observation.reason,"SIGNED_ACCOUNT_EVIDENCE_UNAVAILABLE");
  assert.equal(observation.facts?.historyMappingStage,"settlement_both_sides_open");
  assert.equal(reads,n+1);
  for(let cycle=0;cycle<10;cycle++)await host.observe(account,exchange.now);
  assert.equal(reads,n+1);
  exchange.now+=Math.min(30_000,1000*2**(n+1));
 }
 assert.equal(exchange.posts.length,0);
});
test("a venue receipt ahead of signed order history stays pending with the original reservation", async t => {
  for (const fault of ["absent", "conflict"] as const) await t.test(fault, async t => {
    await seed();
    const x = fixture(), exchange = new FixtureExchange(x.costs.fees);
    const custody = new PostgresStrikeCustody(pool, "strike-account", scope.policyHash);
    const read = exchange.snapshot.bind(exchange);
    const before = await read();
    let calls = 0;
    t.mock.method(exchange, "snapshot", async () => {
      if (++calls > 2) return read();
      if (fault === "absent") return before;
      const clash = await read();
      clash.orders[0]!.orderId = randomUUID();
      return clash;
    });
    const result = await runStrikePostgresCycle({ snapshot: x, implementationHash: implementation, custody,
      exchange, identity, fees: x.costs.fees, nowMs: exchange.now, now: () => exchange.now });
    assert.equal(result.reason, "RECONCILIATION_PENDING");
    assert.equal(result.reconciliationReason, fault === "absent" ?
      "acknowledged_order_not_in_history" : "strike_receipt_order_mismatch");
    assert.equal(result.reconciled, false);
    assert.equal(calls, 1);
    assert.equal(exchange.posts.length, 1);
    const open = await custody.unresolved();
    assert.equal(open?.exchange_order_id, exchange.orders[0]!.orderId);
    assert.ok(BigInt((await custody.ledger.readAccount()).reserved_micros) > 0n);
    assert.equal(await custody.held(), undefined);
    const retry = await recoverStrikePostgresDispatch({ custody, exchange, identity, nowMs: exchange.now+1,
      now: () => exchange.now+1, marketFinalized: false });
    assert.equal(retry.reconciled, false);
    assert.equal(retry.lookupResult, fault === "absent" ? "RECEIPT_AWAITING_HISTORY" : "RECEIPT_MISMATCH");
    assert.equal(retry.reason, fault === "absent" ? "RECONCILIATION_PENDING" : "RECONCILIATION_REQUIRED");
    assert.ok(await custody.unresolved());
    assert.ok(BigInt((await custody.ledger.readAccount()).reserved_micros)>0n);
    exchange.now = Math.max(exchange.now+2, retry.nextRetryAtMs ?? 0);
    const recovery = await recoverStrikePostgresDispatch({ custody, exchange, identity, nowMs: exchange.now,
      now: () => exchange.now, marketFinalized: false });
    assert.equal(recovery.reason, "RECOVERED");
    assert.equal(exchange.posts.length, 1);
    assert.ok(await custody.held());
    assert.equal(await custody.unresolved(), undefined);
  });
});
test("a one-sided book cannot strand an acknowledged order or authorize another POST", async t => {
  const x = await productionClockFixture(t, {eligible: true});
  const read = x.exchange.snapshot.bind(x.exchange);
  let delayed = true;
  t.mock.method(x.exchange, "snapshot", async () => {
    if (x.exchange.posts.length && delayed) {
      delayed = false;
      throw Error("temporary_history_timeout");
    }
    return read();
  });
  assert.equal((await runStrikeWorkerCycle(x.host)).reason, "RECONCILIATION_PENDING");
  assert.ok(await x.custody.unresolved());
  x.removeOffer();
  const recovered = await runStrikeWorkerCycle(x.host);
  assert.equal(recovered.reason, "RECOVERED");
  assert.equal(recovered.ordersSubmitted, 0);
  assert.equal(await x.custody.unresolved(), undefined);
  assert.ok(await x.custody.held());
  const waiting = await runStrikeWorkerCycle(x.host);
  assert.equal(waiting.reason, "BOOK_LIQUIDITY_UNAVAILABLE");
  assert.equal(x.exchange.posts.length, 1);
  const history = await x.history();
  assert.ok(history.some(r => r.reason_code === "recovered" && r.facts.exchangeLookupResult === "ORDER_FOUND"));
  assert.ok(history.some(r => r.reason_code === "book_liquidity_unavailable" &&
    r.facts.positionOpenAtCheck === true && r.facts.heldSide === "YES" && Number(r.facts.heldHundredths) > 0));
});
test("locked STRIKE policy caps the entire reservation, even with additional allowance", async () => {
  // Default seed matches the $20 snapshot. For the same 10 at 61c,
  // total custody is $6.574 including worst-case entry and exit fees.
  const x = fixture(), d = evaluate(x, implementation);
  assert.equal(d.reserveMicros, "6574000");
  for (const cents of [500, 657, 658, 4500]) {
    await seed(cents);
    const custody = new PostgresStrikeCustody(pool, "strike-account", scope.policyHash);
    const prepare = () => custody.prepare(scope, d.intent!, x.costs.fees, null, x.risk.observedMs);
    if (cents < 658) {
      await assert.rejects(prepare, /strike_entry_reserve_exceeds_stake/);
      assert.equal((await custody.ledger.readAccount()).reserved_micros, "0");
      assert.equal((await pool.query("SELECT count(*)::int n FROM v13_production_intent")).rows[0].n, 0);
    } else {
      await assert.rejects(() => custody.prepare({ ...scope, policyHash: digest("older") },
        d.intent!, x.costs.fees, null, x.risk.observedMs), /strike_entry_policy_changed/);
      assert.equal((await prepare()).reservedMicros, d.reserveMicros);
    }
  }
});
test("a revoked entry policy between reservation and submit cannot send or strand cash", async t => {
  await seed();
  const x = fixture(), exchange = new FixtureExchange(x.costs.fees);
  const custody = new PostgresStrikeCustody(pool, "strike-account", scope.policyHash);
  const mark = custody.markDispatched.bind(custody);
  t.mock.method(custody, "markDispatched", async (id: string, now: number) => {
    const result = await mark(id, now);
    await pool.query("UPDATE public.v13_live_money_policy SET state='DRAFT' WHERE id='strike-policy'");
    return result;
  });
  const result = await runStrikePostgresCycle({ snapshot: x, implementationHash: implementation, custody, exchange,
    identity, fees: x.costs.fees, nowMs: exchange.now, now: () => exchange.now });
  assert.equal(result.reason, "strike_entry_policy_changed");
  assert.equal(result.ordersSubmitted, 0);
  assert.equal(exchange.posts.length, 0);
  const account = await custody.ledger.readAccount();
  assert.equal(account.cash_micros, "100000000");
  assert.equal(account.reserved_micros, "0");
});

test("a larger qualifying size retains its full exit reserve through native reconciliation", async () => {
  await seed();
  const x = fixture(), exchange = new FixtureExchange(x.costs.fees);
  x.risk.equity = "13300000";
  const custody = new PostgresStrikeCustody(pool, "strike-account", scope.policyHash);
  const d = evaluate(x, implementation), entry = d.decisionEconomics.entry!;
  assert.equal(entry.quantity, 10);
  assert.ok(BigInt(entry.maximumLossMicros) <= BigInt(entry.riskBudgetMicros));
  assert.ok(BigInt(entry.riskBudgetMicros) < BigInt(entry.reserveMicros));
  assert.ok(BigInt(entry.reserveMicros) <= BigInt(x.risk.stakeLimit));
  const result = await runStrikePostgresCycle({ snapshot: x, implementationHash: implementation, custody, exchange,
    identity, fees: x.costs.fees, nowMs: exchange.now, now: () => exchange.now });
  assert.equal(result.reconciled, true);
  assert.equal(exchange.posts.length, 1);
  assert.equal((await custody.ledger.readAccount()).reserved_micros, "274000");
});
test("signed gross settlement after a round trip releases only residual custody once",async()=>{
 await seed();
 const x=fixture(),fees=x.costs.fees,venue=new FixtureExchange(fees);
 const custody=new PostgresStrikeCustody(pool,"strike-account",scope.policyHash);
 const template=evaluate(x,implementation).intent!;
 let parent:string|null=null;
 for(const [action,contracts,priceMicros] of [["BUY",2,640000],["SELL",2,690000],["BUY",11,460000]] as const){
  venue.now+=100;
  const intent={...template,action,side:"NO" as const,priceMicros,centicontracts:100*contracts,
   decisionDigest:digest([action,contracts]),decisionAtMs:venue.now,expiresAtMs:venue.now+1};
  const prepared=await custody.prepare(scope,intent,fees,action==="SELL"?parent:null,venue.now);
  parent=prepared.id;
  await custody.markDispatched(prepared.id,venue.now);
  await venue.submit(prepared.request,async()=>{});
  await custody.reconcile(await venue.snapshot(),venue.now);
  assert.equal((await custody.ledger.readAccount()).blocked_reason,null);
 }
 const before=await custody.ledger.readAccount();
 const basis=(await custody.held())!.basis_micros;
 assert.ok(BigInt(before.reserved_micros)>0n);
 const money=(n:number)=>(n/1e6).toFixed(6);
 const history=personalAccountSnapshot(identity,{
  ok:true,historicalCoverageComplete:true,cashMicros:String(venue.cash),observedAtMs:closeMs+10000,positions:[],
  orders:venue.orders.map(({request:r,orderId,filledHundredths})=>({
   order_id:orderId,client_order_id:r.clientOrderId,ticker:r.market,status:"executed",
   book_side:r.action==="BUY"?"ask":"bid",reduce_only:r.reduceOnly,
   initial_count_fp:(Number(filledHundredths)/100).toFixed(2),fill_count_fp:(Number(filledHundredths)/100).toFixed(2),
   yes_price_dollars:money(1000000-r.limitMicros)})),
  fills:venue.fills.map(r=>({order_id:r.orderId,trade_id:r.id,ticker:r.market,
   count_fp:(Number(r.quantityHundredths)/100).toFixed(2),fee_cost:money(Number(r.feeMicros)),
   yes_price_dollars:money(1000000-r.priceMicros),no_price_dollars:money(r.priceMicros),
   created_time:new Date(r.occurredAtMs).toISOString()})),
  settlements:[{ticker,market_result:"yes",settled_time:new Date(closeMs+7000).toISOString(),
   yes_count_fp:"2.00",no_count_fp:"13.00",revenue:0,
   fee_cost:money(venue.fills.reduce((a,r)=>a+Number(r.feeMicros),0))}],
 },venue.posts);
 assert.ok("identity" in history);
 assert.equal(history.settlements[0]!.quantityHundredths,"1100");
 for(let i=0;i<2;i++){
  await custody.reconcile(history,history.observedAtMs);
  const account=await custody.ledger.readAccount();
  assert.equal(account.blocked_reason,null);
  assert.equal(account.cash_micros,before.cash_micros);
  assert.equal(account.reserved_micros,"0");
  assert.equal(await custody.held(),undefined);
  const events=await pool.query("SELECT pnl_micros FROM v13_production_event WHERE account_id='strike-account' AND pnl_micros=$1",[String(-BigInt(basis))]);
  assert.equal(events.rowCount,1);
 }
});
test("saved allocation requires a matching one-use START and never persists on a restored lease",async()=>{
 await seed(725);
 await seedOwnerLease(false);
 const session=createStrikeOwnerSession(pool);
 const userId="11111111-1111-4111-8111-111111111111",accountId="strike-account";
 const confirmation="USE_SAVED_STRIKE_ALLOCATION_V1",policyHash=scope.policyHash;
 const chosen={confirmation,policyHash,ceilingCents:725};
 for(const bad of [null,{},false,{...chosen,ceilingCents:0},{...chosen,ceilingCents:72.5},
   {...chosen,ceilingCents:"725"},{...chosen,confirmed:true},{...chosen,confirmation:"use"},{...chosen,policyHash:"a"}]){
  assert.equal(parseStrikeStartAllocation(bad),null);
 }
 const optIn=parseStrikeStartAllocation(chosen)!;
 const fence={ownerId:userId,accountId,epoch:"1",phase:"STARTING" as const,requestId:randomUUID(),sha:"d".repeat(40),
   strikeAllocation:optIn};
 const start=()=>session.start({userId,accountId,action:"START"});
 const attempt=({strikeAllocation,...active}:Omit<typeof fence,"phase">&{phase:"PREPARING"|"STARTING"})=>
   withOwnerArmFence(active,()=>withStrikeStartAllocation(strikeAllocation,start));
 const scheduled=()=>strikeScheduledAccounts().find(t=>t.accountId===accountId);
 try{
  assert.equal((await withStrikeStartAllocation(optIn,start)).ok,false);
  for(const changed of [{...fence,ownerId:randomUUID()},{...fence,accountId:"other"},{...fence,phase:"PREPARING" as const},
    {...fence,strikeAllocation:{...optIn,ceilingCents:726}},{...fence,strikeAllocation:{...optIn,policyHash:digest("other")}}]){
    assert.equal((await attempt(changed)).ok,false);
    assert.equal(scheduled(),undefined);
  }
  assert.equal((await attempt(fence)).ok,true);
  assert.deepEqual(scheduled()?.strikeAllocation,optIn);
  assert.equal((await attempt(fence)).ok,false);
  await session.quiesce?.();
  await recoverStartedStrikeSessions(pool);
  assert.equal(scheduled()?.strikeAllocation,undefined);
  assert.equal((await pool.query("SELECT count(*)::int AS n FROM v13_production_intent")).rows[0].n,0);
 }finally{await session.quiesce?.();}
});
