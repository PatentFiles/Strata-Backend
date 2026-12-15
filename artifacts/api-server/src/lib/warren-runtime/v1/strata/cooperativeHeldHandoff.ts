import { createPublicKey, generateKeyPairSync, randomUUID, sign, verify, type KeyObject } from "node:crypto";
import type { Pool, PoolClient } from "@workspace/db";
import { ProductionLedger, type Account, type Intent } from "../v13-production/ledger";
import { canonical, digest, requireProof } from "../v13-production/types";
import { getScopedKalshiJson } from "../../../kalshiAccountClient";
import { dedicatedSignerFingerprint } from "./commissioning";
import { deployedGitSha } from "../../../strata/deployedGitSha";
import { publicSelfServiceReleaseQualified, readOwnedSelfServiceScope } from "./ownerSelfServiceEligibility";
import { lockIndependentActivity } from "./ownerUnknownRecoveryHeld";
import { PERSONAL_KALSHI_HOST, personalAccountSnapshot, readOwnedKalshiFeeds } from "./personalExchangeRead";
import { runtimeAuthSql } from "./runtimeAuthRelation";
import { readStopExposure } from "./stopExposure";
import type { Snapshot } from "../v13-production/types";
import { RELEASE_LEASE_SQL } from "./accountScopedExecution";
import { lockOwnedAccountPolicy } from "./accountProductionSession";
import { parseDurableFeeSource, verifyDurableProtectiveAuthority } from "./durableFeeConsumers";
import { parseReviewedApiSource } from "./apiFeeSourceStage";
import { readHeldProtectiveMarketFee } from "./heldProtectiveMarketFee";
import { verifyReviewedProtectiveExitFeeAuthority } from "./reviewedProtectiveExitFee";
import { verifyPersonalStartupAuthority } from "./personalStartupAuthority";
import { memberReadBudgetEnabled } from "./kalshiMemberReadBudget";
import { joinAbortableProtectiveRead } from "./protectivePreparationDeadline";

/** Server-internal protocol. The incumbent must use the gate from
 * lease acquisition onward, including for heartbeats, transport and ledger
 * callbacks. Each admitted promise must cover all of its work, including the
 * interval between a committed send marker and the send/outcome callback. */
export type HeldDrainScope = Readonly<{
  ownerId: string;
  accountId: string;
  releaseSha: string;
  accountRevision: string;
  controlEpoch: string;
  leaseVersion: string;
  fencingToken: string;
  credentialId: string;
  keyFingerprint: string;
  financialAccountId: string;
  providerConnectionId: string;
  vaultSecretId: string;
  policyHash: string;
  feeDigest: string;
  parentId: string;
  market: string;
  side: "YES" | "NO";
  quantityHundredths: string;
  cashMicros: string;
  reservedMicros: string;
}>;

type DrainPayload = Readonly<{
  version: 1;
  id: string;
  holderId: string;
  drainedAtMs: number;
  scope: HeldDrainScope;
  authorization?: CoordinatedHeldAuthorization;
}>;
type DrainReceipt = Readonly<{ payload: DrainPayload; publicKey: string; signature: string }>;

export type CoordinatedHeldRequest = Readonly<{
  version: 1;
  operationId: string;
  ownerId: string;
  accountId: string;
  releaseSha: string;
  incumbentHolderId: string;
  fencingToken: string;
  destinationId: string;
  expiresAtMs: number;
}>;
export type CoordinatedHeldAuthorization = Readonly<{ request: CoordinatedHeldRequest; signature: string }>;
type NoClaimReclaimRequest = Readonly<{ version: 1; receiptDigest: string; expiresAtMs: number }>;
type ExpiredClaimReclaimRequest = Readonly<{
  version: 2;
  receiptDigest: string;
  claimDigest: string;
  issuedAtMs: number;
  expiresAtMs: number;
}>;
export type CoordinatedHeldReclaimAuthorization = Readonly<{
  request: NoClaimReclaimRequest | ExpiredClaimReclaimRequest;
  signature: string;
}>;
export type HeldTransferAcknowledgment = Readonly<{
  observationId: string;
  transferDigest: string;
  bootstrapDeadlineMs: number;
  signature: string;
}>;
export type HeldBootstrapAcknowledgment = Readonly<{
  observationId: string;
  bootstrapDigest: string;
  firstWorkDeadlineMs: number;
  signature: string;
}>;
export type CoordinatedHeldTransferRecoveryAuthorization = Readonly<{
  request: Readonly<{
    receiptDigest: string;
    acknowledgment: HeldTransferAcknowledgment;
    recoveryDestinationId: string;
    issuedAtMs: number;
    expiresAtMs: number;
  } & ({ version: 1 } | { version: 2; bootstrapAcknowledgment: HeldBootstrapAcknowledgment })>;
  signature: string;
}>;

const holderForKey = (publicKey: string) => `personal-drain-${digest(publicKey)}`;
const kind = "COOPERATIVE_HELD_LEASE_HANDOFF";
const drainKind = "COOPERATIVE_HELD_COORDINATED_DRAIN";
const claimKind = "COOPERATIVE_HELD_COORDINATED_CLAIM";
const reclaimKind = "COOPERATIVE_HELD_COORDINATED_RECLAIM";
const transferRecoveryClaimKind = "COOPERATIVE_HELD_TRANSFER_RECOVERY_CLAIM";
const transferRecoveryKind = "COOPERATIVE_HELD_TRANSFER_RECOVERY";
const bootstrapKind = "COOPERATIVE_HELD_BOOTSTRAP";
const firstWorkKind = "COOPERATIVE_HELD_FIRST_WORK";
const MAX_RECEIPT_AGE_MS = 60_000;
const MAX_READ_AGE_MS = 15_000;
const MAX_CLAIM_RECOVERY_AUTH_AGE_MS = 15_000;
const FIRST_WORK_ADMISSION_MS = 5_000;
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const authorizedMessage = (request: CoordinatedHeldRequest) =>
  Buffer.from(canonical(["STRATA_COORDINATED_HELD_HANDOFF_V1", request]));
const transferAcknowledgmentMessage = ({ observationId, transferDigest, bootstrapDeadlineMs }:
  Omit<HeldTransferAcknowledgment, "signature">) => Buffer.from(canonical([
  "STRATA_COORDINATED_HELD_TRANSFER_ACK_V1", observationId, transferDigest, bootstrapDeadlineMs,
]));
const bootstrapAcknowledgmentMessage = ({ observationId, bootstrapDigest, firstWorkDeadlineMs }:
  Omit<HeldBootstrapAcknowledgment, "signature">) => Buffer.from(canonical([
  "STRATA_COORDINATED_HELD_BOOTSTRAP_ACK_V1", observationId, bootstrapDigest, firstWorkDeadlineMs,
]));

function validSignature(key: KeyObject, signed: Buffer, signature: string) {
  if (typeof signature !== "string" || !/^[A-Za-z0-9_-]{86}$/.test(signature)) return false;
  const bytes = Buffer.from(signature, "base64url");
  return bytes.toString("base64url") === signature && verify(null, signed, key, bytes);
}

export function cooperativeHeldReleaseQualified(sha: string): boolean {
  return sha === deployedGitSha() && publicSelfServiceReleaseQualified(sha) &&
    process.env.STRATA_INDEPENDENT_LIVE_SOURCE_V1 === "true" &&
    process.env.STRATA_PROTECTIVE_EXIT_SIGNED_RELEASE === "true";
}

export function createIncumbentHeldDrain() {
  const keys = generateKeyPairSync("ed25519");
  const publicKey = keys.publicKey.export({ type: "spki", format: "der" }).toString("base64url");
  const holderId = holderForKey(publicKey);
  const pending = new Set<Promise<unknown>>();
  let sealed = false;
  let failed = false;
  let receipt: Promise<DrainReceipt> | undefined;
  const checkDrained = async () => {
    await Promise.allSettled(pending);
    requireProof(!failed && pending.size === 0, "held_drain_callback_failed");
  };
  const signReceipt = (scope: HeldDrainScope, authorization?: CoordinatedHeldAuthorization): DrainReceipt => {
    const payload: DrainPayload = Object.freeze({
      version: 1, id: randomUUID(), holderId, drainedAtMs: Date.now(), scope: Object.freeze(structuredClone(scope)),
      ...(authorization ? { authorization } : {}),
    });
    const signature = sign(null, Buffer.from(canonical(payload)), keys.privateKey).toString("base64url");
    return Object.freeze({ payload, publicKey, signature });
  };
  return Object.freeze({
    holderId,
    run<T>(work: () => Promise<T>): Promise<T> {
      if (sealed) return Promise.reject(Error("held_drain_admission_closed"));
      const task = Promise.resolve().then(work);
      pending.add(task);
      void task.then(
        () => pending.delete(task),
        () => { failed = true; pending.delete(task); },
      );
      return task;
    },
    drain(scope: HeldDrainScope | (() => Promise<HeldDrainScope>)): Promise<DrainReceipt> {
      if (receipt) return receipt;
      requireProof(!sealed, "held_drain_admission_closed");
      sealed = true;
      const capture = typeof scope === "function" ? scope : null;
      const supplied = typeof scope === "function" ? null : Object.freeze(structuredClone(scope));
      receipt = (async () => {
        await checkDrained();
        return signReceipt(capture ? await capture() : supplied!);
      })();
      return receipt;
    },
    async drainCoordinated<T>(work: (signReceipt: (scope: HeldDrainScope,
      authorization: CoordinatedHeldAuthorization) => DrainReceipt) => Promise<T>): Promise<T> {
      requireProof(!sealed, "held_drain_admission_closed");
      sealed = true;
      await checkDrained();
      return work(signReceipt);
    },
  });
}

export type IncumbentLease = Readonly<{
  ownerId: string; accountId: string; releaseSha: string; fencingToken: number;
}>;

/** The gate owns the actual worker generation. Derive the signed snapshot
 * after its last admitted callback, and disarm only that exact armed row. */
export async function drainIncumbentHeldLease(db: Pool, gate: ReturnType<typeof createIncumbentHeldDrain>,
  incumbent: IncumbentLease, mayDrain: () => boolean, stopScheduling: () => void): Promise<DrainReceipt> {
  return sealIncumbentHeldLease(db, gate, incumbent, mayDrain, stopScheduling);
}

function sealIncumbentHeldLease(db: Pool, gate: ReturnType<typeof createIncumbentHeldDrain>,
  incumbent: IncumbentLease, mayDrain: () => boolean, stopScheduling: () => void): Promise<DrainReceipt>;
