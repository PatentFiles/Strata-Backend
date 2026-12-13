import type {Pool, PoolClient} from "@workspace/db";
import {runtimeAuthSql} from "./runtimeAuthRelation";
import {
  type Diagnostic, isAccount, isDigest, isUser, matchesDiagnostic, policyDigest,
  retainedDiagnostic, roundingPolicy, sha256,
} from "./directRoundingReviewEvidence";

export const denied = (reason: string) => ({
  ok: false as const, reason, reviewRecorded: false as const,
  releaseAuthorized: false as const, tradingAuthorized: false as const,
});
export function exactBody(input: unknown, keys: string[]): input is Record<string, unknown> {
  return !!input && typeof input === "object" && !Array.isArray(input)
    && Object.keys(input).length === keys.length && keys.every(k => Object.hasOwn(input, k));
}

export async function confirmedReviewer(c: PoolClient, actor: string, lock: boolean) {
  if (!isUser(actor)) return false;
  const result = await c.query(runtimeAuthSql(`
    SELECT 1 FROM auth.users u JOIN private.role_assignments r
      ON lower(btrim(u.email))=lower(btrim(r.email))
    WHERE u.id=$1::uuid AND u.email_confirmed_at IS NOT NULL AND r.role='ADMIN'
    LIMIT 2 ${lock ? "FOR SHARE OF u, r" : ""}`), [actor]);
  return result.rows.length === 1;
}

async function confirmedOwner(c:PoolClient,actor:string,account:string){
  if(!isUser(actor))return false;
  const result=await c.query(runtimeAuthSql(`SELECT 1 FROM auth.users u
    JOIN public.v13_production_account a ON a.owner_user_id=u.id AND a.id=$2::text
    WHERE u.id=$1::uuid AND u.email_confirmed_at IS NOT NULL
      AND (u.banned_until IS NULL OR u.banned_until<=clock_timestamp())`),[actor,account]);
  return result.rows.length===1;
}

// Read only metadata. Requiring exactly one joined pair also rejects duplicate
// bindings. No vault, key ID, raw response or client-supplied scope proof.
const scopeSql = (own:boolean)=>`
  SELECT a.owner_user_id::text AS owner, a.id AS "accountId",
         a.kalshi_connection_id::text AS connection, e.provider_connection_id::text AS provider,
         e.key_fingerprint AS "executionFingerprint", v.key_fingerprint AS "verificationFingerprint",
         floor(extract(epoch FROM clock_timestamp())*1000)::text AS ms
  FROM public.v13_production_account a
  JOIN private.kalshi_connection_credentials e
    ON e.owner_user_id=a.owner_user_id AND e.financial_account_id=a.kalshi_connection_id
   AND e.role='restricted_execution' AND e.revoked_at IS NULL
   AND e.verified_at<=clock_timestamp() AND e.verification_reason='credential_verified'
  JOIN private.kalshi_connection_credentials v
    ON v.owner_user_id=a.owner_user_id AND v.financial_account_id=a.kalshi_connection_id
   AND v.role='verification' AND v.revoked_at IS NULL
   AND v.verified_at<=clock_timestamp() AND v.verification_reason='credential_verified'
  WHERE a.id=$1 AND a.commissioned AND a.subaccount=1 AND a.exchange_index=2
    AND a.owner_user_id${own?"=":"<>"}$2::uuid AND a.key_fingerprint=e.key_fingerprint
    AND e.provider_connection_id=v.provider_connection_id
  LIMIT 2`;

/** Called after the reviewer check. The isolated issuer also holds the account
 * lock acquired by a preceding statement on this READ COMMITTED transaction. */
