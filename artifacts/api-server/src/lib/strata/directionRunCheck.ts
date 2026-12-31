import { V13_CHAMPION_PARAMETER_HASH, V13_CHAMPION_PARAMETER_SET } from "@workspace/v13-strategy";
import type { CompareStarting } from "../../direct-review/attestStarting";
import { armTransaction, type ArmDatabase } from "./ownerArmStore";
import { authenticatedArmSession } from "./supabaseAuth";
import { currentDirectAccountRoundingEvidence } from "./directAccountRoundingEvidence";
import { controlledRunRules, policyDigest } from "./directRoundingReviewEvidence";
import { createHash } from "node:crypto";
import {
  assertComparedScope,
  REVERSED,
  selectEntry,
  type DirectionPin,
  type LockedView,
  type EntryChoice,
} from "../v13-production/championDirection";
import { canonical, digest, requireProof } from "../v13-production/types";
import { inspectDirectionOwnerRequest, type CheckedRunInputs } from "./inspectDirectionRun";
import { approvedDirectionFromRow } from "./approvedPolicyRow";
import { assertOriginalAnchor } from "./championDirectionFence";
import type { ArmQuery } from "./ownerArmContext";
import { readDirectRun } from "./directControlledRun";
import { computeV13LiveMoneyPolicyHash } from "../v13MoneyPolicyCodec";

const rejected = "champion_direction_run_check_changed";
const matched = Object.freeze({
  matched: true,
  executionAuthority: "NONE",
  tradingAuthorized: false,
} as const);
type Decision = CheckedRunInputs["decision"];
// The account lock serializes bot selection with both issuer and worker reads.
// A zero revision is valid only when the owner is still using the default.
async function checkSelection(
  tx: ArmQuery,
  owner: string,
  account: string,
  release: string,
  revision: unknown,
  policy: string,
) {
  requireProof(
    typeof revision === "number" && Number.isSafeInteger(revision) && revision >= 0,
    rejected,
  );
  const picks = await tx.query(
    `SELECT revision,bot_id,bot_fingerprint,release_sha,policy_hash
    FROM private.strata_owner_bot_selection WHERE execution_account_id=$1 AND owner_user_id=$2::uuid
    LIMIT 2 FOR SHARE`,
    [account, owner],
  );
  const row = picks.rows[0];
  requireProof(
    revision === 0
      ? picks.rows.length === 0
      : picks.rows.length === 1 &&
          row &&
          Number(row.revision) === revision &&
          row.bot_id === V13_CHAMPION_PARAMETER_SET.id &&
          row.bot_fingerprint === V13_CHAMPION_PARAMETER_HASH &&
          row.release_sha === release &&
          row.policy_hash === policy,
    rejected,
  );
}

