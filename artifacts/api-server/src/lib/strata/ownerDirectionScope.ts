import {
  V13_CHAMPION_PARAMETER_HASH,
  V13_CHAMPION_PARAMETER_SET,
} from "@workspace/v13-strategy";
import { CLASS_IOC_V2, championCashTerms } from "../v13ClassIocTerms";
import { computeV13LiveMoneyPolicyHash } from "../v13MoneyPolicyCodec";
import { assertOriginalAnchor } from "./championDirectionFence";
import { approvedFromRow } from "./approvedPolicyRow";
import { digest, requireProof } from "../v13-production/types";
import {
  REVERSED,
  ORIGINAL,
  type DirectionReview,
} from "../v13-production/championDirection";
import type { OwnerArmScope } from "./ownerArmScope";
import { armTransaction, type ArmDatabase } from "./ownerArmStore";
import { assertOwnerArmFence, ownerArmFence } from "./ownerArmContext";
import { readStopExposure } from "./stopExposure";
import { authenticatedArmSession } from "./supabaseAuth";

// A durable pointer to the owner's preference. Never save a token, an old
// signed balance, a live permission or the short-lived private comparison.
// A run still needs its own issuer decision and fresh financial checks.
export type DirectionLink = Readonly<{
  mode: "REVERSED";
  revision: number;
  stakeRevision: number;
  commitment: string;
  executionAuthority: "NONE";
}>;
type Scope = Pick<
  OwnerArmScope,
  | "ownerId"
  | "accountId"
  | "releaseSha"
  | "policyId"
  | "policyHash"
  | "botId"
  | "botRevision"
  | "botSpecHash"
  | "stakeCents"
  | "fingerprint"
  | "controlEpoch"
>;
const denied = "owner_arm_direction_scope_changed";
const hex = (v: unknown) => typeof v === "string" && /^[0-9a-f]{64}$/.test(v);

// A receipt may close the HTTP response while the background PREPARING
// task is still running. Capture only its non-authorizing comparison scope
// while the same authenticated request is open. The continuation cannot be
// serialized, resumed after restart or submitted as evidence of consent.
type Capture = Readonly<{
  digest: string;
  expires: number;
  owner: string;
  account: string;
  release: string;
  epoch: string;
}>;
const originals = new WeakMap<DirectionLink, Capture>();
export type DirectionContinuation = Readonly<{
  kind: "DIRECTION_RECHECK_ONLY";
}>;
const pending = new WeakMap<
  DirectionContinuation,
  Capture & { link: DirectionLink; requestId: string; scopeDigest: string }
>();
export function bindDirectionRecheck(
  link: DirectionLink,
  owner: string,
  requestId: string,
  scopeDigest: string,
): DirectionContinuation {
  const saved = originals.get(link);
  const session = authenticatedArmSession(owner);
  requireProof(
    saved &&
      saved.owner === owner &&
      saved.digest === session.digest &&
      saved.expires === session.expires &&
      hex(scopeDigest) &&
      /^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(
        requestId,
      ) &&
      originals.delete(link),
    denied,
  );
  const handle = Object.freeze({ kind: "DIRECTION_RECHECK_ONLY" as const });
  pending.set(
    handle,
    Object.freeze({ ...saved, requestId, scopeDigest, link }),
  );
  return handle;
}

// The account and then the attempt are locked in STOP order. Use a new
// statement after locking: a concurrent choice can finish while we wait.
// Never search backwards for a matching choice when the latest one is stale.
export async function readDirectionLink(
  db: ArmDatabase,
  scope: Scope,
  priorDigest?: string,
  continuation?: DirectionContinuation,
): Promise<DirectionLink | undefined> {
  return lockedDirectionLink(db, scope, priorDigest, continuation);
}

type HistoricalIssuer = Readonly<{ custodyId: string; issuerSource: string }>;

