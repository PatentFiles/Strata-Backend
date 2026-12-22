import type { Pool, PoolClient } from 'pg';
import type { IssuerScope } from './config';
import { isDigest, isUser } from '../lib/strata/directRoundingReviewEvidence';

declare const __STRATA_OFFLINE_OWNER_CHAIN__: boolean;
const confirmation = 'REVIEW_SAVED_STAKE_ONLY_NO_EXECUTION';
type Session = { subject: string; expiresMs: number; sessionBinding?: string };
const closed = {
  executionAuthority: 'NONE',
  releaseAuthorized: false,
  tradingAuthorized: false,
  workerStarted: false,
  ordersSubmitted: false,
} as const;
const deny = () => ({ ok: false, reason: 'review_evidence_refused', reviewRecorded: false, ...closed });
const unknown = () => ({ ok: false, reason: 'review_commit_unknown_no_retry', reviewRecorded: null, ...closed });
function isolated(scope: IssuerScope) {
  const e = process.env;
  return (
    typeof __STRATA_OFFLINE_OWNER_CHAIN__ !== 'undefined' &&
    __STRATA_OFFLINE_OWNER_CHAIN__ === true &&
    e.NODE_ENV === 'test' &&
    e.NODE_TEST_CONTEXT === 'child-v8' &&
    e.STRATA_OFFLINE_ORDERS_DISABLED === 'true' &&
    e.LIVE_EXECUTION_ENABLED === 'false' &&
    e.V13_PRODUCTION_EXECUTION_ENABLED === 'false' &&
    e.FORWARD_TEST_PRODUCTION_WORKER_ENABLED === 'false' &&
    !e.RAILWAY_PROJECT_ID &&
    !e.RAILWAY_SERVICE_ID &&
    !e.RAILWAY_ENVIRONMENT_ID &&
    e.DATABASE_URL === e.V13_DISPOSABLE_DATABASE_URL &&
    /^postgresql:\/\/v13_test@127\.0\.0\.1:\d+\/v13_disposable_\d+$/.test(e.DATABASE_URL ?? '') &&
    scope.runMode &&
    scope.binding.mode === 'OWNER_ONLY' &&
    scope.binding.authIssuer === 'https://synthetic.invalid/auth/v1' &&
    isUser(scope.custodyId) &&
    /^[0-9a-f]{40}$/.test(scope.binding.issuerRevision) &&
    scope.binding.issuerRevision === e.STRATA_TEST_FLEX_SHADOW_SHA &&
    scope.binding.issuerRevision === e.RAILWAY_GIT_COMMIT_SHA
  );
}

