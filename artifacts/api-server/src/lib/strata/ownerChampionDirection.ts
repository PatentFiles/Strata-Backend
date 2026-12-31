import { directionEvidenceV2, readConfirmedDirectionInput } from "./championDirectionIssuerInput";
import { Router, type RequestHandler } from "express";
import { V13_CHAMPION_PARAMETER_HASH } from "@workspace/v13-strategy";
import { authenticatedArmSession } from "./supabaseAuth";
import { deployedGitSha } from "./deployedGitSha";
import { HASH, UUID, armTransaction, type ArmDatabase } from "./ownerArmStore";
import type { ArmQuery } from "./ownerArmContext";
import { readStopExposure } from "./stopExposure";
import { CHAMPION_BOT, verifiedBotChoice } from "../strategies/ownerBotCatalog";
import { computeV13LiveMoneyPolicyHash, decodePolicy } from "../v13MoneyPolicyCodec";
import { CLASS_IOC_V2, championCashTerms } from "../v13ClassIocTerms";
import { digest, requireProof } from "../v13-production/types";
import {
  ORIGINAL,
  REVERSED,
  stageStoppedChoice,
  recheckStoppedChoice,
  type OwnerSnapshot,
  type DirectionReview,
} from "../v13-production/championDirection";
import type { MaintenanceFlatEvidence } from "./ownerSignedExchangeReleaseProof";

const closed = "direction_owner_review_unavailable";
type Action = "status" | "review" | "confirm";
type Name = "ORIGINAL" | "REVERSED";
type Input =
  | { action: "status" }
  | { action: "review"; mode: Name }
  | { action: "confirm"; mode: Name; reviewId: string; acknowledged: true };
