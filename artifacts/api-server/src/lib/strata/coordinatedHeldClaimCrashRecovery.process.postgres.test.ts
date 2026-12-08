import {observeClaimedCustody} from "./fixtures/retainedHeldCustody.fixture";
import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { createPublicKey, generateKeyPairSync, randomUUID, sign } from "node:crypto";
import { once } from "node:events";
import test from "node:test";
import { setTimeout as pause } from "node:timers/promises";
import { pool } from "@workspace/db";
import { canonical, digest } from "../v13-production/types";
import type { CoordinatedHeldRequest } from "./cooperativeHeldHandoff";
import { activatePaperFreeApiRuntime } from "./deployedGitSha";
import { withPublicHeldReplacementFixture } from "./heldSupervisorDispatch.postgres.fixture";
import { createProductionPersonalSession } from "./personalExecutionSupervisor";

type MockGet = { type: "get"; id: string; url: string; headers: [string, string][] };
type MockReply = { type: "reply"; id: string; status: number; url: string; body: string };
type ParentMessage = MockReply | { type: "accept"; receipt: string } | { type: "finish" };
type DestinationMessage = MockGet | { type: "ready"; pid: number; backendPid: number; destinationId: string } |
  { type: "result"; status: string };

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail; });
  return { promise, resolve, reject };
}

async function destinationProcess() {
  assert(process.send && process.argv[3]);
  const send = (message: DestinationMessage) => process.send!(message);
  activatePaperFreeApiRuntime();
  const replies = new Map<string, ReturnType<typeof deferred<MockReply>>>();
  const transport: typeof fetch = async (input, init) => {
    assert.equal(init?.method ?? "GET", "GET");
    const id = randomUUID();
    const reply = deferred<MockReply>();
    replies.set(id, reply);
    send({ type: "get", id, url: String(input), headers: [...new Headers(init?.headers)] });
    const { status, url, body } = await reply.promise;
    replies.delete(id);
    const response = new Response(body, { status, headers: { "content-type": "application/json" } });
    Object.defineProperty(response, "url", { value: url });
    return response;
  };
  const successor = createProductionPersonalSession(pool, { cooperativeHeldHandoffStaging: {
    transport, coordinatorPublicKey: createPublicKey(Buffer.from(process.argv[3], "base64").toString("utf8")),
  } });
  const complete = deferred<void>();
  let attempt: Promise<unknown> | undefined;
  process.on("message", (message: ParentMessage) => {
    if (message.type === "reply") replies.get(message.id)?.resolve(message);
    if (message.type === "accept") {
      assert(!attempt);
      attempt = successor.acceptCoordinatedHeld(message.receipt).then(result => send({ type: "result", status: result.status }));
    }
    if (message.type === "finish") complete.resolve();
  });
  const { rows } = await pool.query("SELECT pg_backend_pid() AS pid");
  send({ type: "ready", pid: process.pid, backendPid: rows[0]!.pid, destinationId: successor.heldHandoffDestinationId! });
  await complete.promise;
  await attempt;
  await successor.quiesce?.();
  await pool.end();
  process.disconnect!();
}