// A stopped receipt is historical only. A different, open AAL2 request must
// own the currently locked STARTING attempt. No holder/token exists yet.
// The two database principals must remain separate. No request accepts these
// arguments over HTTP. No execution permission is issued here.
export type StartInputs = Omit<CheckedRunInputs, "stopComparison">;
export async function recordStartingComparison(
  db: ArmDatabase,
  attest: CompareStarting,
  checked: StartInputs,
  observation: unknown,
  signal: AbortSignal,
) {
  const { start, decision, stoppedProof, current } = checked;
  const c = stoppedProof.request;
  const r = decision.record as Record<string, unknown>;
  const begin = Date.now();
  const end = Math.min(checked.issuedAt + 5000, checked.ownerSessionExpires, checked.custodyExpires);
  const active = () => {
    const s = authenticatedArmSession(start.ownerId);
    const now = Date.now();
    requireProof(
      !signal.aborted &&
        s.digest === checked.sessionDigest &&
        s.expires === checked.ownerSessionExpires &&
        now >= begin &&
        begin >= checked.issuedAt &&
        now < end &&
        !("stopComparison" in checked),
      rejected,
    );
    inspectDirectionOwnerRequest(start, decision);
  };
  active();
  requireProof(
    typeof attest === "function" &&
      c.mode === REVERSED &&
      c.kind === "STOPPED_CHAMPION_DIRECTION_INPUT_V1" &&
      c.executionAuthority === "NONE" &&
      digest(c) === stoppedProof.commitment &&
      c.owner === start.ownerId &&
      c.account === start.accountId &&
      c.release === start.sha &&
      /^[1-9][0-9]{0,18}$/.test(c.epoch) &&
      String(BigInt(c.epoch) + 1n) === start.epoch &&
      r.stoppedCommitment === stoppedProof.commitment &&
      r.issuedAt === checked.issuedAt &&
      r.mode === c.mode &&
      r.revision === c.directionRevision &&
      r.review === c.reviewId &&
      r.confirmation === c.confirmation &&
      r.selectionRevision === c.selectionRevision &&
      r.allInCents === c.allInCents &&
      r.stakeRevision === c.stakeRevision &&
      r.predecessor === c.predecessor &&
      r.currentClass === c.classDecision &&
      checked.currentClass === c.classDecision &&
      checked.predecessor === c.predecessor &&
      checked.selectedRevision === c.selectionRevision &&
      r.preset === "strata-cash-all-in-no-loss-v1" &&
      r.hold === "HOLD_TO_SETTLEMENT_V1" &&
      r.issuerSource === checked.issuerSource &&
      r.custody === checked.custodyId &&
      r.execution === c.credential &&
      typeof r.heldRevision === "string" &&
      /^[a-f0-9]{40}$/.test(r.heldRevision) &&
      c.policyId === "class-v2-" + r.heldRevision + "-" + c.classDecision &&
      typeof r.policyHash === "string" &&
      typeof r.policy === "string" &&
      r.policyHash !== c.predecessor &&
      current.authorityExpiresAtMs === null &&
      current.runId === start.requestId &&
      current.controlEpoch === start.epoch &&
      current.accountId === c.account &&
      current.releaseSha === c.release &&
      current.ownerDecisionDigest === r.directDecision &&
      current.scopeGeneration === r.generation &&
      current.executionCredentialFingerprint === r.execution &&
      current.verificationCredentialFingerprint === r.verification &&
      current.routingRulesDigest === controlledRunRules &&
      current.documentationPolicyDigest === policyDigest &&
      current.authorityIssuedAtMs <= checked.issuedAt &&
      observation !== current &&
      currentDirectAccountRoundingEvidence(observation, current, begin) &&
      observation.observedAtMs >= checked.issuedAt,
    rejected,
  );
  const next = approvedDirectionFromRow(checked.storedPolicy, {
    ownerId: c.owner,
    accountId: c.account,
    policyId: r.policy,
    policyHash: r.policyHash,
    stakeCents: c.allInCents,
    mode: c.mode,
    directionRevision: c.directionRevision,
    releaseSha: c.release,
  });
  requireProof(
    next &&
      next.approvedAt &&
      next.approvedAt.getTime() <= checked.issuedAt &&
      next.supersedesPolicyId === c.policyId &&
      next.policyHash === r.policyHash,
    rejected,
  );
  // STARTING precedes the claim. A signed-in request and a digest alone do
  // not bind the scope. Reject even a correctly rehashed extra field.
  const expected = {
    kind: "CHAMPION_DIRECTION_RUN_V1",
    owner: c.owner,
    account: c.account,
    consent: "OWNER_CONFIRMED_DIRECTION_FOR_RUN",
    assurance: "aal2",
    session: checked.sessionDigest,
    sessionExpires: checked.ownerSessionExpires,
    issuedAt: checked.issuedAt,
    release: c.release,
    issuerSource: checked.issuerSource,
    custody: checked.custodyId,
    request: start.requestId,
    epoch: start.epoch,
    execution: c.credential,
    verification: current.verificationCredentialFingerprint,
    generation: current.scopeGeneration,
    directDecision: current.ownerDecisionDigest,
    heldRevision: c.policyId.slice("class-v2-".length, "class-v2-".length + 40),
    stoppedCommitment: stoppedProof.commitment,
    review: c.reviewId,
    confirmation: c.confirmation,
    mode: c.mode,
    revision: c.directionRevision,
    selectionRevision: c.selectionRevision,
    stakeRevision: c.stakeRevision,
    allInCents: c.allInCents,
    preset: "strata-cash-all-in-no-loss-v1",
    currentClass: c.classDecision,
    predecessor: c.predecessor,
    policy: next.id,
    policyHash: next.policyHash,
    hold: "HOLD_TO_SETTLEMENT_V1",
  };
  requireProof(
    next.id.startsWith("class-v2-" + c.release + "-") &&
      !next.id.endsWith("-" + c.classDecision) &&
      next.id !== c.policyId &&
      Number.isSafeInteger(checked.issuedAt) &&
      Number.isSafeInteger(checked.custodyExpires) &&
      Number.isSafeInteger(checked.ownerSessionExpires) &&
      /^[0-9a-f]{64}$/.test(checked.issuerSource) &&
      Object.keys(r).length === Object.keys(expected).length &&
      Object.keys(expected).every((k) => Object.hasOwn(r, k)) &&
      canonical(r) === canonical(expected) &&
      decision.recordDigest === digest(expected) &&
      decision.recordDigest !== current.ownerDecisionDigest &&
      decision.recordDigest !== c.confirmation,
    rejected,
  );
  const proofDigest = decision.recordDigest;
  const witnessBinding = digest([
    "DIRECTION_RECEIPT_V1",
    stoppedProof.commitment,
    checked.sessionDigest,
    checked.ownerSessionExpires,
    checked.custodyId,
    c.release,
    checked.issuerSource,
  ]);
  const slot = createHash("sha256")
    .update(
      [
        "DIRECTION_SLOT_V1",
        c.account,
        c.owner,
        checked.custodyId,
        c.release,
        checked.issuerSource,
        c.credential,
        current.verificationCredentialFingerprint,
      ].join("|"),
    )
    .digest("hex");
  let handedOff = false;
  try {
    const result = await armTransaction(db, async (tx) => {
      active();
      const locked = await tx.query(
        `SELECT id FROM public.v13_production_account
      WHERE id=$1 AND owner_user_id=$2::uuid AND owner_control_epoch=$3::bigint
      AND key_fingerprint=$4 AND blocked_reason IS NULL AND reserved_micros=0
      AND current_setting('transaction_isolation')='read committed'
      AND current_setting('row_security')='on' FOR UPDATE`,
        [c.account, c.owner, start.epoch, c.credential],
      );
      requireProof(locked.rows.length === 1, rejected);
      await tx.query(
        `SELECT set_config('strata.direction_owner',$1,true),set_config('strata.direction_account',$2,true),
      set_config('strata.direction_session',$3,true),set_config('strata.direction_receipt_binding',$4,true),
      set_config('strata.direction_slot_digest',$5,true)`,
        [c.owner, c.account, checked.sessionDigest, witnessBinding, slot],
      );
      const prior = await assertOriginalAnchor(tx, c.owner, c.account, {
        policyId: c.policyId,
        policyHash: c.predecessor,
      });
      requireProof(
        prior.approvedAt &&
          prior.approvedAt <= next.approvedAt! &&
          next.version === prior.version + 1 &&
          computeV13LiveMoneyPolicyHash({
            ...prior,
            id: next.id,
            version: next.version,
            supersedesPolicyId: prior.id,
            approvedAt: next.approvedAt,
            championDirectionRevision: c.directionRevision,
            championDirectionMode: c.mode,
          }) === next.policyHash,
        rejected,
      );
      await checkSelection(tx, c.owner, c.account, c.release, c.selectionRevision, c.predecessor);
      const match = await tx.query(
        `SELECT h.decision_digest,h.observed_ms::text,h.deadline_ms::text,
       floor(extract(epoch FROM a.expires_at)*1000)::bigint::text AS start_expiry,
       v.scoped_review->>'reviewedAt' AS reviewed, v.scoped_review->>'expiresAt' AS expires
      FROM private.strata_owner_arm_attempt a
      JOIN private.kalshi_account_worker_lease w ON w.execution_account_id=a.execution_account_id AND w.owner_user_id=a.owner_user_id
      JOIN public.strata_configured_stake s ON s.execution_account_id=a.execution_account_id
      JOIN private.strata_champion_direction_choice d ON d.execution_account_id=a.execution_account_id AND d.owner_user_id=a.owner_user_id
      JOIN private.strata_champion_direction_review v USING(review_id)
      JOIN private.strata_direction_receipt_v1 h ON h.review_id=d.review_id
      WHERE a.execution_account_id=$1 AND a.owner_user_id=$2::uuid AND a.control_epoch=$3::bigint
      AND a.request_id=$4::uuid AND a.state='STARTING' AND a.release_commit_sha=$5
      AND a.final_stake_cents=$6 AND a.final_key_fingerprint=$7 AND a.final_policy_hash=$8
      AND a.expires_at>clock_timestamp() AND a.updated_at>=h.recorded_at
      AND extract(epoch FROM a.updated_at)*1000<=$9::bigint
      AND w.state='released' AND NOT w.arm_requested AND NOT w.account_kill AND w.credential_fingerprint=$7
      AND s.configured_stake_cents=$6 AND s.revision=$10::bigint AND s.risk_capital_cents=$6
      AND s.risk_preset_revision=1 AND s.risk_preset_id=$11
      AND d.mode='REVERSED' AND NOT d.execution_authority AND d.review_id=$12
      AND d.direction_revision=$13::integer AND d.evidence_digest=$14 AND h.binding=$15
      AND NOT h.execution_authority AND v.session_digest=$16
      AND extract(epoch FROM h.recorded_at)*1000>=h.observed_ms
      AND extract(epoch FROM h.recorded_at)*1000<h.deadline_ms
      AND (SELECT matched FROM private.strata_direction_slot_matches_v1)
      AND NOT EXISTS(SELECT FROM private.strata_owner_arm_attempt other
        WHERE other.execution_account_id=a.execution_account_id AND (other.control_epoch>a.control_epoch
        OR (other.control_epoch=a.control_epoch AND other.request_id IS DISTINCT FROM a.request_id)))
      FOR SHARE OF a,w,s`,
        [
          c.account,
          c.owner,
          start.epoch,
          start.requestId,
          c.release,
          c.allInCents,
          c.credential,
          c.predecessor,
          checked.issuedAt,
          c.stakeRevision,
          r.preset,
          c.reviewId,
          c.directionRevision,
          c.confirmation,
          witnessBinding,
          checked.sessionDigest,
        ],
      );
      const h = match.rows[0];
      requireProof(
        match.rows.length === 1 &&
          h &&
          Number.isSafeInteger(Number(h.observed_ms)) &&
          Number(h.deadline_ms) ===
            Math.min(Number(h.observed_ms) + 5000, Number(h.expires), checked.ownerSessionExpires) &&
          c.confirmation ===
            digest([
              "STOPPED_DIRECTION_CONFIRMATION_V2",
              h.decision_digest,
              checked.sessionDigest,
              checked.ownerSessionExpires,
              Number(h.observed_ms),
              Number(h.reviewed),
              Number(h.expires),
              c.reviewId,
            ]),
        rejected,
      );
      active();
      const admissionDeadline = Math.min(end, Number(h.start_expiry), observation.expiresAtMs);
      requireProof(
        Number.isSafeInteger(admissionDeadline) &&
          Date.now() < admissionDeadline &&
          currentDirectAccountRoundingEvidence(observation, current, Date.now()),
        rejected,
      );
      const claim = Object.freeze({
        admissionDeadline,
        request: start.requestId,
        account: c.account,
        owner: c.owner,
        epoch: start.epoch,
        review: c.reviewId,
        revision: c.directionRevision,
        statementDigest: proofDigest,
        policyHash: next.policyHash,
        parentPolicyId: prior.id,
        parentHash: c.predecessor,
        projectionId: next.id,
        projectionMs: next.approvedAt!.getTime(),
        issuedAt: checked.issuedAt,
        custodyExpires: checked.custodyExpires,
        custody: checked.custodyId,
        session: checked.sessionDigest,
        sessionExpires: checked.ownerSessionExpires,
        release: c.release,
        issuerSource: checked.issuerSource,
      });
      handedOff = true;
      const answer = await attest(claim, signal);
      try {
        active();
        requireProof(
          Date.now() < admissionDeadline &&
            answer.executionAuthority === "NONE" &&
            answer.statementDigest === proofDigest &&
            proofDigest === checked.decision.recordDigest &&
            currentDirectAccountRoundingEvidence(observation, current, Date.now()),
          rejected,
        );
      } catch {
        // A late reply is ambiguous even if the independent writer succeeded.
        throw Error("direction_record_outcome_unknown");
      }
      return { matched, admissionDeadline };
    });
    active();
    requireProof(Date.now() < result.admissionDeadline, rejected);
    return result.matched;
  } catch (error) {
    if (handedOff && !(error instanceof Error && error.message === "direction_witness_refused"))
      throw Error("direction_record_outcome_unknown");
    throw Error(rejected);
  }
}