type Session = ReturnType<typeof authenticatedArmSession>;
type InternalInput = Awaited<ReturnType<typeof readConfirmedDirectionInput>>;
export type ConfirmedDirection = Readonly<{
  input: InternalInput;
  decisionDigest: string;
  sessionDigest: string;
  sessionExpires: number;
  observedAt: number;
  reviewedAt: number;
  reviewExpires: number;
}>;
export type DirectionComparison = Readonly<{
  commitment: string;
  reason: "direction_terms_match_review_only";
  executionAuthority: "NONE";
  tradingAuthorized: false;
  releaseAuthorized: false;
  reviewRecorded: false;
}>;
type Dependencies = {
  // A trusted server transport is optional. Do not attach an issuer DB or any
  // owner token to the API. No comparison result is an authorization.
  compareCommitted?: (proof: ConfirmedDirection, signal: AbortSignal) => Promise<DirectionComparison>;
  db: ArmDatabase;
  scheduled: (owner: string, account: string) => boolean;
  signedFlat: (owner: string) => Promise<MaintenanceFlatEvidence>;
};
const tag = (name: Name) => (name === "ORIGINAL" ? ORIGINAL : REVERSED);
const valid = (m: unknown): m is Name => m === "ORIGINAL" || m === "REVERSED";
function exact(action: Action, raw: unknown): Input {
  if (action === "status") {
    requireProof(
      raw == null || (typeof raw === "object" && !Array.isArray(raw) && !Object.keys(raw).length),
      closed,
    );
    return { action };
  }
  requireProof(raw && typeof raw === "object" && !Array.isArray(raw), closed);
  const b = raw as Record<string, unknown>,
    keys = Object.keys(b).sort().join(",");
  requireProof(valid(b.mode), closed);
  if (action === "review") {
    requireProof(keys === "mode", closed);
    return { action, mode: b.mode };
  }
  requireProof(
    keys === "acknowledged,mode,reviewId" &&
      b.acknowledged === true &&
      typeof b.reviewId === "string" &&
      HASH.test(b.reviewId),
    closed,
  );
  return { action, mode: b.mode, reviewId: b.reviewId, acknowledged: true };
}
function actor(owner: string, session: Session) {
  const latest = authenticatedArmSession(owner);
  requireProof(
    HASH.test(latest.digest) &&
      latest.digest === session.digest &&
      latest.expires === session.expires &&
      Date.now() < latest.expires,
    closed,
  );
}
export async function lastDirection(tx: ArmQuery, owner: string, account: string) {
  const r = await tx.query(
    `SELECT direction_revision,mode FROM private.strata_champion_direction_choice
 WHERE execution_account_id=$1 AND owner_user_id=$2::uuid ORDER BY direction_revision DESC LIMIT 1`,
    [account, owner],
  );
  if (!r.rows.length) return { mode: "ORIGINAL" as Name, directionRevision: 0 };
  const v = r.rows[0]!,
    n = Number(v.direction_revision);
  requireProof(valid(v.mode) && Number.isSafeInteger(n) && n > 0, closed);
  return { mode: v.mode, directionRevision: n };
}
// Server-only values. This closure is never part of a response, log or queue.
// The caller may only execute it after an unambiguous COMMIT and client release.
function comparisonAfterCommit(
  compare: NonNullable<Dependencies["compareCommitted"]>,
  proof: ConfirmedDirection,
  session: Session,
) {
  const deadline = Math.min(proof.observedAt + 5000, proof.reviewExpires, session.expires);
  return async (): Promise<"MATCHED_REVIEW_ONLY" | "UNAVAILABLE"> => {
    const start = Date.now();
    const owner = proof.input.request.owner;
    const abort = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      actor(owner, session);
      if (!Number.isSafeInteger(deadline) || start < proof.observedAt || start >= deadline)
        return "UNAVAILABLE";
      const timeout = new Promise<null>((resolve) => {
        timer = setTimeout(() => { resolve(null); abort.abort(); }, deadline - start);
      });
      const reply = await Promise.race([timeout, compare(proof, abort.signal)]);
      actor(owner, session);
      const end = Date.now();
      if (!reply || abort.signal.aborted || end < start || end >= deadline ||
          reply.commitment !== proof.input.commitment ||
          reply.reason !== "direction_terms_match_review_only" ||
          reply.executionAuthority !== "NONE" || reply.tradingAuthorized !== false ||
          reply.releaseAuthorized !== false || reply.reviewRecorded !== false)
        return "UNAVAILABLE";
      return "MATCHED_REVIEW_ONLY";
    } catch {
      // A failed comparison cannot undo a confirmed preference or justify retrying it.
      return "UNAVAILABLE";
    } finally {
      if (timer !== undefined) clearTimeout(timer);
      abort.abort();
    }
  };
}
// Production port uses the existing account lock, AAL2 context and signed flat reader.
// Preview and confirmation are independent. No issuer key or order route is present.
async function processChoice(
  owner: string,
  session: Session,
  sha: string,
  d: Dependencies,
  input: Input,
) {
  requireProof(UUID.test(owner) && /^[a-f0-9]{40}$/.test(sha), closed);
  actor(owner, session);
  const write = input.action !== "status";
  // Never wait on external reads with locks held. Reject an expired or foreign review
  // before a signed read, then validate its exact scope again under lock.
  if (input.action === "confirm")
    await armTransaction(d.db, async (tx) => {
      await setActor(tx, owner, session);
      await loadReview(tx, owner, session, input);
    });
  const proof = write ? await d.signedFlat(owner) : null;
  const pending: { check?: ReturnType<typeof comparisonAfterCommit> } = {};
  const saved = await armTransaction(d.db, async (tx) => {
    await tx.query(
      write
        ? "SET TRANSACTION ISOLATION LEVEL READ COMMITTED"
        : "SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY",
    );
    await setActor(tx, owner, session);
    const locks = write ? " FOR UPDATE" : "";
    const { rows } = await tx.query(
      `SELECT id,policy_id,key_fingerprint,owner_control_epoch::text AS epoch,owner_held_policy,
   cash_micros::text AS cash,commissioned,cash_precision_verified,execution_enabled,kill_switch,
   blocked_reason IS NULL AND reserved_micros=0 AS clear
   FROM public.v13_production_account WHERE owner_user_id=$1::uuid AND subaccount=1 AND exchange_index=2${locks}`,
      [owner],
    );
    const a = rows[0];
    requireProof(
      rows.length === 1 &&
        a &&
        a.commissioned === true &&
        a.cash_precision_verified === true &&
        typeof a.id === "string" &&
        typeof a.epoch === "string" &&
        typeof a.key_fingerprint === "string" &&
        HASH.test(a.key_fingerprint),
      closed,
    );
    const args = [a.id, owner];
    const attempts = await tx.query(
      `SELECT state FROM private.strata_owner_arm_attempt
   WHERE execution_account_id=$1 AND (control_epoch>$2::bigint OR
    (control_epoch=$2::bigint AND state IN ('PREPARING','READY','STARTING','STARTED'))) LIMIT 1${locks}`,
      [a.id, a.epoch],
    );
    const lease = await tx.query(
      `SELECT state,arm_requested,account_kill,credential_fingerprint
    FROM private.kalshi_account_worker_lease WHERE execution_account_id=$1 AND owner_user_id=$2::uuid${locks}`,
      args,
    );
    const select = await tx.query(
      `SELECT revision,bot_id,bot_fingerprint,release_sha,policy_hash
   FROM private.strata_owner_bot_selection WHERE execution_account_id=$1 AND owner_user_id=$2::uuid${locks}`,
      args,
    );
    const money = await tx.query(
      `SELECT * FROM public.v13_live_money_policy WHERE execution_account_id=$1
    AND created_by=$2::text AND approved_by=$2::text AND id=$3 AND state='APPROVED'${locks}`,
      [...args, a.policy_id],
    );
    const stake = await tx.query(
      `SELECT configured_stake_cents,revision,risk_preset_id,risk_preset_revision,risk_capital_cents
   FROM public.strata_configured_stake WHERE execution_account_id=$1${locks}`,
      [a.id],
    );
    requireProof(money.rows.length === 1 && stake.rows.length === 1, closed);
    const p = decodePolicy(money.rows[0]!),
      s = stake.rows[0]!,
      stakeCents = Number(s.configured_stake_cents),
      stakeRevision = Number(s.revision),
      hold = a.owner_held_policy as Record<string, unknown> | null;
    requireProof(
      p.id === a.policy_id &&
        p.policyHash &&
        p.policyHash === computeV13LiveMoneyPolicyHash(p) &&
        p.entryLimitSource === CLASS_IOC_V2 &&
        p.strategyParameterSetId === CHAMPION_BOT &&
        p.strategyParameterHash === V13_CHAMPION_PARAMETER_HASH &&
        p.maxOpenPositions === 1 &&
        p.requireFullDepth &&
        p.maxEntryStakeCents === stakeCents &&
        championCashTerms(stakeCents, p.capitalLimitCents, p.maxEntryAllInCents) &&
        p.maxTotalLossCents === stakeCents &&
        p.maxDailyLossCents === stakeCents &&
        s.risk_preset_id === "strata-cash-all-in-no-loss-v1" &&
        Number(s.risk_preset_revision) === 1 &&
        Number(s.risk_capital_cents) === stakeCents &&
        Number.isSafeInteger(stakeRevision) &&
        stakeRevision >= 2 &&
        hold?.name === "HOLD_TO_SETTLEMENT_V1" &&
        hold.ownerId === owner &&
        hold.accountId === a.id &&
        hold.policyId === p.id &&
        hold.policyHash === p.policyHash &&
        verifiedBotChoice(select.rows, owner, p.policyHash, sha) === CHAMPION_BOT,
      closed,
    );
    // Do not infer a current issuer decision from matching numbers alone.
    const approvals = await tx.query(
      `SELECT cr.decision FROM private.strata_class_review_v2 cr
   JOIN private.strata_current_class_v2 current_class ON current_class.policy_id=cr.policy_id AND current_class.decision=cr.decision
   JOIN public.v13_live_money_policy p ON p.id=cr.policy_id AND p.execution_account_id=cr.account_id
   WHERE cr.account_id=$1 AND cr.owner_id=$2::uuid AND cr.policy_id=$3 AND cr.policy_hash=$4
    AND cr.confirmed_at=p.approved_at AND cr.predecessor=p.supersedes_policy_id
    AND cr.policy_id='class-v2-'||cr.release_sha||'-'||cr.decision
    AND cr.decision=encode(sha256(convert_to(cr.evidence::text,'UTF8')),'hex')
    AND cr.evidence @> jsonb_build_object('owner',cr.owner_id,'account',cr.account_id,'sha',cr.release_sha,
      'champion',p.strategy_parameter_set_id,'parameters',p.strategy_parameter_hash,
      'action','approve','aal','aal2','hold','HOLD_TO_SETTLEMENT_V1',
      'confirmation','APPROVE_CHAMPION_CEILING_V2_WITH_HOLD',
      'stakeConsent','APPROVE_HELD_CHAMPION_CASH_ALL_IN_V1',
      'policyConfirmation','I_APPROVE_MY_OWN_STAKE_RISK_POLICY_REVISION',
      'modelConsent','BIND_SAME_HISTORICAL_FEE_SOURCE_TO_CHAMPION_POLICY_V1',
      'entryCents',$5::int,'allInCents',$5::int,'capitalCents',$5::int,
      'selectedPresetId',$8::text,'allocationPercent',100,'marketFeeCheckRequired',true,
      'genuineSourceVerified',false,'sourceCaptureId',NULL)
    AND p.fee_policy_version='owner_attested_historical_terms_v1'
    AND p.fee_source_url='strata-durable-owner-fee://'||(cr.evidence->>'successorModel')
    AND cr.evidence->'stakeRevision'=to_jsonb($6::bigint)
    AND cr.evidence->>'execution'=$7 AND cr.evidence->>'presetId'=$8
    AND cr.evidence->'presetRevision'=to_jsonb(1) AND cr.evidence->>'version'=p.entry_limit_source`,
      [...args, p.id, p.policyHash, stakeCents, stakeRevision, a.key_fingerprint, s.risk_preset_id],
    );
    requireProof(
      approvals.rows.length === 1 &&
        typeof approvals.rows[0]?.decision === "string" &&
        HASH.test(approvals.rows[0].decision),
      closed,
    );
    const l = lease.rows[0],
      prior = await lastDirection(tx, owner, a.id);
    // Held-cash amendments leave the account disabled. Ordinary STOP can retain
    // eligibility. Neither state permits changing a killed or owned lease.
    const stoppedState =
      a.kill_switch === true && a.execution_enabled === false ? "STOPPED_DISABLED" :
      a.kill_switch === false && a.execution_enabled === true ? "STOPPED_ELIGIBLE" : null;
    const idle =
      a.clear === true &&
      stoppedState !== null &&
      lease.rows.length === 1 &&
      l?.state === "released" &&
      l.arm_requested === false &&
      l.account_kill === false &&
      l.credential_fingerprint === a.key_fingerprint &&
      !attempts.rows.length &&
      !d.scheduled(owner, a.id) &&
      !(await readStopExposure(tx, a.id)) &&
      !(
        await tx.query(
          `SELECT 1 WHERE EXISTS (SELECT FROM private.kalshi_owner_topups WHERE execution_account_id=$1 AND owner_user_id=$2::uuid AND state='active')
    OR EXISTS (SELECT FROM private.strata_manual_profit_withdrawals WHERE execution_account_id=$1 AND
     (state IN ('attempted','pending','uncertain') OR state='prepared' AND expires_at>clock_timestamp()))
    OR EXISTS (SELECT FROM private.kalshi_owner_shard_allocations WHERE execution_account_id=$1 AND state IN ('prepared','attempted','uncertain'))
    OR EXISTS (SELECT FROM private.kalshi_owner_pilot_transfers WHERE execution_account_id=$1 AND state IN ('prepared','attempted','uncertain'))
    OR EXISTS (SELECT FROM private.strata_auto_withdrawal_maintenance WHERE execution_account_id=$1 AND state IS DISTINCT FROM 'completed')`,
          args,
        )
      ).rows.length;
    const state = {
      ok: true,
      ...prior,
      stakeCents,
      stakeRevision,
      canChange: idle,
      executionEnabled: false,
      liveReady: false,
    };
    if (input.action === "status") return state;
    requireProof(
      idle &&
        stoppedState !== null &&
        input.mode !== prior.mode &&
        proof &&
        proof.ownerId === owner &&
        proof.accountId === a.id &&
        proof.fingerprint === a.key_fingerprint &&
        proof.cashMicros === a.cash &&
        HASH.test(proof.historyDigest) &&
        HASH.test(proof.snapshotDigest),
      closed,
    );
    const now = Date.now();
    const snap: OwnerSnapshot = {
      ownerId: owner,
      accountId: a.id,
      sessionHash: session.digest,
      auth: "aal2",
      sessionExpires: session.expires,
      currentMode: tag(prior.mode),
      directionRevision: prior.directionRevision,
      selectionRevision: Number(select.rows[0]?.revision ?? 0),
      stakeCents,
      stakeRevision,
      policyHash: p.policyHash,
      policyId: p.id,
      releaseSha: sha,
      credentialFingerprint: a.key_fingerprint,
      controlEpoch: a.epoch,
      stoppedState,
      classDecision: approvals.rows[0].decision,
      signedFlatAt: proof.observedAtMs,
      availableMicros: Number(a.cash),
      stopped: idle,
      released: idle,
      armed: l.arm_requested !== false,
      pendingStarts: attempts.rows.length,
      openPositions: 0,
      reservedMicros: 0,
      unresolved: 0,
      reconciled: idle,
      recoveryRequired: !idle,
    };
    actor(owner, session);
    if (input.action === "review") {
      const review = stageStoppedChoice(snap, tag(input.mode), now);
      const result = await tx.query(
        `INSERT INTO private.strata_champion_direction_review
    (execution_account_id,owner_user_id,review_id,direction_revision,mode,session_digest,scoped_review,expires_at)
    VALUES ($1,$2::uuid,$3,$4,$5,$6,$7::jsonb,to_timestamp($8::double precision/1000)) RETURNING review_id`,
        [
          ...args,
          review.binding,
          review.preview.terms.revision,
          input.mode,
          session.digest,
          JSON.stringify(review),
          review.expiresAt,
        ],
      );
      requireProof(result.rows.length === 1 && result.rows[0]?.review_id === review.binding, closed);
      actor(owner, session);
      return {
        ...state,
        requestedMode: input.mode,
        reviewId: review.binding,
        expiresAt: new Date(review.expiresAt).toISOString(),
      };
    }
    const review = await loadReview(tx, owner, session, input);
    const decision = recheckStoppedChoice(
      review,
      snap,
      { next: tag(input.mode), acknowledged: true, binding: input.reviewId },
      Date.now(),
    );
    const compare = d.compareCommitted;
    const decisionDigest = digest({ decision, history: proof.historyDigest, snapshot: proof.snapshotDigest });
    const evidence = compare ? directionEvidenceV2(snap, review, decisionDigest) : decisionDigest;
    const inserted = await tx.query(
      `INSERT INTO private.strata_champion_direction_choice
   (execution_account_id,owner_user_id,direction_revision,mode,review_id,evidence_digest)
   SELECT $1,$2::uuid,$3,$4,$5,$6 WHERE clock_timestamp() BETWEEN to_timestamp($7::double precision/1000)
   AND to_timestamp($7::double precision/1000)+interval '5 seconds'
   RETURNING direction_revision,mode,execution_authority`,
      [...args, decision.terms.revision, input.mode, input.reviewId, evidence, proof.observedAtMs],
    );
    const row = inserted.rows[0];
    requireProof(
      inserted.rows.length === 1 &&
        row &&
        row.execution_authority === false &&
        row.mode === input.mode &&
        Number(row.direction_revision) === prior.directionRevision + 1 &&
        !d.scheduled(owner, a.id),
      closed,
    );
    const handoff = await readConfirmedDirectionInput(tx, snap, review, proof, Date.now(), compare ? 2 : 1);
    actor(owner, session);
    requireProof(Date.now() < review.expiresAt && Date.now() - proof.observedAtMs <= 5000, closed);
    if (compare) {
      pending.check = comparisonAfterCommit(compare, Object.freeze({
        decisionDigest,
        input: handoff,
        sessionDigest: session.digest,
        sessionExpires: session.expires,
        observedAt: proof.observedAtMs,
        reviewedAt: review.reviewedAt,
        reviewExpires: review.expiresAt,
      }), session);
    }
    return { ...state, mode: input.mode, directionRevision: prior.directionRevision + 1,
      directionReviewCommitment:handoff.commitment };
  });
  if (!pending.check) return saved;
  return { ...saved, directionComparison: await pending.check(), liveReady: false };
}
async function setActor(tx: ArmQuery, owner: string, session: Session) {
  actor(owner, session);
  await tx.query(
    "SELECT set_config('strata.direction_owner',$1,true),set_config('strata.direction_session',$2,true)",
    [owner, session.digest],
  );
}
async function loadReview(
  tx: ArmQuery,
  owner: string,
  session: Session,
  input: Extract<Input, { action: "confirm" }>,
) {
  const r = await tx.query(
    `SELECT r.scoped_review FROM private.strata_champion_direction_review r
   WHERE r.owner_user_id=$1::uuid AND r.session_digest=$2 AND r.review_id=$3 AND r.mode=$4 AND r.expires_at>clock_timestamp()
    AND NOT EXISTS(SELECT 1 FROM private.strata_champion_direction_choice c WHERE c.review_id=r.review_id)`,
    [owner, session.digest, input.reviewId, input.mode],
  );
  requireProof(r.rows.length === 1 && r.rows[0]?.scoped_review, closed);
  return r.rows[0]!.scoped_review as DirectionReview;
}
export function championDirectionRouter(deps: Dependencies) {
  const router = Router();
  const handler =
    (action: Action): RequestHandler =>
    async (req, res) => {
      res.setHeader("Cache-Control", "private, no-store");
      const owner = res.locals.strata?.subject;
      if (typeof owner !== "string" || !UUID.test(owner))
        return void res.status(401).json({ ok: false, reason: "owner_required" });
      if (process.env.STRATA_CHAMPION_DIRECTION_REVIEW_ENABLED !== "true")
        return void res.status(409).json({ ok: false, reason: closed });
      let session: Session;
      try {
        session = authenticatedArmSession(owner);
      } catch {
        return void res.status(403).json({ ok: false, reason: "current_owner_mfa_required" });
      }
      try {
        requireProof(Object.keys(req.query).length === 0, closed);
        const result = await processChoice(
          owner,
          session,
          deployedGitSha(),
          deps,
          exact(action, req.body),
        );
        res.status(200).json(result);
      } catch {
        res.status(409).json({ ok: false, reason: closed });
      }
    };
  router.get("/", handler("status"));
  router.post("/review", handler("review"));
  router.post("/confirm", handler("confirm"));
  return router;
}
