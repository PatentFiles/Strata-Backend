import {Router, type RequestHandler} from "express";
import type {Pool, PoolClient} from "@workspace/db";
import {
  confirmedReviewer, currentReview, denied, exactBody, previewDirectReview,
} from "../lib/strata/directRoundingReview";
import {
  type Diagnostic, isAccount, isDigest, isUser, policyDigest, retainedDiagnostic, sha256,
} from "../lib/strata/directRoundingReviewEvidence";

// Standalone rehearsal component. No import from server startup, worker or
// userExecutionRouter. This historical non-owner test rejects the real receipt.
export const CONFIRM_DIRECT = "I_REVIEWED_THE_DIRECT_ACCOUNT_AND_ROUNDING_DOCUMENTATION_V1";

function directDecision(evidence: object, previewDigest: string, generation: number,
  issued: number, expires: number, evidenceDeadline: number,
  confirmation: typeof CONFIRM_DIRECT = CONFIRM_DIRECT) {
  if (!Number.isSafeInteger(issued) || !Number.isSafeInteger(expires) ||
      !Number.isSafeInteger(evidenceDeadline) || expires > evidenceDeadline || issued >= expires ||
      expires-issued > 2*60*60*1000 || !Number.isSafeInteger(generation) || generation<1) return null;
  const record = JSON.stringify({
    kind:"DIRECT_ACCOUNT_REVIEW_V1",evidence,confirmation,
    generation,issuedAtMs:issued,expiresAtMs:expires,previewDigest,
  });
  return {record,digest:sha256(record)};
}
type Source = Readonly<{event: Diagnostic; validUntilMs: number; documentationPolicyDigest: string}>;
const noChange = () => denied("direct_review_rejected");
const dbTime = async (c: PoolClient) => Number((await c.query(
  "SELECT floor(extract(epoch FROM clock_timestamp())*1000)::text AS ms",
)).rows[0]?.ms);

