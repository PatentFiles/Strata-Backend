// Isolated, read-only comparison using a second verified identity. There
// is no HTTP route, runtime registration, policy write or run permission.
import { authenticatedArmSession } from "../lib/strata/supabaseAuth";
import type { ConfirmedDirection, DirectionComparison } from "../lib/strata/ownerChampionDirection";
import type { IssuerScope } from "./config";
import type { Pool } from "pg";

import { digest } from "../lib/v13-production/types";

import { directionPins, verifyDirectionCatalog } from "./directionProbeProfile";
const expectedViews = Object.keys(directionPins.views).sort();
const readSQL = 'SELECT private.strata_direction_probe_v3($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) AS matched';
export async function inspectStoppedPreference(
  db: Pool, issuer: IssuerScope, proof: ConfirmedDirection, signal: AbortSignal,
  pins: Readonly<{ body: string; views: Record<string,string> }>,
): Promise<DirectionComparison> {
  if (!Object.isFrozen(pins) || !Object.isFrozen(pins.views) || pins.body !== directionPins.body ||
      Object.keys(pins.views).sort().join(",") !== expectedViews.join(",") ||
      Object.entries(directionPins.views).some(([name, hash]) => pins.views[name] !== hash))
    throw Error("snapshot_pin_refused");
  if (!Object.isFrozen(proof) || !Object.isFrozen(proof.input) || !Object.isFrozen(proof.input.request))
    throw Error("mutable_direction_proof");
  const request=proof.input.request;
  const deadline=Math.min(proof.reviewExpires,proof.observedAt+5000,proof.sessionExpires);
  const start=Date.now();
  function verify(){
    const now=Date.now();
    const identity=authenticatedArmSession(request.owner);
    if (signal.aborted || issuer.runMode !== true || request.kind !== "STOPPED_CHAMPION_DIRECTION_INPUT_V1"
        || !/^[0-9a-f]{64}$/.test(proof.decisionDigest) || !/^[0-9a-f]{64}$/.test(request.reviewId)
        || !/^[0-9a-f]{40}$/.test(request.release) || !Object.isFrozen(issuer) || !Object.isFrozen(issuer.binding) ||
      issuer.binding.mode!=="OWNER_ONLY" || issuer.binding.issuerRevision!==request.release ||
      request.executionAuthority!=="NONE" || request.confirmation!==digest([
        "STOPPED_DIRECTION_CONFIRMATION_V2", proof.decisionDigest,proof.sessionDigest,
        proof.sessionExpires,proof.observedAt,proof.reviewedAt,proof.reviewExpires,request.reviewId
      ]) || proof.input.commitment!==digest(request) ||
      ![proof.observedAt,proof.reviewedAt,proof.reviewExpires,proof.sessionExpires,deadline].every(Number.isSafeInteger) ||
      identity.digest!==proof.sessionDigest || identity.expires!==proof.sessionExpires ||
      start<proof.observedAt || start<proof.reviewedAt || now<start || now>=deadline ||
      proof.reviewExpires!==Math.min(proof.reviewedAt+60000,proof.sessionExpires))
      throw Error("snapshot_identity_or_time_refused");
  }
  verify();
  const connection=await db.connect();
  let discard=true;
  try {
    verify();
    await connection.query("BEGIN ISOLATION LEVEL READ COMMITTED READ ONLY");
    verify();
    await connection.query("SET LOCAL search_path=pg_catalog; SET LOCAL lock_timeout='1500ms'; SET LOCAL statement_timeout='5s'");
    verify();
    await verifyDirectionCatalog(connection);
    verify();
    // Keep the explicit join order of the single-owner comparison and its
    // bounded flatness proof. This setting ends with this read-only transaction.
    await connection.query("SET LOCAL join_collapse_limit=1");
    verify();
    verify();
    const matched=await connection.query(readSQL,[
      issuer.custodyId,JSON.stringify(issuer.binding),request.owner,request.account,
      proof.sessionDigest,request.reviewId,JSON.stringify(request),proof.decisionDigest,
      proof.observedAt,proof.sessionExpires,proof.reviewedAt,proof.reviewExpires
    ]);
    if(matched.rowCount!==1 || matched.rows[0].matched!==true) throw Error("snapshot_terms_refused");
    verify();
    await connection.query("ROLLBACK");
    verify();
    discard=false;
    return Object.freeze({
      commitment:proof.input.commitment,reason:"direction_terms_match_review_only",
      executionAuthority:"NONE",tradingAuthorized:false,releaseAuthorized:false,reviewRecorded:false
    });
  } finally {connection.release(discard)}
}
