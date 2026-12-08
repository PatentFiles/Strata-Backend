import {observeClaimedCustody} from "./fixtures/retainedHeldCustody.fixture";
import assert from "node:assert/strict";
import { AsyncLocalStorage } from "node:async_hooks";
import { generateKeyPairSync, randomUUID, sign } from "node:crypto";
import test from "node:test";
import { setTimeout as pause } from "node:timers/promises";
import type { Pool, PoolClient } from "@workspace/db";
import { canonical, digest } from "../v13-production/types";
import type { CoordinatedHeldReclaimAuthorization, CoordinatedHeldRequest } from "./cooperativeHeldHandoff";
import { withPublicHeldReplacementFixture } from "./heldSupervisorDispatch.postgres.fixture";
import { createProductionPersonalSession } from "./personalExecutionSupervisor";

function latch() {
  let open!: () => void;
  const wait = new Promise<void>(resolve => { open = resolve; });
  return { open, wait };
}

function intercept(db: Pool, query: (client: PoolClient, sql: string, args?: unknown[]) => unknown): Pool {
  return new Proxy(db, { get(target, property, receiver) {
    if (property === "query") return target.query.bind(target);
    if (property !== "connect") return Reflect.get(target, property, receiver);
    return async () => {
      const client = await db.connect();
      return new Proxy(client, { get(target, property) {
        if (property === "query") return (sql: string, args?: unknown[]) => query(client, sql, args);
        const value: unknown = Reflect.get(target, property);
        return typeof value === "function" ? value.bind(target) : value;
      } });
    };
  } });
}

const testCase = process.env.V13_COORDINATED_RECLAIM_CASE ?? "reviewed";
const expiredClaim = testCase.startsWith("expired-claim-");
const scenario = expiredClaim ? testCase.slice("expired-claim-".length) : testCase;
assert(["reviewed", "durable", "stop", "kill", "unknown", "rolled-back"].includes(scenario) ||
  (expiredClaim ? ["missing", "transferred"].includes(scenario) : scenario === "claim"));
const expectsCustody = ["reviewed", "durable", "claim"].includes(scenario);
const reclaimKind = "COOPERATIVE_HELD_COORDINATED_RECLAIM";
const refused = { status: "REFUSED" };

