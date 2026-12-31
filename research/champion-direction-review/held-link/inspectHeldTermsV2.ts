import { createHash } from "node:crypto";
import type { readConfirmedDirectionInput } from "../../../artifacts/api-server/src/lib/strata/championDirectionIssuerInput";

type Input = Awaited<ReturnType<typeof readConfirmedDirectionInput>>;
type Request = Input["request"];
// The private process must load these from an independent locked read. Never
// deserialize them from the owner UI or reuse the API object as the second read.
type PrivateRead = Readonly<{
  current: Request;
  authenticatedOwner: string;
  issuerRevision: string;
  classRelease: string;
  currentSessionMfa: boolean;
  reviewRevoked: boolean;
  released: boolean;
  flat: boolean;
  activeRun: boolean;
  custodyValidUntil: number;
  sessionValidUntil: number;
  observedAt: number;
}>;
function requireMatch(ok: unknown): asserts ok {
  if (!ok) throw Error("direction_issuer_scope_mismatch");
}
const hash = (v: unknown) => typeof v === "string" && /^[0-9a-f]{64}$/.test(v);
const revision = (v: number) => Number.isSafeInteger(v) && v > 0 && v <= 2147483647;
const keys = [
  "account",
  "allInCents",
  "classDecision",
  "confirmation",
  "credential",
  "directionRevision",
  "epoch",
  "executionAuthority",
  "kind",
  "mode",
  "owner",
  "policyId",
  "predecessor",
  "release",
  "reviewId",
  "selectionRevision",
  "stakeRevision",
] as const;

/** Scope comparison only. No bearer permission, execution grant or V2 fallback.
 * This method is deliberately separate from the existing V2 run decision. */
export function inspectHeldTermsV2(input: Input, locked: PrivateRead, now: number) {
  const x = input?.request,
    v = locked?.current;
  requireMatch(
    x &&
      v &&
      input !== null &&
      x !== v &&
      locked.currentSessionMfa === true &&
      locked.reviewRevoked === false &&
      locked.released === true &&
      locked.flat === true &&
      locked.activeRun === false &&
      Number.isSafeInteger(now) &&
      now > 0 &&
      Number.isSafeInteger(locked.observedAt) &&
      locked.observedAt <= now &&
      now - locked.observedAt <= 5000 &&
      Number.isSafeInteger(locked.sessionValidUntil) &&
      now < locked.sessionValidUntil &&
      Number.isSafeInteger(locked.custodyValidUntil) &&
      now < locked.custodyValidUntil &&
      Object.keys(input).sort().join(",") === "commitment,request" &&
      Object.keys(x).sort().join(",") === keys.join(",") &&
      Object.keys(v).sort().join(",") === keys.join(",") &&
      keys.every((k) => Object.hasOwn(x, k) && Object.hasOwn(v, k) && x[k] === v[k]) &&
      x.kind === "STOPPED_CHAMPION_DIRECTION_INPUT_V1" &&
      x.executionAuthority === "NONE" &&
      (x.mode === "CHAMPION_REVERSED_OWNER_V1" || x.mode === "CHAMPION_ORIGINAL_OWNER_V1") &&
      typeof x.owner === "string" &&
      x.owner === locked.authenticatedOwner &&
      /^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(x.owner) &&
      typeof x.account === "string" &&
      x.account.trim() === x.account &&
      x.account.length > 0 &&
      x.account.length < 256 &&
      typeof x.epoch === "string" &&
      /^[1-9][0-9]{0,18}$/.test(x.epoch) &&
      typeof x.release === "string" &&
      /^[a-f0-9]{40}$/.test(x.release) &&
      x.release === locked.issuerRevision &&
      hash(x.classDecision) &&
      hash(x.predecessor) &&
      hash(x.confirmation) &&
      hash(x.reviewId) &&
      hash(x.credential) &&
      hash(input.commitment) &&
      typeof locked.classRelease === "string" &&
      /^[a-f0-9]{40}$/.test(locked.classRelease) &&
      locked.classRelease !== x.release &&
      x.policyId === "class-v2-" + locked.classRelease + "-" + x.classDecision &&
      revision(x.directionRevision) &&
      revision(x.stakeRevision) &&
      x.stakeRevision >= 2 &&
      Number.isSafeInteger(x.selectionRevision) &&
      x.selectionRevision >= 0 &&
      Number.isSafeInteger(x.allInCents) &&
      x.allInCents >= 500 &&
      x.allInCents <= 2500000,
  );
  // Reconstruct the exact flat record independently of JSONB key ordering.
  const normalized = Object.fromEntries(keys.map((k) => [k, v[k]]));
  requireMatch(
    createHash("sha256").update(JSON.stringify(normalized)).digest("hex") === input.commitment,
  );
  return Object.freeze({
    reason: "direction_origin_and_choice_match_review_only" as const,
    renewalVerified: false as const,
    ownerApprovalIssued: false as const,
    executionAuthority: "NONE" as const,
    releaseAuthorized: false as const,
    tradingAuthorized: false as const,
    reviewRecorded: false as const,
  });
}
