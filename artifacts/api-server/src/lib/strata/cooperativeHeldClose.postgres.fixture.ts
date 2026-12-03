import { setTimeout as pause } from "node:timers/promises";
import {readFileSync} from 'node:fs';
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import type { Pool, PoolClient } from "@workspace/db";
import { HEARTBEAT_LEASE_SQL, HOLD_LEASE_SQL, KILL_LEASE_SQL } from "./accountScopedExecution";
import { captureDrainedHeldHistory, createIncumbentHeldDrain, transferDrainedHeldLease, type HeldDrainScope }
  from "./cooperativeHeldHandoff";
import { withPublicHeldReplacementFixture } from "./heldSupervisorDispatch.postgres.fixture";
import { cancelOwnerArmInTransaction } from "./ownerArmContext";
import { lockStopAccount, readStopExposure } from "./stopExposure";
import { createProductionPersonalSession } from "./personalExecutionSupervisor";

function latch() {
  let open!: () => void;
  const wait = new Promise<void>(resolve => { open = resolve; });
  return { open, wait };
}

function intercept(db: Pool, query: (client: PoolClient, sql: string, args?: unknown[]) => unknown): Pool {
  return new Proxy(db, {
    get(target, name, receiver) {
      if (name !== "connect") return Reflect.get(target, name, receiver);
      return async () => {
        const client = await target.connect();
        return new Proxy(client, {
          get(target, property) {
            if (property === "query") return (sql: string, args?: unknown[]) => query(target, sql, args);
            const value: unknown = Reflect.get(target, property);
            return typeof value === "function" ? value.bind(target) : value;
          },
        });
      };
    },
  });
}