function sealIncumbentHeldLease(db: Pool, gate: ReturnType<typeof createIncumbentHeldDrain>,
  incumbent: IncumbentLease, mayDrain: () => boolean, stopScheduling: () => void,
  authorization: CoordinatedHeldAuthorization): Promise<CommitStep<DrainReceipt>>;
async function sealIncumbentHeldLease(db: Pool, gate: ReturnType<typeof createIncumbentHeldDrain>,
  incumbent: IncumbentLease, mayDrain: () => boolean, stopScheduling: () => void,
  authorization?: CoordinatedHeldAuthorization) {
  const check = () => requireProof(mayDrain() && cooperativeHeldReleaseQualified(incumbent.releaseSha),
    "held_incumbent_drain_cancelled");
  const scope = async (query: Pick<PoolClient, "query">) => {
    const { rows } = await query.query<HeldDrainScope>(`
      SELECT a.owner_user_id::text AS "ownerId",a.id AS "accountId",$5::text AS "releaseSha",
        a.revision::text AS "accountRevision",a.owner_control_epoch::text AS "controlEpoch",
        w.xmin::text AS "leaseVersion",w.fencing_token::text AS "fencingToken",
        c.id::text AS "credentialId",a.key_fingerprint AS "keyFingerprint",
        w.financial_account_id::text AS "financialAccountId",w.provider_connection_id::text AS "providerConnectionId",
        w.vault_secret_id::text AS "vaultSecretId",p.policy_hash AS "policyHash",a.fee_artifact_digest AS "feeDigest",
        pos.id AS "parentId",pos.market,pos.side,pos.quantity_hundredths::text AS "quantityHundredths",
        a.cash_micros::text AS "cashMicros",a.reserved_micros::text AS "reservedMicros"
      FROM public.v13_production_account a
      JOIN private.kalshi_account_worker_lease w ON w.execution_account_id=a.id AND w.owner_user_id=a.owner_user_id
      JOIN public.v13_live_money_policy p ON p.id=a.policy_id AND p.execution_account_id=a.id
      JOIN private.kalshi_connection_credentials c ON c.vault_secret_id=w.vault_secret_id
        AND c.owner_user_id=a.owner_user_id AND c.key_fingerprint=a.key_fingerprint
        AND c.role='restricted_execution' AND c.revoked_at IS NULL
      JOIN public.v13_production_position pos ON pos.account_id=a.id AND pos.quantity_hundredths<>0
      WHERE a.id=$1 AND a.owner_user_id=$2::uuid AND w.holder_id=$3 AND w.fencing_token=$4::bigint
        AND w.state='owned' AND w.arm_requested AND NOT w.account_kill AND w.released_at IS NULL
        AND w.credential_fingerprint=a.key_fingerprint AND w.financial_account_id=a.kalshi_connection_id
        AND a.subaccount=1 AND a.exchange_index=2 AND a.execution_enabled AND a.commissioned
        AND a.cash_precision_verified AND NOT a.kill_switch AND a.blocked_reason IS NULL
        AND a.reserved_micros>0 AND p.state='APPROVED'`, [
      incumbent.accountId, incumbent.ownerId, gate.holderId, String(incumbent.fencingToken), incumbent.releaseSha,
    ]);
    requireProof(rows.length === 1 && BigInt(rows[0]!.quantityHundredths) > 0n, "held_incumbent_scope_unverified");
    return rows[0]!;
  };
  check();
  const before = await scope(db);
  check();
  const disarm = async (tx: PoolClient) => {
    check();
    const pinned = await scope(tx);
    requireProof(pinned.controlEpoch === before.controlEpoch, "held_incumbent_control_changed");
    check();
    const pins = leasePins(pinned, gate.holderId, pinned.fencingToken);
    const next = await tx.query<{ lease_version: string }>(`
      UPDATE private.kalshi_account_worker_lease SET arm_requested=false
      ${EXACT_ARMED_LEASE}
      RETURNING xmin::text AS lease_version`, [...pins, pinned.leaseVersion]);
    requireProof(next.rows.length === 1 && /^\d+$/.test(next.rows[0]!.lease_version), "held_incumbent_lease_changed");
    const disarmed = { ...pinned, leaseVersion: next.rows[0]!.lease_version };
    await lockHeldScope(tx, disarmed, [...pins, disarmed.leaseVersion]);
    check();
    return disarmed;
  };
  if (authorization) {
    const id = drainObservationId(authorization.request.operationId);
    const prior = await db.query("SELECT id FROM public.v13_production_observation WHERE id=$1", [id]);
    requireProof(prior.rows.length === 0, "held_coordinated_operation_replayed");
    check();
    const result = gate.drainCoordinated(signReceipt => commitHeldStep(db, id, async tx => {
      // STOP/KILL and ledger paths take the account lock before the lease.
      const locked = await tx.query(`SELECT id FROM public.v13_production_account WHERE id=$1
        AND owner_user_id=$2::uuid AND owner_control_epoch=$3::bigint FOR UPDATE`,
        [before.accountId, before.ownerId, before.controlEpoch]);
      requireProof(locked.rows.length === 1, "held_incumbent_control_changed");
      const disarmed = await disarm(tx);
      const signed = signReceipt(disarmed, authorization);
      await recordHandoff(tx, id, disarmed.accountId, drainKind, coordinatedRecord(signed));
      check();
      return signed;
    }));
    stopScheduling();
    return result;
  }
  const receipt = gate.drain(() => new ProductionLedger(db, incumbent.accountId).transaction(async tx => {
    await tx.query("SET LOCAL statement_timeout='5000ms'");
    return disarm(tx);
  }, { lockTimeoutMs: 750 }));
  stopScheduling();
  return receipt;
}

function verifyDrain(receipt: DrainReceipt): DrainPayload {
  const { payload, publicKey, signature } = receipt;
  const age = Date.now() - payload.drainedAtMs;
  requireProof(payload.version === 1 && uuid.test(payload.id) && Number.isSafeInteger(payload.drainedAtMs) &&
    age >= 0 && age <= MAX_RECEIPT_AGE_MS && typeof publicKey === "string" && /^[A-Za-z0-9_-]{59}$/.test(publicKey) &&
    payload.holderId === holderForKey(publicKey), "held_drain_receipt_invalid");
  const key = createPublicKey({ key: Buffer.from(publicKey, "base64url"), type: "spki", format: "der" });
  requireProof(key.asymmetricKeyType === "ed25519" &&
    validSignature(key, Buffer.from(canonical(payload)), signature), "held_drain_signature_invalid");
  return payload;
}

type OwnedFeed = Extract<Awaited<ReturnType<typeof readOwnedKalshiFeeds>>, { ok: true }>;
const providerReads = new WeakMap<object, {
  receiptDigest: string;
  feed: OwnedFeed;
}>();

/** The trusted server caller must supply the restricted signer and a GET
 * transport. The draft has no default transport. Keep full provider responses
 * server-side and map them to current locked requests during the transaction. */
export async function captureDrainedHeldHistory(receipt: DrainReceipt,
  material: Parameters<typeof readOwnedKalshiFeeds>[0], transport: typeof fetch, signal?: AbortSignal): Promise<object> {
  const pinned = structuredClone(receipt);
  const { scope, drainedAtMs } = verifyDrain(pinned);
  const signer = { ...material };
  requireProof(typeof transport === "function" &&
    dedicatedSignerFingerprint(signer.keyId, signer.privateKey) === scope.keyFingerprint, "held_drain_signer_mismatch");
  const started = Date.now();
  const feed = await readOwnedKalshiFeeds(signer, started, (credentials, path, query, _fetch, _host, _owner, signal) =>
    getScopedKalshiJson(credentials, path, query, transport, PERSONAL_KALSHI_HOST, undefined, signal),
    { mode: "bounded_history_reads_v1", signal });
  signal?.throwIfAborted();
  requireProof(feed.ok && feed.observedAtMs === started && started >= drainedAtMs && feed.historicalCoverageComplete,
    "held_drain_history_unavailable");
  const evidence = Object.freeze({});
  providerReads.set(evidence, { receiptDigest: digest(pinned), feed: structuredClone(feed) });
  return evidence;
}

const LEASE_IDENTITY = `
  WHERE execution_account_id=$1 AND owner_user_id=$2::uuid AND holder_id=$3
    AND fencing_token=$4::bigint AND state='owned' AND released_at IS NULL
    AND account_kill=false AND credential_fingerprint=$5
    AND financial_account_id=$6::uuid AND provider_connection_id=$7::uuid AND vault_secret_id=$8::uuid
`;
const OWNED_LEASE = LEASE_IDENTITY + " AND arm_requested=false";
const EXACT_LEASE = OWNED_LEASE + " AND xmin::text=$9";
const EXACT_ARMED_LEASE = LEASE_IDENTITY + " AND arm_requested=true AND xmin::text=$9";

function leasePins(s: HeldDrainScope, holder: string, token: string) {
  return [s.accountId, s.ownerId, holder, token, s.keyFingerprint, s.financialAccountId,
    s.providerConnectionId, s.vaultSecretId];
}

async function lockHeldAccount(tx: PoolClient, s: HeldDrainScope): Promise<Account> {
  const locked = await tx.query<Account>(`
    SELECT * FROM public.v13_production_account
    WHERE id=$1 AND owner_user_id=$2::uuid AND subaccount=1 AND exchange_index=2
      AND revision=$3::bigint AND owner_control_epoch=$4::bigint AND key_fingerprint=$5
      AND kalshi_connection_id=$6::uuid AND fee_artifact_digest=$7
      AND cash_micros=$8::bigint AND reserved_micros=$9::bigint AND reserved_micros>0
      AND execution_enabled AND commissioned AND cash_precision_verified
      AND kill_switch=false AND blocked_reason IS NULL FOR UPDATE`,
    [s.accountId, s.ownerId, s.accountRevision, s.controlEpoch, s.keyFingerprint, s.financialAccountId,
      s.feeDigest, s.cashMicros, s.reservedMicros]);
  requireProof(locked.rows.length === 1, "held_drain_account_changed");
  return locked.rows[0]!;
}