async function readComparedProjection(tx:ArmQuery,pin:DirectionPin,statement:string) {
  // These settings only narrow the row security predicates. The issuer-only
  // writer, the independent digest and the locked financial anchor are mandatory.
  await tx.query(`SELECT set_config('strata.direction_owner',$1,true),
    set_config('strata.direction_request',$2,true),set_config('strata.direction_statement',$3,true)`,
    [pin.ownerId,pin.runId,statement]);
  const {rows}=await tx.query(`
    SELECT to_jsonb(p) AS base,d.projection_id, d.projection_ms::text,d.revision,
           d.policy_hash, c.mode
    FROM public.v13_production_account a
    JOIN public.v13_live_money_policy p ON p.execution_account_id=a.id AND p.id=a.policy_id
    JOIN private.strata_direction_run_check_v1 d
      ON d.execution_account_id=a.id AND d.owner_user_id=a.owner_user_id
      AND d.parent_policy_id=p.id AND d.parent_hash=p.policy_hash
    JOIN private.strata_champion_direction_choice c
      ON c.execution_account_id=a.id AND c.owner_user_id=a.owner_user_id
      AND c.direction_revision=d.revision AND c.review_id=d.review_id AND c.mode=d.mode
    WHERE a.id=$1 AND a.owner_user_id=$2::uuid AND a.owner_control_epoch=d.epoch
      AND a.key_fingerprint=$3 AND current_setting('transaction_isolation')='read committed'
      AND current_setting('row_security')='on'
      AND p.state='APPROVED' AND p.approved_by=$2::uuid::text AND p.created_by=p.approved_by
      AND d.request_id=$4::uuid AND d.statement_digest=$5 AND d.epoch=$6::bigint
      AND d.policy_hash=$7 AND d.projection_id=$8 AND d.revision=$9::int
      AND d.mode='REVERSED' AND d.execution_authority IS FALSE AND c.execution_authority IS FALSE
      AND d.projection_ms>=floor(extract(epoch FROM p.approved_at)*1000)
      AND d.projection_ms<=d.issued_ms AND d.issued_ms<=extract(epoch FROM d.recorded_at)*1000
      AND extract(epoch FROM clock_timestamp())*1000<d.expires_ms
    FOR SHARE OF a,p`,
    [pin.accountId,pin.ownerId,pin.credentialFingerprint,pin.runId,statement,pin.epoch,
      pin.policyHash,pin.policyId,pin.directionRevision]);
  const x=rows.length===1 ? rows[0] : undefined;
  requireProof(x && x.base && typeof x.base==="object" && !Array.isArray(x.base) &&
    x.mode==="REVERSED" && x.revision===pin.directionRevision &&
    Number.isSafeInteger(Number(x.projection_ms)),rejected);
  const base=x.base as Record<string,unknown>;
  requireProof(typeof base.version==="number" && Number.isSafeInteger(base.version)
    && base.champion_direction_mode==null && base.champion_direction_revision==null,rejected);
  return Object.freeze({...base, supersedes_policy_id:base.id, version:base.version+1,
    id:x.projection_id, policy_hash:x.policy_hash,approved_at:new Date(Number(x.projection_ms)),
    champion_direction_revision:x.revision,champion_direction_mode:REVERSED});
}

