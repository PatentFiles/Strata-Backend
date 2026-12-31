import type { Pool } from "pg";
import { authenticatedArmSession } from "../lib/strata/supabaseAuth";
import { REVERSED } from "../lib/v13-production/championDirection";
import type { ConfirmedDirection, DirectionComparison } from "../lib/strata/ownerChampionDirection";
import { digest, requireProof } from "../lib/v13-production/types";
import { verifiedStoppedHandoff } from "./verifiedDirectionHandoff";
import { directionPins } from "./directionProbeProfile";
import type { IssuerScope } from "./config";

const refused = "direction_receipt_refused";

// The separate appender can write five columns of one inert journal. It must
// have no read path to financial, authorization, custody or verification data.
const profile = `SELECT current_user=session_user AND session_user='strata_direction_recorder'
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
      OR (c.oid<>'private.strata_direction_receipt_v1'::regclass AND
           has_any_column_privilege(session_user,c.oid,'INSERT'))))
 AND EXISTS(SELECT FROM pg_class c WHERE c.oid='private.strata_direction_receipt_v1'::regclass
    AND c.relowner='postgres'::regrole AND c.relkind='r' AND c.relpersistence='p'
    AND c.relrowsecurity AND c.relforcerowsecurity AND NOT c.relhasrules
    AND NOT EXISTS(SELECT FROM pg_trigger t WHERE t.tgrelid=c.oid AND NOT t.tgisinternal)
    AND (SELECT array_agg(a.attname::text ORDER BY a.attname) FROM pg_attribute a
       WHERE a.attrelid=c.oid AND a.attnum>0 AND NOT a.attisdropped
       AND has_column_privilege(session_user,c.oid,a.attnum,'INSERT')) =
          ARRAY['binding','deadline_ms','decision_digest','observed_ms','review_id']) AS ok`;

// The same live, independent AAL2 context must survive the entire append.
// Never accept a serialized comparison or let a caller supply a receipt.
export async function attestStoppedDirection(
  probe: Pool, recorder: Pool, issuer: IssuerScope, proof: ConfirmedDirection, signal: AbortSignal,
): Promise<DirectionComparison> {
  const { request, commitment } = proof.input;
  const start = Date.now();
  const deadline = Math.min(proof.observedAt+5000, proof.sessionExpires, proof.reviewExpires);
  function active() {
    const s = authenticatedArmSession(request.owner);
    const now = Date.now();
    requireProof(!signal.aborted && request.mode === REVERSED && probe !== recorder &&
      s.digest === proof.sessionDigest && s.expires === proof.sessionExpires &&
      start >= proof.observedAt && now >= start && now < deadline, refused);
  }
  active();
  const connection = await recorder.connect();
  let committed = false;
  let sent = false;
  try {
    active();
    await connection.query("BEGIN ISOLATION LEVEL READ COMMITTED READ WRITE");
    await connection.query("SET LOCAL search_path=pg_catalog; SET LOCAL lock_timeout='1s'; SET LOCAL statement_timeout='4s'; SET LOCAL idle_in_transaction_session_timeout='5s'");
    requireProof((await connection.query(profile)).rows[0]?.ok === true, refused);
    active();
    // The comparison handle is consumed and discarded synchronously. Retain
    // only a domain-separated historical digest. No freshness is transferred.
    let binding: string | undefined;
    const result = await verifiedStoppedHandoff((match) => {
      active();
      requireProof(match.commitment === commitment && binding === undefined, refused);
      binding = digest(["DIRECTION_RECEIPT_V1",commitment,proof.sessionDigest,proof.sessionExpires,
        issuer.custodyId,issuer.binding.issuerRevision,issuer.binding.issuerSourceDigest]);
      return undefined;
    }, probe, issuer, proof, signal, directionPins);
    active();
    requireProof(binding !== undefined, refused);
    const insert = await connection.query(
      "INSERT INTO private.strata_direction_receipt_v1(review_id,binding,observed_ms,deadline_ms,decision_digest) VALUES ($1,$2,$3,$4,$5)",
      [request.reviewId,binding,proof.observedAt,deadline,proof.decisionDigest]);
    requireProof(insert.rowCount === 1, refused);
    active();
    sent = true;
    await connection.query("COMMIT");
    committed = true;
    active();
    return result;
  } catch {
    if (!sent) await connection.query("ROLLBACK").catch(() => undefined);
    // An interrupted COMMIT has no automatic retry. A durable journal row
    // cannot be used to infer a successful response or owner consent.
    throw Error(sent ? "direction_receipt_outcome_unknown" : refused);
  } finally {
    connection.release(!committed);
  }
}