async function lockHeldScope(tx: PoolClient, s: HeldDrainScope, lease: string[],
  phase: "proof" | "acknowledged-bootstrap" = "proof"): Promise<Account> {
  const account = await lockHeldAccount(tx, s);
  const fenced = await tx.query(`SELECT execution_account_id FROM private.kalshi_account_worker_lease
    ${EXACT_LEASE} FOR UPDATE`, lease);
  requireProof(fenced.rows.length === 1, "held_drain_lease_changed");
  await lockHeldMetadata(tx, s);
  const owned = await readOwnedSelfServiceScope(tx, s.ownerId, s.releaseSha);
  requireProof(owned?.accountId === s.accountId && owned.cashConserved &&
    (phase === "acknowledged-bootstrap" || owned.cashReconciled) &&
    owned.policyHash === s.policyHash && owned.keyFingerprint === s.keyFingerprint, "held_drain_public_scope_changed");
  return account;
}

async function lockHeldMetadata(tx: PoolClient, s: HeldDrainScope, failure = "held_drain_linkage_or_safety_changed") {
  const metadata = await tx.query(runtimeAuthSql(`
    SELECT c.id FROM public.v13_production_account a
    JOIN auth.users u ON u.id=a.owner_user_id AND u.email_confirmed_at IS NOT NULL
      AND (u.banned_until IS NULL OR u.banned_until<=clock_timestamp())
    JOIN public.profiles profile ON profile.id=a.owner_user_id AND profile.role='STANDARD'
    JOIN public.v13_live_money_policy p ON p.id=a.policy_id AND p.execution_account_id=a.id
    JOIN public.financial_accounts f ON f.id=a.kalshi_connection_id AND f.user_id=a.owner_user_id AND f.provider='kalshi'
    JOIN private.provider_connections pc ON pc.financial_account_id=f.id
    JOIN private.kalshi_connection_credentials c ON c.owner_user_id=a.owner_user_id
      AND c.financial_account_id=f.id AND c.provider_connection_id=pc.id
    JOIN public.live_execution_config g ON g.id='singleton'
    WHERE a.id=$1 AND p.state='APPROVED' AND p.policy_hash=$2 AND f.id=$7::uuid
      AND c.id=$3::uuid AND c.role='restricted_execution' AND c.key_fingerprint=$4
      AND pc.id=$5::uuid AND c.vault_secret_id=$6::uuid AND c.revoked_at IS NULL
      AND c.verified_at<=clock_timestamp() AND c.verification_reason='credential_verified'
      AND g.mode='V13_PRODUCTION' AND g.live_execution_enabled AND g.manual_kill_switch=false
    FOR SHARE OF u,profile,p,c,f,pc,g`),
    [s.accountId, s.policyHash, s.credentialId, s.keyFingerprint, s.providerConnectionId, s.vaultSecretId,
      s.financialAccountId]);
  requireProof(metadata.rows.length === 1, failure);
}

async function assertHeldHistory(tx: PoolClient, ledger: ProductionLedger, a: Account, s: HeldDrainScope,
  feed: OwnedFeed) {
  await lockIndependentActivity(tx, s.accountId);
  // This draft takes no custody of an independent reservation. Preserve all
  // rows, even terminal markers, until that protocol has its own handoff proof.
  const activity = await tx.query(`SELECT (
    EXISTS (SELECT 1 FROM private.strata_emergency_exit_reservations WHERE execution_account_id=$1) OR
    EXISTS (SELECT 1 FROM private.strata_manual_profit_withdrawals WHERE execution_account_id=$1
      AND state IN ('prepared','attempted','pending','uncertain')) OR
    EXISTS (SELECT 1 FROM private.strata_auto_withdrawal_maintenance WHERE execution_account_id=$1 AND state<>'completed') OR
    EXISTS (SELECT 1 FROM private.kalshi_owner_topups WHERE execution_account_id=$1 AND state='active') OR
    EXISTS (SELECT 1 FROM private.kalshi_owner_pilot_transfers WHERE execution_account_id=$1 AND state<>'completed') OR
    EXISTS (SELECT 1 FROM private.kalshi_owner_shard_allocations WHERE execution_account_id=$1 AND state<>'completed')
  ) AS pending`, [s.accountId]);
  requireProof(activity.rows[0]?.pending === false, "held_drain_independent_activity");
  const intents = (await tx.query<Intent>(`SELECT * FROM public.v13_production_intent
    WHERE account_id=$1 ORDER BY id FOR UPDATE`, [s.accountId])).rows;
  const parent = intents.find(i => i.id === s.parentId);
  requireProof(parent && parent.kind === "ENTRY" && parent.parent_id === null &&
    parent.request?.action === "BUY" && parent.request.reduceOnly === false &&
    parent.market === s.market && parent.side === s.side && parent.request.market === s.market &&
    parent.request.side === s.side && parent.reserved_micros === s.reservedMicros &&
    parent.exit_fee_micros === s.reservedMicros &&
    intents.every(i => i.state === "TERMINAL" && i.terminal && i.exchange_order_id &&
      i.request?.clientOrderId === i.client_order_id && (i === parent || i.reserved_micros === "0")),
    "held_drain_unresolved_intent_or_parent");
  const positions = (await tx.query(`SELECT id,market,side,quantity_hundredths::text
    FROM public.v13_production_position WHERE account_id=$1 AND quantity_hundredths<>0 ORDER BY id FOR UPDATE`,
    [s.accountId])).rows;
  const held = positions[0];
  requireProof(positions.length === 1 && held?.id === parent.id && held.market === s.market &&
    held.side === s.side && held.quantity_hundredths === s.quantityHundredths &&
    BigInt(s.quantityHundredths) > 0n && BigInt(parent.filled_hundredths) >= BigInt(s.quantityHundredths),
    "held_drain_position_changed");
  const snapshot = personalAccountSnapshot({ subaccount: 1, exchangeIndex: 2, keyFingerprint: s.keyFingerprint },
    feed, intents.map(i => i.request));
  requireProof("identity" in snapshot, "held_drain_order_history_mismatch");
  await assertCompleteHistory(tx, ledger, a, snapshot, intents.length);
}

async function assertCompleteHistory(tx: PoolClient, ledger: ProductionLedger, a: Account,
  snapshot: Snapshot, expectedOrders: number) {
  requireProof(snapshot.orders.length === expectedOrders &&
    new Set(snapshot.orders.map(o => o.request.clientOrderId)).size === expectedOrders &&
    snapshot.orders.every(o => o.terminal), "held_drain_order_history_mismatch");
  const totals = new Map<string, bigint>();
  for (const fill of snapshot.fills) {
    totals.set(fill.orderId, (totals.get(fill.orderId) ?? 0n) + BigInt(fill.quantityHundredths));
  }
  requireProof(snapshot.orders.every(o => (totals.get(o.orderId) ?? 0n) === BigInt(o.filledHundredths)),
    "held_drain_fill_history_incomplete");
  const eventIds = new Set([...snapshot.fills.map(f => `fill:${f.id}`),
    ...snapshot.settlements.map(event => `settlement:${event.id}`)]);
  const events = await tx.query("SELECT event_id FROM public.v13_production_event WHERE account_id=$1 FOR SHARE", [a.id]);
  requireProof(eventIds.size === events.rows.length && events.rows.every(e => eventIds.has(e.event_id)),
    "held_drain_ledger_history_incomplete");
  await ledger.finalAccountProof(tx, a, snapshot, Date.now());
  await ledger.assertConservation(tx, a);
}

declare const bootstrapBrand: unique symbol;
export type HeldHandoffCapability = Readonly<{ [bootstrapBrand]: true }>;

type CommittedHandoff = Readonly<{
  db: Pool;
  scope: HeldDrainScope;
  observationId: string;
  auditDigest: string;
  holderId: string;
  fencingToken: number;
  leaseVersion: string;
  acknowledgedAtMs: number;
  destination?: object;
  observationKind: string;
  bootstrapDeadlineMs?: number;
  acknowledgeBootstrap?: (ack: Omit<HeldBootstrapAcknowledgment, "signature">) => void;
}>;
const bootstraps = new WeakMap<HeldHandoffCapability, CommittedHandoff>();
const recoveryIssued = new WeakSet<CommittedHandoff>();

type HandoffResult =
  | { status: "COMMITTED"; observationId: string; capability: HeldHandoffCapability }
  | { status: "COMMIT_UNKNOWN"; observationId: string }
  | { status: "COMMITTED_CANCELLED"; observationId: string }
  | { status: "REFUSED" };

type CommitStep<T> = { status: "COMMITTED"; value: T } | Exclude<HandoffResult, { status: "COMMITTED" }>;
type CoordinatedDrainResult = { status: "DRAINED"; serializedReceipt: string } |
  Exclude<HandoffResult, { status: "COMMITTED" }>;

const drainObservationId = (operationId: string) => `held-drain:${operationId}`;
const claimObservationId = (operationId: string) => `held-claim:${operationId}`;
const reclaimObservationId = (operationId: string) => `held-reclaim:${operationId}`;
const transferRecoveryClaimId = (operationId: string) => `held-transfer-recovery-claim:${operationId}`;
const transferRecoveryId = (operationId: string) => `held-transfer-recovery:${operationId}`;
const bootstrapObservationId = (observationId: string) => `held-bootstrap:${observationId}`;
const firstWorkObservationId = (observationId: string) => `held-first-work:${observationId}`;

function coordinatedRecord(receipt: DrainReceipt) {
  const { authorization, id, scope } = receipt.payload;
  requireProof(authorization, "held_coordinated_authorization_missing");
  return { request: authorization.request, receiptId: id, receiptDigest: digest(receipt),
    scopeDigest: digest(scope), leaseVersion: scope.leaseVersion };
}

async function recordHandoff(tx: PoolClient, id: string, accountId: string, kind: string, payload: unknown) {
  await tx.query(`INSERT INTO public.v13_production_observation(id,account_id,kind,payload,digest)
    VALUES($1,$2,$3,$4,$5)`, [id, accountId, kind, JSON.stringify(payload), digest(payload)]);
}