// Private integration callback only. Pins are server configuration, never
// browser inputs. The result cannot be submitted as a direction permission.
// The already committed preference is recomputed under the original lock.
export async function compareRecordedDirection(
  db: ArmDatabase, scope: Scope, issuer: HistoricalIssuer,
) {
  requireProof(!ownerArmFence() && !!issuer && hex(issuer.issuerSource) &&
    /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(issuer.custodyId), denied);
  const session = authenticatedArmSession(scope.ownerId);
  const link = await lockedDirectionLink(db, scope, undefined, undefined,
    Object.freeze({ custodyId: issuer.custodyId, issuerSource: issuer.issuerSource }));
  const current = authenticatedArmSession(scope.ownerId);
  requireProof(link?.mode === "REVERSED" && current.digest === session.digest &&
    current.expires === session.expires, denied);
  return Object.freeze({ verifiedHistory: true, executionAuthority: "NONE",
    tradingAuthorized: false, releaseAuthorized: false } as const);
}

async function lockedDirectionLink(
  db: ArmDatabase,
  scope: Scope,
  priorDigest?: string,
  continuation?: DirectionContinuation,
  issuer?: HistoricalIssuer,
): Promise<DirectionLink | undefined> {
  if (scope.botId !== V13_CHAMPION_PARAMETER_SET.id) {
    requireProof(!continuation, denied);
    return;
  }
  const {
    ownerId: owner,
    accountId: account,
    controlEpoch: epoch,
    releaseSha: release,
  } = scope;
  const fence = ownerArmFence();
  requireProof(
    /^[1-9][0-9]{0,18}$/.test(epoch) &&
      /^[0-9a-f]{40}$/.test(release) &&
      scope.botSpecHash === V13_CHAMPION_PARAMETER_HASH,
    denied,
  );
  const originalEpoch = fence ? (BigInt(epoch) - 1n).toString() : epoch;
  const task = continuation ? pending.get(continuation) : undefined;
  if (continuation)
    requireProof(
      fence &&
        task &&
        pending.delete(continuation) &&
        task.requestId === fence.requestId &&
        task.owner === owner &&
        task.account === account &&
        task.release === release &&
        task.epoch === originalEpoch &&
        task.scopeDigest === priorDigest &&
        Date.now() < task.expires,
      denied,
    );
  const expectedLink = task?.link;
  return armTransaction(db, async (tx) => {
    if (fence) {
      requireProof(
        fence.ownerId === owner &&
          fence.accountId === account &&
          fence.sha === release &&
          fence.epoch === epoch &&
          fence.phase === "PREPARING" &&
          BigInt(epoch) > 1n,
        denied,
      );
      requireProof(hex(priorDigest), denied);
      await assertOwnerArmFence(tx, owner);
      const recorded = await tx.query(
        `SELECT 1 FROM private.strata_owner_arm_attempt
        WHERE request_id=$1::uuid AND owner_user_id=$2::uuid AND execution_account_id=$3
        AND scope_digest=$4 AND control_epoch=$5::bigint AND release_commit_sha=$6
        AND state='PREPARING' AND expires_at>clock_timestamp()`,
        [fence.requestId, owner, account, priorDigest, epoch, release],
      );
      requireProof(recorded.rows.length === 1, denied);
    } else {
      requireProof(priorDigest === undefined, denied);
      const locked = await tx.query(
        `SELECT id FROM public.v13_production_account
         WHERE id=$1 AND owner_user_id=$2::uuid AND owner_control_epoch=$3::bigint FOR SHARE`,
        [account, owner, epoch],
      );
      requireProof(locked.rows.length === 1, denied);
    }
    await tx.query("SELECT set_config('strata.direction_owner',$1,true)", [
      owner,
    ]);
    const latest = await tx.query(
      `SELECT mode,direction_revision,execution_authority
      FROM private.strata_champion_direction_choice WHERE execution_account_id=$1
      AND owner_user_id=$2::uuid ORDER BY direction_revision DESC LIMIT 1`,
      [account, owner],
    );
    const latestRow = latest.rows[0];
    if (!latestRow) {
      requireProof(!expectedLink, denied);
      return;
    }
    requireProof(latestRow.execution_authority === false, denied);
    if (latestRow.mode === "ORIGINAL") {
      requireProof(!expectedLink, denied);
      await assertOriginalAnchor(tx, owner, account, scope);
      return;
    }
    requireProof(fence ? !!expectedLink : !expectedLink, denied);
    requireProof(!(await readStopExposure(tx, account)), denied);
    const session = task ?? authenticatedArmSession(owner);
    requireProof(
      latestRow.mode === "REVERSED" &&
        hex(session.digest) &&
        championCashTerms(scope.stakeCents, scope.stakeCents, scope.stakeCents),
      denied,
    );
    const state = await tx.query(
      `SELECT c.review_id,c.evidence_digest,c.direction_revision,
       r.scoped_review,st.revision AS stake_revision, cr.decision,
       to_jsonb(p) AS held_policy,
       a.cash_micros::text AS cash,a.kill_switch,a.execution_enabled
     FROM private.strata_champion_direction_choice c
     JOIN private.strata_champion_direction_review r
        USING(execution_account_id,owner_user_id,review_id,direction_revision,mode)
     JOIN public.v13_production_account a ON a.id=c.execution_account_id AND a.owner_user_id=c.owner_user_id
     JOIN public.strata_configured_stake st ON st.execution_account_id=a.id
     JOIN public.v13_live_money_policy p ON p.id=a.policy_id AND p.execution_account_id=a.id
     JOIN private.strata_current_class_v2 cr ON cr.policy_id=p.id
     JOIN private.strata_class_review_v2 v ON v.policy_id=p.id AND v.account_id=a.id AND v.owner_id=a.owner_user_id
       AND v.policy_hash=p.policy_hash AND v.decision=cr.decision
     JOIN private.kalshi_account_worker_lease w ON w.execution_account_id=a.id AND w.owner_user_id=a.owner_user_id
     WHERE c.execution_account_id=$1 AND c.owner_user_id=$2::uuid AND c.direction_revision=$3
       AND c.mode='REVERSED' AND c.execution_authority IS FALSE AND r.session_digest=$4
       AND r.created_at<=c.confirmed_at AND c.confirmed_at<r.expires_at AND c.confirmed_at<=clock_timestamp()
       AND a.owner_control_epoch=$5::bigint AND a.policy_id=$6 AND p.policy_hash=$7 AND p.state='APPROVED'
       AND p.created_by=$2::uuid::text AND p.approved_by=$2::uuid::text
       AND NOT EXISTS (SELECT 1 FROM private.strata_owner_arm_attempt other
         WHERE other.execution_account_id=a.id AND (other.control_epoch>a.owner_control_epoch OR
         (other.control_epoch=a.owner_control_epoch AND other.state IN ('PREPARING','READY','STARTING','STARTED')
          AND ($15::uuid IS NULL OR other.request_id IS DISTINCT FROM $15::uuid))))
       AND a.subaccount=1 AND a.exchange_index=2 AND a.commissioned AND a.cash_precision_verified
       AND a.blocked_reason IS NULL AND a.reserved_micros=0 AND a.key_fingerprint=$8
       AND w.state='released' AND NOT w.arm_requested AND NOT w.account_kill AND w.credential_fingerprint=a.key_fingerprint
       AND st.configured_stake_cents=$9 AND st.risk_capital_cents=$9 AND st.risk_preset_revision=1
       AND st.risk_preset_id='strata-cash-all-in-no-loss-v1'
       AND v.evidence->'stakeRevision'=to_jsonb(st.revision::bigint) AND v.confirmed_at=p.approved_at
       AND v.decision=encode(sha256(convert_to(v.evidence::text,'UTF8')),'hex')
       AND p.id='class-v2-'||v.release_sha||'-'||v.decision
       AND p.strategy_parameter_set_id=$10 AND p.strategy_parameter_hash=$11
       AND p.entry_limit_source=$12 AND p.max_entry_stake_cents=$9 AND p.max_entry_all_in_cents=$9
       AND p.capital_limit_cents=$9 AND p.max_open_positions=1 AND p.require_full_depth
       AND p.max_total_loss_cents=$9 AND p.max_daily_loss_cents=$9
       AND a.owner_held_policy->>'name'='HOLD_TO_SETTLEMENT_V1'
       AND a.owner_held_policy->>'policyId'=p.id AND a.owner_held_policy->>'policyHash'=p.policy_hash
       AND a.owner_held_policy->>'accountId'=a.id AND a.owner_held_policy->>'ownerId'=a.owner_user_id::text
       AND (SELECT count(*) FROM private.strata_owner_bot_selection s
         WHERE s.execution_account_id=a.id AND s.owner_user_id=a.owner_user_id)=CASE WHEN $13::int=0 THEN 0 ELSE 1 END
       AND ($13::int=0 OR EXISTS (SELECT 1 FROM private.strata_owner_bot_selection s
         WHERE s.execution_account_id=a.id AND s.owner_user_id=a.owner_user_id AND s.revision=$13
           AND s.bot_id=$10 AND s.bot_fingerprint=$11 AND s.policy_hash=$7 AND s.release_sha=$14))`,
      [
        account,
        owner,
        latestRow.direction_revision,
        session.digest,
        epoch,
        scope.policyId,
        scope.policyHash,
        scope.fingerprint,
        scope.stakeCents,
        scope.botId,
        scope.botSpecHash,
        CLASS_IOC_V2,
        scope.botRevision,
        release,
        fence?.requestId ?? null,
      ],
    );
    const row = state.rows[0];
    requireProof(
      state.rows.length === 1 &&
        row &&
        hex(row.review_id) &&
        hex(row.evidence_digest) &&
        hex(row.decision) &&
        hex(scope.policyHash) &&
        hex(scope.fingerprint),
      denied,
    );
    // The stored digest alone cannot establish that fee, freshness and risk
    // terms still match the approved policy in this account-locked snapshot.
    const held = row.held_policy;
    requireProof(held && typeof held === "object" && !Array.isArray(held), denied);
    const heldRow = held as Record<string, unknown>;
    const policy = approvedFromRow(heldRow);
    requireProof(
      policy && heldRow.state === "APPROVED" &&
        heldRow.execution_account_id === account &&
        policy.id === scope.policyId &&
        policy.state === "APPROVED" &&
        policy.policyHash === scope.policyHash &&
        computeV13LiveMoneyPolicyHash(policy) === scope.policyHash,
      denied,
    );
    const r = row.scoped_review as DirectionReview;
    const t = r?.preview?.terms,
      revision = Number(row.direction_revision),
      stakeRevision = Number(row.stake_revision);
    requireProof(
      r?.executionAuthority === "NONE" &&
        r.preview?.executionAuthority === "NONE" &&
        r.binding === row.review_id &&
        t?.next === REVERSED &&
        t.mapping === "UP → NO, DOWN → YES" &&
        t.revision === revision &&
        Number.isSafeInteger(revision) &&
        revision > 0 &&
        Number.isSafeInteger(stakeRevision) &&
        stakeRevision >= 2 &&
        t.stakeRevision === stakeRevision &&
        t.stakeCents === scope.stakeCents &&
        t.allInCents === scope.stakeCents &&
        t.capitalCents === scope.stakeCents &&
        t.selectedOn === release &&
        t.selectionRevision === scope.botRevision &&
        t.predecessor === scope.policyHash &&
        t.classDecision === row.decision &&
        t.parameterHash === scope.botSpecHash &&
        t.scoutTicks === 5200 &&
        t.confirmTicks === 5300 &&
        t.hold === "HOLD_TO_SETTLEMENT_V1",
      denied,
    );
    if (!fence) {
      // A STOP invalidates a previously confirmed choice for a new attempt.
      // Recompute the historical scope, never the signed exchange evidence.
      const stoppedState =
        row.kill_switch === true && row.execution_enabled === false
          ? "STOPPED_DISABLED"
          : row.kill_switch === false && row.execution_enabled === true
            ? "STOPPED_ELIGIBLE"
            : null;
      const cash = Number(row.cash);
      requireProof(
        stoppedState &&
          Number.isSafeInteger(cash) &&
          cash >= scope.stakeCents * 10000 &&
          r.prior === ORIGINAL &&
          Number.isSafeInteger(r.reviewedAt) &&
          Number.isSafeInteger(r.signedFlatAt) &&
          r.signedFlatAt <= r.reviewedAt &&
          r.reviewedAt - r.signedFlatAt <= 5000 &&
          r.expiresAt === Math.min(r.reviewedAt + 60000, session.expires),
        denied,
      );
      const stable = {
        ownerId: owner,
        accountId: account,
        sessionHash: session.digest,
        auth: "aal2",
        sessionExpires: session.expires,
        currentMode: r.prior,
        directionRevision: revision - 1,
        selectionRevision: scope.botRevision,
        stakeCents: scope.stakeCents,
        stakeRevision,
        policyHash: scope.policyHash,
        policyId: scope.policyId,
        releaseSha: release,
        credentialFingerprint: scope.fingerprint,
        controlEpoch: epoch,
        stoppedState,
        classDecision: row.decision,
        availableMicros: cash,
        stopped: true,
        released: true,
        armed: false,
        pendingStarts: 0,
        openPositions: 0,
        reservedMicros: 0,
        unresolved: 0,
        reconciled: true,
        recoveryRequired: false,
      };
      requireProof(
        digest({
          stable,
          terms: t,
          reviewedAt: r.reviewedAt,
          signedFlatAt: r.signedFlatAt,
        }) === r.binding &&
          digest({
            terms: t,
            scope: { ...stable, signedFlatAt: r.signedFlatAt },
          }) === r.preview.scopeHash,
        denied,
      );
    }
    const end = task ?? authenticatedArmSession(owner);
    requireProof(
      end.digest === session.digest &&
        end.expires === session.expires &&
        Date.now() < session.expires,
      denied,
    );
    const commitment = digest({
      kind: "STOPPED_CHAMPION_DIRECTION_INPUT_V1",
      owner,
      account,
      release,
      epoch: originalEpoch,
      credential: scope.fingerprint,
      selectionRevision: scope.botRevision,
      policyId: scope.policyId,
      predecessor: scope.policyHash,
      classDecision: row.decision,
      stakeRevision,
      allInCents: scope.stakeCents,
      mode: REVERSED,
      directionRevision: revision,
      reviewId: row.review_id,
      confirmation: row.evidence_digest,
      executionAuthority: "NONE",
    });
    if (fence)
      requireProof(
        expectedLink?.commitment === commitment &&
          expectedLink?.revision === revision &&
          expectedLink?.stakeRevision === stakeRevision &&
          expectedLink?.mode === "REVERSED" &&
          expectedLink.executionAuthority === "NONE",
        denied,
      );
    const link = Object.freeze({
      mode: "REVERSED" as const,
      revision,
      stakeRevision,
      commitment,
      executionAuthority: "NONE" as const,
    });
    if (issuer) {
      requireProof(!fence && !continuation, denied);
      const binding = digest([
        "DIRECTION_RECEIPT_V1", commitment, session.digest, session.expires,
        issuer.custodyId, release, issuer.issuerSource,
      ]);
      await tx.query(
        "SELECT set_config('strata.direction_session',$1,true),set_config('strata.direction_receipt_binding',$2,true)",
        [session.digest, binding],
      );
      const proof = await tx.query(
        `SELECT decision_digest,observed_ms::text,deadline_ms::text FROM private.strata_direction_receipt_v1
          WHERE review_id=$1 AND binding=$2 AND execution_authority IS FALSE
            AND recorded_at<=clock_timestamp()
            AND extract(epoch FROM recorded_at)*1000 >= observed_ms
            AND extract(epoch FROM recorded_at)*1000 < deadline_ms
            AND deadline_ms-observed_ms BETWEEN 1 AND 5000`,
        [row.review_id, binding],
      );
      const receipt = proof.rows[0];
      const observed = Number(receipt?.observed_ms);
      // A witness cannot move the observation time. Verify it against the
      // immutable V2 confirmation, even when the binding and amounts match.
      requireProof(proof.rows.length === 1 && receipt && hex(receipt.decision_digest) &&
        Number.isSafeInteger(observed) && observed > 0 &&
        Number(receipt.deadline_ms) === Math.min(observed + 5000, session.expires, r.expiresAt) &&
        row.evidence_digest === digest([
          "STOPPED_DIRECTION_CONFIRMATION_V2", receipt.decision_digest, session.digest,
          session.expires, observed, r.reviewedAt, r.expiresAt, row.review_id,
        ]), "direction_receipt_scope_changed");
    } else if (!fence)
      originals.set(
        link,
        Object.freeze({
          digest: session.digest,
          expires: session.expires,
          owner,
          account,
          release,
          epoch,
        }),
      );
    return link;
  });
}
