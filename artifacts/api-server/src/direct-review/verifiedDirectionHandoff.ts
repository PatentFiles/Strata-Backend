import { inspectStoppedPreference } from "./stoppedDirectionReader";
import type { ConfirmedDirection, DirectionComparison } from "../lib/strata/ownerChampionDirection";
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
  deadline: number;
}>;
const checks = new WeakMap<DirectionComparison, Verified>();
const denied = () => Error("direction_renewal_unverified");

export async function verifiedStoppedHandoff(
  ...args: Parameters<typeof inspectStoppedPreference>
): Promise<DirectionComparison> {
  const [, issuer, proof, signal] = args;
  // The pinned v2 SQL compares the class receipt to its original custody,
  // both credential identities, and exactly one contiguous replacement.
  // The v1 check is deliberately not a fallback.
  const check = await inspectStoppedPreference(...args);
  const r = proof.input.request;
  const id = /^class-v2-([a-f0-9]{40})-([a-f0-9]{64})$/.exec(r.policyId);
  const checkedAt = Date.now();
  const deadline = Math.min(proof.observedAt + 5000, proof.reviewExpires, proof.sessionExpires);
  if (
    !id ||
    id[1] === r.release ||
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
      deadline,
    }),
  );
  return check;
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
  }>,
  now: number,
) {
  const row = checks.get(check);
  const r = input.request;
  if (
    !row ||
    !Number.isSafeInteger(now) ||
    !Number.isSafeInteger(scope.issuedAt) ||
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
  return Object.freeze({ heldRevision: row.heldRevision, executionAuthority: "NONE" as const });
}
