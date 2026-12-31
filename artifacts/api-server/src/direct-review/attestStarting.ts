import { readStartingDirection, type PrivateStartRead } from "./readStartingDirection";
import type { Pool } from "pg";
import type { IssuerScope } from "./config";
import { authenticatedArmSession } from "../lib/strata/supabaseAuth";
import { policyDigest } from "../lib/strata/directRoundingReviewEvidence";
import { canonical, digest, requireProof } from "../lib/v13-production/types";

// This writer runs under a separately authenticated private session. It can
// attest one named run comparison. It cannot issue a financial permission.
// The API must have neither this database login nor the issuer's bearer.
const refused = "direction_witness_refused";
const profile = `SELECT current_user=session_user AND session_user='strata_direction_run_witness'
 AND current_database()='postgres' AND current_setting('role')='none'
 AND current_setting('server_version_num')::int/10000=17
 AND current_setting('transaction_isolation')='read committed'
 AND current_setting('transaction_read_only')='off' AND current_setting('row_security')='on'
 AND current_setting('session_replication_role')='origin'
 AND current_setting('search_path')='pg_catalog' AND NOT pg_is_in_recovery()
 AND EXISTS(SELECT FROM pg_roles WHERE rolname=session_user AND rolcanlogin AND rolconnlimit=2
  AND NOT (rolsuper OR rolcreaterole OR rolcreatedb OR rolinherit OR rolbypassrls OR rolreplication)
  AND rolconfig IS NULL)
 AND NOT EXISTS(SELECT FROM pg_db_role_setting WHERE setrole=session_user::regrole)
 AND NOT EXISTS(SELECT FROM pg_auth_members WHERE member=session_user::regrole
    OR (roleid=session_user::regrole AND (member<>'postgres'::regrole OR set_option OR inherit_option)))
 AND NOT EXISTS(SELECT FROM pg_namespace n WHERE n.nspname NOT LIKE 'pg_%'
    AND n.nspname<>'information_schema' AND has_schema_privilege(session_user,n.oid,'CREATE'))
 AND NOT EXISTS(SELECT FROM pg_proc f JOIN pg_namespace n ON n.oid=f.pronamespace
    WHERE n.nspname IN ('private','public','auth') AND (f.proowner=session_user::regrole
      OR (f.prosecdef AND has_function_privilege(session_user,f.oid,'EXECUTE'))))
 AND NOT EXISTS(SELECT FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname IN ('private','public','auth') AND c.relkind IN ('r','p','m','f','v')
    AND (c.relowner=session_user::regrole
      OR has_any_column_privilege(session_user,c.oid,'SELECT,UPDATE,REFERENCES')
      OR has_table_privilege(session_user,c.oid,'DELETE,TRUNCATE,TRIGGER,MAINTAIN')
      OR (c.oid<>'private.strata_direction_run_check_v1'::regclass AND
           has_any_column_privilege(session_user,c.oid,'INSERT'))))
 AND EXISTS(SELECT FROM pg_class c WHERE c.oid='private.strata_direction_run_check_v1'::regclass
    AND c.relowner='postgres'::regrole AND c.relkind='r' AND c.relpersistence='p'
    AND c.relrowsecurity AND c.relforcerowsecurity AND NOT c.relhasrules
    AND NOT EXISTS(SELECT FROM pg_trigger t WHERE t.tgrelid=c.oid AND NOT t.tgisinternal)
    AND (SELECT array_agg(a.attname::text ORDER BY a.attname) FROM pg_attribute a
       WHERE a.attrelid=c.oid AND a.attnum>0 AND NOT a.attisdropped
       AND has_column_privilege(session_user,c.oid,a.attnum,'INSERT')) =
          ARRAY['admission_deadline_ms','epoch','execution_account_id','expires_ms','issued_ms','owner_user_id',
            'parent_hash','parent_policy_id','policy_hash','projection_id','projection_ms',
            'request_id','review_id','revision','statement_digest']) AS ok`;

export type StartStatement = Readonly<{
  owner: string;
  account: string;
  request: string;
  epoch: string;
  session: string;
  sessionExpires: number;
  review: string;
  revision: number;
  release: string;
  issuerSource: string;
  custody: string;
  custodyExpires: number;
  statementDigest: string;
  policyHash: string;
  parentPolicyId: string;
  parentHash: string;
  projectionId: string;
  projectionMs: number;
  issuedAt: number;
  admissionDeadline: number;
}>;
export type CompareStarting = (
  claim: StartStatement,
  signal: AbortSignal,
) => Promise<
  Readonly<{
    statementDigest: string;
    executionAuthority: "NONE";
  }>
>;

