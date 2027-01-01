import { approvedDirectionFromRow } from "./approvedPolicyRow";
import { computeV13LiveMoneyPolicyHash } from "../v13MoneyPolicyCodec";
import type { DirectionComparison } from "./ownerChampionDirection";
import { inspectHandoff } from "../../direct-review/verifiedDirectionHandoff";
import type { readConfirmedDirectionInput } from "./championDirectionIssuerInput";
import { authenticatedArmSession } from "./supabaseAuth";
import type { OwnerArmFence } from "./ownerArmContext";
import {
  currentDirectAccountRoundingEvidence,
  type DirectAccountRoundingIdentity,
} from "./directAccountRoundingEvidence";
import { controlledRunRules, policyDigest, isDigest } from "./directRoundingReviewEvidence";
import {
  assertScoped,
  assertComparedScope,
  type DirectionPin,
  type LockedView,
} from "../v13-production/championDirection";
import { canonical, digest, requireProof } from "../v13-production/types";

/**
 * Non-issuing scope check, outside the private issuer process. The evidence
 * must come from the locked issuer record and be separate from current
 * account, choice and claim reads. Never
 * accept any of these objects from a request body. A successful comparison
 * cannot enable execution. A preference or a legacy V2 receipt is insufficient.
 */
type StoppedProof = Awaited<ReturnType<typeof readConfirmedDirectionInput>>;
type Decision = Readonly<{
  record: unknown;
  recordDigest: string;
  revoked: boolean;
  superseded: boolean;
}>;
export type CheckedRunInputs = Readonly<{
  start: OwnerArmFence;
  stoppedProof: StoppedProof;
  stopComparison?: DirectionComparison;
  decision: Decision;
  current: DirectAccountRoundingIdentity;
  sessionDigest: string;
  issuerSource: string;
  custodyId: string;
  custodyExpires: number;
  issuedAt: number;
  ownerSessionExpires: number;
  selectedRevision: number;
  currentClass: string;
  predecessor: string;
  /** Independently read, unchanged predecessor matched by ID and canonical hash. */
  priorPolicy: Readonly<LockedView["policy"]>;
  /** Independently loaded database row, never a client-supplied policy object. */
  storedPolicy: Readonly<Record<string,unknown>>;
}>;
const code = "champion_direction_run_binding_unverified";
// Validate AAL2 only in the open owner request. Never pass a bearer to a background worker.
export function inspectDirectionOwnerRequest(start: OwnerArmFence, decision: Decision) {
  const session = authenticatedArmSession(start.ownerId);
  const row = decision.record as Record<string, unknown>;
  requireProof(
    start.phase === "STARTING" &&
      decision.revoked === false &&
      decision.superseded === false &&
      row &&
      row.kind === "CHAMPION_DIRECTION_RUN_V1" &&
      row.assurance === "aal2" &&
      row.consent === "OWNER_CONFIRMED_DIRECTION_FOR_RUN" &&
      row.session === session.digest &&
      row.sessionExpires === session.expires &&
      row.owner === start.ownerId &&
      row.account === start.accountId &&
      row.request === start.requestId &&
      row.epoch === start.epoch &&
      row.release === start.sha &&
      typeof row.issuedAt === "number" &&
      positive(row.issuedAt) &&
      row.issuedAt <= Date.now() &&
      digest(row) === decision.recordDigest,
    code,
  );
  return Object.freeze({ sessionMatches: true as const, executionAuthority: "NONE" as const });
}

function positive(n: number) {
  return Number.isSafeInteger(n) && n > 0;
}