test(`native staging supervisor restores acknowledged held custody (${testCase})`, { timeout: 60_000 }, async t => {
  let restoreStartupTimer: () => void = () => {};
  const originalSetTimeout = globalThis.setTimeout;
  const coordinator = generateKeyPairSync("ed25519");
  const signed = <T>(purpose: string, request: T) => ({ request,
    signature: sign(null, Buffer.from(canonical([purpose, request])), coordinator.privateKey).toString("base64url") });
  const ownerRead = latch(), continueOwner = latch();
  const reclaimPrepared = latch(), claimLockIssued = latch();
  const destinationClock = new AsyncLocalStorage<number>();
  const realNow = Date.now;
  if (expiredClaim && expectsCustody) t.mock.method(Date, "now", () => destinationClock.getStore() ?? realNow());
  let holdOwnerProof = false;
  const attemptedCommit = new WeakSet<PoolClient>();
  try {
    await withPublicHeldReplacementFixture({
      holderId: "offline-coordinated-reclaim-baseline",
      cooperativeFeeMode: scenario === "durable" ? "durable" : "reviewed",
      expectedProtectivePosts: 0,
      createIncumbent(db, transport, kalshiGet) {
        // Pause initial recurring work while the fixture seeds its acknowledged
        // BUY. Reset immediately after the real supervisor drains that worker.
        const startupTimer = t.mock.method(globalThis, "setTimeout", (callback: (...values: unknown[]) => void, delay?: number, ...args: unknown[]) =>
          originalSetTimeout(callback, typeof callback === "function" && callback.name === "loop" && delay === 0 ? 60_000 : delay, ...args));
        restoreStartupTimer = () => { startupTimer.mock.restore(); restoreStartupTimer = () => {}; };
        const incumbentDb = intercept(db, async (client, sql, args) => {
          if (sql.startsWith("INSERT INTO public.v13_production_observation") && args?.[2] === reclaimKind) {
            attemptedCommit.add(client);
            if (scenario === "durable") {
              const inserted = await client.query(sql, args);
              reclaimPrepared.open();
              await claimLockIssued.wait;
              return inserted;
            }
          }
          if (sql === "COMMIT" && attemptedCommit.has(client) && ["unknown", "rolled-back"].includes(scenario)) {
            if (scenario === "unknown") await client.query(sql);
            throw Error("synthetic_reclaim_commit_ack_lost");
          }
          return client.query(sql, args);
        });
        return createProductionPersonalSession(incumbentDb, { kalshiGet, cooperativeHeldHandoffStaging: {
          coordinatorPublicKey: coordinator.publicKey,
          async transport(input, init) {
            if (holdOwnerProof && new URL(String(input)).pathname.endsWith("/portfolio/balance")) {
              holdOwnerProof = false;
              ownerRead.open();
              await continueOwner.wait;
            }
            return transport(input, init);
          },
        } });
      },
      async exercise({ db, owner, account, otherAccount, sha, incumbent, transport, exchange, readState, material }) {
        assert(incumbent);
        const NativePool = db.constructor as new(config: { connectionString: string; max: number }) => Pool;
        const destinationDb = new NativePool({ connectionString: process.env.V13_DISPOSABLE_DATABASE_URL!, max: 3 });
        const claimReady = latch(), continueClaim = latch(), bootstrapReady = latch(), continueBootstrap = latch();
        let destinationAccountLocks = 0;
        const destinationClocks: {at: number; afterHandoffWrite: boolean; locks: number}[] = [];
        let handoffWritten = false;
        let destinationBalanceReads = 0;
        const claimDb = intercept(destinationDb, (client, sql, args) => {
          const result = client.query(sql, args);
          if (sql.includes("owner_control_epoch=$4::bigint") && sql.includes("FOR UPDATE")) {
            destinationAccountLocks++;
            if (scenario === "durable" && (!expiredClaim || destinationAccountLocks === 2)) claimLockIssued.open();
          }
          if (sql.startsWith("INSERT INTO public.v13_production_observation") && args?.[2] === "COOPERATIVE_HELD_LEASE_HANDOFF") {
            return result.then(row => { handoffWritten = true; return row; });
          }
          if (sql.includes(" AS now_ms")) return result.then(row => {
            destinationClocks.push({ at: Number(row.rows[0]!.now_ms), afterHandoffWrite: handoffWritten, locks: destinationAccountLocks });
            return row;
          });
          return result;
        });
        const successor = createProductionPersonalSession(claimDb, { cooperativeHeldHandoffStaging: {
          coordinatorPublicKey: coordinator.publicKey,
          async transport(input, init) {
            if (new URL(String(input)).pathname.endsWith("/portfolio/balance")) {
              destinationBalanceReads++;
              if (scenario === "transferred" && destinationBalanceReads === 2) {
                bootstrapReady.open();
                await continueBootstrap.wait;
              } else if (scenario === "claim" || (expiredClaim && scenario !== "transferred")) {
                claimReady.open();
                await continueClaim.wait;
              }
            }
            return transport(input, init);
          },
        } });
        const leaseRow = async () => (await db.query(`SELECT holder_id,fencing_token::text,arm_requested,account_kill,state,
          xmin::text AS version FROM private.kalshi_account_worker_lease WHERE execution_account_id=$1`, [account])).rows[0]!;
        const observation = async (id: string) => (await db.query(`SELECT kind,payload,digest
          FROM public.v13_production_observation WHERE account_id=$1 AND id=$2`, [account, id])).rows[0];
        const foreign = async () => (await db.query(`SELECT to_jsonb(a) AS account FROM public.v13_production_account a
          WHERE id=$1`, [otherAccount])).rows[0];
        const otherBefore = await foreign();
        const assertCustody = await observeClaimedCustody(readState);
        let claim: ReturnType<typeof successor.acceptCoordinatedHeld> | undefined;
        let reclaim: ReturnType<typeof incumbent.reclaimCoordinatedHeldIncumbent> | undefined;
        try {
          const before = await leaseRow();
          const request: CoordinatedHeldRequest = { version: 1, operationId: randomUUID(), ownerId: owner,
            accountId: account, releaseSha: sha, incumbentHolderId: before.holder_id, fencingToken: before.fencing_token,
            destinationId: successor.heldHandoffDestinationId!, expiresAtMs: Date.now() + (expiredClaim ? 3500 : 30_000) };
          const drained = await incumbent.drainCoordinatedHeldIncumbent(signed("STRATA_COORDINATED_HELD_HANDOFF_V1", request));
          assert.equal(drained.status, "DRAINED");
          restoreStartupTimer();
          assert.equal(incumbent.isScheduled(owner, account), false);
          const serialized = drained.serializedReceipt;
          const receipt = JSON.parse(serialized);
          const reclaimRequest = {
            version: 1, receiptDigest: digest(receipt), expiresAtMs: request.expiresAtMs,
          } as const;
          const authorization = signed("STRATA_COORDINATED_HELD_RECLAIM_V1", reclaimRequest);
          const attempt = (command: CoordinatedHeldReclaimAuthorization = authorization) =>
            incumbent.reclaimCoordinatedHeldIncumbent(serialized, command);
          const reclaimId = `held-reclaim:${request.operationId}`;
          const claimId = `held-claim:${request.operationId}`;
          const original = await leaseRow();
          assert.deepEqual(original, { ...before, arm_requested: false, version: receipt.payload.scope.leaseVersion });
          const drain = await observation(`held-drain:${request.operationId}`);
          assert.equal(drain?.payload.receiptDigest, reclaimRequest.receiptDigest);
          assert.equal(drain?.digest, digest(drain?.payload));

          if (scenario === "missing") {
            await pause(Math.max(0, request.expiresAtMs - Date.now()) + 30);
            const issuedAtMs = Date.now();
            // The drain supplies the same envelope digest. Recovery must still
            // require the exact positive claim row with its own ID and kind.
            assert.deepEqual(await attempt(signed("STRATA_COORDINATED_HELD_CLAIM_RECOVERY_V1", {
              version: 2 as const, receiptDigest: reclaimRequest.receiptDigest, claimDigest: drain!.digest as string,
              issuedAtMs, expiresAtMs: issuedAtMs + 12_000,
            })), refused);
            assert.equal(await observation(claimId), undefined);
            assert.equal(await observation(reclaimId), undefined);
            assert.deepEqual(await leaseRow(), original);
            assert.deepEqual(await foreign(), otherBefore);
            assert.equal(incumbent.isScheduled(owner, account), false);
            assert.equal(exchange.summary().posts, 0);
            return;
          }

          if (expiredClaim) {
            claim = expectsCustody ? destinationClock.run(Date.now(), () => successor.acceptCoordinatedHeld(serialized)) :
              successor.acceptCoordinatedHeld(serialized);
            await Promise.race([(scenario === "transferred" ? bootstrapReady : claimReady).wait,
              claim.then(result => assert.fail(JSON.stringify(result)))]);
            const claimed = await observation(claimId);
            assert.equal(claimed?.kind, "COOPERATIVE_HELD_COORDINATED_CLAIM");
            assert.equal(claimed?.digest, digest(claimed?.payload));
            const recover = (overrides: Partial<Extract<CoordinatedHeldReclaimAuthorization["request"], { version: 2 }>> = {}) =>
              signed("STRATA_COORDINATED_HELD_CLAIM_RECOVERY_V1", {
                version: 2 as const, receiptDigest: reclaimRequest.receiptDigest, claimDigest: claimed!.digest as string,
                issuedAtMs: Date.now(), expiresAtMs: Date.now() + 12_000, ...overrides,
              });
            const early = recover();
            assert(early.request.issuedAtMs < request.expiresAtMs);
            assert.deepEqual(await attempt(early), refused);
            assert.deepEqual(await attempt(), refused);
            await pause(Math.max(0, request.expiresAtMs - Date.now()) + 30);
            const command = recover();
            assert.deepEqual(await attempt(early), refused);
            assert.deepEqual(await attempt(recover({ issuedAtMs: request.expiresAtMs, expiresAtMs: request.expiresAtMs + 1 })), refused);
            if (scenario === "transferred") {
              const transfer = await observation(receipt.payload.id);
              assert.equal(transfer?.kind, "COOPERATIVE_HELD_LEASE_HANDOFF");
              const transferred = await leaseRow();
              assert.equal(transferred.holder_id, transfer?.payload.nextHolder);
              assert.equal(transferred.version, transfer?.payload.nextLeaseVersion);
              assert.equal(transferred.arm_requested, false);
              assert(!((await readState()).observations as { kind: string }[]).some(row => row.kind === "COOPERATIVE_HELD_BOOTSTRAP"));
              assert.deepEqual(await attempt(command), refused);
              assert.deepEqual(await leaseRow(), transferred);
              assert.equal(await observation(reclaimId), undefined);
              exchange.mockNextBalanceMismatch();
              continueBootstrap.open();
              const result = await claim;
              assert(result.status === "COMMITTED" && !result.start.workerStarted, JSON.stringify(result));
            } else if (scenario === "stop" || scenario === "kill") {
              holdOwnerProof = true;
              reclaim = attempt(command);
              await Promise.race([ownerRead.wait, reclaim.then(result => assert.fail(JSON.stringify(result)))]);
              const action = scenario === "stop" ? "STOP" : "KILL";
              assert.deepEqual(await Promise.race([
                incumbent.stop({ userId: owner, accountId: account, action }),
                pause(2000, undefined, { ref: false }).then(() => assert.fail("control waited for signed proof")),
              ]), { workerStopped: true, managingExposure: false });
              const controlled = await leaseRow();
              assert.notEqual(controlled.version, original.version);
              assert.deepEqual([controlled.state, controlled.arm_requested, controlled.account_kill],
                [action === "STOP" ? "owned" : "killed", false, action === "KILL"]);
              continueOwner.open();
              assert.deepEqual(await reclaim, refused);
              assert.deepEqual(await attempt(command), refused);
              continueClaim.open();
              assert.deepEqual(await claim, refused);
              assert.deepEqual(await leaseRow(), controlled);
              assert.equal(await observation(reclaimId), undefined);
            } else if (scenario === "unknown" || scenario === "rolled-back") {
              assert.deepEqual(await attempt(command), { status: "COMMIT_UNKNOWN", observationId: reclaimId });
              assert.deepEqual(await attempt(recover()), refused);
              assert.equal((await observation(reclaimId))?.kind, scenario === "unknown" ? reclaimKind : undefined);
              if (scenario === "rolled-back") assert.deepEqual(await leaseRow(), original);
              continueClaim.open();
              assert.deepEqual(await claim, refused);
            } else {
              assert.deepEqual(await attempt(recover({ claimDigest: "f".repeat(64) })), refused);
              assert.deepEqual(await attempt(recover({ receiptDigest: "f".repeat(64) })), refused);
              assert.deepEqual(await attempt(signed("STRATA_COORDINATED_HELD_RECLAIM_V1", command.request)), refused);
              exchange.mockNextBalanceMismatch();
              assert.deepEqual(await attempt(command), refused);
              assert.deepEqual(await leaseRow(), original);
              assert.equal(await observation(reclaimId), undefined);
              if (scenario === "reviewed") {
                // A stalled destination with a stale local clock reaches the
                // transfer transaction. PostgreSQL must reject it on its own.
                continueClaim.open();
                assert.deepEqual(await claim, refused);
                assert.equal(destinationAccountLocks, 2);
                // Claim admission, bootstrap deadline computation, then the grant fence after writing the handoff.
                assert.deepEqual(destinationClocks.map(c => [c.locks, c.afterHandoffWrite, c.at >= request.expiresAtMs]),
                  [[1, false, false], [2, false, true], [2, true, true]]);
                assert(destinationClocks.every(c => Number.isSafeInteger(c.at)));
                assert.deepEqual(await leaseRow(), original);
                assert.equal(await observation(receipt.payload.id), undefined);
              }
              reclaim = attempt(command);
              if (scenario === "durable") {
                await Promise.race([reclaimPrepared.wait, reclaim.then(result => assert.fail(JSON.stringify(result)))]);
                continueClaim.open();
                await Promise.race([claimLockIssued.wait, claim.then(result => assert.fail(JSON.stringify(result)))]);
              }
              const won = await reclaim;
              assert(won.status === "COMMITTED" && won.start.workerStarted, JSON.stringify(won));
              assert.deepEqual(await claim, refused);
              assert.deepEqual(await attempt(recover()), refused);
              const audit = await observation(reclaimId);
              assert.equal(audit?.kind, reclaimKind);
              assert.equal(audit?.digest, digest(audit?.payload));
              assert.deepEqual(audit?.payload.authorization, command);
              assert(audit?.payload.grantExpiryVerifiedAtMs >= command.request.issuedAtMs);
              assert(audit?.payload.grantExpiryVerifiedAtMs < command.request.expiresAtMs);
              assert.equal(audit?.payload.nextToken, String(BigInt(original.fencing_token) + 1n));
            }
            assert.deepEqual(await observation(claimId), claimed);
            if (scenario !== "transferred") assert.equal(await observation(receipt.payload.id), undefined);
          } else if (scenario === "stop" || scenario === "kill") {
            holdOwnerProof = true;
            reclaim = attempt();
            await Promise.race([ownerRead.wait, reclaim.then(result => assert.fail(JSON.stringify(result)))]);
            const action = scenario === "stop" ? "STOP" : "KILL";
            assert.deepEqual(await Promise.race([
              incumbent.stop({ userId: owner, accountId: account, action }),
              pause(2000, undefined, { ref: false }).then(() => assert.fail("control waited for signed proof")),
            ]), { workerStopped: true, managingExposure: false });
            const controlled = await leaseRow();
            assert.notEqual(controlled.version, original.version);
            assert.equal(controlled.arm_requested, false);
            assert.equal(controlled.state, action === "STOP" ? "owned" : "killed");
            assert.equal(controlled.account_kill, action === "KILL");
            continueOwner.open();
            assert.deepEqual(await reclaim, refused);
            assert.deepEqual(await attempt(), refused);
            assert.deepEqual(await successor.acceptCoordinatedHeld(serialized), refused);
            assert.equal(await observation(reclaimId), undefined);
            assert.equal(await observation(claimId), undefined);
            assert.deepEqual(await leaseRow(), controlled);
          } else if (scenario === "unknown" || scenario === "rolled-back") {
            assert.deepEqual(await attempt(), { status: "COMMIT_UNKNOWN", observationId: reclaimId });
            assert.deepEqual(await attempt(), refused);
            if (scenario === "unknown") {
              assert.equal((await observation(reclaimId))?.kind, reclaimKind);
              assert.deepEqual(await successor.acceptCoordinatedHeld(serialized), refused);
            } else {
              assert.equal(await observation(reclaimId), undefined);
              assert.deepEqual(await leaseRow(), original);
            }
            assert.equal(await observation(claimId), undefined);
          } else if (scenario === "claim") {
            claim = successor.acceptCoordinatedHeld(serialized);
            await Promise.race([claimReady.wait, claim.then(result => assert.fail(JSON.stringify(result)))]);
            assert.equal((await observation(claimId))?.digest, drain?.digest);
            assert.deepEqual(await attempt(), refused);
            assert.equal(await observation(reclaimId), undefined);
            continueClaim.open();
            const won = await claim;
            assert(won.status === "COMMITTED" && won.start.workerStarted, JSON.stringify(won));
            assert.equal((await observation(receipt.payload.id))?.kind, "COOPERATIVE_HELD_LEASE_HANDOFF");
            assert.deepEqual(await attempt(), refused);
          } else {
            assert.deepEqual(await successor.reclaimCoordinatedHeldIncumbent(serialized, authorization), refused);
            assert.deepEqual(await incumbent.reclaimCoordinatedHeldIncumbent(serialized,
              signed("STRATA_COORDINATED_HELD_RECLAIM_V1", { ...reclaimRequest, receiptDigest: "f".repeat(64) })), refused);
            assert.deepEqual(await incumbent.reclaimCoordinatedHeldIncumbent(serialized,
              signed("STRATA_COORDINATED_HELD_HANDOFF_V1", reclaimRequest)), refused);
            const vault = receipt.payload.scope.vaultSecretId;
            await db.query("UPDATE vault.decrypted_secrets SET decrypted_secret='{}' WHERE id=$1", [vault]);
            try { assert.deepEqual(await attempt(), refused); }
            finally {
              await db.query("UPDATE vault.decrypted_secrets SET decrypted_secret=$2 WHERE id=$1",
                [vault, JSON.stringify({ api_key_id: material.keyId, private_key: material.privateKey })]);
            }
            exchange.mockNextBalanceMismatch();
            assert.deepEqual(await attempt(), refused);
            assert.deepEqual(await leaseRow(), original);
            assert.equal(await observation(reclaimId), undefined);
            reclaim = attempt();
            if (scenario === "durable") {
              await Promise.race([reclaimPrepared.wait, reclaim.then(result => assert.fail(JSON.stringify(result)))]);
              // Reclaim holds the account lock with its observation still uncommitted.
              claim = successor.acceptCoordinatedHeld(serialized);
              await Promise.race([claimLockIssued.wait, claim.then(result => assert.fail(JSON.stringify(result)))]);
            }
            const won = await reclaim;
            assert(won.status === "COMMITTED" && won.start.workerStarted, JSON.stringify(won));
            if (claim) assert.deepEqual(await claim, refused);
            assert.deepEqual(await successor.acceptCoordinatedHeld(serialized), refused);
            assert.deepEqual(await attempt(), refused);
            assert.equal(await observation(claimId), undefined);
            assert.equal(await observation(receipt.payload.id), undefined);
            const audit = await observation(reclaimId);
            assert.equal(audit?.kind, reclaimKind);
            assert.equal(audit?.digest, digest(audit?.payload));
            assert.deepEqual(audit?.payload.coordination, drain?.payload);
            assert.deepEqual(audit?.payload.authorization, authorization);
            assert.equal(audit?.payload.holderId, original.holder_id);
            assert.equal(audit?.payload.nextToken, String(BigInt(original.fencing_token) + 1n));
            assert.notEqual(audit?.payload.nextLeaseVersion, original.version);
            const { rows: bootstraps } = await db.query(`SELECT payload FROM public.v13_production_observation
              WHERE account_id=$1 AND kind='COOPERATIVE_HELD_BOOTSTRAP' AND payload->>'observationId'=$2`, [account, reclaimId]);
            assert.equal(bootstraps.length, 1);
            assert.equal(bootstraps[0]!.payload.holderId, original.holder_id);
            assert.equal(String(bootstraps[0]!.payload.fencingToken), audit?.payload.nextToken);
          }
          if (expectsCustody) {
            const claimWon = scenario === "claim";
            await assertCustody(exchange);
            assert.equal(incumbent.isScheduled(owner, account), !claimWon);
            assert.equal(successor.isScheduled(owner, account), claimWon);
            const audit = await observation(claimWon ? receipt.payload.id : reclaimId);
            assert(audit);
            const lease = await leaseRow();
            assert.deepEqual([lease.holder_id, lease.fencing_token, lease.state, lease.arm_requested, lease.account_kill],
              [claimWon ? audit.payload.nextHolder : audit.payload.holderId, audit.payload.nextToken, "owned", false, false]);
          } else {
            assert.equal(incumbent.isScheduled(owner, account), false);
            assert.equal(successor.isScheduled(owner, account), false);
            assert.equal(exchange.summary().posts, 0);
            if (scenario !== "transferred") assert.equal(await observation(receipt.payload.id), undefined);
          }
          assert.deepEqual(await foreign(), otherBefore);
        } finally {
          restoreStartupTimer();
          continueClaim.open();
          continueBootstrap.open();
          continueOwner.open();
          claimLockIssued.open();
          await Promise.allSettled([claim, reclaim]);
          if (successor.isScheduled(owner, account)) await successor.stop({ userId: owner, accountId: account, action: "KILL" });
          await successor.quiesce?.();
          await destinationDb.end();
        }
      },
    });
  } finally {
    restoreStartupTimer();
  }
});