// Compare a fresh snapshot with the immutable evidence. This check alone does
// not establish an active lease. The financial anchor stays in place, even
// when a distinct direction projection is bound to this particular run.
export async function compareDirectionCheck(
  tx: ArmQuery,
  pin: DirectionPin,
  view: LockedView,
  decision: Decision,
) {
  const r = decision.record as Record<string, unknown>;
  requireProof(
    pin.mode === REVERSED &&
      decision.revoked === false &&
      decision.superseded === false &&
      r &&
      r.kind === "CHAMPION_DIRECTION_RUN_V1" &&
      digest(r) === decision.recordDigest &&
      r.assurance === "aal2" &&
      r.consent === "OWNER_CONFIRMED_DIRECTION_FOR_RUN" &&
      r.request === pin.runId &&
      r.account === pin.accountId &&
      r.owner === pin.ownerId &&
      r.epoch === pin.epoch &&
      r.release === pin.releaseSha &&
      r.execution === pin.credentialFingerprint &&
      r.generation === pin.generation &&
      r.directDecision === pin.ownerDecision &&
      r.mode === pin.mode &&
      r.revision === pin.directionRevision &&
      r.stakeRevision === pin.revision &&
      r.allInCents === pin.stakeCents &&
      r.preset === view.presetId &&
      r.policy === pin.policyId &&
      r.policyHash === pin.policyHash &&
      typeof r.predecessor === "string" &&
      typeof r.sessionExpires === "number" &&
      Date.now() < r.sessionExpires,
    rejected,
  );
  // Read the immutable financial policy, the issuer's comparison and the
  // chosen revision in the same locked transaction. A caller cannot substitute
  // a policy row. The projection never becomes the account's active policy.
  const stored = await readComparedProjection(tx,pin,decision.recordDigest);
  const next = approvedDirectionFromRow(stored, pin);
  requireProof(
    next &&
      next.supersedesPolicyId &&
      next.approvedAt &&
      next.policyHash === pin.policyHash &&
      typeof r.issuedAt === 'number' && next.approvedAt.getTime()<=r.issuedAt &&
      computeV13LiveMoneyPolicyHash(next) === pin.policyHash,
    rejected,
  );
  const lock = await tx.query(
    `SELECT id FROM public.v13_production_account
    WHERE id=$1 AND owner_user_id=$2::uuid AND key_fingerprint=$3
      AND current_setting('transaction_isolation')='read committed'
      AND current_setting('row_security')='on' FOR SHARE`,
    [pin.accountId, pin.ownerId, pin.credentialFingerprint],
  );
  requireProof(lock.rows.length === 1, rejected);
  const prior = await assertOriginalAnchor(tx, pin.ownerId, pin.accountId, {
    policyId: next.supersedesPolicyId,
    policyHash: r.predecessor,
  });
  requireProof(
    next.version === prior.version + 1 &&
      computeV13LiveMoneyPolicyHash({
        ...prior,
        id: next.id,
        version: next.version,
        supersedesPolicyId: prior.id,
        approvedAt: next.approvedAt,
        championDirectionRevision: pin.directionRevision,
        championDirectionMode: pin.mode,
      }) === pin.policyHash,
    rejected,
  );
  // The input is the locked financial view. The direction identity comes
  // from the independent comparison above, never from a caller's policy row.
  requireProof(view.policy.id===prior.id && view.policy.policyHash===prior.policyHash &&
    computeV13LiveMoneyPolicyHash(view.policy)===prior.policyHash &&
    view.holdPolicyHash===prior.policyHash && view.terms.policyId===prior.id &&
    view.terms.policyHash===prior.policyHash,rejected);
  assertComparedScope(pin,{...view,policy:next},prior);
  await checkSelection(
    tx,
    pin.ownerId,
    pin.accountId,
    pin.releaseSha,
    r.selectionRevision,
    r.predecessor,
  );
  const key = [
    pin.accountId,
    pin.ownerId,
    r.custody,
    pin.releaseSha,
    r.issuerSource,
    pin.credentialFingerprint,
    r.verification,
  ];
  requireProof(
    key.every((x) => typeof x === "string" && x.length > 0 && !x.includes("|")),
    rejected,
  );
  const slot = createHash("sha256")
    .update(["DIRECTION_SLOT_V1", ...key].join("|"))
    .digest("hex");
  await tx.query(
    `SELECT set_config('strata.direction_owner',$1,true),
    set_config('strata.direction_request',$2,true),set_config('strata.direction_statement',$3,true),
    set_config('strata.direction_account',$4,true),set_config('strata.direction_slot_digest',$5,true)`,
    [pin.ownerId, pin.runId, decision.recordDigest, pin.accountId, slot],
  );
  const hit = await tx.query(
    `SELECT 1 FROM private.strata_direction_run_check_v1 d
    JOIN public.strata_configured_stake s ON s.execution_account_id=d.execution_account_id
    JOIN private.strata_champion_direction_choice c ON c.review_id=d.review_id
    JOIN private.strata_champion_direction_review v ON v.review_id=c.review_id
    JOIN private.strata_current_class_v2 cl ON cl.policy_id=$15
    WHERE (SELECT matched FROM private.strata_direction_slot_matches_v1) AND d.request_id=$1::uuid AND d.execution_account_id=$2 AND d.owner_user_id=$3::uuid
    AND d.epoch=$4::bigint AND d.review_id=$5 AND d.revision=$6::int AND d.mode='REVERSED'
    AND d.statement_digest=$7 AND d.policy_hash=$8 AND d.issued_ms=$9::bigint
    AND d.execution_authority IS FALSE AND d.expires_ms<=$10::bigint
    AND extract(epoch FROM clock_timestamp())*1000<d.expires_ms
    AND s.revision=$11::bigint AND s.configured_stake_cents=$12::int AND s.risk_capital_cents=$12::int
    AND s.risk_preset_id=$13 AND s.risk_preset_revision=1
    AND v.session_digest=$14 AND cl.decision=$16 AND c.evidence_digest=$17 AND c.execution_authority IS FALSE
    AND NOT EXISTS(SELECT FROM private.strata_champion_direction_choice n
      WHERE n.execution_account_id=d.execution_account_id AND n.direction_revision>d.revision)
    FOR SHARE OF s`,
    [
      pin.runId,
      pin.accountId,
      pin.ownerId,
      pin.epoch,
      r.review,
      pin.directionRevision,
      decision.recordDigest,
      pin.policyHash,
      r.issuedAt,
      r.sessionExpires,
      pin.revision,
      pin.stakeCents,
      view.presetId,
      r.session,
      prior.id,
      r.currentClass,
      r.confirmation,
    ],
  );
  requireProof(hit.rows.length === 1, rejected);
  return matched;
}

