import type { Pool, PoolClient } from "pg";
import type { IssuerScope } from "./config";
import { authenticatedArmSession } from "../lib/strata/supabaseAuth";
import { inspectDirectionInput } from "./inspectDirectionInput";
import {
  isAccount,
  isDigest,
  isUser,
} from "../lib/strata/directRoundingReviewEvidence";

// No listener, bearer permission, START, policy change, queue, registry edit or grant.
// The credential-free caller supplies an internal confirm result, never request JSON.
// A production host must also pass its full approved role and release attestation.
const source =
  "01b858f14a95b70e5db05ca9f169b575b5459b10a7d1eee832f6d1953cc92540";
const deny = () => Error("direction_private_check_unavailable");
const pinned = async (c: PoolClient) => {
  const q = await c.query(
    `WITH service AS (
   SELECT oid FROM pg_roles WHERE rolname=session_user AND rolcanlogin AND NOT rolinherit
    AND NOT (rolsuper OR rolcreaterole OR rolcreatedb OR rolbypassrls OR rolreplication)
 ), writer AS (
   SELECT oid FROM pg_roles WHERE rolname='strata_direct_review_writer' AND NOT rolcanlogin
    AND NOT (rolinherit OR rolsuper OR rolcreaterole OR rolcreatedb OR rolbypassrls OR rolreplication)
 ), expected(sig,body,visible) AS (VALUES
 ('private.strata_direct_review_gate_v1(uuid,jsonb,uuid,text,text)','4a4eb5808e9e9e1997181b0d92852b935db5f7acbce990b29a39ea550028427a',false),
 ('private.strata_direction_compare_v1(uuid,jsonb,uuid,text,text,text)',$1::text,true))
 SELECT session_user='strata_direct_review_service' AND current_user=session_user
 AND current_setting('transaction_read_only')='on'
 AND current_setting('session_replication_role')='origin'
 AND current_setting('row_security')='on'
 AND NOT EXISTS(SELECT FROM pg_auth_members m WHERE m.member IN (SELECT oid FROM service UNION SELECT oid FROM writer))
 AND NOT EXISTS(SELECT FROM pg_class o JOIN pg_namespace n ON n.oid=o.relnamespace
   WHERE n.nspname IN ('private','public') AND o.relkind IN ('r','p','v','m','f') AND
   (o.relowner IN (SELECT oid FROM service UNION SELECT oid FROM writer)
     OR has_any_column_privilege(session_user,o.oid,'SELECT,INSERT,UPDATE,REFERENCES')
     OR has_table_privilege(session_user,o.oid,'DELETE,TRUNCATE,TRIGGER')))
 AND 2=(SELECT count(*) FROM expected x JOIN pg_proc p ON p.oid=to_regprocedure(x.sig)
   JOIN writer w ON w.oid=p.proowner CROSS JOIN service s
   WHERE p.prosecdef AND p.proconfig @> ARRAY['search_path=pg_catalog','row_security=on']
    AND cardinality(p.proconfig)=2 AND p.prolang=(SELECT oid FROM pg_language WHERE lanname='plpgsql')
    AND encode(sha256(convert_to(p.prosrc,'UTF8')),'hex')=x.body
    AND has_function_privilege(s.oid,p.oid,'EXECUTE')=x.visible
    AND NOT EXISTS (SELECT FROM aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a
       WHERE a.grantee<>p.proowner AND (NOT x.visible OR a.grantee<>s.oid OR a.is_grantable)))
 AS valid`,
    [source],
  );
  return q.rows.length === 1 && q.rows[0]?.valid === true;
};

export async function inspectPrivateDirection(
  db: Pool,
  scope: IssuerScope,
  input: Parameters<typeof inspectDirectionInput>[0],
) {
  const x = input?.request;
  const b = scope?.binding;
  if (
    !x ||
    !b ||
    !scope.runMode ||
    b.mode !== "OWNER_ONLY" ||
    !Object.isFrozen(scope) ||
    !Object.isFrozen(b) ||
    !isUser(scope.custodyId) ||
    !isUser(x.owner) ||
    !isAccount(x.account) ||
    !isDigest(x.reviewId) ||
    !isDigest(input.commitment) ||
    x.executionAuthority !== "NONE" ||
    b.issuerRevision !== x.release ||
    !isDigest(b.issuerSourceDigest) ||
    !isDigest(b.documentationPolicyDigest)
  )
    throw deny();
  const session = authenticatedArmSession(x.owner);
  const started = Date.now();
  const c = await db.connect();
  let discard = true;
  try {
    await c.query("BEGIN ISOLATION LEVEL READ COMMITTED READ ONLY");
    await c.query(
      "SET LOCAL search_path=pg_catalog; SET LOCAL lock_timeout='1500ms'; SET LOCAL statement_timeout='5s'",
    );
    if (!(await pinned(c))) throw deny();
    const res = await c.query(
      `SELECT private.strata_direction_compare_v1($1::uuid,$2::jsonb,$3::uuid,$4::text,$5::text,$6::text) AS result`,
      [
        scope.custodyId,
        JSON.stringify(b),
        x.owner,
        x.account,
        session.digest,
        x.reviewId,
      ],
    );
    const v = res.rows[0]?.result;
    if (
      res.rows.length !== 1 ||
      !v ||
      v.kind !== "DIRECTION_COMPARE_ONLY_V1" ||
      v.executionAuthority !== "NONE" ||
      !v.conditions ||
      v.conditions.owner !== x.owner ||
      v.conditions.heldRelease !== b.issuerRevision ||
      v.conditions.validBefore !== v.validBefore ||
      !Number.isSafeInteger(v.validBefore) ||
      !Number.isSafeInteger(v.observedAt) ||
      v.validBefore <= v.observedAt ||
      v.validBefore - v.observedAt > 5000
    )
      throw deny();
    await c.query("ROLLBACK");
    discard = false;
    const live = authenticatedArmSession(x.owner),
      now = Date.now();
    if (
      live.digest !== session.digest ||
      live.expires !== session.expires ||
      now >= v.validBefore ||
      now < started ||
      now - started > 5000
    )
      throw deny();
    // These properties are mandatory filters of the pinned DB projection. Its
    // snapshot confers no permission and cannot be used as a future run check.
    return inspectDirectionInput(
      input,
      {
        current: v.current,
        authenticatedOwner: x.owner,
        issuerRevision: b.issuerRevision,
        currentSessionMfa: live.digest === session.digest,
        reviewRevoked: v.conditions.reviewRevoked,
        released: v.conditions.released,
        flat: v.conditions.flat,
        activeRun: v.conditions.activeRun,
        custodyValidUntil: v.validBefore,
        sessionValidUntil: live.expires,
        observedAt: v.observedAt,
      },
      now,
    );
  } catch {
    if (discard)
      try {
        await c.query("ROLLBACK");
      } catch {}
    throw deny();
  } finally {
    c.release(discard);
  }
}