export async function currentReview(c: PoolClient, actor: string, account: string,
  event: Diagnostic, lock: boolean, evidenceValidUntilMs: number | null = null) {
  const own=event.receiptDigest===retainedDiagnostic.receiptDigest;
  const query=scopeSql(own);
  const scoped = await c.query(query + (lock ? " FOR SHARE OF e,v" : ""), [account, actor]);
  const row = scoped.rows[0];
  if (scoped.rows.length !== 1 || row.accountId !== account || !isUser(row.owner)
    || !isUser(row.provider) || !isUser(row.connection)
    || (own&&(row.owner!==actor||account!=="strata-account-"+sha256("strata:v13:"+row.provider+":1:2").slice(0,24)))
    || (evidenceValidUntilMs !== null && (!Number.isSafeInteger(evidenceValidUntilMs) || Number(row.ms) >= evidenceValidUntilMs))
    || !matchesDiagnostic(event, {
      accountId: account, executionFingerprint: row.executionFingerprint,
      verificationFingerprint: row.verificationFingerprint,
    }, Number(row.ms))) return null;

  const latest = await c.query(`
    SELECT scope_generation::text AS generation, state, review_record_digest AS digest,
           owner_user_id::text AS owner, revoked_at IS NOT NULL AS revoked
    FROM private.strata_direct_rounding_authority WHERE account_id=$1
    ORDER BY scope_generation DESC LIMIT 1`, [account]);
  const prior = latest.rows[0];
  const generation = prior ? Number(prior.generation) : 0;
  if (prior && (prior.owner !== row.owner || !Number.isSafeInteger(generation) || generation < 1
    || !Number.isSafeInteger(generation + 1) || !isDigest(prior.digest)
    || !((prior.state === "APPROVED" && prior.revoked === false)
      || (prior.state === "REVOKED" && prior.revoked === true)))) return null;

  const evidence = {
    ...(own?{kind:"DIRECT_ACCOUNT_OWNER_PREVIEW_V1"}:{kind:"DIRECT_ACCOUNT_REVIEW_PREVIEW_V1",reviewer:actor}),
    owner: row.owner as string,
    accountId: account, connection: row.connection as string, provider: row.provider as string,
    subaccount: 1, exchangeIndex: 2, executionFingerprint: row.executionFingerprint as string,
    verificationFingerprint: row.verificationFingerprint as string, diagnostic: event,
    documentationPolicyDigest: policyDigest, evidenceValidUntilMs, previousGeneration: generation,
    previousState: (prior?.state ?? "NONE") as string, previousDigest: (prior?.digest ?? null) as string | null,
  };
  return {evidence, previewDigest: sha256(JSON.stringify(evidence))};
}

export async function previewDirectReview(db: Pool, actor: string, body: unknown,
  event: Diagnostic = retainedDiagnostic, evidenceValidUntilMs: number | null = null) {
  if (!exactBody(body, ["accountId"]) || !isAccount(body.accountId)) return denied("account_id_only");
  let c: PoolClient | undefined;
  let destroy = false;
  try {
    c = await db.connect();
    await c.query("BEGIN ISOLATION LEVEL READ COMMITTED READ ONLY");
    await c.query("SET LOCAL statement_timeout='3000ms'");
    const own=event.receiptDigest===retainedDiagnostic.receiptDigest;
    const reader=c,account=body.accountId;
    const eligible=()=>own?confirmedOwner(reader,actor,account):confirmedReviewer(reader,actor,false);
    if (!await eligible()) return denied(own?"confirmed_owner_required":"confirmed_administrator_required");
    const review = await currentReview(c, actor, body.accountId, event, false, evidenceValidUntilMs);
    if (!review || !await eligible()) return denied("direct_scope_unproven");
    const {accountId, owner, previousGeneration, previousState} = review.evidence;
    return {
      ...denied(own?"owner_decision_required":"independent_review_required"), ok: true as const,
      accountId, owner, subaccount: 1, exchangeIndex: 2, previousGeneration, previousState,
      result: "NUMBERED_SUBACCOUNT_AND_BOTH_SIGNERS_MATCH",
      diagnosticSha: event.diagnosticSha, observedAtMs: event.observedAtMs,
      diagnosticDigest: event.receiptDigest, documentation: roundingPolicy, evidenceValidUntilMs,
      documentationPolicyDigest: policyDigest, previewDigest: review.previewDigest,
    };
  } catch {
    destroy = true;
    return denied("direct_review_unavailable");
  } finally {
    if (c) {
      try { await c.query("ROLLBACK"); } catch { destroy = true; }
      c.release(destroy);
    }
  }
}