// Validate the observed crossing and the selected side independently of the
// caller's side label. This read does not create a claim, grant or intent.
// The caller holds the account lock and the transaction is never reused.
export async function checkClaimedDirection(
  tx: ArmQuery,
  pin: DirectionPin,
  view: LockedView,
  decision: Decision,
  source: Parameters<typeof selectEntry>[1],
  choice: EntryChoice,
  now: number,
) {
  await compareDirectionCheck(tx, pin, view, decision);
  const lease = await compareDirectionLease(tx, pin);
  const observed = selectEntry(pin, source, now);
  requireProof(
    canonical(observed) === canonical(choice) &&
      view.terms.signal === source.signal &&
      view.terms.observedOffer === source.entry_offer &&
      view.terms.executionCeilingMicros === choice.cap * 100,
    rejected,
  );
  const row = await tx.query(
    `SELECT 1 FROM private.strata_direction_run_check_v1 d
    JOIN public.v13_production_observation o ON o.account_id=d.execution_account_id
      AND o.id='direct-run-claim:'||d.request_id::text AND o.kind='DIRECT_OWNER_RUN_CLAIM_V2'
    WHERE d.request_id=$1::uuid AND d.statement_digest=$2 AND d.owner_user_id=$3::uuid
      AND d.execution_account_id=$4 AND d.epoch=$5::bigint AND d.revision=$6::int
      AND o.digest=encode(sha256(convert_to(o.payload::text,'UTF8')),'hex')
      AND o.payload->>'request'=d.request_id::text AND o.payload->>'owner'=d.owner_user_id::text
      AND o.payload->>'epoch'=d.epoch::text AND o.payload->>'release'=$7
      AND o.payload->>'decision'=$8 AND o.payload->>'firstFence'=$9
      AND o.payload->>'holder'=encode(sha256(convert_to($10::text,'UTF8')),'hex')
      AND private.strata_direction_side_matches_v1(d.mode,$11,$12,$13,$14,$15)`,
    [
      pin.runId,
      decision.recordDigest,
      pin.ownerId,
      pin.accountId,
      pin.epoch,
      pin.directionRevision,
      pin.releaseSha,
      pin.ownerDecision,
      pin.token,
      pin.holder,
      source.direction,
      choice.side,
      source.signal,
      choice.selectedTicks,
      choice.cap,
    ],
  );
  requireProof(row.rows.length === 1, rejected);
  return lease;
}

