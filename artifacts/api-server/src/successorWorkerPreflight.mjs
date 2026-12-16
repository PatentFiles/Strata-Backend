// Railway pre-deploy only. The approved pins are arguments; no execution,
// credential, issuer or operator modules are loaded. No network except PG.
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import pg from 'pg';

const probes = [
  ['direct-native-worker-preflight', 'a4f80dfe37da2d7a30ace566d87cde26ea9e150d6b5568373641ba495fc7b756',
    'restricted_login registry_read_only issuer_pins registration_guards'],
  ['direct-run-worker-preflight', '6aa7aa864dd81d1384342915f4da7b0c52d1cafbfb11a899b6c41e1c23f18ed1',
    'worker_isolated issuer_scoped binding_guarded'],
  ['owner-maintenance-worker', '9340fad79c31abf1e21a565c151b5b4cd500deaf07d770410f95d4ea48f84286',
    'restricted limited decision_guards control_guards'],
  ['champion-v2-worker-preflight', '73c79c624efd8064ece982d8b4e8f20721a590b09b675fde4352bbc651894369',
    'worker_cannot_issue receipt_read_only policy_gate_pinned'],
  ['shared-worker-preflight', 'a83d9feed13a89eb2a589190f994c8766aad4a5dd2c25d869246ab8812cef9de',
    'restricted isolated writer_confined guards current_release release_sha tree_sha generation window_id']
];
const sha = value => typeof value === 'string' && /^[a-f0-9]{40}$/.test(value);
const uuid = value => typeof value === 'string' &&
  /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(value);
class Refusal extends Error {}
function requireCheck(ok, code) {
  if (!ok) throw new Refusal(code);
}

// The CLI supplies the real build manifest, platform environment and pins.
// This function does not attest the independence of either input.
export function releasePins(args, env, manifest) {
  const [mode, release, tree, bridge, window, disableGeneration, project, environment, service, host] = args;
  requireCheck(args.length === 10 && ['before-close','enrolled'].includes(mode) &&
    [release, tree, bridge].every(sha) && release !== bridge && [window, project, environment, service].every(uuid) &&
    /^[1-9][0-9]{0,18}$/.test(disableGeneration) && BigInt(disableGeneration) <= 9223372036854775805n &&
    /^db\.[a-z0-9]{20}\.supabase\.co$/.test(host), 'expected_scope');
  requireCheck(env.RAILWAY_GIT_REPO_OWNER?.toLowerCase() === 'patentfiles' &&
    env.RAILWAY_GIT_REPO_NAME?.toLowerCase() === 'strata-backend' && env.RAILWAY_GIT_BRANCH === 'main' &&
    env.RAILWAY_GIT_COMMIT_SHA === release && env.RAILWAY_PROJECT_ID === project &&
    env.RAILWAY_ENVIRONMENT_ID === environment && env.RAILWAY_SERVICE_ID === service &&
    uuid(env.RAILWAY_DEPLOYMENT_ID), 'provider_scope');
  requireCheck(manifest.version === 'STRATA_BUILD_V1' && manifest.provenance === 'git-at-build' &&
    manifest.revision === release && manifest.tree === tree && manifest.dirty === false &&
    manifest.executionAuthority === 'NONE' && /^[a-f0-9]{64}$/.test(manifest.sourceSha256), 'artifact');
  requireCheck(env.STRATA_RESTRICTED_RUNTIME_AUTH === 'true' && env.STRATA_SHARED_DRAIN_ENABLED === 'false' &&
    ['LIVE_EXECUTION_ENABLED','V13_PRODUCTION_EXECUTION_ENABLED','FORWARD_TEST_PRODUCTION_WORKER_ENABLED',
      'STRATA_AUTOMATIC_WITHDRAWALS_ENABLED','STRATA_OWNER_SELF_ACTIVATION_ENABLED'].every(k => env[k] === 'false') &&
    env.STRATA_SHARED_REACTIVATION_SHA === (mode === 'enrolled' ? release : undefined), 'stopped_mode');
  const generation = String(BigInt(disableGeneration) + (mode === 'enrolled' ? 2n : 0n));
  return Object.freeze({mode, release, tree, bridge, window, generation, host});
}

export function connectionOptions(pin, env) {
  let url;
  try { url = new URL(env.DATABASE_URL); } catch { throw new Refusal('direct_connection'); }
  requireCheck(['postgresql:', 'postgres:'].includes(url.protocol) &&
    url.hostname === pin.host && (!url.port || url.port === '5432') && url.pathname === '/postgres' &&
    url.username === 'strata_successor_' + pin.release && url.password && !url.hash &&
    url.search === '?sslmode=verify-full' && env.NODE_TLS_REJECT_UNAUTHORIZED !== '0', 'direct_connection');
  const ca = env.STRATA_DATABASE_CA_CERT;
  requireCheck(ca === undefined || (ca.includes('-----BEGIN CERTIFICATE-----') && ca.length <= 131072), 'tls_ca');
  return {host:pin.host, port:5432, user:url.username, database:'postgres', password:decodeURIComponent(url.password),
    ssl:{rejectUnauthorized:true, servername:pin.host, ...(ca ? {ca} : {})},
    connectionTimeoutMillis:5000, query_timeout:14000, options:'-c default_transaction_read_only=on',
    application_name:'strata_successor_preflight'};
}