if (process.argv[2] === "--destination") {
  void destinationProcess().catch(error => {
    console.error(error);
    process.exit(1);
  });
} else {
  const mode = process.env.V13_COORDINATED_PROCESS_FEE_MODE ?? "reviewed";
  assert(mode === "reviewed" || mode === "durable");
  test(`two processes recover protective custody after a durable claim and successor crash (${mode})`, { timeout: 60_000 }, async t => {
    const coordinator = generateKeyPairSync("ed25519");
    const signed = <T>(purpose: string, request: T) => ({ request,
      signature: sign(null, Buffer.from(canonical([purpose, request])), coordinator.privateKey).toString("base64url") });
    const originalSetTimeout = globalThis.setTimeout;
    let restoreTimer = () => {};
    try {
      await withPublicHeldReplacementFixture({
        holderId: "offline-two-process-reclaim",
        cooperativeFeeMode: mode,
        expectedProtectivePosts: 0,
        createIncumbent(db, transport, kalshiGet) {
          const timer = t.mock.method(globalThis, "setTimeout",
            (callback: (...values: unknown[]) => void, delay?: number, ...args: unknown[]) =>
              originalSetTimeout(callback, typeof callback === "function" && callback.name === "loop" && delay === 0 ?
                60_000 : delay, ...args));
          restoreTimer = () => { timer.mock.restore(); restoreTimer = () => {}; };
          return createProductionPersonalSession(db, { kalshiGet, cooperativeHeldHandoffStaging: {
            transport, coordinatorPublicKey: coordinator.publicKey,
          } });
        },
        async exercise({ db, owner, account, otherAccount, sha, incumbent, transport, exchange, readState }) {
          assert(incumbent);
          const publicKey = Buffer.from(coordinator.publicKey.export({ type: "spki", format: "pem" })).toString("base64");
          const child = fork(process.argv[1]!, ["--destination", publicKey], { execArgv: [] });
          const exited = once(child, "exit");
          const ready = deferred<Extract<DestinationMessage, { type: "ready" }>>();
          const firstSignedRead = deferred<void>();
          const releaseRead = deferred<void>();
          const result = deferred<string>();
          const failure = deferred<never>();
          const send = (message: ParentMessage) => child.send(message);
          const waitFor = <T>(promise: Promise<T>) => Promise.race([promise, failure.promise,
            exited.then(([code, signal]) => assert.fail(`destination exited early (${code}, ${signal})`))]);
          let blocked = false;
          child.on("message", (message: DestinationMessage) => {
            if (message.type === "ready") ready.resolve(message);
            if (message.type === "result") result.resolve(message.status);
            if (message.type === "get") void (async () => {
              const response = await transport(message.url, { method: "GET", headers: message.headers });
              if (!blocked && new URL(message.url).pathname.endsWith("/portfolio/balance")) {
                blocked = true;
                firstSignedRead.resolve();
                await releaseRead.promise;
              }
              if (child.connected) send({ type: "reply", id: message.id, status: response.status,
                url: response.url, body: await response.text() });
            })().catch(failure.reject);
          });

          const observation = async (id: string) => (await db.query(`SELECT kind,digest,payload
            FROM public.v13_production_observation WHERE id=$1 AND account_id=$2`, [id, account])).rows[0];
          const lease = async () => (await db.query(`SELECT holder_id,fencing_token::text,state,arm_requested,
            xmin::text AS version FROM private.kalshi_account_worker_lease WHERE execution_account_id=$1`, [account])).rows[0]!;
          const foreign = async () => (await db.query(`SELECT to_jsonb(a) AS account
            FROM public.v13_production_account a WHERE id=$1`, [otherAccount])).rows[0];
          try {
            const { pid, backendPid, destinationId } = await waitFor(ready.promise);
            const { rows: [incumbentBackend] } = await db.query("SELECT pg_backend_pid() AS pid");
            assert.notEqual(backendPid, incumbentBackend?.pid);
            assert.equal(pid, child.pid);
            assert.notEqual(pid, process.pid);
            const otherBefore = await foreign();
            const before = await lease();
            const request: CoordinatedHeldRequest = { version: 1, operationId: randomUUID(), ownerId: owner, accountId: account,
              releaseSha: sha, incumbentHolderId: before.holder_id, fencingToken: before.fencing_token,
              destinationId, expiresAtMs: Date.now() + 3500 };
            const drained = await incumbent.drainCoordinatedHeldIncumbent(signed("STRATA_COORDINATED_HELD_HANDOFF_V1", request));
            assert.equal(drained.status, "DRAINED");
            restoreTimer();
            const receipt = JSON.parse(drained.serializedReceipt);
            const claimId = `held-claim:${request.operationId}`;
            const reclaimId = `held-reclaim:${request.operationId}`;
            send({ type: "accept", receipt: drained.serializedReceipt });
            await waitFor(Promise.race([firstSignedRead.promise, result.promise.then(status => assert.fail(status))]));
            const claim = await observation(claimId);
            assert.equal(claim?.kind, "COOPERATIVE_HELD_COORDINATED_CLAIM");
            assert.equal(claim?.digest, digest(claim?.payload));
            assert.equal(claim?.payload.request.destinationId, destinationId);
            assert.equal(await observation(receipt.payload.id), undefined);
            assert.deepEqual(await lease(), { ...before, arm_requested: false, version: receipt.payload.scope.leaseVersion });
            assert.equal(incumbent.isScheduled(owner, account), false);
            assert.equal(exchange.summary().posts, 0);

            assert(child.kill("SIGKILL"));
            assert.deepEqual(await exited, [null, "SIGKILL"]);
            releaseRead.resolve();
            assert.deepEqual(await observation(claimId), claim);
            assert.equal(await observation(receipt.payload.id), undefined);
            await pause(Math.max(0, request.expiresAtMs - Date.now()) + 30);
            const issuedAtMs = Date.now();
            const command = signed("STRATA_COORDINATED_HELD_CLAIM_RECOVERY_V1", {
              version: 2 as const, receiptDigest: digest(receipt), claimDigest: claim!.digest as string,
              issuedAtMs, expiresAtMs: issuedAtMs + 12_000,
            });
            const assertCustody = await observeClaimedCustody(readState);
            const recovered = await incumbent.reclaimCoordinatedHeldIncumbent(drained.serializedReceipt, command);
            assert(recovered.status === "COMMITTED" && recovered.start.workerStarted, JSON.stringify(recovered));
            assert.equal(recovered.observationId, reclaimId);


            const final = await assertCustody(exchange);
            assert(incumbent.isScheduled(owner, account));
            assert.deepEqual(await observation(claimId), claim);
            assert.equal(await observation(receipt.payload.id), undefined);
            const audit = await observation(reclaimId);
            assert.equal(audit?.kind, "COOPERATIVE_HELD_COORDINATED_RECLAIM");
            assert.equal(audit?.digest, digest(audit?.payload));
            assert.deepEqual(audit?.payload.authorization, command);
            assert(audit?.payload.grantExpiryVerifiedAtMs >= command.request.issuedAtMs);
            assert(audit?.payload.grantExpiryVerifiedAtMs < command.request.expiresAtMs);
            const lifecycle = (final.observations as { kind: string; payload: { observationId?: string } }[])
              .filter(row => row.payload.observationId === reclaimId).map(row => row.kind).sort();
            assert.deepEqual(lifecycle, ["COOPERATIVE_HELD_BOOTSTRAP"]);
            // Reclaim has no V2 destination bootstrap acknowledgement or deadline slot.
            const bootstrap = await observation(`held-bootstrap:${reclaimId}`);
            assert.equal(bootstrap?.digest, digest(bootstrap?.payload));
            assert.equal(bootstrap?.payload.firstWorkDeadlineMs, undefined);
            assert.equal(bootstrap?.payload.holderId, before.holder_id);
            assert.equal(String(bootstrap?.payload.fencingToken), audit?.payload.nextToken);
            assert.deepEqual(await incumbent.reclaimCoordinatedHeldIncumbent(drained.serializedReceipt, command), { status: "REFUSED" });
            const { version, ...retained } = await lease();
            assert.notEqual(version, receipt.payload.scope.leaseVersion);
            assert.deepEqual(retained, { holder_id: before.holder_id, fencing_token: audit?.payload.nextToken,
              state: "owned", arm_requested: false });
            assert.deepEqual(await foreign(), otherBefore);
            console.info(JSON.stringify({ mode, incumbentPid: process.pid, successorPid: pid, incumbentBackend: incumbentBackend?.pid, successorBackend: backendPid, crashedAfterClaim: true, heldHundredths: exchange.summary().quantity, sends: exchange.summary().posts, newEntries: 0 }));
          } finally {
            releaseRead.resolve();
            if (child.exitCode === null && child.signalCode === null) child.kill();
            await exited;
          }
        },
      });
    } finally {
      restoreTimer();
    }
  });
}