async function lockCoordination(tx: PoolClient, receipt: DrainReceipt, claimed: boolean,
  { claimDigest, transferDigest, recoveryClaimDigest, bootstrapDigest }:
    { claimDigest?: string; transferDigest?: string; recoveryClaimDigest?: string; bootstrapDigest?: string } = {}) {
  const record = coordinatedRecord(receipt);
  const expected = digest(record);
  const { operationId, accountId } = record.request;
  const drainId = drainObservationId(operationId);
  const claimId = claimObservationId(operationId);
  const bootstrapId = bootstrapObservationId(record.receiptId);
  const ids = [drainId, claimId, reclaimObservationId(operationId), record.receiptId,
    transferRecoveryClaimId(operationId), transferRecoveryId(operationId), bootstrapId, firstWorkObservationId(record.receiptId)];
  const { rows } = await tx.query(`SELECT id,account_id,kind,payload,digest FROM public.v13_production_observation
    WHERE id=ANY($1::text[]) OR (account_id=$2 AND kind IN ($4,$5,'COOPERATIVE_HELD_RETIRED')
      AND payload->>'observationId'=$3) FOR SHARE`, [ids, accountId, record.receiptId, bootstrapKind, firstWorkKind]);
  const matches = (id: string, kind: string, hash = expected) => rows.find(row => row.id === id && row.kind === kind &&
    row.account_id === accountId && row.digest === hash && digest(row.payload) === hash);
  const claim = claimed && matches(claimId, claimKind);
  const transfer = transferDigest && matches(record.receiptId, kind, transferDigest);
  const bootstrap = bootstrapDigest && matches(bootstrapId, bootstrapKind, bootstrapDigest);
  requireProof(rows.length === 1 + Number(claimed) + Number(!!transferDigest) + Number(!!recoveryClaimDigest) + Number(!!bootstrapDigest) &&
    matches(drainId, drainKind) && (!claimed || (claim && (claimDigest === undefined || claim.digest === claimDigest))) &&
    (!transferDigest || transfer) && (!bootstrapDigest || bootstrap) && (!recoveryClaimDigest ||
      matches(transferRecoveryClaimId(operationId), transferRecoveryClaimKind, recoveryClaimDigest)),
    "held_coordinated_durable_evidence_missing");
}

async function readExactHeldAudit(tx: Pick<PoolClient, "query">, id: string, accountId: string, kind: string, hash: string,
  lock = false) {
  const { rows } = await tx.query(`SELECT payload FROM public.v13_production_observation
    WHERE id=$1 AND account_id=$2 AND kind=$3 AND digest=$4 ${lock ? "FOR SHARE" : ""}`, [id, accountId, kind, hash]);
  requireProof(rows.length === 1 && digest(rows[0]!.payload) === hash, "held_exact_audit_missing");
  return rows[0]!.payload;
}

async function databaseNowMs(tx: PoolClient) {
  const { rows } = await tx.query<{ now_ms: string }>(
    "SELECT floor(extract(epoch FROM clock_timestamp()) * 1000)::bigint::text AS now_ms");
  const now = Number(rows[0]?.now_ms);
  requireProof(Number.isSafeInteger(now) && now > 0, "held_coordinated_database_clock_unavailable");
  return now;
}

async function checkTransferGrant(tx: PoolClient, request: CoordinatedHeldRequest) {
  requireProof(await databaseNowMs(tx) < request.expiresAtMs, "held_coordinated_transfer_grant_expired");
}

async function commitHeldStep<T>(db: Pool, observationId: string,
  prepare: (tx: PoolClient) => Promise<T>): Promise<CommitStep<T>> {
  let tx: PoolClient | undefined;
  let discard: Error | undefined;
  let committing = false;
  try {
    tx = await db.connect();
    await tx.query("BEGIN ISOLATION LEVEL READ COMMITTED");
    await tx.query("SET LOCAL lock_timeout='750ms'");
    await tx.query("SET LOCAL statement_timeout='5000ms'");
    await tx.query("SET LOCAL idle_in_transaction_session_timeout='5000ms'");
    const value = await prepare(tx);
    committing = true;
    const result = await tx.query("COMMIT");
    requireProof(result.command === "COMMIT", "held_drain_commit_unacknowledged");
    return { status: "COMMITTED", value };
  } catch {
    if (committing) {
      discard = Error("held_drain_commit_unacknowledged");
      return { status: "COMMIT_UNKNOWN", observationId };
    }
    if (tx) {
      try { await tx.query("ROLLBACK"); }
      catch { discard = Error("held_drain_rollback_unacknowledged"); }
    }
    return { status: "REFUSED" };
  } finally {
    try { tx?.release(discard); } catch { /* The fence remains in PostgreSQL. */ }
  }
}

/** Staging composition supplies a trusted coordinator public key. The random
 * destination belongs to this instance and cannot be restored from a request. */