export function registerCooperativeHeldClose(feeMode: "reviewed" | "durable", refusalsOnly = false) {
  test(`cooperative held handoff and signed close on native PostgreSQL (${feeMode})`,
  { timeout: 60_000 }, async t => {
    const initial = createIncumbentHeldDrain();
    await withPublicHeldReplacementFixture({
      holderId: initial.holderId,
      cooperativeFeeMode: feeMode,
      expectedProtectivePosts: refusalsOnly ? 0 : 2,
      async exercise({ db, owner, account, otherAccount, sha, parentId, material, transport, readState,
        replacement, exchange, signedPaths, transportErrors }) {
        const epoch=(await db.query("SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='v13_production_account' AND column_name='owner_control_epoch'")).rows.length;
        if(!epoch)await db.query(readFileSync('../../supabase/migrations/20261125205247_owner_arm_preparation.sql','utf8'));

        const foreign = async () => (await db.query(
          "SELECT to_jsonb(a) AS account FROM public.v13_production_account a WHERE id=$1", [otherAccount])).rows[0];
        const otherBefore = await foreign();
        const scope = async (): Promise<HeldDrainScope> => {
          const rows = (await db.query<HeldDrainScope>(`
            SELECT a.owner_user_id::text AS "ownerId",a.id AS "accountId",$2::text AS "releaseSha",
              a.revision::text AS "accountRevision",a.owner_control_epoch::text AS "controlEpoch",
              w.xmin::text AS "leaseVersion",w.fencing_token::text AS "fencingToken",
              c.id::text AS "credentialId",a.key_fingerprint AS "keyFingerprint",
              w.financial_account_id::text AS "financialAccountId",w.provider_connection_id::text AS "providerConnectionId",
              w.vault_secret_id::text AS "vaultSecretId",p.policy_hash AS "policyHash",a.fee_artifact_digest AS "feeDigest",
              pos.id AS "parentId",pos.market,pos.side,pos.quantity_hundredths::text AS "quantityHundredths",
              a.cash_micros::text AS "cashMicros",a.reserved_micros::text AS "reservedMicros"
            FROM public.v13_production_account a
            JOIN public.v13_live_money_policy p ON p.id=a.policy_id
            JOIN private.kalshi_account_worker_lease w ON w.execution_account_id=a.id
            JOIN private.kalshi_connection_credentials c ON c.vault_secret_id=w.vault_secret_id
            JOIN public.v13_production_position pos ON pos.account_id=a.id AND pos.id=$3
            WHERE a.id=$1`, [account, sha, parentId])).rows;
          assert.equal(rows.length, 1);
          return rows[0]!;
        };
        const currentLease = async () => (await db.query(`
          SELECT holder_id,fencing_token::text,state,arm_requested,account_kill
          FROM private.kalshi_account_worker_lease WHERE execution_account_id=$1`, [account])).rows[0]!;
        // Each independent scenario gets a new synthetic incumbent generation.
        // This is fixture setup on the pinned disposable DB.
        const seedIncumbent = async () => {
          const gate = createIncumbentHeldDrain();
          await db.query(`UPDATE private.kalshi_account_worker_lease SET holder_id=$2,
            fencing_token=fencing_token+1,state='owned',released_at=NULL,account_kill=false,arm_requested=false
            WHERE execution_account_id=$1`, [account, gate.holderId]);
          return gate;
        };
        const audited = async (id: string) => (await db.query(`
          SELECT payload FROM public.v13_production_observation WHERE account_id=$1 AND id=$2
            AND kind='COOPERATIVE_HELD_LEASE_HANDOFF'`, [account, id])).rows;
        const assertRefused = async (...args: Parameters<typeof transferDrainedHeldLease>) =>
          assert.deepEqual(await transferDrainedHeldLease(...args), { status: "REFUSED" });

        await t.test("a stale lease, an active callback, forged proof and incomplete order history cannot transfer", async () => {
          const before = await readState();
          const pinned = await scope();
          const committedSend = latch();
          const outcomeDone = latch();
          const oldWork = initial.run(async () => {
            committedSend.open();
            await outcomeDone.wait;
          });
          await committedSend.wait;
          let issued = false;
          const pendingReceipt = initial.drain(pinned).then(receipt => { issued = true; return receipt; });
          try {
            await assert.rejects(initial.run(async () => assert.fail("late callback ran")), /admission_closed/);
            assert.equal(issued, false);
            const impostor = await createIncumbentHeldDrain().drain(pinned);
            await assertRefused(db, impostor, await captureDrainedHeldHistory(impostor, material, transport));
            assert.equal(issued, false);
            assert.deepEqual(await readState(), before);
          } finally {
            outcomeDone.open();
            await oldWork;
          }
          const receipt = await pendingReceipt;
          const evidence = await captureDrainedHeldHistory(receipt, material, transport);
          await assertRefused(db, receipt, {});
          await assertRefused(db, { ...receipt, payload: { ...receipt.payload,
            scope: { ...pinned, ownerId: randomUUID(), accountId: otherAccount } } }, evidence);
          await assertRefused(db, { ...receipt, payload: { ...receipt.payload,
            scope: { ...pinned, releaseSha: "b".repeat(40) } } }, evidence);
          await assertRefused(db, { ...receipt, payload: { ...receipt.payload,
            scope: { ...pinned, reservedMicros: "1", side: "YES" } } }, evidence);
          const qualifiedSha = process.env.STRATA_PUBLIC_SELF_SERVICE_QUALIFIED_SHA;
          try {
            process.env.STRATA_PUBLIC_SELF_SERVICE_QUALIFIED_SHA = "b".repeat(40);
            await assertRefused(db, receipt, evidence);
          } finally {
            process.env.STRATA_PUBLIC_SELF_SERVICE_QUALIFIED_SHA = qualifiedSha!;
          }
          for (const flag of ["STRATA_INDEPENDENT_LIVE_SOURCE_V1", "STRATA_PROTECTIVE_EXIT_SIGNED_RELEASE"]) {
            let attemptedCas = false;
            try {
              process.env[flag] = "false";
              const noCas = intercept(db, (client, sql, args) => {
                if(sql.includes("SET holder_id=$10"))attemptedCas = true;
                return client.query(sql, args);
              });
              await assertRefused(noCas, receipt, evidence);
              assert.equal(attemptedCas,false,"release flag must be checked before CAS");
              assert.deepEqual(await readState(), before);
            } finally {
              process.env[flag] = "true";
            }
          }
          let reachedHistory = false, reachedCas = false;
          try {
            await assertRefused(intercept(db, async (client, sql, args) => {
              if(sql.includes("SET holder_id=$10"))reachedCas = true;
              const result = await client.query(sql,args);
              if(sql.includes("SELECT e.cash")){
                reachedHistory = true;
                process.env.STRATA_PROTECTIVE_EXIT_SIGNED_RELEASE = "false";
              }
              return result;
            }),receipt,evidence);
            assert.equal(reachedHistory,true);
            assert.equal(reachedCas,false);
            assert.deepEqual(await readState(),before);
          } finally {
            process.env.STRATA_PROTECTIVE_EXIT_SIGNED_RELEASE = "true";
          }

          const unmatched: typeof fetch = async (input, init) => {
            const response = await transport(input, init);
            if (new URL(String(input)).pathname !== "/trade-api/v2/portfolio/orders") return response;
            const body = await response.json() as { orders: Record<string, unknown>[] };
            body.orders.push({ ...body.orders[0], order_id: "foreign-order", client_order_id: "unmatched" });
            return Response.json(body);
          };
          await assertRefused(db, receipt, await captureDrainedHeldHistory(receipt, material, unmatched));
          const missing: typeof fetch = async (input, init) => {
            const response = await transport(input, init);
            if (new URL(String(input)).pathname !== "/trade-api/v2/portfolio/fills") return response;
            return Response.json({ fills: [], cursor: "" });
          };
          await assertRefused(db, receipt, await captureDrainedHeldHistory(receipt, material, missing));
          const lostArchive: typeof fetch = async (input, init) => {
            const response = await transport(input, init);
            if (new URL(String(input)).pathname === "/trade-api/v2/historical/orders") return new Response("", { status: 503 });
            return response;
          };
          await assert.rejects(captureDrainedHeldHistory(receipt, material, lostArchive), /history_unavailable/);
          assert.deepEqual(await readState(), before);
        });

        for (const action of ["STOP", "KILL", "GLOBAL_KILL", "OLD_GENERATION"] as const) {
          await t.test(`${action} committed ahead of the handoff is respected`, async () => {
            const gate = await seedIncumbent();
            const pinned = await scope();
            const receipt = await gate.drain(pinned);
            const evidence = await captureDrainedHeldHistory(receipt, material, transport);
            const winner = await db.connect();
            const candidateAtAccount = latch();
            let contender: Promise<Awaited<ReturnType<typeof transferDrainedHeldLease>>> | undefined;
            try {
              await winner.query("BEGIN");
              await lockStopAccount(winner, owner, account);
              if (action === "GLOBAL_KILL") {
                await winner.query("UPDATE public.live_execution_config SET manual_kill_switch=true,live_execution_enabled=false WHERE id='singleton'");
              } else if (action === "OLD_GENERATION") {
                const beat = await winner.query(HEARTBEAT_LEASE_SQL,
                  [account, owner, new Date().toISOString(), gate.holderId, pinned.fencingToken, pinned.keyFingerprint]);
                assert.equal(beat.rows.length, 1);
              } else {
                await cancelOwnerArmInTransaction(winner, owner);
                assert.equal(await readStopExposure(winner, account), true);
                await winner.query(action === "STOP" ? HOLD_LEASE_SQL : KILL_LEASE_SQL,
                  action === "STOP" ? [account, owner] : [account, owner, new Date().toISOString()]);
              }
              const candidate = intercept(db, (client, sql, args) => {
                const result = client.query(sql, args);
                if (sql.includes("owner_control_epoch")) candidateAtAccount.open();
                return result;
              });
              contender = transferDrainedHeldLease(candidate, receipt, evidence);
              await Promise.race([candidateAtAccount.wait, contender.then(() => assert.fail("handoff never reached lock"))]);
              await winner.query("COMMIT");
              const before = await readState();
              assert.deepEqual(await contender, { status: "REFUSED" });
              assert.deepEqual(await readState(), before);
              assert.equal((await currentLease()).holder_id, gate.holderId);
            } finally {
              await winner.query("ROLLBACK");
              winner.release();
              await contender;
              if (action === "GLOBAL_KILL") {
                await db.query("UPDATE public.live_execution_config SET manual_kill_switch=false,live_execution_enabled=true WHERE id='singleton'");
              }
            }
          });
        }

        await t.test("two successors race one committed CAS and the old holder is fenced", async () => {
          const gate = await seedIncumbent();
          const pinned = await scope();
          const receipt = await gate.drain(pinned);
          const evidence = await captureDrainedHeldHistory(receipt, material, transport);
          const before = await readState();
          const bothAtAccount = latch();
          const blocker = await db.connect();
          let arrivals = 0;
          const candidate = intercept(db, (client, sql, args) => {
            const result = client.query(sql, args);
            if (sql.includes("owner_control_epoch") && ++arrivals === 2) bothAtAccount.open();
            return result;
          });
          let replacements: Promise<Awaited<ReturnType<typeof transferDrainedHeldLease>>[]> | undefined;
          try {
            await blocker.query("BEGIN");
            await lockStopAccount(blocker, owner, account);
            replacements = Promise.all([transferDrainedHeldLease(candidate, receipt, evidence),
              transferDrainedHeldLease(candidate, receipt, evidence)]);
            await Promise.race([bothAtAccount.wait, replacements.then(() => assert.fail("handoffs never raced"))]);
            await blocker.query("COMMIT");
          } finally {
            await blocker.query("ROLLBACK");
            blocker.release();
          }
          const results = await replacements!;
          const committed = results.find(result => result.status === "COMMITTED");
          assert(committed);
          assert.deepEqual(results.map(r => r.status).sort(), ["COMMITTED", "REFUSED"]);
          const [{ payload }] = await audited(committed.observationId);
          const lease = await currentLease();
          assert.deepEqual(lease, { holder_id: payload.nextHolder, fencing_token: (BigInt(pinned.fencingToken) + 1n).toString(), state: "owned",
            arm_requested: false, account_kill: false });
          assert.equal((await db.query(HEARTBEAT_LEASE_SQL,
            [account, owner, new Date().toISOString(), gate.holderId, pinned.fencingToken, pinned.keyFingerprint])).rows.length, 0);
          const after = await readState();
          assert.deepEqual({ ...after, lease: before.lease, observations: before.observations }, before);
          assert.deepEqual(await foreign(), otherBefore);
          await assertRefused(db, receipt, evidence);

        });

        for (const applied of [false, true]) {
          await t.test(`lost COMMIT acknowledgment (applied=${applied}) yields no usable success`, async () => {
            const gate = await seedIncumbent();
            const receipt = await gate.drain(await scope());
            const evidence = await captureDrainedHeldHistory(receipt, material, transport);
            const before = await readState();
            const beforeLease = await currentLease();
            const lossy = intercept(db, async (client, sql, args) => {
              if (sql !== "COMMIT") return client.query(sql, args);
              if (applied) await client.query(sql);
              throw Error("synthetic connection loss at COMMIT");
            });
            const result = await transferDrainedHeldLease(lossy, receipt, evidence);
            assert.equal(result.status, "COMMIT_UNKNOWN");
            if (result.status !== "COMMIT_UNKNOWN") assert.fail();
            assert.equal("capability" in result, false);
            assert.equal((await replacement.startTransferredHeld(result as never)).workerStarted, false);
            const observations = await audited(result.observationId);
            assert.equal(observations.length, applied ? 1 : 0);
            if (applied) {
              assert.equal((await currentLease()).holder_id, observations[0]!.payload.nextHolder);
              assert.equal((await currentLease()).arm_requested, false);
              await assertRefused(db, receipt, evidence);
            } else {
              assert.deepEqual(await currentLease(), beforeLease);
              assert.deepEqual(await readState(), before);
            }
          });
        }

        if (refusalsOnly) {
        await t.test("unresolved intent states preserve all financial rows", async () => {
          const gate = await seedIncumbent();
          const pinned = await scope();
          const id = randomUUID();
          const exitRequest = { market: pinned.market, side: pinned.side, action: "SELL", contracts: 3,
            limitMicros: 400_000, timeInForce: "IOC", reduceOnly: true, clientOrderId: `v13p-${id}` };
          await db.query(`INSERT INTO public.v13_production_intent
            (id,account_id,parent_id,kind,market,side,state,request,decision,policy_hash,fee_fingerprint,
             capability_digest,client_order_id,reserved_micros,exit_fee_micros)
            VALUES($1,$2,$3,'EXIT',$4,$5,'PREPARED',$6,'{}',$7,$8,$8,$9,0,0)`,
          [id, account, parentId, pinned.market, pinned.side, JSON.stringify(exitRequest), pinned.policyHash,
            "a".repeat(64), exitRequest.clientOrderId]);
          const receipt = await gate.drain(pinned);
          const evidence = await captureDrainedHeldHistory(receipt, material, transport);
          for (const state of ["PREPARED", "DISPATCHED", "UNKNOWN"]) {
            await db.query("UPDATE public.v13_production_intent SET state=$2 WHERE id=$1", [id, state]);
            const before = await readState();
            await assertRefused(db, receipt, evidence);
            assert.deepEqual(await readState(), before);
          }
          const sender = await seedIncumbent();
          const senderScope = await scope();
          const pending = latch();
          const stored = latch();
          const oldCallback = sender.run(async () => {
            const client = await db.connect();
            try {
              await client.query("BEGIN");
              await lockStopAccount(client, owner, account);
              await client.query(`INSERT INTO private.strata_emergency_exit_reservations
                (reservation_id,owner_user_id,execution_account_id,market_ticker,client_order_id,reducing_side,
                 quantity_hundredths,order_digest,worker_holder_id,worker_fencing_token,initial_position_fp,position_observed_at_ms,order_request_json)
                VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
              [randomUUID(), owner, account, pinned.market, exitRequest.clientOrderId, pinned.side,
                pinned.quantityHundredths, "b".repeat(64), sender.holderId, senderScope.fencingToken,
                "-3.00", Date.now(), JSON.stringify({ticker:pinned.market,side:"bid"})]);
              await client.query("UPDATE private.strata_emergency_exit_reservations SET state='UNKNOWN' WHERE client_order_id=$1",
                [exitRequest.clientOrderId]);
              await client.query("COMMIT");
              stored.open();
              await pending.wait;
            } finally {
              try { await client.query("ROLLBACK"); } finally { client.release(); }
            }
          });
          await Promise.race([stored.wait, oldCallback.then(() => assert.fail("old callback failed"))]);
          let issued = false;
          const waiting = sender.drain(senderScope).then(receipt => { issued = true; return receipt; });
          try {
            const before = await readState();
            assert.equal(issued, false);
            pending.open();
            const drained = await waiting;
            await assertRefused(db, drained, await captureDrainedHeldHistory(drained, material, transport));
            assert.deepEqual(await readState(), before);
          } finally {
            pending.open();
            await oldCallback;
          }
        });
        return;
        }
        const transfer = async () => {
          const gate = await seedIncumbent();
          const receipt = await gate.drain(await scope());
          const result = await transferDrainedHeldLease(db, receipt,
            await captureDrainedHeldHistory(receipt, material, transport));
          assert.equal(result.status, "COMMITTED");
          if (result.status !== "COMMITTED") assert.fail();
          return result;
        };
        const bootstraps = async () => (await db.query(`
          SELECT payload FROM public.v13_production_observation
          WHERE account_id=$1 AND kind='COOPERATIVE_HELD_BOOTSTRAP'`, [account])).rows;

        await t.test("a guessed capability and changed post-transfer signed balance cannot schedule", async () => {
          const moved = await transfer();
          const before = signedPaths.length;
          assert.equal((await replacement.startTransferredHeld({ ...moved.capability })).workerStarted, false);
          assert.equal(signedPaths.length, before);
          exchange.mockNextBalanceMismatch();
          const refused = await replacement.startTransferredHeld(moved.capability);
          assert.equal(refused.workerStarted, false);
          assert(refused.recoveryCapability);
          assert.ok(signedPaths.length > before, "bootstrap must perform new signed reads after COMMIT");
          assert.equal((await replacement.startTransferredHeld(moved.capability)).workerStarted, false);
          // A legitimate STOP changes the exact lease version even when the
          // successor was already disarmed. The local retry cannot absorb it.
          await db.query(HOLD_LEASE_SQL,[account,owner]);
          const afterStop = await readState();
          const recovered = await replacement.startTransferredHeld(refused.recoveryCapability);
          assert.equal(recovered.workerStarted, false);
          assert.equal(recovered.recoveryCapability, undefined);
          assert.deepEqual(await readState(), afterStop);
          assert.equal((await bootstraps()).length, 0);
          assert.equal(replacement.isScheduled(owner, account), false);
          assert.equal(exchange.summary().posts, 0);
        });

        for (const action of ["STOP", "KILL", "REVOKE"] as const) {
          await t.test(`${action} after transfer prevents held bootstrap`, async () => {
            const moved = await transfer();
            const pinned = await scope();
            const before = signedPaths.length;
            if (action === "REVOKE") {
              await db.query("UPDATE private.kalshi_connection_credentials SET revoked_at=clock_timestamp() WHERE id=$1",
                [pinned.credentialId]);
            } else {
              const client = await db.connect();
              try {
                await client.query("BEGIN");
                await lockStopAccount(client, owner, account);
                await cancelOwnerArmInTransaction(client, owner);
                await client.query(action === "STOP" ? HOLD_LEASE_SQL : KILL_LEASE_SQL,
                  action === "STOP" ? [account, owner] : [account, owner, new Date().toISOString()]);
                await client.query("COMMIT");
              } finally {
                await client.query("ROLLBACK");
                client.release();
              }
            }
            try {
              assert.equal((await replacement.startTransferredHeld(moved.capability)).workerStarted, false);
              assert.equal(signedPaths.length, before);
              assert.equal((await bootstraps()).length, 0);
              assert.equal(exchange.summary().posts, 0);
            } finally {
              if (action === "REVOKE") await db.query("UPDATE private.kalshi_connection_credentials SET revoked_at=NULL WHERE id=$1",
                [pinned.credentialId]);
            }
          });
        }

        await t.test("acknowledged transfer signs a partial and full reduce-only IOC, then retires flat", async () => {
          assert.equal(process.env.STRATA_LIVE_DECISION_ANALYTICS_ENABLED, "true");
          const moved = await transfer();
          const [{ payload: transferAudit }] = await audited(moved.observationId);
          const attempted = latch();
          const resume = latch();
          const successor = createProductionPersonalSession(db,{
            cooperativeHeldHandoffStaging:{transport},
            kalshiGet: async () => {attempted.open();await resume.wait;throw Error("offline_start_admission_barrier");},
          });
          const opening = successor.start({userId:owner,accountId:account,action:"START"});
          try {
            await Promise.race([attempted.wait,opening.then(()=>assert.fail("START did not reach the barrier"))]);
            const busy = await successor.startTransferredHeld(moved.capability);
            assert.equal(busy.reason,"held_handoff_worker_control_in_progress");
            const stopping = successor.stop({userId:owner,accountId:account,action:"STOP"});
            const held = await successor.startTransferredHeld(moved.capability);
            assert.equal(held.reason,"worker_control_in_progress");
            resume.open();
            await stopping;
          } finally {
            resume.open();
            await opening.catch(()=>{});
          }
          const before = signedPaths.length;
          // A failed signed read before bootstrap writes yields a separate
          // bounded recovery attempt. The original capability stays spent.
          exchange.mockNextBalanceMismatch();
          const failed = await replacement.startTransferredHeld(moved.capability);
          assert.equal(failed.workerStarted,false);
          assert(failed.recoveryCapability);
          assert.equal((await replacement.startTransferredHeld(moved.capability)).workerStarted,false);
          const opened = await replacement.startTransferredHeld(failed.recoveryCapability);
          assert.equal(opened.workerStarted, true, JSON.stringify({opened, transportErrors}));
          assert.ok(signedPaths.length >= before + 7);
          assert.equal((await replacement.startTransferredHeld(moved.capability)).workerStarted, false);
          const receipts = await bootstraps();
          assert.equal(receipts.length, 1);
          assert.equal(receipts[0].payload.observationId, moved.observationId);
          assert.equal(receipts[0].payload.holderId, transferAudit.nextHolder);
          assert.equal(String(receipts[0].payload.fencingToken), transferAudit.nextToken);
          assert.notEqual(receipts[0].payload.signedHistoryDigest, transferAudit.historyDigest);
          assert.equal(receipts[0].payload.firstWorkDeadlineMs, undefined);
          const normalStart = await replacement.start({userId:owner,accountId:account,action:"START"});
          assert.equal(normalStart.workerStarted, false);

          const deadline = Date.now() + 20_000;
          while (replacement.isScheduled(owner, account) && Date.now() < deadline) await pause(25);
          assert.equal(replacement.isScheduled(owner, account), false, JSON.stringify({exchange:exchange.summary(),transportErrors}));
          assert.deepEqual(exchange.summary().submitted.map(({count,filled})=>[count,filled]), [[300,100],[200,200]],
            JSON.stringify({exchange:exchange.summary(),transportErrors}));
          assert.equal(exchange.summary().quantity, 0);
          const final = await readState();
          assert.equal((await currentLease()).state, "released");
          assert.equal((await currentLease()).arm_requested, false);
          const closed = final.account as {reserved_micros:number;cash_micros:number;blocked_reason:unknown};
          assert.deepEqual([closed.reserved_micros,closed.cash_micros,closed.blocked_reason],[0,24900000,null]);
          const intents = (await db.query(`
            SELECT kind,parent_id,state,filled_hundredths::text,request FROM public.v13_production_intent
            WHERE account_id=$1 ORDER BY created_at,id`,[account])).rows;
          assert.deepEqual(intents.map(i=>[i.kind,i.parent_id,i.state,i.filled_hundredths]),
            [["ENTRY",null,"TERMINAL","300"],["EXIT",parentId,"TERMINAL","100"],["EXIT",parentId,"TERMINAL","200"]]);
          assert(intents.slice(1).every(i=>i.request.action==="SELL"&&i.request.reduceOnly===true));
          const markers = (await db.query(`
            SELECT state,client_order_id,worker_fencing_token::text,worker_holder_id,trading_authorized
            FROM private.strata_emergency_exit_reservations WHERE execution_account_id=$1 ORDER BY created_at`,[account])).rows;
          assert.deepEqual(markers.map(m=>[m.state,m.client_order_id,m.worker_fencing_token,m.worker_holder_id,m.trading_authorized]),
            exchange.summary().submitted.map(order=>["RECONCILED",order.id,transferAudit.nextToken,transferAudit.nextHolder,false]));
          const observations = (await db.query(`
            SELECT kind,count(*)::int AS n FROM public.v13_production_observation
            WHERE account_id=$1 AND kind IN ('DIRECT_HELD_LIVE_V1','COOPERATIVE_HELD_RETIRED',
              'COOPERATIVE_HELD_BOOTSTRAP','COOPERATIVE_HELD_FIRST_WORK','DIRECT_ENTRY_LIVE_V1') GROUP BY kind ORDER BY kind`,[account])).rows;
          // Local transfer has no V2 bootstrap acknowledgment or durable first-work slot.
          assert.deepEqual(observations,[
            {kind:"COOPERATIVE_HELD_BOOTSTRAP",n:1},
            {kind:"COOPERATIVE_HELD_RETIRED",n:1},{kind:"DIRECT_HELD_LIVE_V1",n:4},
          ]);
          console.info("COOPERATIVE_HELD_CLOSE", JSON.stringify({feeMode, submits:exchange.summary().submitted.map(({count,filled,sourceAgeMs})=>({count,filled,sourceAgeMs})),stillArmed:false,reservedMicros:closed.reserved_micros}));
          const requestsAfterRetirement=exchange.summary().requests;
          await pause(2_700);
          assert.equal(exchange.summary().requests,requestsAfterRetirement);
          assert.equal(exchange.summary().posts,2);
          assert.deepEqual(await foreign(),otherBefore);
        });

      },
    });
  });

}
