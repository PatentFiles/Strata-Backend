// Local review only. Never accept a database URL, host, PG role, or socket from a caller.
import fs from 'node:fs';
import crypto from 'node:crypto';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { classify } from './catalog.mjs';
const flags = {
  NODE_ENV: 'test',
  STRATA_OFFLINE_ORDERS_DISABLED: 'true',
  LIVE_EXECUTION_ENABLED: 'false',
  V13_PRODUCTION_EXECUTION_ENABLED: 'false',
  FORWARD_TEST_PRODUCTION_WORKER_ENABLED: 'false',
};
const clean = () =>
  process.argv.length === 2 &&
  process.execArgv.length === 0 &&
  process.getuid?.() > 0 &&
  process.versions.node.split('.')[0] === '24' &&
  Object.entries(flags).every(([key, value]) => process.env[key] === value) &&
  Object.keys(process.env).every(
    (k) =>
      Object.hasOwn(flags, k) ||
      (process.platform === 'darwin' && k === '__CF_USER_TEXT_ENCODING') ||
      ['PATH', 'TMPDIR', 'TZ'].includes(k),
  );
if (!clean()) throw Error('requires_empty_disposable_environment');
const root = new URL('../../../../', import.meta.url);
const { Client } = createRequire(new URL('artifacts/api-server/package.json', root))('pg');
const here = (f) => new URL(f, import.meta.url);
const sql = (f) => fs.readFileSync(here(f), 'utf8');
// Two fixed local entry points, no additional arguments or environment flags.
const entry = fs.realpathSync(process.argv[1]);
const committedOnly = entry === fileURLToPath(here('check-committed-pg17.mjs'));
if (!committedOnly && entry !== fileURLToPath(import.meta.url)) throw Error('unknown_disposable_entry');
const disposable = fs.mkdtempSync(join(fs.realpathSync(tmpdir()), 'cr-'));
const data = join(disposable, 'data');
const run = (program, ...args) =>
  execFileSync(program, args, {
    timeout: 25000,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { PATH: process.env.PATH, HOME: disposable, LC_ALL: 'C', TZ: 'UTC' },
  });
let result;
try {
  assert(/^(?:\/private)?\/tmp\/cr-[a-zA-Z0-9_-]+$/.test(disposable));
  assert.equal(fs.statSync(disposable).mode & 0o777, 0o700);
  for (const bin of ['postgres', 'pg_ctl', 'initdb'])
    assert.match(run(bin, '--version'), /PostgreSQL\) 17\./);
  run(
    'initdb',
    '--no-sync',
    '--encoding=UTF8',
    '--locale=C',
    '-U',
    'v13_test',
    '--auth-local=trust',
    '--auth-host=reject',
    '-D',
    data,
  );
  const opts = "-c listen_addresses='' -c port=5432 -k " + disposable + ' -c unix_socket_permissions=0700';
  run('pg_ctl', '-D', data, '-o', opts, '-l', join(disposable, 'pg.log'), '-w', 'start');
  assert(fs.lstatSync(join(disposable, '.s.PGSQL.5432')).isSocket());
  result = await check(disposable);
} finally {
  if (fs.existsSync(join(data, 'postmaster.pid'))) run('pg_ctl', '-D', data, '-m', 'fast', '-w', 'stop');
  assert(!fs.existsSync(join(data, 'postmaster.pid')));
  fs.rmSync(disposable, { recursive: true, force: true });
}
console.log(JSON.stringify({ ...result, clusterStopped: true, executionAuthority: 'NONE', orders: 0 }));

async function catalogCases(admin) {
  const projection = sql('registry.sql');
  const observe = async (reason) => {
    const rows = (await admin.query(projection)).rows;
    assert.deepEqual(classify(rows), {
      reason,
      issuerReady: false,
      permissionRecorded: false,
      executionAuthority: 'NONE',
    });
  };
  await admin.query('BEGIN');
  try {
    await admin.query('CREATE SCHEMA private');
    await observe('missing_or_partial');
    await admin.query('CREATE TABLE private.strata_champion_flex_staged_receipt_v3(id bigint)');
    await observe('missing_or_partial');
    await admin.query(
      'CREATE TABLE private.strata_champion_flex_transition_v3(id bigint); CREATE TABLE private.strata_champion_flex_ready_v3(id bigint); CREATE TABLE private.strata_champion_flex_active_run_v3(fixture boolean)',
    );
    await observe('unverified');
    await admin.query(
      'ALTER TABLE private.strata_champion_flex_active_run_v3 ADD execution_authority boolean DEFAULT false NOT NULL CONSTRAINT flex_active_installed_inert CHECK(execution_authority IS FALSE)',
    );
    await observe('inert');
  } finally {
    await admin.query('ROLLBACK');
  }
}