async function record(db: Pool, actor: string, raw: unknown, source: Source) {
  if (!isUser(actor) || !exactBody(raw, ["accountId", "confirmation", "previewDigest", "documentationPolicyDigest", "expiresAtMs"])
    || !isAccount(raw.accountId) || raw.confirmation !== CONFIRM_DIRECT || !isDigest(raw.previewDigest)
    || raw.documentationPolicyDigest !== policyDigest || source.documentationPolicyDigest !== policyDigest
    || typeof raw.expiresAtMs !== "number" || !Number.isSafeInteger(raw.expiresAtMs)
    || !Number.isSafeInteger(source.validUntilMs) || raw.expiresAtMs > source.validUntilMs) return noChange();

  let client: PoolClient | undefined;
  let committed = false;
  let destroy = false;
  try {
    const c = client = await db.connect();
    const url = process.env.V13_DISPOSABLE_DATABASE_URL;
    if (process.env.NODE_ENV !== "test" || !url || url !== process.env.DATABASE_URL
      || !/^postgresql:\/\/v13_test@127\.0\.0\.1:\d+\/v13_disposable_\d+$/.test(url)) return noChange();
    const target = new URL(url);
    const guard = await c.query(`
      SELECT 1 FROM pg_catalog.pg_roles
      WHERE rolname=current_user AND current_user=session_user AND current_user='direct_review_issuer'
        AND NOT rolsuper AND NOT rolbypassrls AND current_database()=$1
        AND inet_server_addr()='127.0.0.1'::inet AND inet_server_port()=$2
        AND inet_client_addr()='127.0.0.1'::inet`, [target.pathname.slice(1), Number(target.port)]);
    if (guard.rows.length !== 1) return noChange();
    await c.query("BEGIN ISOLATION LEVEL READ COMMITTED");
    await c.query("SET LOCAL lock_timeout='2000ms'");
    await c.query("SET LOCAL statement_timeout='5000ms'");
    if (!await confirmedReviewer(c, actor, false)) return noChange();
    const locked = await c.query(`
      SELECT id FROM public.v13_production_account WHERE id=$1 AND owner_user_id<>$2::uuid
      AND commissioned AND subaccount=1 AND exchange_index=2 FOR UPDATE`, [raw.accountId, actor]);
    if (locked.rows.length !== 1 || !await confirmedReviewer(c, actor, true)) return noChange();

    // Separate READ COMMITTED statement after waiting for the account. Compare
    // the actor-bound preview including both keys, documentation and prior state.
    const review = await currentReview(c, actor, raw.accountId, source.event, true, source.validUntilMs);
    if (!review || raw.previewDigest !== review.previewDigest) return noChange();
    const {evidence} = review;
    const issued = await dbTime(c);
    const expires = raw.expiresAtMs;
    const generation = evidence.previousGeneration + 1;
    const decision = directDecision(evidence, raw.previewDigest, generation, issued, expires, source.validUntilMs);
    if (!decision) return noChange();
    const {record,digest} = decision;
    await c.query(`
      INSERT INTO private.strata_direct_rounding_review_audit
        (account_id,scope_generation,review_record_digest,review_bytes)
      VALUES ($1,$2,$3,$4)`, [raw.accountId, generation, digest, record]);

    if (evidence.previousState === "APPROVED") {
      const revoked = await c.query(`
        UPDATE private.strata_direct_rounding_authority SET state='REVOKED',revoked_at=clock_timestamp()
        WHERE account_id=$1 AND owner_user_id=$2 AND scope_generation=$3 AND state='APPROVED'
          AND revoked_at IS NULL AND review_record_digest=$4`,
      [raw.accountId, evidence.owner, evidence.previousGeneration, evidence.previousDigest]);
      if (revoked.rowCount !== 1) return noChange();
    }
    await c.query(`
      INSERT INTO private.strata_direct_rounding_authority (
        account_id,owner_user_id,scope_generation,documentation_policy_digest,execution_fingerprint,
        verification_fingerprint,state,review_record_digest,reviewed_by_user_id,issued_at,expires_at)
      VALUES ($1,$2,$3,$4,$5,$6,'APPROVED',$7,$8,$9,$10)`,
    [raw.accountId, evidence.owner, generation, policyDigest, evidence.executionFingerprint,
      evidence.verificationFingerprint, digest, actor, new Date(issued), new Date(expires)]);
    const readback = await c.query(`
      SELECT account_id,scope_generation::text AS generation, expires_at
      FROM private.strata_direct_rounding_authority
      WHERE account_id=$1 AND owner_user_id=$2 AND scope_generation=$3 AND state='APPROVED'
        AND documentation_policy_digest=$4 AND execution_fingerprint=$5 AND verification_fingerprint=$6
        AND review_record_digest=$7 AND reviewed_by_user_id=$8 AND issued_at=$9 AND expires_at=$10
        AND revoked_at IS NULL AND expires_at>clock_timestamp()`,
    [raw.accountId, evidence.owner, generation, policyDigest, evidence.executionFingerprint,
      evidence.verificationFingerprint, digest, actor, new Date(issued), new Date(expires)]);
    if (readback.rows.length !== 1) return noChange();
    await c.query("COMMIT");
    committed = true;
    return {
      ok: true as const, reason: "isolated_account_review_recorded", reviewRecorded: true as const,
      accountId: readback.rows[0].account_id as string, generation: Number(readback.rows[0].generation),
      expiresAt: (readback.rows[0].expires_at as Date).toISOString(), reviewDigest: digest,
      releaseAuthorized: false as const, tradingAuthorized: false as const,
    };
  } catch {
    destroy = true;
    return denied("direct_review_outcome_unavailable_do_not_retry");
  } finally {
    if (client) {
      if (!committed) { try { await client.query("ROLLBACK"); } catch { destroy = true; } }
      client.release(destroy);
    }
  }
}

export function isolatedDirectReviewRouter(requireUser: RequestHandler, reader: Pool, issuer: Pool, input: Source) {
  if (process.env.NODE_ENV !== "test" || input.event.receiptDigest === retainedDiagnostic.receiptDigest)
    throw Error("disposable_review_fixture_only");
  const source = Object.freeze({...input, event: Object.freeze({...input.event})});
  const router = Router();
  router.use((_req, res, next) => { res.setHeader("Cache-Control", "private, no-store"); next(); });
  router.use(requireUser);
  for (const action of ["preview", "confirm"]) {
    router.post("/" + action, async (req, res) => {
      const actor = res.locals.strata?.subject;
      if (typeof actor !== "string" || !isUser(actor.toLowerCase()))
        return void res.status(401).json({error: "Unauthorized"});
      if (Object.keys(req.query).length) return void res.status(400).json(noChange());
      const result = action === "preview"
        ? await previewDirectReview(reader, actor.toLowerCase(), req.body, source.event, source.validUntilMs)
        : await record(issuer, actor.toLowerCase(), req.body, source);
      res.status(result.ok ? 200 : 409).json(result);
    });
  }
  return router;
}