// Match the direction-only successor against the independently loaded financial
// policy. A self-consistent replacement digest proves nothing about its parent.
// The policy codec covers the fee schedule, ages, limits, strategy and selection.
// No historical approval is converted into a new direction or run decision.
function assertDirectionPolicyContinuity(
  pin: DirectionPin,
  next: LockedView["policy"],
  checked: CheckedRunInputs,
) {
  const prior = checked.priorPolicy;
  const choice = checked.stoppedProof.request;
  const mismatch = "champion_direction_policy_mismatch";
  requireProof(
    prior && prior !== next &&
      prior.id === choice.policyId &&
      prior.policyHash === choice.predecessor &&
      prior.policyHash === checked.predecessor &&
      computeV13LiveMoneyPolicyHash(prior) === prior.policyHash &&
      prior.state === "APPROVED" &&
      Number.isSafeInteger(prior.version) && prior.version >= 2 &&
      Number.isSafeInteger(next.version) && next.version === prior.version + 1 &&
      next.supersedesPolicyId === prior.id && next.id !== prior.id &&
      next.id.startsWith("class-v2-" + pin.releaseSha + "-") &&
      !next.id.endsWith("-" + choice.classDecision) &&
      prior.approvedAt instanceof Date && next.approvedAt instanceof Date &&
      prior.approvedAt.getTime() <= next.approvedAt.getTime() &&
      next.approvedAt.getTime() <= checked.issuedAt,
    mismatch,
  );
  const expected = computeV13LiveMoneyPolicyHash({
    ...prior,
    id: next.id,
    version: prior.version + 1,
    supersedesPolicyId: prior.id,
    approvedAt: next.approvedAt,
    championDirectionMode: pin.mode,
    championDirectionRevision: pin.directionRevision,
  });
  requireProof(expected === pin.policyHash && expected === next.policyHash, mismatch);
}