export function createCoordinatedHeldHandoff(db: Pool, coordinatorKey: KeyObject, transport: typeof fetch) {
  requireProof(coordinatorKey.type === "public" && coordinatorKey.asymmetricKeyType === "ed25519",
    "held_coordinator_public_key_invalid");
  const destinationId = randomUUID();
  const destination = Object.freeze({});
  const acknowledgmentKeys = generateKeyPairSync("ed25519");
  const attempted = new Set<string>();
  const attemptedRecoveries = new Set<string>();
  const acknowledgedDrains = new WeakMap<ReturnType<typeof createIncumbentHeldDrain>, string>();
  const reclaimsInProgress = new WeakSet<ReturnType<typeof createIncumbentHeldDrain>>();
  const authorize = (authorization: CoordinatedHeldAuthorization, allowExpired = false) => {
    const pinned = structuredClone(authorization);
    const { request, signature } = pinned;
    const remaining = request.expiresAtMs - Date.now();
    requireProof(Object.keys(pinned).length === 2 && Object.keys(request).length === 9 && request.version === 1 &&
      typeof request.operationId === "string" && uuid.test(request.operationId) &&
      typeof request.ownerId === "string" && uuid.test(request.ownerId) &&
      typeof request.accountId === "string" && request.accountId.length > 0 && request.accountId.length <= 128 &&
      typeof request.destinationId === "string" && uuid.test(request.destinationId) &&
      typeof request.incumbentHolderId === "string" && /^personal-drain-[a-f0-9]{64}$/.test(request.incumbentHolderId) &&
      typeof request.fencingToken === "string" && /^[1-9]\d{0,15}$/.test(request.fencingToken) &&
      Number.isSafeInteger(Number(request.fencingToken)) && Number.isSafeInteger(request.expiresAtMs) &&
      (allowExpired || remaining >= 0) && remaining <= MAX_RECEIPT_AGE_MS && cooperativeHeldReleaseQualified(request.releaseSha) &&
      validSignature(coordinatorKey, authorizedMessage(request), signature), "held_coordinated_request_unauthorized");
    return Object.freeze({ request: Object.freeze(request), signature });
  };

  const readReceipt = (serialized: string, allowExpired = false) => {
    requireProof(typeof serialized === "string" && serialized.length <= 8192, "held_coordinated_receipt_invalid");
    const receipt = JSON.parse(serialized) as DrainReceipt;
    const { authorization, scope, holderId } = verifyDrain(receipt);
    requireProof(authorization, "held_coordinated_authorization_missing");
    const { request } = authorize(authorization, allowExpired);
    requireProof(request.incumbentHolderId === holderId &&
      request.ownerId === scope.ownerId && request.accountId === scope.accountId &&
      request.releaseSha === scope.releaseSha && request.fencingToken === scope.fencingToken &&
      receipt.payload.drainedAtMs <= request.expiresAtMs,
    "held_coordinated_receipt_scope_mismatch");
    return { receipt, request };
  };
  const readDestinationReceipt = (serialized: string) => {
    const read = readReceipt(serialized);
    requireProof(read.request.destinationId === destinationId, "held_coordinated_destination_mismatch");
    return read;
  };
  const readReclaim = (serialized: string, authorization: CoordinatedHeldReclaimAuthorization) => {
    requireProof(!process.env.RAILWAY_ENVIRONMENT_ID && !process.env.RAILWAY_SERVICE_ID && !process.env.RAILWAY_PROJECT_ID,
      "held_coordinated_reclaim_staging_only");
    const pinned = structuredClone(authorization);
    const { request, signature } = pinned;
    const expiredClaim = request.version === 2;
    const read = readReceipt(serialized, expiredClaim);
    const now = Date.now();
    const purpose = expiredClaim ? "STRATA_COORDINATED_HELD_CLAIM_RECOVERY_V1" : "STRATA_COORDINATED_HELD_RECLAIM_V1";
    requireProof(Object.keys(pinned).length === 2 && request.receiptDigest === digest(read.receipt) &&
      Number.isSafeInteger(request.expiresAtMs) && request.expiresAtMs >= now &&
      validSignature(coordinatorKey, Buffer.from(canonical([purpose, request])), signature),
      "held_coordinated_reclaim_unauthorized");
    requireProof(expiredClaim
      ? Object.keys(request).length === 5 && typeof request.claimDigest === "string" &&
        /^[a-f0-9]{64}$/.test(request.claimDigest) && Number.isSafeInteger(request.issuedAtMs) &&
        request.issuedAtMs >= read.request.expiresAtMs && request.issuedAtMs <= now &&
        request.expiresAtMs > request.issuedAtMs && request.expiresAtMs - request.issuedAtMs <= MAX_CLAIM_RECOVERY_AUTH_AGE_MS
      : request.version === 1 && Object.keys(request).length === 3 && request.expiresAtMs <= read.request.expiresAtMs,
      "held_coordinated_reclaim_unauthorized");
    return { ...read, authorization: pinned };
  };
  const readTransferRecovery = (serialized: string, authorization: CoordinatedHeldTransferRecoveryAuthorization) => {
    requireProof(!process.env.RAILWAY_ENVIRONMENT_ID && !process.env.RAILWAY_SERVICE_ID && !process.env.RAILWAY_PROJECT_ID,
      "held_transfer_recovery_staging_only");
    const pinned = structuredClone(authorization);
    const { request, signature } = pinned;
    const { receipt, request: handoff } = readReceipt(serialized, true);
    const { acknowledgment: ack, issuedAtMs, expiresAtMs } = request;
    const bootstrap = request.version === 2 ? request.bootstrapAcknowledgment : undefined;
    const purpose = request.version === 2 ? "STRATA_COORDINATED_HELD_BOOTSTRAP_RECOVERY_V2"
      : "STRATA_COORDINATED_HELD_TRANSFER_RECOVERY_V1";
    const now = Date.now();
    requireProof(Object.keys(pinned).length === 2 && (request.version === 1 && Object.keys(request).length === 6 ||
      request.version === 2 && Object.keys(request).length === 7 && bootstrap && Object.keys(bootstrap).length === 4 &&
      bootstrap.observationId === bootstrapObservationId(receipt.payload.id) &&
      typeof bootstrap.bootstrapDigest === "string" && /^[a-f0-9]{64}$/.test(bootstrap.bootstrapDigest) &&
      Number.isSafeInteger(bootstrap.firstWorkDeadlineMs)) &&
      request.receiptDigest === digest(receipt) && request.recoveryDestinationId === destinationId &&
      destinationId !== handoff.destinationId && Object.keys(ack).length === 4 && ack.observationId === receipt.payload.id &&
      typeof ack.transferDigest === "string" && /^[a-f0-9]{64}$/.test(ack.transferDigest) &&
      Number.isSafeInteger(ack.bootstrapDeadlineMs) && Number.isSafeInteger(issuedAtMs) &&
      Number.isSafeInteger(expiresAtMs) && (bootstrap?.firstWorkDeadlineMs ?? ack.bootstrapDeadlineMs) <= issuedAtMs &&
      issuedAtMs <= now && now < expiresAtMs &&
      expiresAtMs - issuedAtMs <= MAX_CLAIM_RECOVERY_AUTH_AGE_MS &&
      validSignature(coordinatorKey, Buffer.from(canonical([purpose, request])), signature),
      "held_transfer_recovery_unauthorized");
    return { receipt, request: handoff, authorization: pinned };
  };

  return Object.freeze({
    destinationId,
    authorize: (authorization: CoordinatedHeldAuthorization) => authorize(authorization),
    inspect: (serialized: string) => readDestinationReceipt(serialized).request,
    inspectReclaim: (serialized: string, authorization: CoordinatedHeldReclaimAuthorization) =>
      readReclaim(serialized, authorization).request,
    inspectTransferRecovery: (serialized: string, authorization: CoordinatedHeldTransferRecoveryAuthorization) =>
      readTransferRecovery(serialized, authorization).request,
    scope: (capability: HeldHandoffCapability) => bootstrapFor(db, capability, destination)?.scope,
    take: (capability: HeldHandoffCapability) => takeBootstrap(db, capability, destination),
    async drain(authorization: CoordinatedHeldAuthorization, gate: ReturnType<typeof createIncumbentHeldDrain>,
      incumbent: IncumbentLease, mayDrain: () => boolean, stopScheduling: () => void): Promise<CoordinatedDrainResult> {
      try {
        const pinned = authorize(authorization);
        const { request } = pinned;
        requireProof(request.incumbentHolderId === gate.holderId && request.ownerId === incumbent.ownerId &&
          request.accountId === incumbent.accountId && request.releaseSha === incumbent.releaseSha &&
          request.fencingToken === String(incumbent.fencingToken), "held_coordinated_incumbent_changed");
        const allowed = () => mayDrain() && Date.now() <= request.expiresAtMs;
        const result = await sealIncumbentHeldLease(db, gate, incumbent, allowed, stopScheduling, pinned);
        if (result.status !== "COMMITTED") return result;
        if (!allowed() || !cooperativeHeldReleaseQualified(request.releaseSha))
          return { status: "COMMITTED_CANCELLED", observationId: drainObservationId(request.operationId) };
        acknowledgedDrains.set(gate, digest(result.value));
        return { status: "DRAINED", serializedReceipt: canonical(result.value) };
      } catch {
        return { status: "REFUSED" };
      }
    },
    async accept(serialized: string, loadSigner: (scope: HeldDrainScope) =>
      Promise<Parameters<typeof readOwnedKalshiFeeds>[0]>, mayTransfer: () => boolean,
      reportAcknowledgment?: (ack: HeldTransferAcknowledgment) => void,
      reportBootstrapAcknowledgment?: (ack: HeldBootstrapAcknowledgment) => void): Promise<HandoffResult> {
      try {
        const { receipt, request } = readDestinationReceipt(serialized);
        const allowed = () => mayTransfer() && Date.now() <= request.expiresAtMs &&
          cooperativeHeldReleaseQualified(request.releaseSha);
        requireProof(allowed() && !attempted.has(request.operationId), "held_coordinated_operation_replayed");
        // A lost claim acknowledgement may mean no row exists. This instance
        // still refuses the request, and a replacement has a new destination.
        attempted.add(request.operationId);
        const record = coordinatedRecord(receipt);
        const claimId = claimObservationId(request.operationId);
        const claim = await commitHeldStep(db, claimId, async tx => {
          const s = receipt.payload.scope;
          await lockHeldScope(tx, s, [...leasePins(s, receipt.payload.holderId, s.fencingToken), s.leaseVersion]);
          await lockCoordination(tx, receipt, false);
          await recordHandoff(tx, claimId, request.accountId, claimKind, record);
          await checkTransferGrant(tx, request);
          requireProof(allowed(), "held_coordinated_transfer_cancelled");
        });
        if (claim.status !== "COMMITTED") return claim;
        requireProof(allowed(), "held_coordinated_transfer_cancelled");
        const signer = await loadSigner(receipt.payload.scope);
        requireProof(allowed(), "held_coordinated_transfer_cancelled");
        const evidence = await captureDrainedHeldHistory(receipt, signer, transport);
        return transferHeldLease(db, receipt, evidence, allowed,
          { destination, acknowledgmentKeys, reportAcknowledgment, reportBootstrapAcknowledgment });
      } catch {
        return { status: "REFUSED" };
      }
    },
    async reclaim(serialized: string, authorization: CoordinatedHeldReclaimAuthorization,
      gate: ReturnType<typeof createIncumbentHeldDrain>, loadSigner: (scope: HeldDrainScope) =>
        Promise<Parameters<typeof readOwnedKalshiFeeds>[0]>, mayReclaim: () => boolean): Promise<HandoffResult> {
      if (reclaimsInProgress.has(gate)) return { status: "REFUSED" };
      reclaimsInProgress.add(gate);
      try {
        const { receipt, request, authorization: command } = readReclaim(serialized, authorization);
        const { holderId, scope: s } = receipt.payload;
        const recovery = command.request;
        const { receiptDigest } = recovery;
        const allowed = () => {
          const now = Date.now();
          return mayReclaim() && now <= command.request.expiresAtMs && now >= receipt.payload.drainedAtMs &&
            now - receipt.payload.drainedAtMs <= MAX_RECEIPT_AGE_MS && cooperativeHeldReleaseQualified(s.releaseSha);
        };
        const check = () => requireProof(allowed() && gate.holderId === holderId &&
          acknowledgedDrains.get(gate) === receiptDigest, "held_coordinated_reclaim_not_acknowledged");
        const proof = await captureRecoveryProof(db, receipt, loadSigner, transport, check);

        const ledger = new ProductionLedger(db, s.accountId);
        const exact = [...leasePins(s, holderId, s.fencingToken), s.leaseVersion];
        const observationId = reclaimObservationId(request.operationId);
        const committed = await commitHeldStep(db, observationId, async tx => {
          const a = await lockHeldScope(tx, s, exact);
          const checkClaimRecoveryWindow = async () => {
            if (recovery.version !== 2) return;
            const now = await databaseNowMs(tx);
            // Transfer and reclaim use the same account lock and database clock.
            requireProof(request.expiresAtMs <= now && recovery.issuedAtMs <= now && now < recovery.expiresAtMs,
              "held_coordinated_claim_recovery_window_closed");
            return now;
          };
          await lockCoordination(tx, receipt, recovery.version === 2,
            recovery.version === 2 ? { claimDigest: recovery.claimDigest } : undefined);
          const grantExpiryVerifiedAtMs = await checkClaimRecoveryWindow();
          const checkProof = await lockRecoveryProof(tx, ledger, a, s, proof, check);

          // Retain the incumbent holder identity, but fence its sealed generation.
          const changed = await tx.query<{ fencing_token: string; lease_version: string }>(`
            UPDATE private.kalshi_account_worker_lease
            SET fencing_token=fencing_token+1, acquired_at=clock_timestamp(), heartbeat_at=clock_timestamp()
            ${EXACT_LEASE} RETURNING fencing_token::text, xmin::text AS lease_version`, exact);
          const next = changed.rows[0];
          const nextToken = (BigInt(s.fencingToken) + 1n).toString();
          const fencingToken = Number(nextToken);
          requireProof(Number.isSafeInteger(fencingToken) && changed.rows.length === 1 &&
            next?.fencing_token === nextToken && /^\d+$/.test(next.lease_version), "held_coordinated_reclaim_cas_refused");
          const audit = { coordination: coordinatedRecord(receipt), authorization: command, holderId,
            nextToken, nextLeaseVersion: next.lease_version, ...proof.audit,
            ...(grantExpiryVerifiedAtMs === undefined ? {} : { grantExpiryVerifiedAtMs }) };
          await recordHandoff(tx, observationId, s.accountId, reclaimKind, audit);
          await checkClaimRecoveryWindow();
          checkProof();
          return { auditDigest: digest(audit), fencingToken, leaseVersion: next.lease_version, checkProof };
        });
        if (committed.status !== "COMMITTED") {
          if (committed.status !== "REFUSED") acknowledgedDrains.delete(gate);
          return committed;
        }
        const { checkProof, ...bootstrap } = committed.value;
        try { checkProof(); } catch { return { status: "COMMITTED_CANCELLED", observationId }; }
        finally { acknowledgedDrains.delete(gate); }
        const capability = issueBootstrap(Object.freeze({ db, scope: Object.freeze(s), observationId, holderId,
          ...bootstrap, acknowledgedAtMs: Date.now(), destination, observationKind: reclaimKind,
          bootstrapDeadlineMs: command.request.expiresAtMs }));
        return { status: "COMMITTED", observationId, capability };
      } catch {
        return { status: "REFUSED" };
      } finally {
        reclaimsInProgress.delete(gate);
      }
    },
    async recoverTransfer(serialized: string, authorization: CoordinatedHeldTransferRecoveryAuthorization,
      loadSigner: (scope: HeldDrainScope) => Promise<Parameters<typeof readOwnedKalshiFeeds>[0]>,
      mayRecover: () => boolean): Promise<HandoffResult> {
      try {
        const { receipt, request: handoff, authorization: command } = readTransferRecovery(serialized, authorization);
        const { request } = command;
        const ack = request.acknowledgment;
        const bootstrapAck = request.version === 2 ? request.bootstrapAcknowledgment : undefined;
        const s = receipt.payload.scope;
        const { operationId } = handoff;
        const check = () => {
          const now = Date.now();
          requireProof(mayRecover() && request.issuedAtMs <= now && now < request.expiresAtMs &&
            now - receipt.payload.drainedAtMs <= MAX_RECEIPT_AGE_MS && cooperativeHeldReleaseQualified(s.releaseSha),
            "held_transfer_recovery_cancelled_or_expired");
        };
        check();
        requireProof(!attemptedRecoveries.has(operationId), "held_transfer_recovery_replayed");
        // Even a lost claim COMMIT with no durable row spends this destination's command.
        attemptedRecoveries.add(operationId);
        const transfer = await readExactHeldAudit(db, ack.observationId, s.accountId, kind, ack.transferDigest);
        const { nextHolder, nextToken, nextLeaseVersion, acknowledgmentPublicKey } = transfer;
        requireProof(
          typeof nextHolder === "string" && nextHolder.startsWith("held-handoff-") && uuid.test(nextHolder.slice(13)) &&
          nextToken === (BigInt(s.fencingToken) + 1n).toString() && typeof nextLeaseVersion === "string" && /^\d+$/.test(nextLeaseVersion) &&
          transfer.priorHolder === receipt.payload.holderId && transfer.priorToken === s.fencingToken &&
          transfer.releaseSha === s.releaseSha && transfer.scopeDigest === digest(s) &&
          transfer.bootstrapDeadlineMs === ack.bootstrapDeadlineMs && transfer.drainReceiptDigest === request.receiptDigest &&
          digest(transfer.coordination) === digest(coordinatedRecord(receipt)) &&
          typeof acknowledgmentPublicKey === "string" && /^[A-Za-z0-9_-]{59}$/.test(acknowledgmentPublicKey),
          "held_transfer_recovery_exact_transfer_missing");
        const key = createPublicKey({ key: Buffer.from(acknowledgmentPublicKey, "base64url"), type: "spki", format: "der" });
        requireProof(key.asymmetricKeyType === "ed25519" && validSignature(key, transferAcknowledgmentMessage(ack), ack.signature),
          "held_transfer_commit_acknowledgment_missing");

        let priorLeaseVersion: string = nextLeaseVersion;
        if (bootstrapAck) {
          requireProof(validSignature(key, bootstrapAcknowledgmentMessage(bootstrapAck), bootstrapAck.signature),
            "held_bootstrap_commit_acknowledgment_missing");
          const bootstrap = await readExactHeldAudit(db, bootstrapAck.observationId, s.accountId, bootstrapKind,
            bootstrapAck.bootstrapDigest);
          requireProof(bootstrap.observationId === ack.observationId && bootstrap.holderId === nextHolder &&
            String(bootstrap.fencingToken) === nextToken && bootstrap.transferDigest === ack.transferDigest &&
            bootstrap.scopeDigest === digest(s) && bootstrap.ownerControlEpoch === s.controlEpoch &&
            typeof bootstrap.leaseVersion === "string" && /^\d+$/.test(bootstrap.leaseVersion) &&
            bootstrap.leaseVersion !== nextLeaseVersion && Number.isSafeInteger(bootstrap.activatedAtMs) &&
            bootstrap.activatedAtMs < ack.bootstrapDeadlineMs &&
            bootstrap.firstWorkDeadlineMs === ack.bootstrapDeadlineMs + FIRST_WORK_ADMISSION_MS &&
            bootstrap.firstWorkDeadlineMs === bootstrapAck.firstWorkDeadlineMs, "held_bootstrap_recovery_exact_activation_missing");
          priorLeaseVersion = bootstrap.leaseVersion;
        }
        const exact = [...leasePins(s, nextHolder, nextToken), priorLeaseVersion];
        const lockPriorCustody = async (tx: PoolClient, recoveryClaimDigest?: string) => {
          const account = await lockHeldScope(tx, s, exact);
          // Admission and takeover use the same locks. An unresolved write
          // either settles before this check or prevents acquiring the locks.
          await lockCoordination(tx, receipt, true, { transferDigest: ack.transferDigest, recoveryClaimDigest,
            bootstrapDigest: bootstrapAck?.bootstrapDigest });
          return account;
        };
        const checkWindow = async (tx: PoolClient) => {
          const now = await databaseNowMs(tx);
          requireProof((bootstrapAck?.firstWorkDeadlineMs ?? ack.bootstrapDeadlineMs) <= now &&
            request.issuedAtMs <= now && now < request.expiresAtMs && now - receipt.payload.drainedAtMs <= MAX_RECEIPT_AGE_MS,
            "held_transfer_recovery_database_window_closed");
          check();
          return now;
        };
        const claimId = transferRecoveryClaimId(operationId);
        const claim = await commitHeldStep(db, claimId, async tx => {
          await lockPriorCustody(tx);
          const claimPayload = { authorization: command, verifiedAtMs: await checkWindow(tx) };
          await recordHandoff(tx, claimId, s.accountId, transferRecoveryClaimKind, claimPayload);
          await checkWindow(tx);
          return digest(claimPayload);
        });
        if (claim.status !== "COMMITTED") return claim;

        // Consume one durable authorization before proof or CAS. Even a lost
        // takeover COMMIT with a rollback leaves no second recovery admission.
        const historyDeadlineMs = Math.min(request.expiresAtMs, receipt.payload.drainedAtMs + MAX_RECEIPT_AGE_MS);
        const historySignal = AbortSignal.timeout(Math.max(0, historyDeadlineMs - Date.now()));
        const proof = await captureRecoveryProof(db, receipt, loadSigner, transport, check, historySignal);
        const ledger = new ProductionLedger(db, s.accountId);
        const observationId = transferRecoveryId(operationId);
        const holderId = `held-handoff-${randomUUID()}`;
        const committed = await commitHeldStep(db, observationId, async tx => {
          const account = await lockPriorCustody(tx, claim.value);
          const windowVerifiedAtMs = await checkWindow(tx);
          const checkProof = await lockRecoveryProof(tx, ledger, account, s, proof, check);
          const generation = (BigInt(nextToken) + 1n).toString();
          const fencingToken = Number(generation);
          const changed = await tx.query<{ fencing_token: string; lease_version: string }>(`
            UPDATE private.kalshi_account_worker_lease
            SET holder_id=$10, fencing_token=fencing_token+1, acquired_at=clock_timestamp(), heartbeat_at=clock_timestamp()
            ${EXACT_LEASE} RETURNING fencing_token::text, xmin::text AS lease_version`, [...exact, holderId]);
          const next = changed.rows[0];
          requireProof(Number.isSafeInteger(fencingToken) && changed.rows.length === 1 && next?.fencing_token === generation &&
            /^\d+$/.test(next.lease_version), "held_transfer_recovery_cas_refused");
          const audit = { coordination: coordinatedRecord(receipt), authorization: command, claimDigest: claim.value,
            priorHolder: nextHolder, priorToken: nextToken, priorLeaseVersion, holderId,
            nextToken: generation, nextLeaseVersion: next.lease_version, windowVerifiedAtMs, ...proof.audit };
          await recordHandoff(tx, observationId, s.accountId, transferRecoveryKind, audit);
          await checkWindow(tx);
          checkProof();
          return { auditDigest: digest(audit), fencingToken, leaseVersion: next.lease_version, checkProof };
        });
        if (committed.status !== "COMMITTED") return committed;
        const { checkProof, ...bootstrap } = committed.value;
        try { checkProof(); } catch { return { status: "COMMITTED_CANCELLED", observationId }; }
        const capability = issueBootstrap(Object.freeze({ db, scope: Object.freeze(s), observationId, holderId,
          ...bootstrap, acknowledgedAtMs: Date.now(), destination, observationKind: transferRecoveryKind,
          bootstrapDeadlineMs: request.expiresAtMs }));
        return { status: "COMMITTED", observationId, capability };
      } catch {
        return { status: "REFUSED" };
      }
    },
  });
}