// Bound solely to a disposable database and a separate restricted connection.
// The application never passes this optional dependency. No fallback to V2.
export function flexReceiptInspection(db: Pool, scope: IssuerScope) {
  if (!isolated(scope)) throw Error('review_requires_disposable');
  return async (action: string, session: Session, body: unknown) => {
    const confirming = action === 'inspection/confirm';
    if (
      (!confirming && action !== 'inspection/preview') ||
      !isolated(scope) ||
      !isUser(session.subject) ||
      !isDigest(session.sessionBinding) ||
      !Number.isSafeInteger(session.expiresMs) ||
      session.expiresMs <= Date.now() ||
      !body ||
      typeof body !== 'object' ||
      Array.isArray(body)
    )
      return deny();
    const b = body as Record<string, unknown>;
    if (
      !Object.hasOwn(b, 'requestId') ||
      !isUser(b.requestId) ||
      Object.keys(b).length !== (confirming ? 3 : 1) ||
      (confirming &&
        (!Object.hasOwn(b, 'confirmation') ||
          !Object.hasOwn(b, 'previewDigest') ||
          !isDigest(b.previewDigest) ||
          b.confirmation !== confirmation))
    )
      return deny();
    let c: PoolClient | undefined,
      commit = false,
      closedTx = false,
      destroy = false;
    try {
      c = await db.connect();
      await c.query('BEGIN ISOLATION LEVEL SERIALIZABLE');
      await c.query('SET LOCAL search_path=pg_catalog');
      await c.query('SET LOCAL row_security=on');
      await c.query("SET LOCAL statement_timeout='1500ms'");
      await c.query("SET LOCAL lock_timeout='750ms'");
      const direct = new URL(process.env.V13_DISPOSABLE_DATABASE_URL!);
      const proof = await c.query(
        "SELECT session_user=current_user AND current_user='owner_chain_reviewer' AND current_database()=$1 AND inet_server_port()=$2" +
          " AND host(inet_client_addr())='127.0.0.1' AND host(inet_server_addr())='127.0.0.1' AND current_setting('server_version_num')::int/10000=17" +
          ' AND NOT rolsuper AND NOT rolbypassrls AND NOT rolinherit AND NOT rolcreatedb AND NOT rolcreaterole' +
          " AND NOT has_schema_privilege('private','USAGE') AND NOT has_schema_privilege('owner_fixture','CREATE')" +
          " AND (SELECT count(*) FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace ns ON ns.oid=p.pronamespace WHERE ns.nspname='owner_fixture' AND has_function_privilege(p.oid,'EXECUTE'))=1" +
          " AND has_function_privilege('owner_fixture.review_one(uuid,uuid,text,bigint,text,uuid,text)','EXECUTE')" +
          ' AND NOT EXISTS(SELECT FROM pg_catalog.pg_auth_members m WHERE m.member=r.oid OR m.roleid=r.oid)' +
          " AND NOT EXISTS(SELECT FROM pg_class t JOIN pg_namespace n ON n.oid=t.relnamespace WHERE n.nspname IN ('public','private','owner_fixture')" +
          " AND t.relkind IN ('r','p','v','m','f') AND (has_any_column_privilege(r.oid,t.oid,'SELECT,INSERT,UPDATE,REFERENCES') OR has_table_privilege(r.oid,t.oid,'DELETE,TRUNCATE,TRIGGER')))" +
          ' AS ok FROM pg_roles r WHERE rolname=session_user',
        [direct.pathname.slice(1), Number(direct.port)],
      );
      if (proof.rows.length !== 1 || proof.rows[0].ok !== true) return deny();
      const result = await c.query('SELECT owner_fixture.review_one($1,$2,$3,$4,$5,$6,$7) AS result', [
        session.subject,
        b.requestId,
        session.sessionBinding,
        session.expiresMs,
        scope.binding.issuerRevision,
        scope.custodyId,
        confirming ? b.previewDigest : null,
      ]);
      const row = result.rows[0]?.result;
      if (
        result.rows.length !== 1 ||
        !row ||
        row.recorded !== confirming ||
        row.executionAuthority !== false ||
        row.requestId !== b.requestId ||
        !isDigest(row.previewDigest) ||
        (confirming && row.previewDigest !== b.previewDigest) ||
        !Number.isSafeInteger(row.cents) ||
        row.cents < 500 ||
        row.cents > 2500000 ||
        !Number.isSafeInteger(row.revision) ||
        row.revision < 1 ||
        session.expiresMs <= Date.now()
      )
        return deny();
      if (confirming) {
        commit = true;
        const ack = await c.query('COMMIT');
        if (ack.command !== 'COMMIT') {
          destroy = true;
          return unknown();
        }
      } else await c.query('ROLLBACK');
      closedTx = true;
      return {
        ok: true,
        reviewRecorded: confirming,
        reason: confirming ? 'review_receipt_only' : 'review_required',
        requestId: row.requestId,
        previewDigest: row.previewDigest,
        cents: row.cents,
        revision: row.revision,
        ...closed,
      };
    } catch {
      if (commit) {
        destroy = true;
        return unknown();
      }
      return deny();
    } finally {
      if (c) {
        if (!closedTx && !destroy)
          try {
            await c.query('ROLLBACK');
          } catch {
            destroy = true;
          }
        c.release(destroy);
      }
    }
  };
}
