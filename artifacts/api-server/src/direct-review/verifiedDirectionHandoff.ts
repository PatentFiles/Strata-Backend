import { inspectStoppedPreference } from "./stoppedDirectionReader";
import type {
  ConfirmedDirection,
  DirectionComparison,
} from "../lib/strata/ownerChampionDirection";
import { authenticatedArmSession } from "../lib/strata/supabaseAuth";
import {
  matchesDiagnostic,
  type Diagnostic,
} from "../lib/strata/directRoundingReviewEvidence";
import { digest } from "../lib/v13-production/types";

// A stopped comparison is not a grant. Only a private process which performed
// the database read may associate a predecessor with this particular input.
// An API reply, forwarded JSON or a digest supplied by a client has no entry.
type Verified = Readonly<{
  heldRevision: string;
  revision: string;
  issuerSource: string;
  custodyId: string;
  session: string;
  sessionExpires: number;
  commitment: string;
  checkedAt: number;
  diagnostic: Diagnostic;
  signal: AbortSignal;
  deadline: number;
}>;
const checks = new WeakMap<DirectionComparison, Verified>();
const denied = () => Error("direction_renewal_unverified");

export async function verifiedStoppedHandoff(
  compare: (result: DirectionComparison) => undefined,
  ...args: Parameters<typeof inspectStoppedPreference>
): Promise<DirectionComparison> {
  const [, issuer, proof, signal] = args;
  // The database validates the complete binding, including its historical
  // credential commitment. Keep that exact immutable value for the later check.
  if (!Object.isFrozen(issuer.binding.diagnostic) || !issuer.binding.diagnostic)
    throw denied();
  // The pinned v3 SQL compares the class receipt to its original custody,
  // both credential identities and every technical cutover since approval.
  // The same release requires the exact same source. No older reader fallback.
  const check = await inspectStoppedPreference(...args);
  const r = proof.input.request;
  const id = /^class-v2-([a-f0-9]{40})-([a-f0-9]{64})$/.exec(r.policyId);
  const checkedAt = Date.now();
  const deadline = Math.min(
    proof.observedAt + 5000,
    proof.reviewExpires,
    proof.sessionExpires,
  );
  if (
    !id ||
    id[2] !== r.classDecision ||
    signal.aborted ||
    checkedAt < proof.observedAt ||
    checkedAt >= deadline ||
    issuer.binding.issuerRevision !== r.release ||
    !/^[a-f0-9]{64}$/.test(issuer.binding.issuerSourceDigest) ||
    check.commitment !== proof.input.commitment ||
    check.executionAuthority !== "NONE" ||
    check.releaseAuthorized !== false ||
    check.tradingAuthorized !== false ||
    check.reviewRecorded !== false ||
    check.reason !== "direction_terms_match_review_only"
  )
    throw denied();
  checks.set(
    check,
    Object.freeze({
      heldRevision: id[1]!,
      revision: r.release,
      issuerSource: issuer.binding.issuerSourceDigest,
      custodyId: issuer.custodyId,
      session: proof.sessionDigest,
      sessionExpires: proof.sessionExpires,
      commitment: check.commitment,
      checkedAt,
      diagnostic: issuer.binding.diagnostic,
      signal,
      deadline,
    }),
  );
  try {
    // Only the synchronous comparison in this private authenticated request
    // can use the local evidence. The API receives no transferable capability.
    if (compare(check) !== undefined) throw denied();
    return check;
  } finally {
    checks.delete(check);
  }
}

// Use with independent locked values only. A proof is local to this request.
// Neither a retry nor a restart can reconstruct a previous match.
export function inspectHandoff(
  check: DirectionComparison,
  input: ConfirmedDirection["input"],
  scope: Readonly<{
    issuerSource: string;
    custodyId: string;
    sessionDigest: string;
    ownerSessionExpires: number;
    issuedAt: number;
    currentClass: string;
    predecessor: string;
    current: Readonly<{ verificationCredentialFingerprint: string }>;
  }>,
  now: number,
) {
  const row = checks.get(check);
  const r = input.request;
  if (!row) throw denied();
  const active = authenticatedArmSession(r.owner);
  const wall = Date.now();
  if (
    row.signal.aborted ||
    active.digest !== row.session ||
    active.expires !== row.sessionExpires ||
    wall < row.checkedAt ||
    wall >= row.deadline ||
    !matchesDiagnostic(
      row.diagnostic,
      {
        accountId: r.account,
        executionFingerprint: r.credential,
        verificationFingerprint:
          scope.current.verificationCredentialFingerprint,
      },
      wall,
    ) ||
    !Number.isSafeInteger(now) ||
    !Number.isSafeInteger(scope.issuedAt) ||
    now > wall ||
    row.checkedAt > scope.issuedAt ||
    scope.issuedAt > now ||
    now >= row.deadline ||
    row.issuerSource !== scope.issuerSource ||
    row.custodyId !== scope.custodyId ||
    row.session !== scope.sessionDigest ||
    row.sessionExpires !== scope.ownerSessionExpires ||
    input.commitment !== row.commitment ||
    digest(r) !== row.commitment ||
    r.release !== row.revision ||
    r.classDecision !== scope.currentClass ||
    r.predecessor !== scope.predecessor ||
    r.policyId !== "class-v2-" + row.heldRevision + "-" + scope.currentClass
  )
    throw denied();
  return Object.freeze({
    heldRevision: row.heldRevision,
    executionAuthority: "NONE" as const,
    // One successful comparison, no database grant or durable mutation.
    finish() {
      if (
        checks.get(check) !== row ||
        row.signal.aborted ||
        !checks.delete(check)
      )
        throw denied();
      const last = authenticatedArmSession(r.owner);
      const end = Date.now();
      if (
        last.digest !== row.session ||
        last.expires !== row.sessionExpires ||
        end < wall ||
        end >= row.deadline
      )
        throw denied();
    },
  });
}
