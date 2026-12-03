import assert from "node:assert/strict";
import { generateKeyPairSync, randomUUID, sign } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import { setTimeout as pause } from "node:timers/promises";
import type { Pool, PoolClient } from "@workspace/db";
import { canonical, digest } from "../v13-production/types";
import { HOLD_LEASE_SQL, KILL_LEASE_SQL } from "./accountScopedExecution";
import { createCoordinatedHeldHandoff, createIncumbentHeldDrain, type CoordinatedHeldRequest }
  from "./cooperativeHeldHandoff";
import { withPublicHeldReplacementFixture } from "./heldSupervisorDispatch.postgres.fixture";
import { cancelOwnerArmInTransaction } from "./ownerArmContext";
import { createProductionPersonalSession } from "./personalExecutionSupervisor";
import { lockStopAccount } from "./stopExposure";

function latch() {
  let open!: () => void;
  const wait = new Promise<void>(resolve => { open = resolve; });
  return { open, wait };
}

function loseCommitAck(db: Pool, kind: string, committed: boolean, cancelAfterAck?: () => void): Pool {
  return new Proxy(db, { get(target, property, receiver) {
    if (property === "query") return target.query.bind(target);
    if (property !== "connect") return Reflect.get(target, property, receiver);
    return async () => {
      const client = await db.connect();
      let matched = false;
      return new Proxy(client, { get(target, property) {
        if (property === "query") return async (sql: string, args?: unknown[]) => {
          if (sql.startsWith("INSERT INTO public.v13_production_observation") && args?.[2] === kind) matched = true;
          if (matched && sql === "COMMIT") {
            if (committed) {
              const result = await client.query(sql);
              if (cancelAfterAck) { cancelAfterAck(); return result; }
            }
            throw Error("synthetic_commit_ack_lost");
          }
          return client.query(sql, args);
        };
        const value: unknown = Reflect.get(target, property);
        return typeof value === "function" ? value.bind(target) : value;
      } }) satisfies PoolClient;
    };
  } });
}