// Compare to the private service's independently loaded decision before any
// append. No invocation may supply its own owner, private scope or session.
export async function attestStarting(
  pool: Pool,
  scope: IssuerScope,
  claim: StartStatement,
  privateRead: PrivateStartRead,
  signal: AbortSignal,
) {
  let sent = false,
    committed = false;
  try {
    const t = Date.now();
    const b = scope.binding;
    const deadline = Math.min(
      claim.issuedAt + 5000,
      claim.sessionExpires,
      claim.custodyExpires,
      claim.admissionDeadline,
    );
    const active = () => {
      const now = Date.now();
      const identity = authenticatedArmSession(claim.owner);
      requireProof(
        !signal.aborted &&
          Object.isFrozen(claim) &&
          Object.isFrozen(scope) &&
          Object.isFrozen(b) &&
          Object.isFrozen(b.diagnostic) &&
          !!b.diagnostic &&
          scope.runMode === true &&
          b.mode === "OWNER_ONLY" &&
          b.documentationPolicyDigest === policyDigest &&
          claim.custody === scope.custodyId &&
          claim.release === b.issuerRevision &&
          claim.issuerSource === b.issuerSourceDigest &&
          identity.digest === claim.session &&
          identity.expires === claim.sessionExpires &&
          claim.issuedAt <= t &&
          t <= now &&
          now < deadline &&
          Number.isSafeInteger(claim.admissionDeadline) &&
          claim.admissionDeadline === deadline &&
          Number.isSafeInteger(claim.issuedAt) &&
          Number.isSafeInteger(claim.custodyExpires) &&
          /^[a-f0-9]{64}$/.test(claim.statementDigest) &&
          /^class-v2-[a-f0-9]{40}-[a-f0-9]{64}$/.test(claim.parentPolicyId) &&
          /^[a-f0-9]{64}$/.test(claim.parentHash) && claim.parentHash !== claim.policyHash &&
          /^class-v2-[a-f0-9]{40}-[a-f0-9]{64}$/.test(claim.projectionId) &&
          claim.projectionId.startsWith("class-v2-" + b.issuerRevision + "-") &&
          claim.projectionId !== claim.parentPolicyId && Number.isSafeInteger(claim.projectionMs) &&
          claim.projectionMs > 0 && claim.projectionMs <= claim.issuedAt &&
          /^[a-f0-9]{64}$/.test(claim.policyHash),
        refused,
      );
    };
    const same = async () => {
      active();
      requireProof(privateRead.pool !== pool, refused);
      const current = await readStartingDirection(privateRead,scope,signal);
      active();
      requireProof(
        current !== claim &&
          Object.isFrozen(current) &&
          canonical(claim) === canonical(current) &&
          digest(current) === digest(claim),
        refused,
      );
    };
    await same();
    const writer = await pool.connect();
    try {
      active();
      await writer.query("BEGIN ISOLATION LEVEL READ COMMITTED READ WRITE");
      await writer.query(
        "SET LOCAL search_path=pg_catalog; SET LOCAL lock_timeout='1s'; SET LOCAL statement_timeout='2s'; SET LOCAL idle_in_transaction_session_timeout='5s'",
      );
      requireProof((await writer.query(profile)).rows[0]?.ok === true, refused);
      active();
      const inserted = await writer.query(
        `INSERT INTO private.strata_direction_run_check_v1
      (request_id,execution_account_id,owner_user_id,epoch,review_id,revision,statement_digest,policy_hash,issued_ms,expires_ms,admission_deadline_ms,
       parent_policy_id,parent_hash,projection_id,projection_ms)
      VALUES ($1::uuid,$2,$3::uuid,$4::bigint,$5,$6::int,$7,$8,$9::bigint,$10::bigint,$11::bigint,$12,$13,$14,$15::bigint)`,
        [
          claim.request,
          claim.account,
          claim.owner,
          claim.epoch,
          claim.review,
          claim.revision,
          claim.statementDigest,
          claim.policyHash,
          claim.issuedAt,
          Math.min(claim.custodyExpires, claim.sessionExpires),
          deadline,
          claim.parentPolicyId,
          claim.parentHash,
          claim.projectionId,
          claim.projectionMs,
        ],
      );
      requireProof(inserted.rowCount === 1, refused);
      await same();
      sent = true;
      await writer.query("COMMIT");
      committed = true;
      active();
      return Object.freeze({
        statementDigest: claim.statementDigest,
        executionAuthority: "NONE" as const,
      });
    } catch (err) {
      if (!sent) await writer.query("ROLLBACK").catch(() => undefined);
      throw err;
    } finally {
      writer.release(!committed);
    }
  } catch {
    throw Error(sent ? "direction_record_outcome_unknown" : refused);
  }
}