// The worker must also see a *current* direct run and exact lease inside
// the same caller-owned transaction at PREPARE and again at FINAL. This
// function deliberately returns no capability, pin, order or dispatch token.
export async function checkDirectionWorker(
  tx: ArmQuery,
  pin: DirectionPin,
  view: LockedView,
  decision: Decision,
  source: Parameters<typeof selectEntry>[1],
  choice: EntryChoice,
) {
  const lease = await checkClaimedDirection(tx, pin, view, decision, source, choice, Date.now());
  const r = decision.record as Record<string, unknown>;
  const active = await readDirectRun(tx, {
    ownerId: pin.ownerId,
    accountId: pin.accountId,
    releaseSha: pin.releaseSha,
  });
  requireProof(
    active &&
      active.authorityExpiresAtMs === null &&
      active.runId === pin.runId &&
      active.controlEpoch === pin.epoch &&
      active.scopeGeneration === pin.generation &&
      active.ownerDecisionDigest === pin.ownerDecision &&
      active.executionCredentialFingerprint === pin.credentialFingerprint &&
      active.verificationCredentialFingerprint === r.verification,
    rejected,
  );
  requireProof(
    lease.accountEnabled && canonical(selectEntry(pin, source, Date.now())) === canonical(choice),
    rejected,
  );
  return matched;
}