async function readReclaimFee(db: Pool, s: HeldDrainScope) {
  const { rows } = await db.query<{ sourceUrl: string; policyVersion: string; formulaVersion: string }>(`
    SELECT p.fee_source_url AS "sourceUrl",p.fee_policy_version AS "policyVersion",p.fee_formula_version AS "formulaVersion"
    FROM public.v13_production_account a JOIN public.v13_live_money_policy p
      ON p.id=a.policy_id AND p.execution_account_id=a.id
    WHERE a.id=$1 AND a.owner_user_id=$2::uuid AND a.fee_artifact_digest=$3
      AND p.state='APPROVED' AND p.policy_hash=$4`, [s.accountId, s.ownerId, s.feeDigest, s.policyHash]);
  const terms = rows[0];
  requireProof(rows.length === 1 && terms, "held_coordinated_reclaim_fee_terms_missing");
  const durable = !!parseDurableFeeSource(terms.sourceUrl);
  requireProof(durable || parseReviewedApiSource(terms.sourceUrl), "held_bootstrap_fee_source_unsupported");
  const verifyAuthority = durable ? verifyDurableProtectiveAuthority : verifyReviewedProtectiveExitFeeAuthority;
  const authority = await verifyAuthority(s.ownerId, s.accountId, s.releaseSha, db);
  requireProof(authority.ok && authority.authorityFingerprint, "held_coordinated_reclaim_fee_authority_missing");
  const started = performance.now();
  const verifiedAt = await readHeldProtectiveMarketFee({ ownerId: s.ownerId, accountId: s.accountId, market: s.market,
    digest: s.feeDigest, ...terms }, {}, db);
  return { sourceUrl: terms.sourceUrl, durable, verifyAuthority, authorityFingerprint: authority.authorityFingerprint, verifiedAt, started };
}

