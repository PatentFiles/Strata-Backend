import assert from "node:assert/strict";
import type {Pool} from "pg";
import type {ProductionLedger} from "../v13-production/ledger";
import {ProductionExecutor} from "../v13-production/executor";
import {digest, type Exchange, type Snapshot} from "../v13-production/types";
import {readRecrossProducerWitness} from "../v13-production/directEntrySource";

export type PreparedCheckpoint = {
  pid: number; id: string; sourceId: string; feeMode: "reviewed" | "durable";
  preparedDigest: string; originalDigest: string; cash: string; reservedBefore: string; amount: string;
};

type SourceRow = {
  id: string; account_id: string; owner_user_id: string; market: string; original_intent_id: string;
  body_digest: string; body: {originalOldestAtMs: number; producerObservationId: string};
};

/** Third process. No prior producer, BRTI socket, in-memory receipt or dispatch
 * capability. Use the normal executor reconciliation with fresh signed mock GETs. */
export async function recoverCommittedReservation(
  db: Pool, ledger: ProductionLedger, source: SourceRow, checkpoint: PreparedCheckpoint,
  freshSnapshot: () => Promise<Snapshot>,
) {
  assert.notEqual(process.pid, checkpoint.pid);
  assert.equal(source.id, checkpoint.sourceId);
  assert.equal(source.body_digest, digest(source.body));
  assert.equal(checkpoint.feeMode, process.env.STRATA_OFFLINE_BUFFER_CASE?.split("/")[0]);
  assert.equal(checkpoint.reservedBefore, "0");
  assert.ok(BigInt(checkpoint.amount) > 0n && BigInt(checkpoint.amount) <= 15_000_000n);
  assert.equal(readRecrossProducerWitness({...source.body,kind:"V2_RECROSS_READ_ONLY"}),null);
  const account = source.account_id;
  const original = async () => (await db.query(
    "SELECT * FROM public.v13_production_intent WHERE account_id=$1 AND id=$2",
    [account, source.original_intent_id])).rows[0];
  const state = async () => {
    const {rows} = await db.query(`SELECT i.*,p.quantity_hundredths,p.basis_micros
      FROM public.v13_production_intent i JOIN public.v13_production_position p ON p.id=i.id
        AND p.account_id=i.account_id AND p.market=i.market AND p.side=i.side
      WHERE i.account_id=$1 AND i.market=$2 AND i.recross_v2_source_id IS NOT NULL`, [account,source.market]);
    assert.equal(rows.length,1);
    const row = rows[0];
    assert.equal(row.id,checkpoint.id);
    assert.equal(row.recross_v2_source_id,source.id);
    assert.equal(row.recross_v2_original_intent_id,source.original_intent_id);
    assert.equal(row.decision.executionAuthority,"NONE");
    assert.equal(row.decision.rehearsalLifecycle,"PREPARED_NO_WIRE");
    assert.equal(row.decision.source.original_oldest_ms,source.body.originalOldestAtMs);
    assert.equal(row.decision.source.id,source.body.producerObservationId);
    assert.equal(row.decision.configuredStakeCents,1500);
    assert.equal(row.decision.policy.capitalLimitCents,4500);
    assert.equal(row.decision.policy.maxEntryAllInCents,1500);
    assert.equal(row.request.limitMicros,460000);
    assert.equal(row.client_order_id,"no-wire-v2-"+row.id);
    assert.equal(row.dispatch_at,null);
    assert.equal(row.exchange_order_id,null);
    assert.equal(row.filled_hundredths,"0");
    assert.equal(row.quantity_hundredths,"0");
    assert.equal(row.basis_micros,"0");
    const current = await ledger.readAccount();
    assert.equal(current.cash_micros,checkpoint.cash);
    assert.equal(current.reserved_micros,row.reserved_micros);
    assert.equal(current.blocked_reason,null);
    assert.equal((current.owner_held_policy as {name:string}).name,"HOLD_TO_SETTLEMENT_V1");
    return row;
  };
  const audit = async () => (await db.query(`SELECT kind,payload FROM public.v13_production_observation
    WHERE account_id=$1 AND payload->>'id'=$2
      AND kind IN ('PROVEN_NOT_POSTED','POST_ATTEMPT','POST_UNCERTAIN','POST_ACK')`,[account,checkpoint.id])).rows;
  const zero = await original();
  assert.equal(digest(zero),checkpoint.originalDigest);
  assert.equal(zero.state,"TERMINAL");
  assert.ok(zero.terminal && zero.exchange_order_id);
  assert.equal(zero.filled_hundredths,"0");
  assert.notEqual(zero.direct_source_id, source.body.producerObservationId);
  const row = await state();
  assert.equal(digest(row),checkpoint.preparedDigest);
  assert.equal(row.state,"PREPARED");
  assert.equal(row.terminal,false);
  assert.equal(row.reserved_micros,checkpoint.amount);
  assert.deepEqual(await audit(),[]);
  const sourceAt = Date.parse(row.decision.source.evaluated_at);
  const lifetime = row.decision.policy.maxQuoteAgeMs;
  assert.equal(lifetime,5000);
  const expires = sourceAt + lifetime;
  let unavailable = false, wireAttempts = 0;
  const snapshots: Snapshot[] = [];
  const denyWire = async (): Promise<never> => { wireAttempts++; throw Error("restart_no_wire"); };
  const exchange: Exchange = {
    mode:"LIVE", submit:denyWire, cancel:denyWire, market:denyWire,
    snapshot: async identity => {
      if (unavailable) throw Error("mock_signed_history_unavailable");
      const snapshot = await freshSnapshot();
      assert.deepEqual(identity,snapshot.identity);
      assert.ok(snapshot.authenticated && snapshot.complete && snapshot.cashExact);
      assert.equal(snapshot.positions.length,0);
      assert.ok(snapshot.orders.every(o=>o.terminal));
      const orders = snapshot.orders.filter(o=>o.orderId===zero.exchange_order_id);
      assert.equal(orders.length,1);
      assert.equal(orders[0]!.filledHundredths,"0");
      assert.equal(orders[0]!.request.clientOrderId,zero.client_order_id);
      assert.ok(!snapshot.fills.some(f=>f.orderId===zero.exchange_order_id));
      snapshots.push(snapshot);
      return snapshot;
    },
  };
  const executor = new ProductionExecutor(ledger,exchange,Date.now);
  executor.accountOwnerUserId = source.owner_user_id;
  await executor.dispatch(row.id);
  await executor.reconcile();
  assert.ok(snapshots[0]!.observedAtMs <= expires,"first restart poll must precede the original deadline");
  assert.equal(digest(await state()),checkpoint.preparedDigest);
  assert.deepEqual(await audit(),[]);

  // Wall time alone cannot release the reservation. Losing the signed history
  // after expiry must still leave every microdollar reserved.
  await new Promise(resolve=>setTimeout(resolve,Math.max(0,expires-Date.now()+50)));
  unavailable = true;
  await assert.rejects(executor.reconcile(), /mock_signed_history_unavailable/);
  assert.equal(digest(await state()),checkpoint.preparedDigest);
  assert.deepEqual(await audit(),[]);
  unavailable = false;
  await executor.reconcile();
  const proof = snapshots[1]!;
  assert.ok(proof.observedAtMs > expires);
  const blocked = await state();
  assert.deepEqual(blocked,{...row,state:"BLOCKED",terminal:true,reserved_micros:"0"});
  const events = await audit();
  assert.deepEqual(events,[{kind:"PROVEN_NOT_POSTED",payload:{
    id:row.id,reason:"production_prepared_entry_expired",sourceAtMs:sourceAt,
    maxQuoteAgeMs:lifetime,evidenceObservedAtMs:proof.observedAtMs,
  }}]);
  const signed = await db.query(`SELECT 1 FROM public.v13_production_observation
    WHERE account_id=$1 AND kind='RECONCILIATION' AND payload->>'fullSnapshotDigest'=$2`,[account,digest(proof)]);
  assert.equal(signed.rowCount,1);

  await executor.dispatch(row.id);
  await executor.reconcile();
  assert.equal(wireAttempts,0);
  assert.deepEqual(await state(),blocked);
  assert.deepEqual(await audit(),events);
  assert.equal(digest(await original()),checkpoint.originalDigest);
  console.log("STRATA_V2_POST_COMMIT_RECOVERY_PASS", JSON.stringify({
    feeMode:checkpoint.feeMode, differentProcess:true, reservedMicros:checkpoint.amount, earlyRelease:false,
    missingSignedHistoryHeld:true, releases:events.length, reservedAfter:blocked.reserved_micros,
    originalUnchanged:true, cashUnchanged:true, wireAttempts,realOrders:0,executionAuthority:"NONE",
  }));
}
