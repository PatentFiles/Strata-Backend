import {installDecisionBrtiFixture} from "./fixtures/decisionBrti.fixture";
import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { createPublicKey, generateKeyPairSync, randomUUID, sign } from "node:crypto";
import { once } from "node:events";
import test from "node:test";
import { setTimeout as pause } from "node:timers/promises";
import { pool, type Pool, type PoolClient } from "@workspace/db";
import { canonical, digest } from "../v13-production/types";
import type { CoordinatedHeldRequest, CoordinatedHeldTransferRecoveryAuthorization, HeldBootstrapAcknowledgment,
  HeldTransferAcknowledgment }
  from "./cooperativeHeldHandoff";
import { activatePaperFreeApiRuntime } from "./deployedGitSha";
import { withPublicHeldReplacementFixture } from "./heldSupervisorDispatch.postgres.fixture";
import { createProductionPersonalSession } from "./personalExecutionSupervisor";
import { createDatabaseUserScopePort } from "./userScopeDatabase";

const mode = process.env.V13_COORDINATED_PROCESS_FEE_MODE ?? "reviewed";
const scenario = process.env.V13_COORDINATED_TRANSFER_RECOVERY_CASE ?? "crash";
const transferKind = "COOPERATIVE_HELD_LEASE_HANDOFF";
const bootstrapKind = "COOPERATIVE_HELD_BOOTSTRAP";
const firstWorkKind = "COOPERATIVE_HELD_FIRST_WORK";
const recoveryKind = "COOPERATIVE_HELD_TRANSFER_RECOVERY";
const delayedBootstrapReply = scenario === "bootstrap-delayed-ack";
const delayedReplacementReply = scenario === "replacement-bootstrap-delayed-ack";
const contendedFirstWork = /^bootstrap-recovery-first-work-race-(commit|rollback)$/.test(scenario);
const rollsBackFirstWork = scenario === "bootstrap-recovery-first-work-race-rollback";
const bootstrapCrash = scenario === "bootstrap-crash-after-commit";
const bootstrapRecovery = bootstrapCrash || scenario.startsWith("bootstrap-recovery-");
const lateOriginal = scenario === "bootstrap-recovery-late-original";
const firstWorkCommitted = scenario === "bootstrap-recovery-begun" || scenario === "bootstrap-recovery-first-work-ack-lost";
const lostFirstWorkReply = scenario === "bootstrap-recovery-first-work-ack-lost";
const lostBootstrapReply = scenario === "bootstrap-ack-lost" || scenario === "bootstrap-recovery-ack-lost";
const lostTakeoverReply = /^(bootstrap-recovery-takeover|recovery)-ack-lost-(applied|rollback)$/.test(scenario);
const unknownOrder = scenario === "unknown-order" || scenario === "bootstrap-recovery-unknown-order";
const positionMismatch = scenario === "bootstrap-recovery-position-mismatch";
const openingControl = /^bootstrap-opening-(stop|kill)$/.test(scenario);
const firstWorkControl = /^bootstrap-first-work-(stop|kill)$/.test(scenario);
const recoveryOpeningControl = /^recovery-opening-(stop|kill)$/.test(scenario);
const proofTimesOut = scenario === "recovery-proof-timeout";
const commitsBootstrap = scenario === "bootstrapped" || lostBootstrapReply || bootstrapRecovery ||
  delayedBootstrapReply || openingControl || firstWorkControl;
const holdAfterCrash = scenario === "crash-hold";
const recovers = holdAfterCrash || scenario === "crash" || scenario === "hang" || bootstrapCrash || lateOriginal ||
  rollsBackFirstWork || delayedReplacementReply;
const runsBootstrap = delayedBootstrapReply;

type MockReply = { type: "reply"; id: string; status: number; url: string; body: string };
type ParentMessage = MockReply | { type: "accept"; receipt: string } |
  { type: "recover"; receipt: string; authorization: CoordinatedHeldTransferRecoveryAuthorization } |
  { type: "resume" | "work" } |
  { type: "safety"; ownerId: string; action: "STOP" | "KILL" };
type DestinationMessage = { type: "exchange"; id: string; url: string; headers: [string, string][]; method: string; body?: string } |
  { type: "ready"; pid: number; backendPid: number; destinationId: string } |
  { type: "transfer"; acknowledgment: HeldTransferAcknowledgment } | { type: "paused" } |
  { type: "bootstrap-committed"; committedByMs: number } | { type: "bootstrap-ack"; acknowledgment: HeldBootstrapAcknowledgment } |
  { type: "work-committed" } | { type: "work-commit-pending"; backendPid: number } | { type: "first-work"; scheduled: boolean } |
  { type: "safety"; ok: boolean } |
  { type: "result"; status: string; started: boolean; timersInstalled: number; observationId?: string };

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail; });
  return { promise, resolve, reject };
}

function injectedPool(db: Pool, beforeConnect: () => Promise<void>, lostAckKind?: string, applied = true,
  afterCommit?: (client: PoolClient, kind: unknown) => Promise<void>,
  beforeCommit?: (client: PoolClient, kind: unknown) => Promise<void>): Pool {
  return new Proxy(db, { get(target, property) {
    if (property === "query") return target.query.bind(target);
    if (property !== "connect") return Reflect.get(target, property);
    return async () => {
      await beforeConnect();
      const client = await db.connect();
      let observationKind: unknown;
      return new Proxy(client, { get(target, property) {
        if (property === "query") return async (sql: string, args?: unknown[]) => {
          if (sql.startsWith("INSERT INTO public.v13_production_observation")) observationKind = args?.[2];
          if (sql === "COMMIT" && observationKind) {
            await beforeCommit?.(client, observationKind);
            if (observationKind === lostAckKind) {
              if (applied) await client.query(sql);
              throw Error("injected_commit_ack_lost");
            }
            const committed = await client.query(sql);
            await afterCommit?.(client, observationKind);
            return committed;
          }
          return client.query(sql, args);
        };
        const value: unknown = Reflect.get(target, property);
        return typeof value === "function" ? value.bind(target) : value;
      } });
    };
  } });
}

