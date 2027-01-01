// Integration only. These synthetic records have no issuer key and no ability
// to create a grant. Use the actual stopped proof from the two PG17 sessions.
import assert from "node:assert/strict";
import type {
  ConfirmedDirection,
  DirectionComparison,
} from "../../src/lib/strata/ownerChampionDirection";
import {
  inspectDirectionOwnerRequest,
  inspectDirectionRun,
  type CheckedRunInputs,
} from "../../src/lib/strata/inspectDirectionRun";
import { inspectHandoff } from "../../src/direct-review/verifiedDirectionHandoff";
import {
  controlledRunRules,
  policyDigest,
} from "../../src/lib/strata/directRoundingReviewEvidence";
import { DIRECT_ROUNDING_EVIDENCE_VERSION } from "../../src/lib/strata/directAccountRoundingEvidence";
import {
  REVERSED,
  type DirectionPin,
  type LockedView,
} from "../../src/lib/v13-production/championDirection";
import { computeV13LiveMoneyPolicyHash } from "../../src/lib/v13MoneyPolicyCodec";
import type { V13ApprovedLiveMoneyPolicy } from "../../src/lib/v13LiveMoneyRisk";
import { CLASS_IOC_V2 } from "../../src/lib/v13ClassIocTerms";
import { digest } from "../../src/lib/v13-production/types";

