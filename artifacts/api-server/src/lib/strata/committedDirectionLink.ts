// Private, read-only comparison protocol. This record is never a client payload.
// No credential, Authorization header, grant, DB handle or request passes the boundary.
import type {
  ConfirmedDirection,
  DirectionComparison,
} from "./ownerChampionDirection";
import { authenticatedArmSession } from "./supabaseAuth";
import { digest } from "../v13-production/types";
import { ORIGINAL, REVERSED } from "../v13-production/championDirection";

export type CommittedComparison = (
  proof: ConfirmedDirection,
  signal: AbortSignal,
) => Promise<DirectionComparison>;
export type PrivateChannel = (
  frame: string,
  signal: AbortSignal,
) => Promise<DirectionComparison>;
export function checkLink(value: unknown): asserts value {
  if (value !== true) throw Error("private_direction_comparison_unavailable");
}
function shape(row: unknown, fields: string) {
  checkLink(
    !!row &&
      Object.getPrototypeOf(row) === Object.prototype &&
      Object.keys(row).sort().join(" ") === fields.split(" ").sort().join(" "),
  );
}
export function validateFrame(proof: ConfirmedDirection) {
  shape(
    proof,
    "input decisionDigest sessionDigest sessionExpires observedAt reviewedAt reviewExpires",
  );
  shape(proof.input, "request commitment");
  const p = proof.input.request;
  shape(
    p,
    "kind owner account release epoch credential selectionRevision policyId predecessor classDecision stakeRevision allInCents mode directionRevision reviewId confirmation executionAuthority",
  );
  checkLink(
    p.kind === "STOPPED_CHAMPION_DIRECTION_INPUT_V1" &&
      p.executionAuthority === "NONE" &&
      (p.mode === ORIGINAL || p.mode === REVERSED) &&
      typeof p.account === "string" &&
      /^strata-account-[a-f0-9]{24}$/.test(p.account) &&
      typeof p.owner === "string" &&
      /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(p.owner) &&
      typeof p.release === "string" &&
      /^[a-f0-9]{40}$/.test(p.release) &&
      [
        p.credential,
        p.predecessor,
        p.classDecision,
        p.reviewId,
        p.confirmation,
        proof.sessionDigest,
        proof.decisionDigest,
      ].every((v) => typeof v === "string" && /^[a-f0-9]{64}$/.test(v)) &&
      typeof p.policyId === "string" &&
      /^class-v2-[a-f0-9]{40}-[a-f0-9]{64}$/.test(p.policyId) &&
      p.policyId.endsWith("-" + p.classDecision) &&
      Number.isSafeInteger(p.selectionRevision) &&
      p.selectionRevision >= 0 &&
      [
        p.stakeRevision,
        p.allInCents,
        p.directionRevision,
        proof.sessionExpires,
        proof.reviewedAt,
        proof.observedAt,
        proof.reviewExpires,
      ].every((v) => Number.isSafeInteger(v) && v > 0) &&
      typeof p.epoch === "string" &&
      /^[1-9][0-9]{0,18}$/.test(p.epoch) &&
      proof.input.commitment === digest(p) &&
      proof.reviewExpires ===
        Math.min(proof.reviewedAt + 60000, proof.sessionExpires) &&
      p.confirmation ===
        digest([
          "STOPPED_DIRECTION_CONFIRMATION_V2",
          proof.decisionDigest,
          proof.sessionDigest,
          proof.sessionExpires,
          proof.observedAt,
          proof.reviewedAt,
          proof.reviewExpires,
          p.reviewId,
        ]),
  );
  const now = Date.now();
  checkLink(
    now >= proof.observedAt &&
      now >= proof.reviewedAt &&
      now <
        Math.min(
          proof.observedAt + 5000,
          proof.reviewExpires,
          proof.sessionExpires,
        ),
  );
}
// This port must be supplied by trusted bootstrap, never by a request or owner option.
export function committedComparison(send: PrivateChannel): CommittedComparison {
  return async (proof, signal) => {
    function current() {
      const active = authenticatedArmSession(proof.input.request.owner);
      checkLink(
        !signal.aborted &&
          active.digest === proof.sessionDigest &&
          active.expires === proof.sessionExpires,
      );
      validateFrame(proof);
    }
    current();
    const frame = JSON.stringify(proof);
    checkLink(Buffer.byteLength(frame) <= 4096);
    const reply = await send(frame, signal);
    current();
    shape(
      reply,
      "commitment reason executionAuthority tradingAuthorized releaseAuthorized reviewRecorded",
    );
    checkLink(
      reply.commitment === proof.input.commitment &&
        reply.reason === "direction_terms_match_review_only" &&
        reply.executionAuthority === "NONE" &&
        reply.tradingAuthorized === false &&
        reply.releaseAuthorized === false &&
        reply.reviewRecorded === false,
    );
    return Object.freeze({ ...reply });
  };
}