async function destinationProcess() {
  assert(process.send && process.argv[3]);
  const send = (message: DestinationMessage) => process.send!(message);
  const replacementProcess = process.argv[2] === "--recovery-destination";
  activatePaperFreeApiRuntime();
  // Hold the first callback independently of the acknowledgement and admission.
  const timeout = globalThis.setTimeout;
  const firstWork = deferred<void>();
  let timersInstalled = 0;
  globalThis.setTimeout = ((callback: (...values: unknown[]) => unknown, delay?: number, ...args: unknown[]) => {
    if (callback.name !== "loop" || delay !== 0) return timeout(callback, delay, ...args);
    timersInstalled++;
    return timeout(() => {
      void firstWork.promise.then(async () => {
        await callback(...args);
        const { ownerId, accountId } = ownerScope!;
        send({ type: "first-work", scheduled: successor.isScheduled(ownerId, accountId) });
      }).catch(error => { console.error(error); process.exit(1); });
    }, delay);
  }) as typeof setTimeout;
  let ownerScope: { ownerId: string; accountId: string } | undefined;
  const replies = new Map<string, (reply: MockReply) => void>();
  const transport: typeof fetch = async (input, init) => {
    const method = init?.method ?? "GET";
    assert(method === "GET" || ((runsBootstrap || replacementProcess) && method === "POST" && typeof init?.body === "string"));
    const id = randomUUID();
    const reply = new Promise<MockReply>(resolve => replies.set(id, resolve));
    send({ type: "exchange", id, url: String(input), headers: [...new Headers(init?.headers)], method,
      ...(typeof init?.body === "string" ? { body: init.body } : {}) });
    const { status, url, body } = await reply;
    replies.delete(id);
    const response = new Response(body, { status, headers: { "content-type": "application/json" } });
    Object.defineProperty(response, "url", { value: url });
    return response;
  };
  installDecisionBrtiFixture(async()=>({price:"100100"}));
  globalThis.fetch = transport;
  const resume = deferred<void>();
  const wallClock = Date.now;
  let transferAcknowledgedAtMs = 0;
  let pauseBeforeBootstrap = false;
  let pauseBeforeScheduling = false;
  const broken = scenario === "transfer-ack-lost" ? transferKind : lostBootstrapReply ? bootstrapKind :
    lostFirstWorkReply || contendedFirstWork ? firstWorkKind : undefined;
  const db = injectedPool(pool, async () => {
    if (!pauseBeforeBootstrap && !pauseBeforeScheduling) return;
    pauseBeforeBootstrap = false;
    pauseBeforeScheduling = false;
    send({ type: "paused" });
    await resume.promise;
  }, broken, !rollsBackFirstWork, async (client, kind) => {
    if (kind === firstWorkKind && firstWorkCommitted) {
      send({ type: "work-committed" });
      await resume.promise;
    }
    if (kind !== bootstrapKind) return;
    if (openingControl) pauseBeforeScheduling = true;
    if (delayedBootstrapReply || (replacementProcess && delayedReplacementReply)) {
      const { rows } = await client.query("SELECT floor(extract(epoch FROM clock_timestamp())*1000)::bigint::text AS now_ms");
      send({ type: "bootstrap-committed", committedByMs: Number(rows[0]!.now_ms) });
      await resume.promise;
    }
  }, async (client, kind) => {
    if (!contendedFirstWork || kind !== firstWorkKind) return;
    // The real transaction has staged the heartbeat and slot. Keep its
    // account row locked until PostgreSQL reports the recoverer waiting on it.
    const { rows } = await client.query("SELECT pg_backend_pid() AS pid");
    send({ type: "work-commit-pending", backendPid: rows[0]!.pid });
    await resume.promise;
    if (rollsBackFirstWork) await client.query("ROLLBACK");
  });
  const successor = createProductionPersonalSession(db, { cooperativeHeldHandoffStaging: {
    transport, coordinatorPublicKey: createPublicKey(Buffer.from(process.argv[3], "base64").toString("utf8")),
    onTransferAcknowledged(acknowledgment) {
      transferAcknowledgedAtMs = wallClock();
      pauseBeforeBootstrap = !commitsBootstrap;
      send({ type: "transfer", acknowledgment });
    },
    onBootstrapAcknowledged(acknowledgment) { send({ type: "bootstrap-ack", acknowledgment }); },
  } });
  const independentSafety = createDatabaseUserScopePort(pool, { session: createProductionPersonalSession(pool) });
  let attempt: Promise<unknown> | undefined;
  process.on("message", (message: ParentMessage) => {
    if (message.type === "reply") replies.get(message.id)?.(message);
    if (message.type === "accept") {
      assert(!attempt);
      ownerScope = JSON.parse(message.receipt).payload.scope;
      attempt = successor.acceptCoordinatedHeld(message.receipt).then(result => send({ type: "result", status: result.status,
        started: result.status === "COMMITTED" && result.start.workerStarted === true, timersInstalled }));
    }
    if (message.type === "recover") {
      assert(replacementProcess && !attempt);
      ownerScope = JSON.parse(message.receipt).payload.scope;
      attempt = successor.recoverCoordinatedHeldTransfer(message.receipt, message.authorization).then(result =>
        send({ type: "result", status: result.status, started: result.status === "COMMITTED" && result.start.workerStarted === true,
          timersInstalled, ...("observationId" in result ? { observationId: result.observationId } : {}) }));
    }
    if (message.type === "resume") {
      // A stale successor clock must still lose to the durable lease CAS.
      if (scenario === "hang") Date.now = () => transferAcknowledgedAtMs + 1;
      resume.resolve();
    }
    if (message.type === "work") firstWork.resolve();
    if (message.type === "safety") void independentSafety.safetyControl(message.ownerId, message.action)
      .then(result => send({ type: "safety", ok: result.ok }));
  });
  const { rows } = await pool.query("SELECT pg_backend_pid() AS pid");
  send({ type: "ready", pid: process.pid, backendPid: rows[0]!.pid, destinationId: successor.heldHandoffDestinationId! });
}