function statement(name, digest) {
  const source = readFileSync(new URL('../../../docs/qualification/' + name + '.sql', import.meta.url), 'utf8')
    .replaceAll('\r\n', '\n');
  requireCheck(createHash('sha256').update(source).digest('hex') === digest, 'probe_hash');
  // Execute only the reviewed SELECT in our single, read-only snapshot.
  // The three wrapped probes include their own BEGIN and COMMIT/ROLLBACK.
  const sql = source.slice(source.indexOf('\nWITH ') + 1).replace(/;\s*(?:(?:COMMIT|ROLLBACK);\s*)?$/, '');
  requireCheck(sql.startsWith('WITH ') && !sql.includes(';'), 'probe_shape');
  return sql;
}

export async function inspectSession(client, pin) {
  const {release, tree, bridge, window, generation, mode} = pin;
  const enrolled = mode === 'enrolled';
  const checks = probes.slice(0, enrolled ? 5 : 4);
  const stream = client.connection?.stream;
  requireCheck(stream?.encrypted === true && stream.authorized === true, 'tls_session');
  await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
  try {
    await client.query("SET LOCAL search_path=pg_catalog; SET LOCAL lock_timeout='1200ms'; SET LOCAL statement_timeout='6s'");
    const result = await client.query(
      "SELECT session_user=current_user AND session_user=$1 AND current_database()='postgres' " +
      "AND current_setting('server_version_num')::int/10000=17 AND current_setting('role')='none' " +
      "AND current_setting('transaction_read_only')='on' AND current_setting('transaction_isolation')='repeatable read' " +
      "AND EXISTS(SELECT FROM pg_stat_ssl WHERE pid=pg_backend_pid() AND ssl) " +
      "AND EXISTS(SELECT FROM pg_roles r WHERE r.rolname=session_user AND r.rolcanlogin AND r.rolinherit " +
      "AND NOT(r.rolsuper OR r.rolcreaterole OR r.rolreplication OR r.rolcreatedb OR r.rolbypassrls) " +
      "AND (r.rolvaliduntil IS NULL OR r.rolvaliduntil>clock_timestamp()) " +
      "AND (SELECT count(*)=1 AND bool_and(m.roleid='strata_api_runtime'::regrole AND m.inherit_option " +
      "AND NOT m.admin_option AND NOT m.set_option) FROM pg_auth_members m WHERE m.member=r.oid)) AS ok",
      ['strata_successor_' + release]);
    requireCheck(result.rowCount === 1 && result.rows[0].ok === true, 'session');
    const w = await client.query(
      "SELECT w.window_id::text=$1 AND w.bridge_sha=$2 AND w.target_sha=$3 AND w.phase=$4 " +
      "AND s.generation::text=$5 AS ok FROM private.strata_maintenance_serial_v1 s CROSS JOIN " +
      "(SELECT * FROM private.strata_maintenance_window_v1 ORDER BY n DESC LIMIT 1) w WHERE s.singleton",
      [window, bridge, release, enrolled ? 'CLOSED' : 'PIN', generation]);
    requireCheck(w.rowCount === 1 && w.rows[0].ok === true, 'window');
    const expected = {control_guards:5, release_sha:release, tree_sha:tree, generation, window_id:window};
    for (const [name, digest, keys] of checks) {
      const r = await client.query(statement(name, digest));
      requireCheck(r.command === 'SELECT' && r.rowCount === 1 && r.fields.map(f => f.name).join(' ') === keys &&
        keys.split(' ').every(k => r.rows[0][k] === (Object.hasOwn(expected, k) ? expected[k] : true)), name);
    }
    return {mode, release, tree, window, generation, verified:checks.map(([name]) => name),
      enrollmentVerified:enrolled, executionAuthority:'NONE'};
  } finally {
    await client.query('ROLLBACK');
  }
}

async function run() {
  const env = process.env;
  const manifest = JSON.parse(readFileSync(new URL('../dist/build-manifest.json', import.meta.url), 'utf8'));
  const pin = releasePins(process.argv.slice(2), env, manifest);
  const client = new pg.Client(connectionOptions(pin, env));
  try {
    client.on('error', () => { process.exitCode = 1; });
    await client.connect();
    return {...await inspectSession(client, pin), sourceSha256:manifest.sourceSha256, deployment:env.RAILWAY_DEPLOYMENT_ID};
  } finally {
    await client.end();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  run().then(result => console.log(JSON.stringify(result))).catch(error => {
    // Only internal constants may be printed. Never surface a driver exception.
    console.error('successor_preflight_refused', error instanceof Refusal ? error.message : 'dependency');
    process.exitCode = 1;
  });
}