async function captureRecoveryProof(db: Pool, receipt: DrainReceipt,
  loadSigner: (scope: HeldDrainScope) => Promise<Parameters<typeof readOwnedKalshiFeeds>[0]>,
  transport: typeof fetch, check: () => void, historySignal?: AbortSignal) {
  check();
  const s = receipt.payload.scope;
  const signer = await loadSigner(s);
  check();
  const historyStarted = performance.now();
  const readHistory = () => captureDrainedHeldHistory(receipt, signer, transport, historySignal);
  // A staging GET may ignore abort. Detach only when this read has no durable
  // quota work. The underlying history lane still holds its slots until I/O
  // settles. Signer/fee reads and the claim and takeover transactions stay joined.
  const hasDurableQuota = memberReadBudgetEnabled() ||
    (process.env.NODE_ENV === "production" && transport === globalThis.fetch);
  const evidence = historySignal && !hasDurableQuota
    ? await joinAbortableProtectiveRead(historySignal, readHistory)
    : await readHistory();
  check();
  const read = providerReads.get(evidence);
  requireProof(read?.receiptDigest === digest(receipt), "held_drain_evidence_missing");
  const fee = await readReclaimFee(db, s);
  const fresh = () => {
    const now = Date.now();
    const monotonic = performance.now();
    const feeAgeLimit = fee.durable ? 5000 : 3000;
    return now >= read.feed.observedAtMs && now - read.feed.observedAtMs <= MAX_READ_AGE_MS &&
      monotonic >= historyStarted && monotonic - historyStarted <= MAX_READ_AGE_MS &&
      now >= fee.verifiedAt && now - fee.verifiedAt < feeAgeLimit &&
      monotonic >= fee.started && monotonic - fee.started < feeAgeLimit;
  };
  check();
  requireProof(fresh(), "held_coordinated_reclaim_proof_expired");
  return { feed: read.feed, fee, fresh, audit: { historyDigest: digest(read.feed), historyObservedAtMs: read.feed.observedAtMs,
    feeAuthorityFingerprint: fee.authorityFingerprint, feeVerifiedAtMs: fee.verifiedAt } };
}

async function lockRecoveryProof(tx: PoolClient, ledger: ProductionLedger, a: Account, s: HeldDrainScope,
  { feed, fee, fresh }: Awaited<ReturnType<typeof captureRecoveryProof>>, check: () => void) {
  const policy = await lockOwnedAccountPolicy(tx, a, s.ownerId);
  requireProof(policy.policyHash === s.policyHash && policy.feeSourceUrl === fee.sourceUrl,
    "held_coordinated_reclaim_policy_changed");
  await assertHeldHistory(tx, ledger, a, s, feed);
  const startup = await verifyPersonalStartupAuthority(tx, s.ownerId);
  const authorityStarted = performance.now();
  const authority = await fee.verifyAuthority(s.ownerId, s.accountId, s.releaseSha, tx);
  requireProof(startup.ok && startup.startupSha === s.releaseSha && authority.ok &&
    authority.authorityFingerprint === fee.authorityFingerprint && authority.validForMs &&
    Number.isFinite(authority.validForMs), "held_coordinated_reclaim_authority_changed");
  const authorityExpires = authorityStarted + authority.validForMs;
  const checkProof = () => {
    check();
    requireProof(fresh() && performance.now() < authorityExpires, "held_coordinated_reclaim_proof_expired");
  };
  checkProof();
  return checkProof;
}

function issueBootstrap(committed: CommittedHandoff): HeldHandoffCapability {
  const capability = Object.freeze({}) as HeldHandoffCapability;
  bootstraps.set(capability, committed);
  return capability;
}

/** Only an acknowledged COMMIT can mint a local, one-use bootstrap capability. */
export async function transferDrainedHeldLease(db: Pool, receipt: DrainReceipt,
  evidence: object, mayTransfer: () => boolean = () => true): Promise<HandoffResult> {
  return transferHeldLease(db, receipt, evidence, mayTransfer);
}

async function transferHeldLease(db: Pool, receipt: DrainReceipt, evidence: object,
  mayTransfer: () => boolean, coordinated?: {
    destination: object;
    acknowledgmentKeys: { privateKey: KeyObject; publicKey: KeyObject };
    reportAcknowledgment?: (ack: HeldTransferAcknowledgment) => void;
    reportBootstrapAcknowledgment?: (ack: HeldBootstrapAcknowledgment) => void;
  }): Promise<HandoffResult> {
  let tx: PoolClient | undefined;
  let discard: Error | undefined;
  let commitId: string | undefined;
  try {
    const pinned = structuredClone(receipt);
    const { id, holderId, scope: s } = verifyDrain(pinned);
    requireProof((pinned.payload.authorization !== undefined) === !!coordinated, "held_drain_protocol_mismatch");
    const read = providerReads.get(evidence);
    const checkFresh = () => {
      const now = Date.now();
      requireProof(mayTransfer() && read && read.receiptDigest === digest(pinned) && read.feed.observedAtMs <= now &&
        now - read.feed.observedAtMs <= MAX_READ_AGE_MS && now - pinned.payload.drainedAtMs <= MAX_RECEIPT_AGE_MS &&
        cooperativeHeldReleaseQualified(s.releaseSha),
        "held_drain_evidence_or_release_changed");
    };
    checkFresh();
    requireProof(read, "held_drain_evidence_missing");
    const lease = [...leasePins(s, holderId, s.fencingToken), s.leaseVersion];
    tx = await db.connect();
    await tx.query("BEGIN ISOLATION LEVEL READ COMMITTED");
    await tx.query("SET LOCAL lock_timeout='750ms'");
    await tx.query("SET LOCAL statement_timeout='5000ms'");
    await tx.query("SET LOCAL idle_in_transaction_session_timeout='5000ms'");
    const a = await lockHeldScope(tx, s, lease);
    if (coordinated) await lockCoordination(tx, pinned, true);
    await assertHeldHistory(tx, new ProductionLedger(db, s.accountId), a, s, read.feed);
    checkFresh();
    const nextHolder = `held-handoff-${randomUUID()}`;
    const changed = await tx.query<{ fencing_token: string; lease_version: string }>(`
      UPDATE private.kalshi_account_worker_lease
      SET holder_id=$10, fencing_token=fencing_token+1, acquired_at=clock_timestamp(),
          heartbeat_at=clock_timestamp(), arm_requested=false
      ${EXACT_LEASE}
      RETURNING fencing_token::text, xmin::text AS lease_version`, [...lease, nextHolder]);
    const nextToken = (BigInt(s.fencingToken) + 1n).toString();
    const next = changed.rows[0];
    const fencingToken = Number(nextToken);
    requireProof(Number.isSafeInteger(fencingToken) && fencingToken > 0 && changed.rows.length === 1 &&
      next?.fencing_token === nextToken && /^\d+$/.test(next.lease_version), "held_drain_cas_refused");
    const bootstrapDeadlineMs = coordinated ? await databaseNowMs(tx) + MAX_READ_AGE_MS : undefined;
    const audit = { priorHolder: holderId, priorToken: s.fencingToken, nextHolder, nextToken,
      releaseSha: s.releaseSha, nextLeaseVersion: next.lease_version, scopeDigest: digest(s),
      drainReceiptDigest: read.receiptDigest, historyDigest: digest(read.feed),
      ...(coordinated ? { coordination: coordinatedRecord(pinned), bootstrapDeadlineMs,
        acknowledgmentPublicKey: coordinated.acknowledgmentKeys.publicKey.export({ type: "spki", format: "der" }).toString("base64url") } : {}) };
    const auditDigest = digest(audit);
    await recordHandoff(tx, id, s.accountId, kind, audit);
    if (coordinated) {
      const authorization = pinned.payload.authorization;
      requireProof(authorization, "held_coordinated_authorization_missing");
      await checkTransferGrant(tx, authorization.request);
    }
    checkFresh();
    commitId = id;
    const result = await tx.query("COMMIT");
    requireProof(result.command === "COMMIT", "held_drain_commit_unacknowledged");
    if (coordinated && !mayTransfer()) return { status: "COMMITTED_CANCELLED", observationId: id };
    const acknowledgedAtMs = Date.now();
    if (coordinated?.reportAcknowledgment && bootstrapDeadlineMs !== undefined) {
      // The committed row has only a public key. A lost transfer COMMIT reply
      // cannot emit this acknowledgment, even when PostgreSQL applied it.
      try {
        const ack = { observationId: id, transferDigest: auditDigest, bootstrapDeadlineMs };
        coordinated.reportAcknowledgment(Object.freeze({ ...ack, signature: sign(null, transferAcknowledgmentMessage(ack),
          coordinated.acknowledgmentKeys.privateKey).toString("base64url") }));
      } catch { /* A staging observer cannot change the transfer COMMIT outcome. */ }
    }
    // V2 needs both signed receipts. Local transfer, reclaim and replacement
    // capabilities have no bootstrap acknowledgment that can reopen custody.
    const reportBootstrap = coordinated?.reportAcknowledgment && coordinated.reportBootstrapAcknowledgment;
    const capability = issueBootstrap(Object.freeze({ db, scope: Object.freeze(s), observationId: id, auditDigest,
      holderId: nextHolder, fencingToken, leaseVersion: next.lease_version, acknowledgedAtMs,
      observationKind: kind, bootstrapDeadlineMs, destination: coordinated?.destination,
      acknowledgeBootstrap: coordinated && reportBootstrap && ((ack: Omit<HeldBootstrapAcknowledgment, "signature">) => {
        reportBootstrap(Object.freeze({ ...ack,
          signature: sign(null, bootstrapAcknowledgmentMessage(ack), coordinated.acknowledgmentKeys.privateKey).toString("base64url"),
        }));
      }),
    }));
    return { status: "COMMITTED", observationId: id, capability };
  } catch {
    if (commitId) {
      discard = Error("held_drain_commit_unacknowledged");
      return { status: "COMMIT_UNKNOWN", observationId: commitId };
    }
    if (tx) {
      try { await tx.query("ROLLBACK"); }
      catch { discard = Error("held_drain_rollback_unacknowledged"); }
    }
    return { status: "REFUSED" };
  } finally {
    // Pool cleanup cannot erase a result already classified at COMMIT.
    try { tx?.release(discard); } catch { /* The fence remains in PostgreSQL. */ }
  }
}

/** Internal supervisor admission. The committed audit is evidence, while the
 * process-local capability is the single-use authority to attempt bootstrap. */
export function heldHandoffScope(db: object, capability: HeldHandoffCapability) {
  return bootstrapFor(db, capability)?.scope;
}

export function takeHeldHandoff(db: object, capability: HeldHandoffCapability) {
  return takeBootstrap(db, capability);
}

function bootstrapFor(db: object, capability: HeldHandoffCapability, destination?: object) {
  const committed = bootstraps.get(capability);
  return committed?.db === db && committed.destination === destination ? committed : undefined;
}

function takeBootstrap(db: object, capability: HeldHandoffCapability, destination?: object) {
  const committed = bootstrapFor(db, capability, destination);
  if (!committed) return undefined;
  bootstraps.delete(capability);
  return bindTransferredHeldLease(committed);
}