test("serialized held handoff across independent native PostgreSQL pools", { timeout: 60_000 }, async t => {
  await withPublicHeldReplacementFixture({ holderId: "offline-coordinated-baseline", cooperativeFeeMode: "reviewed", expectedProtectivePosts: 2,
    async exercise({ db, owner, account, otherAccount, sha, material, transport, readState, exchange, signedPaths }) {
      const { rows } = await db.query(`SELECT 1 FROM information_schema.columns WHERE table_schema='public'
        AND table_name='v13_production_account' AND column_name='owner_control_epoch'`);
      if (!rows.length) await db.query(readFileSync("../../supabase/migrations/20261125205247_owner_arm_preparation.sql", "utf8"));
      const NativePool = db.constructor as new(config: { connectionString: string; max: number }) => Pool;
      // The shared fixture validates this URL against the disposable runner's isolated cluster.
      const successorDb = new NativePool({ connectionString: process.env.V13_DISPOSABLE_DATABASE_URL!, max: 3 });
      const coordinator = generateKeyPairSync("ed25519");
      const incumbent = createCoordinatedHeldHandoff(db, coordinator.publicKey, transport);
      const staging = { transport, coordinatorPublicKey: coordinator.publicKey };
      const successor = createProductionPersonalSession(successorDb, { cooperativeHeldHandoffStaging: staging });
      const destinationId = successor.heldHandoffDestinationId!;
      const { rows: [backends] } = await db.query("SELECT pg_backend_pid() AS pid");
      assert.notEqual((await successorDb.query("SELECT pg_backend_pid() AS pid")).rows[0]!.pid, backends!.pid);
      assert.notEqual(destinationId, incumbent.destinationId);
      const foreign = async () => (await db.query(
        "SELECT to_jsonb(a) AS account FROM public.v13_production_account a WHERE id=$1", [otherAccount])).rows[0];
      const otherBefore = await foreign();
      const otherOwner = otherBefore!.account.owner_user_id;
      assert.notEqual(otherOwner, owner);
      const authorization = (request: CoordinatedHeldRequest) => ({ request, signature: sign(null,
        Buffer.from(canonical(["STRATA_COORDINATED_HELD_HANDOFF_V1", request])), coordinator.privateKey).toString("base64url") });
      const prepare = async (destination: string, operationId = randomUUID()) => {
        const gate = createIncumbentHeldDrain();
        const { rows } = await db.query(`UPDATE private.kalshi_account_worker_lease SET holder_id=$2,
          fencing_token=fencing_token+1,state='owned',released_at=NULL,account_kill=false,arm_requested=true,
          heartbeat_at=clock_timestamp() WHERE execution_account_id=$1 RETURNING fencing_token::text`, [account, gate.holderId]);
        const request: CoordinatedHeldRequest = { version: 1, operationId, ownerId: owner, accountId: account,
          releaseSha: sha, incumbentHolderId: gate.holderId, fencingToken: rows[0]!.fencing_token,
          destinationId: destination, expiresAtMs: Date.now() + 30_000 };
        return { gate, request, lease: { ownerId: owner, accountId: account, releaseSha: sha,
          fencingToken: Number(request.fencingToken) } };
      };
      const observation = async (id: string) => (await db.query(
        "SELECT kind,payload,digest FROM public.v13_production_observation WHERE account_id=$1 AND id=$2", [account, id])).rows[0];
      const leaseRow = async () => (await db.query(`SELECT holder_id,fencing_token::text,arm_requested,account_kill,state,
        xmin::text AS version FROM private.kalshi_account_worker_lease WHERE execution_account_id=$1`, [account])).rows[0]!;
      const serialized = async (destination: string) => {
        const { gate, request, lease } = await prepare(destination);
        const drained = await incumbent.drain(authorization(request), gate, lease, () => true, () => {});
        assert.equal(drained.status, "DRAINED");
        return drained.serializedReceipt;
      };
      const refused = { status: "REFUSED" };
      try {
        await t.test("a drain with no successor retains the exact disarmed incumbent lease", async () => {
          const { gate, request, lease } = await prepare(randomUUID());
          const drained = await incumbent.drain(authorization(request), gate, lease, () => true, () => {});
          assert.equal(drained.status, "DRAINED");
          const receipt = JSON.parse(drained.serializedReceipt);
          const audit = await observation(`held-drain:${request.operationId}`);
          assert.equal(audit?.digest, digest(audit?.payload));
          assert.equal(audit?.payload.receiptDigest, digest(receipt));
          assert.deepEqual(await leaseRow(), {holder_id:gate.holderId, fencing_token:request.fencingToken,
            arm_requested:false, account_kill:false, state:"owned", version:receipt.payload.scope.leaseVersion});
          assert.equal(await observation(`held-claim:${request.operationId}`), undefined);
          assert.equal(await observation(receipt.payload.id), undefined);
          await assert.rejects(gate.run(async () => assert.fail("drained gate reopened")), /admission_closed/);
          assert.equal(exchange.summary().posts, 0);
        });

        await t.test("an unacknowledged drain cannot emit or replay a receipt", async () => {
          const { gate, request, lease } = await prepare(destinationId);
          const ambiguous = createCoordinatedHeldHandoff(loseCommitAck(db, "COOPERATIVE_HELD_COORDINATED_DRAIN", true),
            coordinator.publicKey, transport);
          const drained = await ambiguous.drain(authorization(request), gate, lease, () => true, () => {});
          assert.equal(drained.status, "COMMIT_UNKNOWN");
          assert.equal((await observation(drained.observationId))?.kind, "COOPERATIVE_HELD_COORDINATED_DRAIN");
          assert.deepEqual(await incumbent.drain(authorization(request), gate, lease, () => true, () => {}), refused);
        });

        for (const [kind, committed] of [["COOPERATIVE_HELD_COORDINATED_CLAIM", false],
          ["COOPERATIVE_HELD_LEASE_HANDOFF", true]] as const) {
          await t.test(`unacknowledged ${kind} fails closed after replay and restart`, async () => {
            const ambiguous = createCoordinatedHeldHandoff(loseCommitAck(successorDb, kind, committed), coordinator.publicKey, transport);
            const receipt = await serialized(ambiguous.destinationId);
            const result = await ambiguous.accept(receipt, async () => material, () => true);
            assert.equal(result.status, "COMMIT_UNKNOWN");
            assert.equal((await observation(result.observationId))?.kind, committed ? kind : undefined);
            const { payload } = JSON.parse(receipt);
            const drain = await observation(`held-drain:${payload.authorization.request.operationId}`);
            const claim = await observation(`held-claim:${payload.authorization.request.operationId}`);
            const transfer = await observation(payload.id);
            assert.equal(drain?.digest, digest(drain?.payload));
            if (committed) {
              assert.equal(claim?.digest, drain?.digest);
              assert.equal(transfer?.digest, digest(transfer?.payload));
              assert.deepEqual(transfer?.payload.coordination, drain?.payload);
              assert.deepEqual(await leaseRow(), {holder_id:transfer!.payload.nextHolder,
                fencing_token:transfer!.payload.nextToken, arm_requested:false, account_kill:false,
                state:"owned", version:transfer!.payload.nextLeaseVersion});
            } else {
              assert.equal(claim, undefined);
              assert.equal(transfer, undefined);
              assert.deepEqual(await leaseRow(), {holder_id:payload.holderId,
                fencing_token:payload.scope.fencingToken, arm_requested:false, account_kill:false,
                state:"owned", version:payload.scope.leaseVersion});
            }
            assert.deepEqual(await ambiguous.accept(receipt, async () => assert.fail("replayed signer load"), () => true), refused);
            assert.deepEqual(await successor.acceptCoordinatedHeld(receipt), refused);
            assert.equal(exchange.summary().posts, 0);
          });
        }

        await t.test("a failed signer after claim leaves sealed incumbent custody and no transfer", async () => {
          const receipt = await serialized(destinationId);
          const before = await leaseRow();
          const beforeReads = signedPaths.length;
          const { payload } = JSON.parse(receipt);
          await db.query("UPDATE vault.decrypted_secrets SET decrypted_secret='{}' WHERE id=$1", [payload.scope.vaultSecretId]);
          try {
            assert.deepEqual(await successor.acceptCoordinatedHeld(receipt), refused);
            const drain = await observation(`held-drain:${payload.authorization.request.operationId}`);
            const claim = await observation(`held-claim:${payload.authorization.request.operationId}`);
            assert.equal(claim?.digest, drain?.digest);
            assert.equal(claim?.digest, digest(claim?.payload));
            assert.equal(await observation(payload.id), undefined);
            assert.deepEqual(await leaseRow(), before);
            assert.equal(signedPaths.length, beforeReads);
            assert.equal(successor.isScheduled(owner, account), false);
          } finally {
            await db.query("UPDATE vault.decrypted_secrets SET decrypted_secret=$2 WHERE id=$1",
              [payload.scope.vaultSecretId, JSON.stringify({api_key_id:material.keyId,private_key:material.privateKey})]);
          }
        });

        await t.test("cancellation after acknowledged drain reports the durable audit without releasing a receipt", async () => {
          const { gate, request, lease } = await prepare(destinationId);
          let permitted = true;
          const interrupted = createCoordinatedHeldHandoff(loseCommitAck(db,
            "COOPERATIVE_HELD_COORDINATED_DRAIN", true, () => { permitted = false; }),
            coordinator.publicKey, transport);
          const result = await interrupted.drain(authorization(request), gate, lease, () => permitted, () => {});
          assert.equal(result.status, "COMMITTED_CANCELLED");
          assert.equal(result.observationId, `held-drain:${request.operationId}`);
          assert.equal((await observation(result.observationId))?.kind, "COOPERATIVE_HELD_COORDINATED_DRAIN");
          assert.equal(exchange.summary().posts, 0);
        });

        await t.test("cancellation after acknowledged lease transfer never hides the new generation or schedules", async () => {
          let permitted = true;
          const interrupted = createCoordinatedHeldHandoff(loseCommitAck(successorDb,
            "COOPERATIVE_HELD_LEASE_HANDOFF", true, () => { permitted = false; }),
            coordinator.publicKey, transport);
          const receipt = await serialized(interrupted.destinationId);
          const result = await interrupted.accept(receipt, async () => material, () => permitted);
          assert.equal(result.status, "COMMITTED_CANCELLED");
          assert.equal((await observation(result.observationId))?.kind, "COOPERATIVE_HELD_LEASE_HANDOFF");
          assert.equal(exchange.summary().posts, 0);
          assert.deepEqual(await interrupted.accept(receipt, async () => assert.fail("replayed signer load"), () => true), refused);
        });

        for (const action of ["STOP", "KILL"] as const) {
          await t.test(`${action} from the other pool wins while the successor reads`, async () => {
            const signedRead = latch(), proceed = latch();
            const candidate = createCoordinatedHeldHandoff(successorDb, coordinator.publicKey, async (input, init) => {
              signedRead.open();
              await proceed.wait;
              return transport(input, init);
            });
            const receipt = await serialized(candidate.destinationId);
            const attempt = candidate.accept(receipt, async () => material, () => true);
            try {
              await Promise.race([signedRead.wait, attempt.then(() => assert.fail("successor never reached signed reads"))]);
              const tx = await db.connect();
              try {
                await tx.query("BEGIN");
                await lockStopAccount(tx, owner, account);
                await cancelOwnerArmInTransaction(tx, owner);
                await tx.query(action === "STOP" ? HOLD_LEASE_SQL : KILL_LEASE_SQL,
                  action === "STOP" ? [account, owner] : [account, owner, new Date().toISOString()]);
                await tx.query("COMMIT");
              } finally { await tx.query("ROLLBACK"); tx.release(); }
            } finally { proceed.open(); await attempt; }
            assert.deepEqual(await attempt, refused);
            assert.equal(exchange.summary().posts, 0);
          });
        }

        for (const { action, failDisarm } of [
          { action: "STOP", failDisarm: false },
          { action: "KILL", failDisarm: false },
          { action: "STOP", failDisarm: true },
        ] as const) {
          await t.test(`${action} fences its stalled bootstrap proof, durable failure=${failDisarm}`, async () => {
            const reached = latch(), releaseRead = latch();
            let balanceReads = 0;
            let stalledSignal: AbortSignal | null | undefined;
            let refuseDb = false;
            const openingDb = new Proxy(successorDb, { get(target, property, receiver) {
              if (property === "query") return target.query.bind(target);
              if (property === "connect") return async () => {
                if (refuseDb) throw Error("synthetic_stop_connection_failure");
                return target.connect();
              };
              return Reflect.get(target, property, receiver);
            } });
            const opening = createProductionPersonalSession(openingDb, { cooperativeHeldHandoffStaging: {
              coordinatorPublicKey: coordinator.publicKey,
              async transport(input, init) {
                const response = await transport(input, init);
                // The second signed balance read proves bootstrap. Recurring
                // reconciliation begins only at the fenced first callback.
                if (new URL(String(input)).pathname.endsWith("/portfolio/balance") && ++balanceReads === 2) {
                  stalledSignal = init?.signal;
                  reached.open();
                  // Simulate a signed transport that ignores its AbortSignal.
                  await releaseRead.wait;
                }
                return response;
              },
            } });
            const receipt = await serialized(opening.heldHandoffDestinationId!);
            const { payload } = JSON.parse(receipt);
            const attempt = opening.acceptCoordinatedHeld(receipt);
            try {
              await Promise.race([reached.wait, attempt.then(result => assert.fail(JSON.stringify(result)))]);
              const before = await leaseRow();
              assert.notEqual(before.holder_id, payload.holderId);
              assert.equal(before.arm_requested, false);
              assert.deepEqual(await opening.stop({userId:otherOwner, accountId:account, action}),
                {workerStopped:false, managingExposure:false});
              assert.deepEqual(await leaseRow(), before);
              assert.equal(stalledSignal?.aborted, false);
              refuseDb = failDisarm;
              const control = action === "STOP"
                ? opening.stop({userId:owner, accountId:account, action})
                : opening.stopOwner(owner, action);
              assert.deepEqual(await Promise.race([control, pause(2_000, undefined, {ref:false})
                .then(() => assert.fail("control waited for the signed read"))]),
              {workerStopped:!failDisarm, managingExposure:false});
              assert.equal(stalledSignal?.aborted, true);
              assert.equal(opening.isScheduled(owner, account), false);
              const after = await leaseRow();
              if (failDisarm) assert.deepEqual(after, before);
              else {
                assert.notEqual(after.version, before.version);
                assert.deepEqual([after.holder_id, after.arm_requested], [before.holder_id, false]);
                assert.deepEqual([after.state, after.account_kill, after.fencing_token], action === "STOP"
                  ? ["owned", false, before.fencing_token] : ["killed", true, String(BigInt(before.fencing_token) + 1n)]);
              }
              assert.deepEqual(await opening.start({userId:owner, accountId:account, action:"START"}),
                {ok:false, reason:"held_handoff_worker_control_in_progress", workerStarted:false});
              refuseDb = false;
              releaseRead.open();
              assert.deepEqual(await attempt, {status:"COMMITTED", observationId:payload.id,
                start:{ok:false, reason:"held_bootstrap_cancelled", workerStarted:false}});
              assert.deepEqual(await leaseRow(), after, "late signed data must not change the lease");
              assert.equal(opening.isScheduled(owner, account), false);
              assert.equal(exchange.summary().posts, 0);
              assert.deepEqual(await foreign(), otherBefore);
            } finally {
              refuseDb = false;
              releaseRead.open();
              await attempt;
              if (opening.isScheduled(owner, account)) await opening.stop({userId:owner, accountId:account, action:"KILL"});
              await opening.quiesce?.();
            }
          });
        }

        await t.test("a signed drain transfers exactly once, closes held-only and retires flat", async () => {
          const { gate, request, lease } = await prepare(destinationId);
          for (const changed of [{ ownerId: randomUUID() }, { accountId: otherAccount },
            { fencingToken: String(lease.fencingToken + 1) }, { releaseSha: "b".repeat(40) }]) {
            assert.deepEqual(await incumbent.drain(authorization({ ...request, ...changed }), gate, lease, () => true,
              () => assert.fail("unauthorized drain stopped admission")), refused);
          }
          const callback = latch(), schedulingStopped = latch();
          const admitted = gate.run(() => callback.wait);
          const draining = incumbent.drain(authorization(request), gate, lease, () => true, schedulingStopped.open);
          try {
            await Promise.race([schedulingStopped.wait, draining.then(() => assert.fail("drain finished during a callback"))]);
            await assert.rejects(gate.run(async () => assert.fail("sealed gate admitted a callback")), /admission_closed/);
            assert.equal(await observation(`held-drain:${request.operationId}`), undefined);
          } finally { callback.open(); await admitted; }
          const drained = await draining;
          assert.equal(drained.status, "DRAINED");
          const receipt = drained.serializedReceipt;
          assert.equal(((await readState()).lease as { arm_requested: boolean }).arm_requested, false);
          assert.deepEqual(await incumbent.drain(authorization(request), gate, lease, () => true, () => {}), refused);
          const wire = JSON.parse(receipt);
          assert.deepEqual(wire.payload.authorization, authorization(request));
          assert(!receipt.includes(material.keyId) && !receipt.includes("PRIVATE KEY"));
          const wrongDestination = createProductionPersonalSession(successorDb, { cooperativeHeldHandoffStaging: staging });
          const defaultOff = createProductionPersonalSession(successorDb);
          const before = signedPaths.length;
          assert.deepEqual(await wrongDestination.acceptCoordinatedHeld(receipt), refused);
          assert.deepEqual(await defaultOff.acceptCoordinatedHeld(receipt), refused);
          assert.deepEqual(await successor.acceptCoordinatedHeld(JSON.stringify({ ...wire, payload: {
            ...wire.payload, scope: { ...wire.payload.scope, accountId: otherAccount },
          } })), refused);
          try {
            process.env.STRATA_PUBLIC_SELF_SERVICE_QUALIFIED_SHA = "b".repeat(40);
            assert.deepEqual(await successor.acceptCoordinatedHeld(receipt), refused);
          } finally { process.env.STRATA_PUBLIC_SELF_SERVICE_QUALIFIED_SHA = sha; }
          assert.equal(signedPaths.length, before);
          const results = await Promise.all([successor.acceptCoordinatedHeld(receipt), successor.acceptCoordinatedHeld(receipt)]);
          const transferred = results.find(result => result.status === "COMMITTED");
          assert(transferred?.start.workerStarted, JSON.stringify(results));
          assert.equal(results.filter(result => result.status === "REFUSED").length, 1);
          assert.ok(signedPaths.length >= before + 14, "fresh signed reads on both sides of transfer COMMIT");
          const audit = await observation(transferred.observationId);
          assert.deepEqual(audit?.payload.coordination.request, request);
          assert.equal(audit?.payload.nextToken, String(lease.fencingToken + 1));
          assert.deepEqual(await successor.acceptCoordinatedHeld(receipt), refused);
          const deadline = Date.now() + 20_000;
          while (successor.isScheduled(owner, account) && Date.now() < deadline) await pause(25);
          assert.equal(successor.isScheduled(owner, account), false);
          assert.deepEqual(exchange.summary().submitted.map(({ count, filled }) => [count, filled]), [[300, 100], [200, 200]]);
          assert.equal(exchange.summary().quantity, 0);
          const final = await readState();
          const retired = final.lease as { state: string; arm_requested: boolean };
          assert.deepEqual([retired.state, retired.arm_requested], ["released", false]);
          const closed = final.account as { reserved_micros: number; cash_micros: number; blocked_reason: unknown };
          assert.deepEqual([closed.reserved_micros, closed.cash_micros, closed.blocked_reason], [0, 24_900_000, null]);
          const intents = final.intents as { kind: string; request: { action: string; reduceOnly: boolean } }[];
          assert.equal(intents.length, 3);
          const entries = intents.filter(intent=>intent.kind==="ENTRY");
          const exits = intents.filter(intent=>intent.kind==="EXIT");
          assert.equal(entries.length,1);
          assert.equal(entries[0]!.request.action,"BUY");
          assert.equal(exits.length,2);
          assert(exits.every(intent => intent.request.action === "SELL" && intent.request.reduceOnly));
          assert.deepEqual(await foreign(), otherBefore);
        });
      } finally {
        if (successor.isScheduled(owner, account)) await successor.stop({ userId: owner, accountId: account, action: "KILL" });
        await successor.quiesce?.();
        await successorDb.end();
      }
    },
  });
});
