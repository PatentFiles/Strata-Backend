import { createHash, createPrivateKey, createPublicKey } from 'node:crypto';
import { X509Certificate } from 'node:crypto';
import { lstat, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import type { PoolConfig } from 'pg';
import { Pool } from 'pg';
import { remoteJwks } from '../../lib/strata/supabaseAuth';
import { hostedConfigAllowed, startHostedReader, verifyNarrowConnection } from './hostedReaderMain';
import { hostAuthority } from './hostAuthority';

type Identity = {
  version: string;
  revision: string;
  tree: string;
  sourceSha256: string;
  dirty: boolean;
  provenance: string;
  executionAuthority: string;
};
type Gates = Record<string, string>;
const role = 'strata_private_market_reader_runtime_v1';
const profile = 'private-market-reader-hosted-v1';
const sha = (v: string | Buffer) => createHash('sha256').update(v).digest('hex');
const hex = /^[a-f0-9]{64}$/;
const uuid = /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/;
const fail = (): never => {
  throw Error('reader_host_unavailable');
};
const value = (env: NodeJS.ProcessEnv, key: string, re: RegExp) => {
  const s = env[key];
  return typeof s === 'string' && re.test(s) ? s : fail();
};

export function trustedPlan(env: NodeJS.ProcessEnv, build: Identity) {
  if (
    !hostedConfigAllowed(env) ||
    env.NODE_ENV !== 'production' ||
    env.STRATA_PRIVATE_READER_PROVIDER_ENROLLMENT !== 'explicit-owner-read-only-v1' ||
    env.STRATA_MARKET_READER_DECLARED_PURPOSE !== 'MARKET_DATA_READ_ONLY' ||
    env.STRATA_MARKET_READER_DECLARED_SCOPE !== 'read' ||
    env.STRATA_MARKET_READER_DECLARED_ENDPOINT !== 'POST /trade-api/v2/api_keys' ||
    env.RAILWAY_GIT_BRANCH !== 'main' ||
    env.RAILWAY_GIT_REPO_OWNER !== 'PatentFiles' ||
    env.RAILWAY_GIT_REPO_NAME !== 'Strata-Backend' ||
    build.version !== 'STRATA_BUILD_V1' ||
    build.dirty !== false ||
    build.provenance !== 'git-at-build' ||
    build.executionAuthority !== 'NONE' ||
    !/^[a-f0-9]{40}$/.test(build.revision) ||
    !/^[a-f0-9]{40}$/.test(build.tree) ||
    !hex.test(build.sourceSha256) ||
    env.RAILWAY_GIT_COMMIT_SHA !== build.revision ||
    env.STRATA_READER_EXPECTED_TREE !== build.tree ||
    env.STRATA_READER_EXPECTED_DIGEST !== build.sourceSha256 ||
    Object.keys(env).some(
      (k) =>
        /^(?:PG|DATABASE_URL|SUPABASE_SERVICE|STRATA_DIRECT_|STRATA_FLEX_|STRATA_API_|NODE_TLS_REJECT_UNAUTHORIZED|NODE_EXTRA_CA_CERTS|NODE_OPTIONS|(?:HTTPS?|ALL)_PROXY)/i.test(
          k,
        ) ||
        (/KALSHI/i.test(k) &&
          !['KALSHI_PROVISIONING_API_KEY_ID', 'KALSHI_PROVISIONING_PRIVATE_KEY'].includes(k)),
    )
  )
    return fail();
  const ids = ['PROJECT_ID', 'ENVIRONMENT_ID', 'SERVICE_ID', 'VOLUME_ID'].map((name) => {
    const actual = value(env, 'RAILWAY_' + name, uuid);
    return actual === env['STRATA_MARKET_READER_EXPECTED_' + name] ? actual : fail();
  });
  value(env, 'RAILWAY_DEPLOYMENT_ID', uuid);
  const project = value(env, 'STRATA_READER_SUPABASE_PROJECT', /^[a-z0-9]{20}$/);
  const supabaseUrl = 'https://' + project + '.supabase.co';
  const subaccount = Number(value(env, 'STRATA_MARKET_READER_DECLARED_SUBACCOUNT', /^[1-9]\d?$/));
  if (subaccount > 63) return fail();
  const root = value(env, 'RAILWAY_VOLUME_MOUNT_PATH', /^\/[A-Za-z0-9_-]{1,36}$/);
  const issuerReviewDigest = value(env, 'STRATA_READER_ISSUER_REVIEW_DIGEST', hex);
  const issuerBinding = sha(
    JSON.stringify([
      profile,
      ...ids,
      build.revision,
      build.tree,
      build.sourceSha256,
      supabaseUrl,
      role,
      subaccount,
    ]),
  );
  return Object.freeze({
    root,
    releaseSha: build.revision,
    issuerBinding,
    issuerReviewDigest,
    supabaseUrl,
    subaccount,
  });
}
type Plan = ReturnType<typeof trustedPlan>;

export function readerPoolConfig(plan: Plan, env: NodeJS.ProcessEnv): PoolConfig {
  const host = 'db.' + new URL(plan.supabaseUrl).hostname;
  const ca = value(
    env,
    'STRATA_READER_DB_CA',
    /^-----BEGIN CERTIFICATE-----[\s\S]{1,65536}-----END CERTIFICATE-----\s*$/,
  );
  if (!new X509Certificate(ca).ca) return fail();
  const password = value(env, 'STRATA_READER_DB_PASSWORD', /^\S{1,1024}$/);
  return {
    host,
    port: 5432,
    user: role,
    password,
    database: 'postgres',
    application_name: 'strata-isolated-market-reader',
    ssl: { rejectUnauthorized: true, servername: host, ca },
    options: '-c search_path=pg_catalog -c row_security=on',
    connectionTimeoutMillis: 3000,
    idleTimeoutMillis: 5000,
    max: 2,
    statement_timeout: 800,
    query_timeout: 1000,
  };
}

export async function checkHostCatalog(pool: Pool, gates: Gates) {
  if (!(await verifyNarrowConnection(pool, role))) return false;
  const expected = Object.keys(gates)
    .filter((k) => k !== 'reject_reader_host_rewrite_v1')
    .sort();
  if (
    !hex.test(gates.reject_reader_host_rewrite_v1!) ||
    expected.length !== 9 ||
    !expected.every((k) => hex.test(gates[k]!))
  )
    return false;
  const q = await pool.query(
    `SELECT f.proname AS name,
   encode(sha256(convert_to(f.prosrc,'UTF8')),'hex') AS hash,
   f.prosecdef AND f.prokind='f' AND f.proargdefaults IS NULL
    AND f.proconfig @> ARRAY['search_path=pg_catalog']
    AND NOT EXISTS (SELECT FROM unnest(f.proconfig) x WHERE x NOT IN ('search_path=pg_catalog','row_security=on'))
    AND NOT (r.rolcanlogin OR r.rolinherit OR r.rolsuper OR r.rolcreatedb OR r.rolcreaterole OR r.rolreplication OR r.rolbypassrls)
    AND NOT EXISTS(SELECT FROM pg_auth_members m WHERE m.member=r.oid OR m.roleid=r.oid)
    AND NOT EXISTS(SELECT FROM aclexplode(coalesce(f.proacl,acldefault('f',r.oid))) a
        WHERE a.grantee NOT IN (r.oid,current_user::regrole::oid))
    AND current_setting('row_security')='on' AND current_setting('session_replication_role')='origin'
    AND current_setting('transaction_isolation')='read committed'
    AND CASE WHEN f.proname='guard_reader_host_claim_v1' THEN
         NOT has_function_privilege(f.oid,'EXECUTE') AND r.rolname='strata_reader_host_definer_v1'
         AND EXISTS(SELECT FROM pg_trigger t WHERE t.tgrelid='private.strata_reader_provider_one_post_v1'::regclass
          AND t.tgname='reader_host_claim_v1' AND t.tgfoid=f.oid AND t.tgenabled='O'
          AND t.tgtype=19 AND t.tgqual IS NULL AND t.tgattr::text=(SELECT attnum::text FROM pg_attribute WHERE attrelid=t.tgrelid AND attname='outcome_unknown_at'))
        WHEN f.proname='guard_reader_host_consumption_v1' THEN
         NOT has_function_privilege(f.oid,'EXECUTE') AND r.rolname='strata_reader_host_definer_v1'
         AND f.provolatile='v' AND (SELECT count(*)=2 FROM pg_trigger t
           WHERE t.tgfoid=f.oid AND t.tgenabled='O' AND t.tgtype=19 AND t.tgqual IS NULL
           AND t.tgattr::text=(SELECT attnum::text FROM pg_attribute WHERE attrelid=t.tgrelid AND attname='consumed_at')
           AND (t.tgrelid,t.tgname) IN (
             ('private.strata_reader_probe_grants_v1'::regclass,'reader_probe_consumption_v1'::name),
             ('private.strata_reader_enrollment_grants_v1'::regclass,'reader_enrollment_consumption_v1'::name)))
        ELSE has_function_privilege(f.oid,'EXECUTE')
         AND (f.proname NOT LIKE 'read_reader_host_%' OR r.rolname='strata_reader_host_definer_v1') END
    AND (SELECT count(*)=4 AND bool_and(c.relrowsecurity AND c.relforcerowsecurity AND c.relowner<>current_user::regrole::oid
         AND (SELECT count(*)=2 FROM pg_trigger h JOIN pg_proc fn ON h.tgfoid=fn.oid
          WHERE h.tgrelid=c.oid AND h.tgenabled='O' AND h.tgqual IS NULL AND fn.pronamespace=c.relnamespace
           AND fn.proname='reject_reader_host_rewrite_v1' AND NOT fn.prosecdef AND fn.proconfig=ARRAY['search_path=pg_catalog']
           AND encode(sha256(convert_to(fn.prosrc,'UTF8')),'hex')=$2
           AND ((h.tgname='immutable_evidence' AND h.tgtype=27) OR (h.tgname='retain_evidence' AND h.tgtype=34)))
         AND NOT has_table_privilege(c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
         AND NOT has_any_column_privilege(c.oid,'SELECT,UPDATE,INSERT,REFERENCES'))
      FROM pg_class c WHERE c.relnamespace=f.pronamespace AND c.relname IN
       ('strata_reader_host_issuer_v1','strata_reader_host_intent_v1','strata_reader_host_association_v1','strata_reader_host_target_v1')) AS ok
  FROM pg_proc f JOIN pg_roles r ON r.oid=f.proowner
  WHERE f.pronamespace='private'::regnamespace AND f.proname=ANY($1::text[])
  ORDER BY f.proname COLLATE "C"`,
    [expected, gates.reject_reader_host_rewrite_v1],
  );
  return (
    q.rows.length === expected.length &&
    q.rows.every((r, i) => r.ok === true && r.name === expected[i] && gates[r.name] === r.hash)
  );
}

export async function providerBound(pool: Pool, plan: Plan, env: NodeJS.ProcessEnv, signal: AbortSignal) {
  signal.throwIfAborted();
  const q = await pool.query('SELECT * FROM private.read_reader_host_issuer_v1($1::text,$2::text)', [
    plan.issuerBinding,
    plan.releaseSha,
  ]);
  const r = q.rows[0];
  signal.throwIfAborted();
  if (
    q.rows.length !== 1 ||
    r.issuer_review_digest !== plan.issuerReviewDigest ||
    !(r.valid_until instanceof Date) ||
    !(r.valid_until.getTime() > Date.now()) ||
    !hex.test(r.provisioning_fingerprint) ||
    !hex.test(r.provisioning_id_digest)
  )
    return false;
  const id = value(env, 'KALSHI_PROVISIONING_API_KEY_ID', /^[a-zA-Z0-9-]{16,128}$/);
  if (sha(id) !== r.provisioning_id_digest) return false;
  const key = createPrivateKey((env.KALSHI_PROVISIONING_PRIVATE_KEY ?? '').replaceAll('\\n', '\n'));
  return (
    !signal.aborted &&
    key.asymmetricKeyType === 'rsa' &&
    (key.asymmetricKeyDetails?.modulusLength ?? 0) >= 2048 &&
    sha(createPublicKey(key).export({ format: 'der', type: 'spki' })) === r.provisioning_fingerprint &&
    r.valid_until.getTime() > Date.now()
  );
}

// Caller verifies the catalog before composition. Only the standalone entry
// point chooses the trusted plan, database and JWKS source for a deployment.
export async function startVerifiedHost(
  env: NodeJS.ProcessEnv,
  plan: Plan,
  pool: Pool,
  keys: import('jose').JWTVerifyGetKey,
) {
  const path = plan.root;
  const host = hostAuthority({ ...plan, pool });
  const secret = (k: string) => Buffer.from(value(env, k, hex), 'hex');
  return startHostedReader(env, {
    releaseSha: plan.releaseSha,
    providerIssuerBinding: plan.issuerBinding,
    supabaseUrl: plan.supabaseUrl,
    pool,
    host,
    ...host,
    expectedDbRole: role,
    jwks: keys,
    socketPath: join(path, 'reader.sock'),
    brokerDirectory: join(path, 'broker'),
    signerDirectory: join(path, 'keys'),
    stateIntegrityKey: secret('STRATA_READER_STATE_INTEGRITY_KEY'),
    encryptedVolumeMasterKey: secret('STRATA_READER_VOLUME_KEY'),
    verifyBoundProvisionerPreflight: (binding, release, signal) =>
      binding === plan.issuerBinding && release === plan.releaseSha
        ? providerBound(pool, plan, env, signal)
        : Promise.resolve(false),
  });
}

export async function mountPrivateReader(env: NodeJS.ProcessEnv, build: Identity, gates: Gates) {
  const plan = trustedPlan(env, build);
  const pool = new Pool(readerPoolConfig(plan, env));
  let handedOff = false;
  let stopped = false;
  let closeSocket: (() => Promise<unknown>) | undefined;
  let closing: Promise<void> | undefined;
  const close = async () => {
    if (!stopped) {
      stopped = true;
      await pool.end();
    }
  };
  const shutdown = () =>
    (closing ??= (async () => {
      try {
        await closeSocket?.();
      } finally {
        await close();
      }
    })());
  pool.on('error', () => {
    process.exitCode = 1;
    void shutdown().catch(() => {});
  });
  try {
    if (!(await checkHostCatalog(pool, gates))) return fail();
    const path = plan.root;
    const dir = await lstat(path);
    if (
      !dir.isDirectory() ||
      dir.uid !== process.getuid?.() ||
      (dir.mode & 0o077) !== 0 ||
      (await realpath(path)) !== path
    )
      return fail();
    const out = await startVerifiedHost(env, plan, pool, remoteJwks(plan.supabaseUrl));
    if (!out.ok) return fail();
    if (closing) {
      await out.close();
      return fail();
    }
    closeSocket = out.close;
    handedOff = true;
    return { close: shutdown };
  } finally {
    if (!handedOff) await close();
  }
}