// No new authority, network access, database writes or fallback on a mismatch.
// This is an input integrity check, never an authentication or signature check.
export function inspectDirectionRun(
  pin: DirectionPin,
  view: LockedView,
  checked: CheckedRunInputs,
  observation: unknown,
  now: number,
) {
  assertDirectionPolicyContinuity(pin, view.policy, checked);
  if (checked.stopComparison !== undefined) assertComparedScope(pin,view,checked.priorPolicy);
  else assertScoped(pin,view);
  const persisted = checked.storedPolicy && approvedDirectionFromRow(checked.storedPolicy, pin);
  requireProof(persisted && persisted.policyHash === view.policy.policyHash &&
    persisted.supersedesPolicyId === checked.priorPolicy.id &&
    persisted.version === view.policy.version, "champion_direction_storage_mismatch");
  const { start, stoppedProof, current, decision } = checked;
  const choice = stoppedProof.request;
  // The deployed build identifies the current issuer. A renewed service
  // cannot change the identity of the previously approved financial policy.
  const renewal =
    checked.stopComparison === undefined
      ? undefined
      : inspectHandoff(checked.stopComparison, stoppedProof, checked, now);
  const policyRelease = renewal?.heldRevision ?? choice.release;
  requireProof(
    positive(now) &&
      positive(checked.issuedAt) &&
      checked.issuedAt <= now &&
      positive(checked.ownerSessionExpires) &&
      now < checked.ownerSessionExpires &&
      positive(checked.custodyExpires) &&
      now < checked.custodyExpires &&
      isDigest(checked.issuerSource) &&
      isDigest(checked.sessionDigest) &&
      typeof checked.custodyId === "string" &&
      /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(checked.custodyId) &&
      start.phase === "STARTING" &&
      start.accountId === pin.accountId &&
      start.ownerId === pin.ownerId &&
      start.requestId === pin.runId &&
      start.epoch === pin.epoch &&
      start.sha === pin.releaseSha &&
      // beginOwnerArm advances the control epoch exactly once. A STOP or
      // second ARM between review and START invalidates the stopped scope.
      choice.kind === "STOPPED_CHAMPION_DIRECTION_INPUT_V1" &&
      choice.executionAuthority === "NONE" &&
      isDigest(stoppedProof.commitment) &&
      digest(choice) === stoppedProof.commitment &&
      choice.release === pin.releaseSha &&
      choice.credential === pin.credentialFingerprint &&
      choice.policyId === "class-v2-" + policyRelease + "-" + choice.classDecision &&
      (!renewal || view.policy.supersedesPolicyId === choice.policyId) &&
      choice.predecessor !== pin.policyHash &&
      /^[1-9][0-9]{0,18}$/.test(choice.epoch) &&
      BigInt(choice.epoch) < 9223372036854775807n &&
      (BigInt(choice.epoch) + 1n).toString() === pin.epoch &&
      choice.account === pin.accountId &&
      choice.owner === pin.ownerId &&
      choice.mode === pin.mode &&
      choice.directionRevision === pin.directionRevision &&
      choice.stakeRevision === pin.revision &&
      choice.allInCents === pin.stakeCents &&
      Number.isSafeInteger(checked.selectedRevision) &&
      checked.selectedRevision >= 0 &&
      choice.selectionRevision === checked.selectedRevision &&
      isDigest(checked.currentClass) &&
      choice.classDecision === checked.currentClass &&
      isDigest(checked.predecessor) &&
      choice.predecessor === checked.predecessor &&
      isDigest(choice.reviewId) &&
      isDigest(choice.confirmation) &&
      current !== observation &&
      current.authorityExpiresAtMs === null &&
      current.runId === pin.runId &&
      current.releaseSha === pin.releaseSha &&
      current.scopeGeneration === pin.generation &&
      current.controlEpoch === pin.epoch &&
      current.accountId === pin.accountId &&
      current.ownerDecisionDigest === pin.ownerDecision &&
      current.executionCredentialFingerprint === pin.credentialFingerprint &&
      current.routingRulesDigest === controlledRunRules &&
      view.terms.rulesDigest === controlledRunRules &&
      current.documentationPolicyDigest === policyDigest &&
      current.authorityIssuedAtMs <= checked.issuedAt &&
      currentDirectAccountRoundingEvidence(observation, current, now) &&
      observation.observedAtMs >= checked.issuedAt &&
      decision.revoked === false &&
      decision.superseded === false &&
      isDigest(decision.recordDigest) &&
      decision.recordDigest !== current.ownerDecisionDigest &&
      decision.recordDigest !== choice.confirmation,
    code,
  );
  // Independently reconstruct the expected fields from the fresh locked reads.
  // At START the lease is not yet held. Only the existing claim transaction
  // can attach the holder and fencing token. assertScoped rechecks both later.
  const expected = {
    kind: "CHAMPION_DIRECTION_RUN_V1",
    owner: pin.ownerId,
    account: pin.accountId,
    consent: "OWNER_CONFIRMED_DIRECTION_FOR_RUN",
    assurance: "aal2",
    session: checked.sessionDigest,
    sessionExpires: checked.ownerSessionExpires,
    issuedAt: checked.issuedAt,
    release: pin.releaseSha,
    issuerSource: checked.issuerSource,
    custody: checked.custodyId,
    request: pin.runId,
    epoch: pin.epoch,
    execution: pin.credentialFingerprint,
    verification: current.verificationCredentialFingerprint,
    generation: pin.generation,
    directDecision: pin.ownerDecision,
    ...(renewal ? { heldRevision: renewal.heldRevision } : {}),
    stoppedCommitment: stoppedProof.commitment,
    review: choice.reviewId,
    confirmation: choice.confirmation,
    mode: pin.mode,
    revision: pin.directionRevision,
    selectionRevision: checked.selectedRevision,
    stakeRevision: pin.revision,
    allInCents: pin.stakeCents,
    preset: view.presetId,
    currentClass: checked.currentClass,
    predecessor: checked.predecessor,
    policy: pin.policyId,
    policyHash: pin.policyHash,
    hold: "HOLD_TO_SETTLEMENT_V1",
  };
  requireProof(
    decision.recordDigest === digest(expected) &&
      canonical(decision.record) === canonical(expected),
    code,
  );
  renewal?.finish();
  return Object.freeze({
    scopeConsistent: true,
    executionAuthority: "NONE" as const,
    tradingAuthorized: false as const,
    releaseAuthorized: false as const,
  });
}