// The caller already holds the account lock. No holder or request can be
// inferred from a service match or a previous successful worker read.
export async function compareDirectionLease(tx: ArmQuery, pin: DirectionPin) {
  const lease = await tx.query(
    `SELECT a.execution_enabled IS TRUE AND a.kill_switch IS FALSE
      AND a.blocked_reason IS NULL AS eligible
    FROM public.v13_production_account a
    JOIN private.kalshi_account_worker_lease w ON w.execution_account_id=a.id AND w.owner_user_id=a.owner_user_id
    JOIN private.strata_owner_arm_attempt r ON r.execution_account_id=a.id AND r.owner_user_id=a.owner_user_id
      AND r.control_epoch=a.owner_control_epoch AND r.state='STARTED'
    WHERE a.id=$1 AND a.owner_user_id=$2::uuid AND a.owner_control_epoch=$3::bigint
    AND w.holder_id=$4 AND w.fencing_token=$5::bigint AND w.arm_requested AND NOT w.account_kill
    AND w.state='owned' AND w.heartbeat_at BETWEEN clock_timestamp()-interval '15 seconds' AND clock_timestamp()
    AND r.request_id=$6::uuid AND r.release_commit_sha=$7 AND r.final_stake_cents=$8::integer
    AND r.final_key_fingerprint=a.key_fingerprint AND a.key_fingerprint=$9
    AND w.credential_fingerprint=a.key_fingerprint
    FOR SHARE OF w,r`,
    [
      pin.accountId,
      pin.ownerId,
      pin.epoch,
      pin.holder,
      pin.token,
      pin.runId,
      pin.releaseSha,
      pin.stakeCents,
      pin.credentialFingerprint,
    ],
  );
  requireProof(lease.rows.length === 1, rejected);
  return Object.freeze({
    accountEnabled: lease.rows[0]!.eligible === true,
    executionAuthority: "NONE" as const,
  });
}