async function check(path) {
  const db = 'v13_disposable_321',
    login = 'strata_direct_flex_run_service',
    writer = 'strata_champion_flex_run_issuer';
  const open = (user) =>
    new Client({
      host: path,
      database: db,
      user,
      connectionTimeoutMillis: 2000,
      query_timeout: 4500,
      statement_timeout: 3500,
    });
  const admin = open('v13_test'),
    observer = open(login),
    locker = open('v13_test');
  const uuid = () => crypto.randomUUID(),
    hash = () => crypto.randomBytes(32).toString('hex');
  const owner = uuid(),
    req = uuid(),
    session = hash(),
    rev = hash().slice(0, 40),
    slot = uuid();
  const binding = {
    mode: 'OWNER_ONLY',
    issuerRevision: rev,
    authIssuer: 'https://synthetic.invalid/auth/v1',
    serviceId: uuid(),
    projectId: uuid(),
    environmentId: uuid(),
    issuerSourceDigest: hash(),
  };
  const args = [owner, req, session, Date.now() + 90000, rev, binding, slot, null];
  const role = 'private.review_scope',
    sig = role + '(uuid,uuid,text,bigint,text,jsonb,uuid,text)';
  const fn = sql('locked-review-body.sql');
  assert(!/\b(INSERT|DELETE|GRANT|ALTER|CREATE|DROP|TRUNCATE|EXECUTE)\b/i.test(fn));
  const checks = [];
  const sleep = (n) => new Promise((r) => setTimeout(r, n));
  async function probe(a = args) {
    await observer.query('BEGIN ISOLATION LEVEL READ COMMITTED');
    try {
      await observer.query("SET LOCAL lock_timeout='1800ms'");
      const r = await observer.query('SELECT ' + role + '($1,$2,$3,$4,$5,$6,$7,$8) AS review', a);
      assert.equal(r.rows.length, 1);
      return r.rows[0].review;
    } finally {
      await observer.query('ROLLBACK');
    }
  }
  const fresh = () => admin.query('UPDATE public.v13_production_account SET reconciled_at=clock_timestamp()');
  async function deny(name, a) {
    assert.equal(await probe(a), null, name);
    checks.push(name);
  }
  async function test() {
    const dbSetup = new Client({
      host: path,
      database: 'postgres',
      user: 'v13_test',
      connectionTimeoutMillis: 2000,
    });
    await dbSetup.connect();
    try {
      const r = await dbSetup.query(
        "SELECT inet_server_addr() IS NULL AND current_setting('listen_addresses')='' AND current_user='v13_test' AND current_setting('server_version_num')::int/10000=17 AS ok",
      );
      assert(r.rows[0].ok);
      await dbSetup.query('CREATE DATABASE v13_disposable_321');
    } finally {
      await dbSetup.end();
    }
    await admin.connect();
    const scope = (
      await admin.query(
        "SELECT current_database()=$1 AND current_user='v13_test' AND inet_server_addr() IS NULL AND current_setting('listen_addresses')='' AND current_setting('server_version_num')::int/10000=17 AS ok",
        [db],
      )
    ).rows[0];
    assert.equal(scope.ok, true);
    if (!committedOnly) await catalogCases(admin);
    await admin.query(
      "CREATE TEMP TABLE seed AS SELECT $1::uuid AS owner,$2::uuid req,$3::text session,$4::text rev,$5::jsonb binding,$6::uuid slot,gen_random_uuid() model,gen_random_uuid() prior,gen_random_uuid() saved,'class-flex-v3-'||$4::text||'-'||repeat('d',64) policy,'standard-quadratic-0.07-v1'::text formula,'c326a69f596a11e8f8be2620402d39a8d4823920c21cc97c93a114d862699601'::text fee",
      [owner, req, session, rev, binding, slot],
    );
    await admin.query(sql('schema.fixture'));
    const committed = committedOnly ? await import('./committed-cases.mjs') : null;
    if (committed) await committed.realColumns(admin, root);
    await admin.query('UPDATE private.strata_durable_historical_baseline SET original_bytes=$1', [
      fs.readFileSync(new URL('attached_assets/0_kalshi-fee-schedule_1790474920034.pdf', root)),
    ]);
    const schemas = await admin.query(
      "SELECT schemaname,tablename FROM pg_catalog.pg_tables WHERE schemaname IN ('private','public')",
    );
    for (const { schemaname, tablename } of schemas.rows) {
      assert(/^[a-z0-9_]+$/.test(tablename));
      const table = schemaname + '.' + tablename;
      await admin.query('GRANT SELECT ON ' + table + ' TO ' + writer);
      if (!/historical_baseline|platform_|active_run/.test(table))
        await admin.query(
          'ALTER TABLE ' +
            table +
            ' ADD COLUMN lock_only boolean NOT NULL DEFAULT false CHECK(NOT lock_only);GRANT UPDATE(lock_only) ON ' +
            table +
            ' TO ' +
            writer,
        );
    }
    await admin.query(
      'CREATE FUNCTION ' +
        role +
        '(p_owner uuid,p_request uuid,p_session text,p_expiry bigint,p_release text,p_binding jsonb,p_custody uuid,p_expected text) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog SET row_security=on AS $locked$' +
        fn +
        '$locked$;ALTER FUNCTION ' +
        sig +
        ' OWNER TO ' +
        writer +
        ';REVOKE ALL ON FUNCTION ' +
        sig +
        ' FROM PUBLIC;GRANT EXECUTE ON FUNCTION ' +
        sig +
        ' TO ' +
        login,
    );
    await observer.connect();
    await locker.connect();
    if (committed)
      return committed.compare({ admin, observer, locker, open, args, probe, fresh, sleep, sql });
    await assert.rejects(
      observer.query('SELECT * FROM public.v13_production_account'),
      (e) => e.code === '42501',
    );
    checks.push('login_no_table_access');
    await assert.rejects(
      admin.query('SELECT ' + role + '($1,$2,$3,$4,$5,$6,$7,$8) AS r', args).then(({ rows }) => {
        if (rows[0].r === null) throw Error('admin_refused');
      }),
      /admin_refused/,
    );
    checks.push('wrong_role');
    await fresh();
    let read = await probe();
    assert(
      read &&
        read.cents === 2001 &&
        read.revision === 4 &&
        read.executionAuthority === false &&
        read.permissionRecorded === false &&
        read.expiresMs > Date.now(),
      'preview not bound',
    );
    checks.push('synthetic_scope_2001');
    let same = [...args];
    same[7] = read.previewDigest;
    assert.deepEqual(await probe(same), read);
    checks.push('same_digest_readback_only');
    for (const [i, value, name] of [
      [0, uuid(), 'owner'],
      [1, uuid(), 'request'],
      [2, hash(), 'session'],
      [3, Date.now() - 5, 'expired_session'],
      [4, 'a'.repeat(40), 'release'],
      [5, { ...binding, serviceId: uuid() }, 'provider'],
      [6, uuid(), 'custody'],
      [7, hash(), 'digest'],
    ]) {
      const m = [...args];
      m[i] = value;
      await deny(name, m);
    }
    const change = async (name, query, reset, params = args) => {
      await admin.query(query);
      await deny(name, params);
      await admin.query(reset);
    };
    await change(
      'stop',
      'UPDATE public.v13_production_account SET kill_switch=true',
      'UPDATE public.v13_production_account SET kill_switch=false',
    );
    await change(
      'pending',
      'UPDATE public.v13_production_account SET reserved_micros=1',
      'UPDATE public.v13_production_account SET reserved_micros=0',
    );
    await change(
      'same_cents_changed_revision',
      'UPDATE public.strata_configured_stake SET revision=6',
      'UPDATE public.strata_configured_stake SET revision=4',
    );
    await change(
      'replaced_lease_token',
      'UPDATE private.kalshi_account_worker_lease SET fencing_token=10',
      'UPDATE private.kalshi_account_worker_lease SET fencing_token=9',
      same,
    );
    await change(
      'revoked',
      'UPDATE private.strata_direct_review_custody_v1 SET revoked_at=clock_timestamp()',
      'UPDATE private.strata_direct_review_custody_v1 SET revoked_at=NULL',
    );
    await change(
      'changed_fee',
      'UPDATE private.strata_durable_owner_fee_state SET known_publication_change=true',
      'UPDATE private.strata_durable_owner_fee_state SET known_publication_change=false',
    );
    await change(
      'changed_account_credential',
      "UPDATE private.kalshi_account_worker_lease SET credential_fingerprint='changed'",
      "UPDATE private.kalshi_account_worker_lease SET credential_fingerprint=repeat('b',64)",
    );
    await change(
      'existing_run',
      'INSERT INTO private.strata_champion_flex_active_run_v3(request_id) SELECT req FROM seed',
      'DELETE FROM private.strata_champion_flex_active_run_v3',
    );
    await change(
      'wrong_cap',
      'UPDATE public.v13_live_money_policy SET max_entry_all_in_cents=1999',
      'UPDATE public.v13_live_money_policy SET max_entry_all_in_cents=2001',
    );
    await change(
      'mismatched_source',
      'UPDATE private.strata_durable_owner_fee_model SET genuine_source_verified=true',
      'UPDATE private.strata_durable_owner_fee_model SET genuine_source_verified=false',
    );
    await change(
      'preexpired',
      "UPDATE public.v13_production_account SET reconciled_at=clock_timestamp()-interval '5 seconds'",
      'UPDATE public.v13_production_account SET reconciled_at=clock_timestamp()',
    );
    await change(
      'future',
      "UPDATE public.v13_production_account SET reconciled_at=clock_timestamp()+interval '1 minute'",
      'UPDATE public.v13_production_account SET reconciled_at=clock_timestamp()',
    );
    await fresh();
    await deny('no_retimestamp', same);
    for (const t of [
      'public.strata_configured_stake',
      'private.strata_champion_flex_transition_v3',
      'private.strata_champion_flex_staged_receipt_v3',
      'private.strata_champion_flex_ready_v3',
    ])
      await admin.query(
        'UPDATE ' + t + ' SET ' + (t.startsWith('public.') ? 'configured_' : '') + 'stake_cents=2503',
      );
    await admin.query(
      'UPDATE public.v13_live_money_policy SET max_entry_stake_cents=2503,max_entry_all_in_cents=2503;UPDATE private.strata_owner_arm_attempt SET final_stake_cents=2503',
    );
    await fresh();
    assert.equal((await probe()).cents, 2503);
    checks.push('synthetic_scope_2503');
    const waits = {};
    for (const kind of ['cash', 'custody', 'session', 'ready']) {
      await admin.query(
        "UPDATE private.strata_direct_review_custody_v1 SET valid_until=clock_timestamp()+interval '90 seconds';UPDATE private.strata_owner_arm_attempt SET expires_at=clock_timestamp()+interval '90 seconds'",
      );
      await fresh();
      if (kind === 'cash')
        await admin.query(
          "UPDATE public.v13_production_account SET reconciled_at=clock_timestamp()-interval '4600 milliseconds'",
        );
      if (kind === 'custody')
        await admin.query(
          "UPDATE private.strata_direct_review_custody_v1 SET valid_until=clock_timestamp()+interval '400 milliseconds'",
        );
      if (kind === 'ready')
        await admin.query(
          "UPDATE private.strata_owner_arm_attempt SET expires_at=clock_timestamp()+interval '400 milliseconds'",
        );
      const a = [...args];
      if (kind === 'session') a[3] = Date.now() + 400;
      await locker.query('BEGIN;SELECT id FROM private.strata_direct_review_custody_v1 FOR UPDATE');
      const start = Date.now(),
        pending = probe(a);
      let blocked = false;
      for (let i = 0; i < 55; i++) {
        if (
          (
            await admin.query('SELECT $1::int=ANY(pg_blocking_pids($2)) AS yes', [
              locker.processID,
              observer.processID,
            ])
          ).rows[0].yes
        ) {
          blocked = true;
          break;
        }
        await sleep(4);
      }
      await sleep(450);
      await locker.query('ROLLBACK');
      assert.equal(await pending, null, kind);
      assert(blocked, 'no lock observed ' + kind);
      waits[kind] = Date.now() - start;
      checks.push('expiry_while_locked_' + kind);
    }
    assert.equal(
      (await admin.query('SELECT count(*)::int n FROM private.strata_champion_flex_active_run_v3')).rows[0].n,
      0,
    );
    assert.equal(checks.length, 30);
    return { scopeChecks: checks.length, catalogChecks: 4, checks, lockWaitMs: waits, storedPermissions: 0 };
  }
  try {
    return await test();
  } finally {
    await Promise.allSettled([locker.end(), observer.end(), admin.end()]);
  }
}