if (process.argv[2] === "--destination" || process.argv[2] === "--recovery-destination") {
  void destinationProcess().catch(error => { console.error(error); process.exit(1); });
} else {
  assert(mode === "reviewed" || mode === "durable");
  test(`two processes test post-transfer held custody (${mode}/${scenario})`, { timeout: 60_000 }, async t => {
    const coordinator = generateKeyPairSync("ed25519");
    const signed = <T>(purpose: string, request: T) => ({ request,
      signature: sign(null, Buffer.from(canonical([purpose, request])), coordinator.privateKey).toString("base64url") });
    const timeout = globalThis.setTimeout;
    let restoreTimer = () => {};
    try {
      await withPublicHeldReplacementFixture({
        holderId: "offline-post-transfer-recovery", cooperativeFeeMode: mode,
        expectedProtectivePosts: holdAfterCrash ? 0 : recovers || runsBootstrap ? 2 : 0,
        createIncumbent(db, transport, kalshiGet) {
          const timer = t.mock.method(globalThis, "setTimeout",
            (callback: (...values: unknown[]) => void, delay?: number, ...args: unknown[]) =>
              timeout(callback, callback.name === "loop" && delay === 0 ? 60_000 : delay, ...args));
          restoreTimer = () => { timer.mock.restore(); restoreTimer = () => {}; };
          return createProductionPersonalSession(db, { kalshiGet, cooperativeHeldHandoffStaging: {
            transport, coordinatorPublicKey: coordinator.publicKey,
          } });
        },
        async exercise({ db, owner, account, otherAccount, sha, incumbent, transport, exchange, readState, signedPaths }) {
          assert(incumbent);
          const publicKey = Buffer.from(coordinator.publicKey.export({ type: "spki", format: "pem" })).toString("base64");
          const child = fork(process.argv[1]!, ["--destination", publicKey], { execArgv: [] });
          const exited = once(child, "exit");
          const remoteReplacement = bootstrapCrash || lateOriginal || rollsBackFirstWork || delayedReplacementReply
            ? fork(process.argv[1]!, ["--recovery-destination", publicKey], { execArgv: [] }) : undefined;
          const replacementExited = remoteReplacement && once(remoteReplacement, "exit");
          const replacementReady = deferred<Extract<DestinationMessage, { type: "ready" }>>();
          const replacementResult = deferred<Extract<DestinationMessage, { type: "result" }>>();
          const replacementBootstrapped = deferred<number>();
          const ready = deferred<Extract<DestinationMessage, { type: "ready" }>>();
          const acknowledged = deferred<HeldTransferAcknowledgment>();
          const activationAcknowledged = deferred<HeldBootstrapAcknowledgment>();
          const paused = deferred<void>();
          const bootstrapped = deferred<number>();
          const workCommitted = deferred<void>();
          const workCommitPending = deferred<number>();
          const firstWork = deferred<boolean>();
          const safetyResult = deferred<boolean>();
          const result = deferred<Extract<DestinationMessage, { type: "result" }>>();
          const failure = deferred<never>();
          const waitFor = <T>(promise: Promise<T>) => Promise.race([promise, failure.promise,
            exited.then(([code, signal]) => assert.fail(`destination exited early (${code}, ${signal})`))]);
          let acknowledgments = 0;
          let activationAcknowledgments = 0;
          let childReads = 0;
          let replacementReads = 0;
          let replacementRecoveryId: string | undefined;
          const send = (message: ParentMessage) => child.send(message);
          child.on("message", (message: DestinationMessage) => {
            if (message.type === "ready") ready.resolve(message);
            if (message.type === "transfer") { acknowledgments++; acknowledged.resolve(message.acknowledgment); }
            if (message.type === "bootstrap-ack") { activationAcknowledgments++; activationAcknowledged.resolve(message.acknowledgment); }
            if (message.type === "paused") paused.resolve();
            if (message.type === "bootstrap-committed") bootstrapped.resolve(message.committedByMs);
            if (message.type === "work-committed") workCommitted.resolve();
            if (message.type === "work-commit-pending") workCommitPending.resolve(message.backendPid);
            if (message.type === "first-work") firstWork.resolve(message.scheduled);
            if (message.type === "safety") safetyResult.resolve(message.ok);
            if (message.type === "result") result.resolve(message);
            if (message.type === "exchange") void (async () => {
              if (message.method === "GET") childReads++;
              else {
                assert(runsBootstrap && message.method === "POST");
                const id = (await acknowledged.promise).observationId;
                assert.equal((await observation(`held-first-work:${id}`))?.kind, firstWorkKind);
              }
              const response = await transport(message.url, { method: message.method, headers: message.headers, body: message.body });
              if (child.connected) send({ type: "reply", id: message.id, status: response.status,
                url: response.url, body: await response.text() });
            })().catch(failure.reject);
          });
          const observation = async (id: string) => (await db.query(`SELECT kind,digest,payload
            FROM public.v13_production_observation WHERE id=$1 AND account_id=$2`, [id, account])).rows[0];
          remoteReplacement?.on("message", (message: DestinationMessage) => {
            if (message.type === "ready") replacementReady.resolve(message);
            if (message.type === "result") replacementResult.resolve(message);
            if (message.type === "bootstrap-committed") replacementBootstrapped.resolve(message.committedByMs);
            if (message.type === "exchange") void (async () => {
              if (message.method === "GET") replacementReads++;
              else {
                assert.equal(message.method, "POST");
                const first = await observation(`held-first-work:${replacementRecoveryId}`);
                const bootstrap = await observation(`held-bootstrap:${replacementRecoveryId}`);
                assert.equal(first, undefined);
                assert.equal(bootstrap?.kind, bootstrapKind);
                assert.equal(bootstrap?.payload.firstWorkDeadlineMs, undefined);
              }
              const reply = await transport(message.url, { method: message.method, headers: message.headers, body: message.body });
              if (remoteReplacement.connected) remoteReplacement.send({ type: "reply", id: message.id,
                status: reply.status, url: reply.url, body: await reply.text() });
            })().catch(failure.reject);
          });
          const lease = async () => (await db.query(`SELECT holder_id,fencing_token::text,state,arm_requested,account_kill,
            xmin::text AS version FROM private.kalshi_account_worker_lease WHERE execution_account_id=$1`, [account])).rows[0]!;
          const ownerControl = async () => (await db.query(`SELECT owner_control_epoch::text AS epoch, kill_switch, execution_enabled
            FROM public.v13_production_account WHERE id=$1 AND owner_user_id=$2::uuid`, [account, owner])).rows[0]!;
          const foreign = async () => (await db.query(`SELECT to_jsonb(a) AS account, to_jsonb(w) AS lease
            FROM public.v13_production_account a LEFT JOIN private.kalshi_account_worker_lease w
            ON w.execution_account_id=a.id WHERE a.id=$1`, [otherAccount])).rows[0];
          const otherBefore = await foreign();
          const recoveryPreSchedule = deferred<void>();
          const resumeRecovery = deferred<void>();
          let pauseRecoveryAdmission = false;
          const recoveryDb = recoveryOpeningControl ? injectedPool(db, async () => {
            if (!pauseRecoveryAdmission) return;
            pauseRecoveryAdmission = false;
            recoveryPreSchedule.resolve();
            await resumeRecovery.promise;
          }, undefined, true, async (_client, kind) => { if (kind === bootstrapKind) pauseRecoveryAdmission = true; }) :
            lostTakeoverReply ? injectedPool(db, async () => {}, recoveryKind, scenario.endsWith("-applied")) : db;
          const proofGetEntered = deferred<AbortSignal>();
          const finishProofGet = deferred<void>();
          const proofGetReturned = deferred<void>();
          let proofReads = 0;
          const blockedProofTransport: typeof fetch = async (input, init) => {
            proofReads++;
            assert.equal(init?.method, "GET");
            assert(new URL(String(input)).pathname.endsWith("/portfolio/balance"));
            assert(init.signal);
            proofGetEntered.resolve(init.signal);
            await finishProofGet.promise; // Deliberately ignore the signal.
            const response = await transport(input, init);
            proofGetReturned.resolve();
            return response;
          };
          const mismatchedHistoryTransport: typeof fetch = async (input, init) => {
            const response = await transport(input, init);
            const path = new URL(String(input)).pathname;
            if (!path.endsWith(unknownOrder ? "/portfolio/orders" : "/portfolio/positions")) return response;
            const body = await response.json() as { orders: Record<string, unknown>[]; market_positions: Record<string, unknown>[] };
            if (unknownOrder) body.orders.push({ ...body.orders[0], order_id: "unattributed-order", client_order_id: "unattributed-client" });
            else {
              assert.equal(body.market_positions.length, 1);
              body.market_positions[0]!.position_fp = "-2.00";
            }
            const altered = new Response(JSON.stringify(body), { status: response.status, headers: response.headers });
            Object.defineProperty(altered, "url", { value: response.url });
            return altered;
          };
          const staging = { transport: unknownOrder || positionMismatch ? mismatchedHistoryTransport : proofTimesOut ? blockedProofTransport : transport,
            coordinatorPublicKey: coordinator.publicKey };
          let consumed=0;
          if(holdAfterCrash)installDecisionBrtiFixture(async()=>({
            price:["100100","99950","99960","99970"][Math.min(consumed,3)]!,
            observed:()=>{consumed++;}
          }));
          const recovery = createProductionPersonalSession(recoveryDb, { cooperativeHeldHandoffStaging: staging });
          const independent = createProductionPersonalSession(db);
          const independentSafety = createDatabaseUserScopePort(db, { session: independent });
          const applyIndependentSafety = async () => {
            const action = scenario.endsWith("-kill") ? "KILL" : "STOP";
            const priorLease = await lease();
            const priorControl = await ownerControl();
            if (recoveryOpeningControl) {
              send({ type: "safety", ownerId: owner, action });
              assert.equal(await waitFor(safetyResult.promise), true);
            } else {
              assert.equal((await independentSafety.safetyControl(owner, action)).ok, true);
            }
            const newLease = await lease();
            const newControl = await ownerControl();
            assert.equal(newControl.epoch, String(BigInt(priorControl.epoch) + 1n));
            assert.equal(newControl.kill_switch, action === "KILL");
            assert.equal(newControl.execution_enabled, action !== "KILL");
            assert.notEqual(newLease.version, priorLease.version);
            assert.equal(newLease.holder_id, priorLease.holder_id);
            assert.equal(newLease.fencing_token, action === "KILL" ? String(BigInt(priorLease.fencing_token) + 1n) : priorLease.fencing_token);
            assert.equal(newLease.arm_requested, false);
            assert.equal(newLease.account_kill, action === "KILL");
            assert.equal(newLease.state, action === "KILL" ? "killed" : "owned");
            return newLease;
          };
          const started = (workerStarted: boolean) => ({ type: "result", status: "COMMITTED",
            started: workerStarted, timersInstalled: Number(workerStarted) });
          try {
            const { pid, backendPid, destinationId } = await waitFor(ready.promise);
            assert.equal(pid, child.pid);
            assert.notEqual(pid, process.pid);
            assert.notEqual(backendPid, (await db.query("SELECT pg_backend_pid() AS pid")).rows[0]!.pid);
            const before = await lease();
            const request: CoordinatedHeldRequest = { version: 1, operationId: randomUUID(), ownerId: owner, accountId: account,
              releaseSha: sha, incumbentHolderId: before.holder_id, fencingToken: before.fencing_token,
              destinationId, expiresAtMs: Date.now() + 10_000 };
            const drain = await incumbent.drainCoordinatedHeldIncumbent(signed("STRATA_COORDINATED_HELD_HANDOFF_V1", request));
            assert.equal(drain.status, "DRAINED");
            restoreTimer();
            const receipt = JSON.parse(drain.serializedReceipt);
            const transferId = receipt.payload.id as string;
            const recoveryId = `held-transfer-recovery:${request.operationId}`;
            const recoveryClaimId = `held-transfer-recovery-claim:${request.operationId}`;
            const claimId = `held-claim:${request.operationId}`;
            const bootId = `held-bootstrap:${transferId}`;
            const firstWorkId = `held-first-work:${transferId}`;
            replacementRecoveryId = recoveryId;
            send({ type: "accept", receipt: drain.serializedReceipt });
            let ack: HeldTransferAcknowledgment;
            let bootstrapAck: HeldBootstrapAcknowledgment | undefined;
            if (scenario === "transfer-ack-lost") {
              assert.deepEqual(await waitFor(result.promise), { ...started(false), status: "COMMIT_UNKNOWN" });
              const transfer = await observation(transferId);
              ack = { observationId: transferId, bootstrapDeadlineMs: transfer!.payload.bootstrapDeadlineMs,
                transferDigest: transfer!.digest, signature: "A".repeat(86) };
              assert.equal(acknowledgments, 0);
            } else {
              ack = await waitFor(acknowledged.promise);
              if (delayedBootstrapReply) {
                assert(await waitFor(bootstrapped.promise) < ack.bootstrapDeadlineMs);
              } else if (openingControl) {
                await waitFor(paused.promise);
                const marker = await observation(bootId);
                assert.equal(marker?.kind, bootstrapKind);
                assert.equal(marker?.payload.leaseVersion, (await lease()).version);
                assert.equal(marker?.payload.ownerControlEpoch, (await ownerControl()).epoch);
                const controlled = await applyIndependentSafety();
                const reads = childReads;
                send({ type: "resume" });
                assert.deepEqual(await waitFor(result.promise), started(false));
                assert.deepEqual(await lease(), controlled);
                assert.equal(childReads, reads);
              } else if (commitsBootstrap) {
                assert.deepEqual(await waitFor(result.promise),
                  started(scenario === "bootstrapped" || firstWorkControl || (bootstrapRecovery && !lostBootstrapReply)));
                if (bootstrapRecovery && !lostBootstrapReply) bootstrapAck = await waitFor(activationAcknowledged.promise);
                if (firstWorkControl) {
                  const marker = await observation(bootId);
                  assert.equal(marker?.kind, bootstrapKind);
                  const scheduledLease = await lease();
                  assert.equal(scheduledLease.version, marker?.payload.leaseVersion);
                  assert.equal((await ownerControl()).epoch, marker?.payload.ownerControlEpoch);
                  assert.notEqual(scheduledLease.version, (await observation(transferId))?.payload.nextLeaseVersion);
                  const controlled = await applyIndependentSafety();
                  const reads = childReads;
                  send({ type: "work" });
                  assert.equal(await waitFor(firstWork.promise), false);
                  assert.deepEqual(await lease(), controlled);
                  assert.equal(await observation(firstWorkId), undefined);
                  assert.equal(childReads, reads);
                }
              } else {
                await waitFor(Promise.race([paused.promise, result.promise.then(value => assert.fail(JSON.stringify(value)))]));
              }
              assert.equal(acknowledgments, 1);
            }
            const claim = await observation(claimId);
            const transfer = await observation(transferId);
            assert.equal(transfer?.kind, transferKind);
            assert.equal(transfer?.digest, ack.transferDigest);
            assert.equal(transfer?.digest, digest(transfer?.payload));
            assert.equal(claim?.payload.request.destinationId, destinationId);
            assert.equal(incumbent.isScheduled(owner, account), false);
            assert.equal(exchange.summary().posts, 0);
            const activation = await observation(bootId);
            assert.equal(activation?.kind, commitsBootstrap ? bootstrapKind : undefined);
            if (!commitsBootstrap) assert.deepEqual(await lease(), { holder_id: transfer?.payload.nextHolder,
              fencing_token: transfer?.payload.nextToken, state: "owned", arm_requested: false, account_kill: false,
              version: transfer?.payload.nextLeaseVersion });
            if (bootstrapRecovery) {
              assert(activation);
              assert.equal(activation.digest, digest(activation.payload));
              assert.equal(activation.payload.leaseVersion, (await lease()).version);
              assert.equal(activation.payload.ownerControlEpoch, (await ownerControl()).epoch);
              assert.equal(activation.payload.firstWorkDeadlineMs, ack.bootstrapDeadlineMs + 5000);
              assert.equal(await observation(firstWorkId), undefined);
              assert.equal(activationAcknowledgments, Number(!lostBootstrapReply));
              if (lostBootstrapReply) {
                // The durable row cannot stand in for a positive reply.
                bootstrapAck = { observationId: bootId, bootstrapDigest: activation.digest,
                  firstWorkDeadlineMs: activation.payload.firstWorkDeadlineMs, signature: "A".repeat(86) };
              } else {
                assert.equal(bootstrapAck?.observationId, bootId);
                assert.equal(bootstrapAck?.bootstrapDigest, activation.digest);
              }
              if (bootstrapCrash) {
                assert(child.kill("SIGKILL"));
                assert.deepEqual(await exited, [null, "SIGKILL"]);
              }
              if (firstWorkCommitted) {
                const reads = childReads;
                send({ type: "work" });
                if (lostFirstWorkReply) assert.equal(await waitFor(firstWork.promise), false);
                else await waitFor(workCommitted.promise);
                const marker = await observation(firstWorkId);
                assert.equal(marker?.kind, firstWorkKind);
                assert.equal(marker?.digest, digest(marker?.payload));
                assert.equal(marker?.payload.leaseVersion, (await lease()).version);
                assert.equal(marker?.payload.bootstrapDigest, activation.digest);
                assert.equal(marker?.payload.bootstrapLeaseVersion, activation.payload.leaseVersion);
                assert.equal(childReads, reads);
                assert.equal(exchange.summary().posts, 0);
              }
            }
            if (bootstrapCrash) {
              const recordedLease = await lease();
              const ordinaryStart = await independent.start({ userId: owner, accountId: account, action: "START" });
              assert.equal(ordinaryStart.workerStarted, false);
              assert.equal(independent.isScheduled(owner, account), false);
              assert.deepEqual(await lease(), recordedLease);
            }

            const command = (instance = recovery, issuedAtMs = Date.now(), validityMs = 12_000,
              replacementId = instance.heldHandoffDestinationId!, activationProof = bootstrapAck):
              CoordinatedHeldTransferRecoveryAuthorization => {
              const common = { receiptDigest: digest(receipt), acknowledgment: ack, recoveryDestinationId: replacementId,
                issuedAtMs, expiresAtMs: issuedAtMs + validityMs };
              return activationProof
                ? signed("STRATA_COORDINATED_HELD_BOOTSTRAP_RECOVERY_V2", { ...common, version: 2, bootstrapAcknowledgment: activationProof })
                : signed("STRATA_COORDINATED_HELD_TRANSFER_RECOVERY_V1", { ...common, version: 1 });
            };
            if (bootstrapCrash) {
              assert.deepEqual(await recovery.recoverCoordinatedHeldTransfer(drain.serializedReceipt, command()), { status: "REFUSED" });
              const fastClock = createProductionPersonalSession(db, { cooperativeHeldHandoffStaging: staging });
              const realNow = Date.now;
              try {
                Date.now = () => bootstrapAck!.firstWorkDeadlineMs + 1;
                assert.deepEqual(await fastClock.recoverCoordinatedHeldTransfer(drain.serializedReceipt, command(fastClock)),
                  { status: "REFUSED" });
              } finally { Date.now = realNow; }
              assert.equal(await observation(recoveryClaimId), undefined);
            }
            if (scenario === "crash" || holdAfterCrash) {
              assert.deepEqual(await recovery.recoverCoordinatedHeldTransfer(drain.serializedReceipt, command()), { status: "REFUSED" });
              const fastClock = createProductionPersonalSession(db, { cooperativeHeldHandoffStaging: staging });
              const realNow = Date.now;
              const skewedNow = ack.bootstrapDeadlineMs + 1;
              try {
                Date.now = () => skewedNow;
                // This command passes the application clock and still fails the DB clock.
                assert.deepEqual(await fastClock.recoverCoordinatedHeldTransfer(drain.serializedReceipt, command(fastClock)),
                  { status: "REFUSED" });
              } finally { Date.now = realNow; }
              assert.equal(await observation(recoveryClaimId), undefined);
              assert(child.kill("SIGKILL"));
              assert.deepEqual(await exited, [null, "SIGKILL"]);
              assert.equal(await observation(bootId), undefined);
            }
            if (scenario === "stop" || scenario === "kill") {
              const action = scenario === "stop" ? "STOP" : "KILL";
              const controls = createDatabaseUserScopePort(db, { session: incumbent });
              assert.equal((await controls.control(owner, action)).ok, true);
              const controlled = await lease();
              assert.notEqual(controlled.version, transfer?.payload.nextLeaseVersion);
              assert.equal(controlled.arm_requested, false);
              assert.equal(controlled.account_kill, scenario === "kill");
            }
            if (scenario === "lockout") await db.query(`UPDATE public.v13_production_account
              SET blocked_reason='offline-test-lockout' WHERE id=$1 AND owner_user_id=$2::uuid`, [account, owner]);
            if (/^bootstrap-recovery-(stop|kill)$/.test(scenario)) await applyIndependentSafety();
            if (scenario === "bootstrap-recovery-version") await db.query(`UPDATE private.kalshi_account_worker_lease
              SET heartbeat_at=clock_timestamp() WHERE execution_account_id=$1`, [account]);

            const recoveryDeadline = bootstrapAck?.firstWorkDeadlineMs ?? ack.bootstrapDeadlineMs;
            let firstWorkBackend: number | undefined;
            if (contendedFirstWork) {
              await pause(Math.max(0, recoveryDeadline - Date.now() - 2_000));
              send({ type: "work" });
              firstWorkBackend = await waitFor(workCommitPending.promise);
              assert.equal(await observation(firstWorkId), undefined);
              assert.deepEqual(await lease(), { holder_id: activation?.payload.holderId,
                fencing_token: String(activation?.payload.fencingToken), state: "owned", arm_requested: false,
                account_kill: false, version: activation?.payload.leaseVersion });
            }
            await pause(Math.max(0, recoveryDeadline - Date.now()) + 80);
            const beforeRecovery = await readState();
            const readCount = signedPaths.length;
            const waitForReplacement = <T>(promise: Promise<T>) => Promise.race([promise, failure.promise,
              replacementExited!.then(([code, signal]) => assert.fail(`replacement exited early (${code}, ${signal})`))]);
            const replacement = remoteReplacement && await waitForReplacement(replacementReady.promise);
            if (replacement) {
              assert.equal(replacement.pid, remoteReplacement!.pid);
              assert.notEqual(replacement.pid, process.pid);
              assert.notEqual(replacement.pid, pid);
              assert.notEqual(replacement.backendPid, backendPid);
              assert.notEqual(replacement.backendPid, (await db.query("SELECT pg_backend_pid() AS pid")).rows[0]!.pid);
            }
            if (bootstrapCrash) {
              const fresh = createProductionPersonalSession(db, { cooperativeHeldHandoffStaging: staging });
              const tampered = { ...bootstrapAck!, bootstrapDigest: "0".repeat(64) };
              assert.deepEqual(await fresh.recoverCoordinatedHeldTransfer(drain.serializedReceipt,
                command(fresh, Date.now(), 12_000, fresh.heldHandoffDestinationId!, tampered)), { status: "REFUSED" });
              assert.equal(await observation(recoveryClaimId), undefined);
            }
            const validityMs = proofTimesOut ? 2_000 : delayedReplacementReply ? 5_000 : 12_000;
            const authorization = command(recovery, Date.now(), validityMs, replacement?.destinationId);
            const attempt = remoteReplacement ? (async () => {
              remoteReplacement.send({ type: "recover", receipt: drain.serializedReceipt, authorization });
              if (delayedReplacementReply) {
                assert.equal(authorization.request.version, 1);
                assert(await waitForReplacement(replacementBootstrapped.promise) < authorization.request.expiresAtMs);
                const activation = await observation(`held-bootstrap:${recoveryId}`);
                assert.equal(activation?.kind, bootstrapKind);
                const reads = replacementReads;
                const formerDeadlineMs = authorization.request.expiresAtMs + 5_000;
                await pause(Math.max(0, formerDeadlineMs - Date.now()) + 80);
                const { rows } = await db.query("SELECT floor(extract(epoch FROM clock_timestamp())*1000)::bigint::text AS now_ms");
                assert(Number(rows[0]!.now_ms) > formerDeadlineMs);
                assert.equal((await lease()).version, activation?.payload.leaseVersion);
                assert.equal(replacementReads, reads);
                assert.equal(exchange.summary().posts, 0);
                remoteReplacement.send({ type: "resume" });
              }
              const outcome = await waitForReplacement(replacementResult.promise);
              assert.deepEqual(outcome, { ...started(true), observationId: recoveryId });
              assert(replacementReads >= 14); // independent claim proof and post-takeover bootstrap reads
              assert.equal(await observation(`held-first-work:${recoveryId}`), undefined);
              assert.equal((await observation(`held-bootstrap:${recoveryId}`))?.payload.firstWorkDeadlineMs, undefined);
              assert.equal(exchange.summary().posts, 0);
              if (lateOriginal) {
                const lateReads = childReads;
                send({ type: "work" });
                assert.equal(await waitFor(firstWork.promise), false);
                assert.equal(childReads, lateReads);
                assert.equal(await observation(firstWorkId), undefined);
                assert.equal(exchange.summary().posts, 0);
              }
              remoteReplacement.send({ type: "work" });
              return { status: "COMMITTED", observationId: recoveryId, start: { workerStarted: true } } as const;
            })() : recovery.recoverCoordinatedHeldTransfer(drain.serializedReceipt, authorization);
            let waitingBackend: number | undefined;
            if (firstWorkBackend !== undefined) {
              const reads = childReads;
              const expires = performance.now() + 700;
              while (waitingBackend === undefined && performance.now() < expires) {
                const { rows } = await db.query(`SELECT pid FROM pg_stat_activity
                  WHERE datname=current_database() AND state='active' AND wait_event_type='Lock'
                    AND $1::int=ANY(pg_blocking_pids(pid))
                    AND query LIKE '%SELECT * FROM public.v13_production_account%'
                    AND query LIKE '%owner_control_epoch%FOR UPDATE%'`, [firstWorkBackend]);
                waitingBackend = rows[0]?.pid;
                if (waitingBackend === undefined) await pause(5);
              }
              assert(waitingBackend, "recovery did not wait on the first-work transaction's account row");
              assert.notEqual(waitingBackend, firstWorkBackend);
              assert.equal(await observation(firstWorkId), undefined);
              assert.equal(await observation(recoveryClaimId), undefined);
              assert.equal(signedPaths.length, readCount);
              send({ type: "resume" });
              assert.equal(await waitFor(firstWork.promise), false);
              assert.equal(childReads, reads);
              const marker = await observation(firstWorkId);
              if (rollsBackFirstWork) assert.equal(marker, undefined);
              else {
                assert.equal(marker?.kind, firstWorkKind);
                assert.equal(marker?.digest, digest(marker?.payload));
                assert.equal(marker?.payload.bootstrapLeaseVersion, activation?.payload.leaseVersion);
                assert.equal(marker?.payload.leaseVersion, (await lease()).version);
              }
            }
            if (recoveryOpeningControl) {
              await waitFor(Promise.race([recoveryPreSchedule.promise, attempt.then(value => assert.fail(JSON.stringify(value)))]));
              assert.equal((await observation(`held-bootstrap:${recoveryId}`))?.kind, bootstrapKind);
              const controlled = await applyIndependentSafety();
              const reads = signedPaths.length;
              resumeRecovery.resolve();
              assert.deepEqual(await attempt, { status: "COMMITTED", observationId: recoveryId,
                start: { ok: false, reason: "held_bootstrap_opening_fence_changed", workerStarted: false } });
              assert.deepEqual(await lease(), controlled);
              assert.equal(signedPaths.length, reads);
            } else if (proofTimesOut) {
              const signal = await Promise.race([proofGetEntered.promise, attempt.then(value => assert.fail(JSON.stringify(value)))]);
              assert.deepEqual(await Promise.race([attempt, pause(4500).then(() => assert.fail("proof did not settle"))]), { status: "REFUSED" });
              assert(signal.aborted);
              const spent = await readState();
              assert(await observation(recoveryClaimId));
              assert.equal(await observation(recoveryId), undefined);
              assert.equal(await observation(`held-bootstrap:${recoveryId}`), undefined);
              const fresh = createProductionPersonalSession(db, { cooperativeHeldHandoffStaging: staging });
              assert.deepEqual(await fresh.recoverCoordinatedHeldTransfer(drain.serializedReceipt, command(fresh)), { status: "REFUSED" });
              finishProofGet.resolve();
              await proofGetReturned.promise;
              assert.deepEqual(await readState(), spent);
              assert.equal(proofReads, 1);
            }
            const recovered = await attempt;
            assert.deepEqual(await recovery.recoverCoordinatedHeldTransfer(drain.serializedReceipt, authorization), { status: "REFUSED" });
            assert.deepEqual(await observation(transferId), transfer);
            assert.deepEqual(await observation(claimId), claim);
            if (recoveryOpeningControl) {
              assert(await observation(recoveryClaimId));
              assert.equal((await observation(recoveryId))?.kind, recoveryKind);
              assert.equal(exchange.summary().posts, 0);
            } else if (recovers) {
              assert(recovered.status === "COMMITTED" && recovered.start.workerStarted, JSON.stringify(recovered));
              assert.equal(recovered.observationId, recoveryId);
              if (scenario === "hang") {
                const lateReads = childReads;
                send({ type: "resume" });
                assert.deepEqual(await waitFor(result.promise), started(false));
                assert.equal(childReads, lateReads);
              }
              assert.deepEqual(await observation(bootId), bootstrapRecovery ? activation : undefined);
              const audit = await observation(recoveryId);
              assert.equal(audit?.kind, recoveryKind);
              assert.equal(audit?.digest, digest(audit?.payload));
              assert.equal(audit?.payload.claimDigest, (await observation(recoveryClaimId))?.digest);
              assert.deepEqual(audit?.payload.authorization, authorization);
              assert(audit?.payload.windowVerifiedAtMs >= recoveryDeadline);
              assert(audit?.payload.historyObservedAtMs >= recoveryDeadline);
              assert(audit?.payload.feeVerifiedAtMs >= recoveryDeadline);
              if (bootstrapRecovery) {
                assert.equal(audit?.payload.priorLeaseVersion, activation?.payload.leaseVersion);
                assert.equal(audit?.payload.priorHolder, activation?.payload.holderId);
                assert.notEqual(audit?.payload.holderId, activation?.payload.holderId);
                assert.notEqual(audit?.payload.historyDigest, activation?.payload.signedHistoryDigest);
                assert.equal(await observation(firstWorkId), undefined);
                assert.deepEqual(await recovery.recoverCoordinatedHeldTransfer(drain.serializedReceipt, command()), { status: "REFUSED" });
              }
              assert.equal(audit?.payload.nextToken, String(BigInt(transfer?.payload.nextToken) + 1n));
              assert.equal((await observation(`held-bootstrap:${recoveryId}`))?.kind, bootstrapKind);
              if(holdAfterCrash){
                // The fourth delivered read proves three prior held cycles returned.
                const until=Date.now()+20000;
                while(consumed<4 && Date.now()<until)await pause(25);
                assert(consumed>=4,"replacement did not consume four BRTI reads");
                assert(recovery.isScheduled(owner,account));
                const state=await readState();
                assert.deepEqual((state.intents as {kind:string}[]).map(i=>i.kind),["ENTRY"]);
                assert.equal((state.positions as {quantity_hundredths:number}[])[0]?.quantity_hundredths,300);
                assert.equal(state.exit_reservations,null);
                assert(!(state.observations as {kind:string}[]).some(o=>o.kind==="DIRECT_HELD_LIVE_V1"));
                assert.equal(exchange.summary().posts,0);
                return;
              }
              const deadline = Date.now() + 20_000;
              while ((remoteReplacement ? (await lease()).state === "owned" : recovery.isScheduled(owner, account)) &&
                Date.now() < deadline) {
                if (remoteReplacement) await waitForReplacement(pause(25));
                else await pause(25);
              }
              assert.equal(recovery.isScheduled(owner, account), false);
              const final = await readState();
              const orders = exchange.summary().submitted;
              assert.deepEqual(orders.map(({ count, filled }) => [count, filled]), [[300, 100], [200, 200]]);
              assert(orders.every(order => order.sourceAgeMs !== null && order.sourceAgeMs < 5000));
              assert.equal(new Set(orders.map(order => order.id)).size, 2);
              assert.equal(exchange.summary().quantity, 0);
              const cash = final.account as { reserved_micros: number; cash_micros: number; blocked_reason: unknown };
              assert.deepEqual([cash.reserved_micros, cash.cash_micros, cash.blocked_reason], [0, 24_900_000, null]);
              const intents = final.intents as { kind: string; request: { action: string; reduceOnly: boolean } }[];
              assert.equal(intents.filter(intent => intent.kind === "ENTRY").length, 1);
              assert(intents.filter(intent => intent.kind === "EXIT").every(intent => intent.request.action === "SELL" && intent.request.reduceOnly));
              const { version, ...released } = await lease();
              assert.notEqual(version, transfer?.payload.nextLeaseVersion);
              assert.deepEqual(released, { holder_id: audit?.payload.holderId,
                fencing_token: String(BigInt(audit?.payload.nextToken) + 1n), state: "released", arm_requested: false, account_kill: false });
            } else if (lostTakeoverReply) {
              assert.deepEqual(recovered, { status: "COMMIT_UNKNOWN", observationId: recoveryId });
              assert(await observation(recoveryClaimId));
              assert.equal((await observation(recoveryId))?.kind, scenario.endsWith("-rollback") ? undefined : recoveryKind);
              assert.equal(await observation(`held-bootstrap:${recoveryId}`), undefined);
              const fresh = createProductionPersonalSession(db, { cooperativeHeldHandoffStaging: staging });
              assert.deepEqual(await fresh.recoverCoordinatedHeldTransfer(drain.serializedReceipt, command(fresh)), { status: "REFUSED" });
            } else {
              assert.deepEqual(recovered, { status: "REFUSED" });
              const afterRecovery = await readState();
              if (unknownOrder || positionMismatch || proofTimesOut) {
                const observations = afterRecovery.observations as { id: string }[];
                afterRecovery.observations = observations.filter(row => row.id !== recoveryClaimId);
              }
              if (contendedFirstWork) {
                // Applied first work may change only the heartbeat and slot.
                const observations = afterRecovery.observations as { id: string }[];
                afterRecovery.observations = observations.filter(row => row.id !== firstWorkId);
                const afterLease = afterRecovery.lease as { heartbeat_at: string };
                const beforeLease = beforeRecovery.lease as { heartbeat_at: string };
                assert.notEqual(afterLease.heartbeat_at, beforeLease.heartbeat_at);
                afterLease.heartbeat_at = beforeLease.heartbeat_at;
              }
              assert.deepEqual(afterRecovery, beforeRecovery);
              assert.equal(!!await observation(recoveryClaimId), unknownOrder || positionMismatch || proofTimesOut);
              assert.equal(await observation(recoveryId), undefined);
              if (!unknownOrder && !positionMismatch && !proofTimesOut) assert.equal(signedPaths.length, readCount);
            }
            assert.deepEqual(await foreign(), otherBefore);
            assert.equal(recovery.isScheduled(owner, account), false);
            if (runsBootstrap) {
              // PostgreSQL advanced past the bootstrap deadline while the
              // successful reply was held. Resume that exact result.
              const { rows } = await db.query("SELECT floor(extract(epoch FROM clock_timestamp())*1000)::bigint::text AS now_ms");
              assert(Number(rows[0]!.now_ms) >= ack.bootstrapDeadlineMs);
              assert.equal(exchange.summary().posts, 0);
              send({ type: "resume" });
              assert.deepEqual(await waitFor(result.promise), started(true));
              send({ type: "work" });
              assert.equal(await waitFor(firstWork.promise), true);
              assert.equal(exchange.summary().posts, 1);
              // The first close left a hold. The same remote STOP that
              // prevents startup preserves the already active protective loop.
              await applyIndependentSafety();
              const limit = Date.now() + 20_000;
              while ((await lease()).state === "owned" && Date.now() < limit) await pause(25);
              assert.equal((await lease()).state, "released");
              const orders = exchange.summary().submitted;
              assert.deepEqual(orders.map(({ count, filled }) => [count, filled]), [[300, 100], [200, 200]]);
              assert(orders.every(order => order.sourceAgeMs !== null && order.sourceAgeMs < 5000));
              assert.equal(new Set(orders.map(order => order.id)).size, 2);
              const final = await readState();
              const intents = final.intents as { kind: string; request: { action: string; reduceOnly: boolean } }[];
              assert.equal(intents.filter(intent => intent.kind === "ENTRY").length, 1);
              assert(intents.filter(intent => intent.kind === "EXIT").every(intent => intent.request.action === "SELL" && intent.request.reduceOnly));
              assert.deepEqual(await foreign(), otherBefore);
            }
            console.info(JSON.stringify({ mode, scenario, incumbentPid: process.pid, successorPid: pid,
              destinationBackend: backendPid, replacementPid: replacement?.pid, replacementBackend: replacement?.backendPid,
              firstWorkBackend, waitingBackend,
              transferAcknowledgments: acknowledgments, bootstrapAcknowledgments: activationAcknowledgments, outcome: recovered.status,
              mockProtectivePosts: exchange.summary().posts }));
          } finally {
            resumeRecovery.resolve();
            finishProofGet.resolve();
            if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
            await exited;
            if (remoteReplacement?.exitCode === null && remoteReplacement.signalCode === null) remoteReplacement.kill("SIGKILL");
            await replacementExited;
            if (recovery.isScheduled(owner, account)) await recovery.stop({ userId: owner, accountId: account, action: "KILL" });
            await recovery.quiesce?.();
          }
        },
      });
    } finally {
      restoreTimer();
    }
  });
}