function bindTransferredHeldLease(committed: CommittedHandoff) {
  const { db, scope: s, observationId, auditDigest, holderId, fencingToken,
    leaseVersion, acknowledgedAtMs, observationKind, bootstrapDeadlineMs, acknowledgeBootstrap } = committed;
  const activationId = bootstrapObservationId(observationId);
  const firstWorkId = firstWorkObservationId(observationId);
  const ledger = new ProductionLedger(db, s.accountId);
  const pins = leasePins(s, holderId, String(fencingToken));
  const exact = [...pins, leaseVersion];
  const checkRelease = () => requireProof(cooperativeHeldReleaseQualified(s.releaseSha), "stale_worker_fence");
  const checkBootstrap = () => {
    checkRelease();
    const now = Date.now();
    const age = now - acknowledgedAtMs;
    requireProof(age >= 0 && age <= MAX_READ_AGE_MS &&
      (bootstrapDeadlineMs === undefined || now < bootstrapDeadlineMs), "held_bootstrap_expired");
  };
  const checkDatabaseDeadline = async (tx: PoolClient) => {
    if (bootstrapDeadlineMs !== undefined)
      requireProof(await databaseNowMs(tx) < bootstrapDeadlineMs, "held_bootstrap_database_window_closed");
  };
  const lockCurrent = async (tx: PoolClient, a: Account) => {
    checkRelease();
    requireProof(a.id === s.accountId && a.owner_user_id === s.ownerId && a.key_fingerprint === s.keyFingerprint &&
      a.fee_artifact_digest === s.feeDigest &&
      Number(a.subaccount) === 1 && Number(a.exchange_index) === 2 && a.commissioned && a.execution_enabled &&
      a.cash_precision_verified && !a.kill_switch && a.blocked_reason === null, "stale_worker_fence");
    const current = await tx.query(`SELECT fencing_token FROM private.kalshi_account_worker_lease
      ${OWNED_LEASE} AND heartbeat_at BETWEEN clock_timestamp()-interval '5 seconds'
      AND clock_timestamp() FOR UPDATE`, pins);
    requireProof(current.rows.length === 1, "stale_worker_fence");
    await lockHeldMetadata(tx, s, "stale_worker_fence");
  };
  const lockBootstrap = async (tx: PoolClient) => {
    checkBootstrap();
    const a = await lockHeldScope(tx, s, exact);
    await checkDatabaseDeadline(tx);
    await readExactHeldAudit(tx, observationId, s.accountId, observationKind, auditDigest, true);
    return a;
  };
  const assertCurrentLease = () => ledger.transaction(lockCurrent, { lockTimeoutMs: 750 });
  const assertBootstrap = async () => {
    const verified = await commitHeldStep(db, activationId, lockBootstrap);
    requireProof(verified.status === "COMMITTED", "held_bootstrap_unverified");
  };
  // Once bootstrap begins writing, an unacknowledged transaction or a startup
  // heartbeat can change the fence. Never retry automatically across that edge.
  let retryable = observationKind === kind;
  return Object.freeze({
    scope: s, holderId, fencingToken, assertRelease: checkRelease,
    assertBootstrap,
    async issueRecovery() {
      if (!retryable || recoveryIssued.has(committed)) return undefined;
      retryable = false;
      try {
        await assertBootstrap();
        checkBootstrap();
        recoveryIssued.add(committed);
        return issueBootstrap(committed);
      } catch {
        return undefined;
      }
    },
    async prove(material: Parameters<typeof readOwnedKalshiFeeds>[0], get: typeof getScopedKalshiJson,
      signal: AbortSignal, mayStart: () => boolean) {
      requireProof(dedicatedSignerFingerprint(material.keyId, material.privateKey) === s.keyFingerprint,
        "held_bootstrap_signer_changed");
      await assertBootstrap();
      checkBootstrap();
      requireProof(mayStart(), "held_bootstrap_cancelled");
      // This call is sequenced after COMMIT acknowledgment and uses the vault
      // signer and the production signed GET path. Pre-transfer feeds stay private.
      const started = Date.now();
      const feed = await readOwnedKalshiFeeds(material, started, get,
        { mode: "bounded_history_reads_v1", signal });
      requireProof(mayStart(), "held_bootstrap_cancelled");
      requireProof(feed.ok && feed.historicalCoverageComplete && feed.observedAtMs === started &&
        started >= acknowledgedAtMs, "held_bootstrap_signed_state_unavailable");
      const written = await commitHeldStep(db, activationId, async tx => {
        const a = await lockBootstrap(tx);
        await assertHeldHistory(tx, ledger, a, s, feed);
        checkBootstrap();
        requireProof(mayStart(), "held_bootstrap_cancelled");
        retryable = false;
        const refreshed = await tx.query<{ lease_version: string }>(`UPDATE private.kalshi_account_worker_lease
          SET heartbeat_at=clock_timestamp() ${EXACT_LEASE} RETURNING xmin::text AS lease_version`, exact);
        const version = refreshed.rows[0]?.lease_version;
        requireProof(refreshed.rows.length === 1 && version && /^\d+$/.test(version), "held_bootstrap_lease_changed");
        const activatedAtMs = await databaseNowMs(tx);
        const firstWorkDeadlineMs = acknowledgeBootstrap && bootstrapDeadlineMs !== undefined
          ? bootstrapDeadlineMs + FIRST_WORK_ADMISSION_MS : undefined;
        const audit = {
          observationId, holderId, fencingToken, scopeDigest: digest(s), transferDigest: auditDigest,
          leaseVersion: version, ownerControlEpoch: s.controlEpoch,
          signedHistoryDigest: digest(feed), observedAtMs: started, activatedAtMs,
          ...(firstWorkDeadlineMs === undefined ? {} : { firstWorkDeadlineMs }),
        };
        await recordHandoff(tx, activationId, s.accountId, bootstrapKind, audit);
        checkBootstrap();
        await checkDatabaseDeadline(tx);
        requireProof(mayStart(), "held_bootstrap_cancelled");
        return { version, firstWorkDeadlineMs, bootstrapDigest: digest(audit) };
      });
      requireProof(written.status === "COMMITTED" && mayStart(), "held_bootstrap_commit_unacknowledged_or_cancelled");
      const { version, firstWorkDeadlineMs, bootstrapDigest } = written.value;
      if (firstWorkDeadlineMs !== undefined) {
        try { acknowledgeBootstrap?.({ observationId: activationId, bootstrapDigest, firstWorkDeadlineMs }); }
        catch { /* The observer may already have forwarded the receipt. Keep the admission fence. */ }
      }
      const bootstrapped = [...pins, version];
      const checkFirstWorkWindow = async (tx: PoolClient) => {
        if (firstWorkDeadlineMs === undefined) return undefined;
        const now = await databaseNowMs(tx);
        requireProof(now < firstWorkDeadlineMs, "held_first_work_window_closed");
        return now;
      };
      const openingStep = async (id: string, work: (tx: PoolClient, admittedAtMs?: number) => void | Promise<void>) => {
        const result = await commitHeldStep(db, id, async tx => {
          checkRelease();
          // The exact account revision pins the cash already proven at
          // bootstrap. First work reconciles fresh history before dispatch.
          await lockHeldScope(tx, s, bootstrapped, "acknowledged-bootstrap");
          await readExactHeldAudit(tx, activationId, s.accountId, bootstrapKind, bootstrapDigest, true);
          const admittedAtMs = await checkFirstWorkWindow(tx);
          checkRelease();
          requireProof(mayStart(), "held_bootstrap_cancelled");
          await work(tx, admittedAtMs);
          await checkFirstWorkWindow(tx);
          checkRelease();
          requireProof(mayStart(), "held_bootstrap_cancelled");
        });
        requireProof(result.status === "COMMITTED", result.status === "COMMIT_UNKNOWN"
          ? "held_bootstrap_opening_commit_unacknowledged" : "held_bootstrap_opening_fence_changed");
        requireProof(mayStart(), "held_bootstrap_cancelled");
      };
      return Object.freeze({
        // Install the timer while STOP/KILL still serialize behind the account
        // and exact lease locks. The timer joins admission before any work.
        admitScheduling: (schedule: () => void) => openingStep(activationId, () => schedule()),
        beginWork: () => openingStep(firstWorkId, async (tx, admittedAtMs) => {
          const beat = await tx.query<{ lease_version: string }>(`UPDATE private.kalshi_account_worker_lease
            SET heartbeat_at=clock_timestamp() ${EXACT_LEASE} RETURNING xmin::text AS lease_version`, bootstrapped);
          const workVersion = beat.rows[0]?.lease_version;
          requireProof(beat.rows.length === 1 && workVersion && /^\d+$/.test(workVersion),
            "held_bootstrap_lease_changed");
          // Every continuation renews the exact lease. Only V2-recoverable
          // custody consumes a durable slot in the same transaction.
          if (admittedAtMs !== undefined) {
            await recordHandoff(tx, firstWorkId, s.accountId, firstWorkKind, { observationId, bootstrapDigest,
              holderId, fencingToken, ownerControlEpoch: s.controlEpoch, bootstrapLeaseVersion: version,
              leaseVersion: workVersion, admittedAtMs });
          }
        }),
      });
    },
    assertCurrentLease,
    reconcile(ownedLedger: ProductionLedger, snapshot: Snapshot, revision: string) {
      requireProof(ownedLedger.accountId === s.accountId && ownedLedger.pool === db, "stale_worker_fence");
      return ownedLedger.reconcileHeld(snapshot, revision, {
        lock: lockCurrent, beforeCommit: lockCurrent, now: Date.now, deadlineMs: Date.now() + MAX_READ_AGE_MS,
      });
    },
    async retire(snapshot: Snapshot) {
      await ledger.transaction(async (tx, a) => {
        await lockCurrent(tx, a);
        requireProof(a.reserved_micros === "0" &&
          snapshot.positions.every(position => position.quantityHundredths === "0") &&
          !await readStopExposure(tx, s.accountId), "held_retirement_flat_unproven");
        const known = await tx.query("SELECT id FROM public.v13_production_intent WHERE account_id=$1 FOR SHARE", [s.accountId]);
        await assertCompleteHistory(tx, ledger, a, snapshot, known.rows.length);
        await ledger.observe(tx, "COOPERATIVE_HELD_RETIRED", {
          observationId, holderId, fencingToken, signedSnapshotDigest: digest(snapshot),
        });
        // Account and exact lease row are still locked by lockCurrent.
        const released = await tx.query(RELEASE_LEASE_SQL, [s.accountId, s.ownerId, new Date().toISOString()]);
        requireProof(released.rows.length === 1, "held_retirement_lease_changed");
      }, { lockTimeoutMs: 750 });
    },
  });
}