export function verifyRenewalCase(
  proof: ConfirmedDirection,
  compared: DirectionComparison,
  predecessor: V13ApprovedLiveMoneyPolicy,
  held: string,
  current: string,
  source: string,
  custody: string,
  stored: {policy:V13ApprovedLiveMoneyPolicy;row:Record<string, unknown>},
) {
  assert.equal(process.env.STRATA_OFFLINE_ORDERS_DISABLED, "true");
  const r = proof.input.request;
  assert.notEqual(held, current);
  assert.equal(r.release, current);
  assert.equal(r.mode, REVERSED);
  assert.equal(r.allInCents, 500);
  assert.equal(r.policyId, predecessor.id);
  assert.equal(r.predecessor, computeV13LiveMoneyPolicyHash(predecessor));
  assert.equal(r.policyId, "class-v2-" + held + "-" + r.classDecision);
  assert.notEqual(r.policyId, "class-v2-" + current + "-" + r.classDecision);
  const now = Date.now(),
    sessionExpires = proof.sessionExpires;
  const scope = {
    issuerSource: source,
    custodyId: custody,
    sessionDigest: proof.sessionDigest,
    ownerSessionExpires: sessionExpires,
    issuedAt: now,
    currentClass: r.classDecision,
    predecessor: r.predecessor,
    current: { verificationCredentialFingerprint: "b".repeat(64) },
  };
  const preview = inspectHandoff(compared, proof.input, scope, now);
  assert.equal(preview.heldRevision, held);
  assert.equal(preview.executionAuthority, "NONE");
  assert.throws(() =>
    inspectHandoff(structuredClone(compared), proof.input, scope, now),
  );
  for (const edit of [
    { issuerSource: "9".repeat(64) },
    { custodyId: "other" },
    { sessionDigest: "0".repeat(64) },
    { ownerSessionExpires: sessionExpires + 1 },
    { issuedAt: now + 1 },
    { currentClass: "c".repeat(64) },
    { predecessor: "d".repeat(64) },
  ])
    assert.throws(() =>
      inspectHandoff(compared, proof.input, { ...scope, ...edit }, now),
    );
  for (const edit of [
    { owner: "other" },
    { account: "other" },
    { epoch: "12" },
    { allInCents: 2000 },
    { directionRevision: r.directionRevision + 1 },
    { stakeRevision: r.stakeRevision + 1 },
    { release: held },
    { policyId: "class-v2-" + current + "-" + r.classDecision },
  ]) {
    const request = { ...r, ...edit };
    assert.throws(() =>
      inspectHandoff(
        compared,
        { request, commitment: digest(request) },
        scope,
        now,
      ),
    );
  }
  assert.throws(() =>
    inspectHandoff(compared, proof.input, scope, proof.observedAt + 5000),
  );

  // No calls to ARM, START, a worker or the exchange. Represent the next
  // epoch and a separate proposed decision only in this test's memory.
  const run = "00000000-1111-4222-b333-444444444444",
    epoch = (BigInt(r.epoch) + 1n).toString();
  const ownerDecision = "c".repeat(64);
  const p = stored.policy;
  assert.equal(p.policyHash, computeV13LiveMoneyPolicyHash(p));
  assert.equal(typeof p.policyHash, "string");
  assert.ok(p.policyHash);
  const pin: DirectionPin = {
    mode: r.mode,
    accountId: r.account,
    ownerId: r.owner,
    revision: r.stakeRevision,
    stakeCents: r.allInCents,
    directionRevision: r.directionRevision,
    policyHash: p.policyHash,
    policyId: p.id,
    runId: run,
    epoch,
    releaseSha: current,
    generation: 2,
    holder: "fixture-holder",
    token: "2",
    credentialFingerprint: r.credential,
    ownerDecision,
  };
  const preset = "strata-cash-all-in-no-loss-v1";
  const view: LockedView = {
    pin: { ...pin },
    policy: p,
    stakeCents: 500,
    stakeRevision: r.stakeRevision,
    presetId: preset,
    holdPolicyHash: predecessor.policyHash!,
    active: true,
    revoked: false,
    terms: {
      version: CLASS_IOC_V2,
      signal: "CONFIRM",
      observedOffer: 0.51,
      executionCeilingMicros: 530000,
      scoutMicros: 520000,
      confirmMicros: 530000,
      parameterSetId: p.strategyParameterSetId,
      parameterHash: p.strategyParameterHash,
      approvedCashCents: 500,
      ownerId: r.owner,
      accountId: r.account,
      policyId: predecessor.id,
      policyHash: predecessor.policyHash!,
      releaseSha: current,
      runId: run,
      controlEpoch: epoch,
      generation: 2,
      rulesDigest: controlledRunRules,
      ownerDecisionDigest: ownerDecision,
      cashModel: "a".repeat(64),
    },
  };
  const identity = {
    version: DIRECT_ROUNDING_EVIDENCE_VERSION,
    accountId: r.account,
    subaccount: 1,
    exchangeIndex: 2,
    executionCredentialFingerprint: "a".repeat(64),
    verificationCredentialFingerprint: "b".repeat(64),
    documentationPolicyDigest: policyDigest,
    scopeGeneration: 2,
    authorityIssuedAtMs: now,
    authorityExpiresAtMs: null,
    runId: run,
    controlEpoch: epoch,
    releaseSha: current,
    routingRulesDigest: controlledRunRules,
    ownerDecisionDigest: ownerDecision,
  } as const;
  const receipt = {
    kind: "CHAMPION_DIRECTION_RUN_V1",
    owner: r.owner,
    account: r.account,
    consent: "OWNER_CONFIRMED_DIRECTION_FOR_RUN",
    assurance: "aal2",
    session: proof.sessionDigest,
    sessionExpires,
    issuedAt: now,
    release: current,
    issuerSource: source,
    custody,
    request: run,
    epoch,
    execution: r.credential,
    verification: "b".repeat(64),
    generation: 2,
    directDecision: ownerDecision,
    stoppedCommitment: proof.input.commitment,
    review: r.reviewId,
    confirmation: r.confirmation,
    mode: REVERSED,
    revision: r.directionRevision,
    selectionRevision: r.selectionRevision,
    stakeRevision: r.stakeRevision,
    allInCents: 500,
    preset,
    currentClass: r.classDecision,
    predecessor: r.predecessor,
    policy: p.id,
    policyHash: p.policyHash,
    hold: "HOLD_TO_SETTLEMENT_V1",
    heldRevision: held,
  };
  const checked: CheckedRunInputs = {
    ...scope,
    stopComparison: compared,
    stoppedProof: proof.input,
    priorPolicy: structuredClone(predecessor),
    storedPolicy: stored.row,
    start: {
      phase: "STARTING",
      ownerId: r.owner,
      accountId: r.account,
      requestId: run,
      epoch,
      sha: current,
    },
    decision: {
      record: receipt,
      recordDigest: digest(receipt),
      revoked: false,
      superseded: false,
    },
    current: identity,
    custodyExpires: now + 60000,
    selectedRevision: r.selectionRevision,
  };
  const observed = {
    ...identity,
    observedAtMs: now,
    expiresAtMs: now + 15000,
    balanceResponseDigest: "d".repeat(64),
    keyMetadataDigest: "e".repeat(64),
  };
  const check = (x: CheckedRunInputs, t = now) =>
    inspectDirectionRun(pin, structuredClone(view), x, observed, t);
  for (const edit of [
    { feeSourceUrl: "stale" },
    { maxQuoteAgeMs: predecessor.maxQuoteAgeMs - 1 },
    { version: predecessor.version + 1 },
    { id: p.id },
  ]) {
    const priorPolicy = { ...predecessor, ...edit };
    priorPolicy.policyHash = computeV13LiveMoneyPolicyHash(priorPolicy);
    assert.throws(() => check({ ...checked, priorPolicy }), /champion_direction_policy_mismatch/);
  }
  console.log("PASS $5 held policy: four independently rehashed predecessor substitutions refused");
  for (const edit of [
    {champion_direction_mode: null}, {champion_direction_mode: "CHAMPION_ORIGINAL_OWNER_V1"},
    {champion_direction_revision: String(r.directionRevision)}, {champion_direction_revision: r.directionRevision+1},
    {max_entry_all_in_cents: 2000}, {execution_account_id: "unrelated"}, {fee_source_url: "unrelated"},
    {state: "REVOKED"}, {approved_by: "unrelated"}, {supersedes_policy_id: "unrelated"},
  ]) {
    assert.throws(()=>check({...checked, storedPolicy:{...stored.row,...edit}}),/champion_direction_storage_mismatch/);
  }
  assert.throws(()=>check({...checked,storedPolicy:undefined as never}),/champion_direction_storage_mismatch/);
  console.log("PASS $5 PostgreSQL fixture: restricted readback, foreign owner excluded, ten substitutions and absent row refused");
  const { stopComparison: _, ...noLink } = checked;
  assert.throws(() => check(noLink));
  assert.throws(() =>
    check({ ...checked, stopComparison: structuredClone(compared) }),
  );
  assert.throws(() =>
    check({ ...checked, decision: { ...checked.decision, revoked: true } }),
  );
  assert.throws(() =>
    check({ ...checked, start: { ...checked.start, epoch: r.epoch } }),
  );
  assert.throws(() => check({ ...checked, issuerSource: "f".repeat(64) }));
  assert.throws(() => check(checked, proof.observedAt + 5000));
  const bad = { ...receipt, heldRevision: current };
  assert.throws(() =>
    check({
      ...checked,
      decision: { ...checked.decision, record: bad, recordDigest: digest(bad) },
    }),
  );
  // A self-consistent substitution across the three newer inputs must
  // still disagree with the independent PostgreSQL custody commitment.
  const replacement = "7".repeat(64);
  const altered = { ...receipt, verification: replacement };
  assert.throws(
    () =>
      inspectDirectionRun(
        pin,
        structuredClone(view),
        {
          ...checked,
          current: {
            ...identity,
            verificationCredentialFingerprint: replacement,
          },
          decision: {
            ...checked.decision,
            record: altered,
            recordDigest: digest(altered),
          },
        },
        { ...observed, verificationCredentialFingerprint: replacement },
        now,
      ),
    /direction_renewal_unverified/,
  );
  // Same authenticated owner request, independent of the checker below.
  // Ownership alone is insufficient. Each tampered record is rehashed.
  for (const edit of [
    { consent: "REVIEW_ONLY" }, { assurance: "aal1" },
    { session: "0".repeat(64) }, { sessionExpires: now-1 },
    { request: "other" }, { owner: "other" }, { epoch: r.epoch }, { release: held },
  ]) {
    const changed = { ...receipt, ...edit };
    assert.throws(() => inspectDirectionOwnerRequest(checked.start, {
      ...checked.decision, record: changed, recordDigest: digest(changed),
    }), /champion_direction_run_binding_unverified/);
  }
  assert.deepEqual(inspectDirectionOwnerRequest(checked.start, checked.decision), {
    sessionMatches: true, executionAuthority: "NONE",
  });
  console.log("PASS same authenticated owner and run, eight rehashed identity or consent substitutions refused");
  assert.deepEqual(check(checked), {
    scopeConsistent: true,
    executionAuthority: "NONE",
    tradingAuthorized: false,
    releaseAuthorized: false,
  });
  assert.throws(() => check(checked), /direction_renewal_unverified/);
  assert.throws(() => preview.finish(), /direction_renewal_unverified/);
  console.log(
    "PASS renewed 500c: exact origin + current issuer, next epoch comparison, 24 refusals and NO authority",
  );
  console.log(
    "PASS substituted verification identity, duplicate comparison and retained completion refused",
  );
  // Shape fixture only. No issuer handle can escape the stopped callback.
  return {pin,view,receipt,identity,observed};
}
