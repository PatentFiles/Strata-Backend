import { gapLocators } from '../readerGapRecovery';
import { Socket } from 'node:net';

const locationApi = process.cwd();
// Standalone integration fixture. Run from artifacts/api-server inside a
// no-egress sandbox with AF_UNIX, no credentials, and a fresh, private
// PG17 cluster per case at SCRATCH/pg started with -h '' -k . -p 48517.
// Only the synthetic HTTP client and verified reader may open reader.sock.
// Only the disposable custodian seeds approvals. The reader login has no source
// table access. Every outbound transport is a local fixture, including enrollment.
import { verifiedFixtureRelease } from './verifiedFixtureRelease';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { request } from 'node:http';
import { readFileSync } from 'node:fs';
import { mkdtemp, rm, realpath, lstat } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { checkHostCatalog, providerBound, startVerifiedHost } from '../trustedReaderHost';
import {
  constants,
  createHash,
  createPublicKey,
  generateKeyPairSync,
  randomBytes,
  randomUUID,
  verify,
} from 'node:crypto';
import { generateKeyPair, SignJWT } from 'jose';
import { Pool } from 'pg';
import { verifyNarrowConnection } from '../hostedReaderMain';

const hash = (s: string | Buffer) => createHash('sha256').update(s).digest('hex');
const role = 'strata_private_market_reader_runtime_v1',
  ticker = 'KXBTC15M-TESTX-00';
const reader = './src/direct-review/market-reader/';
const file = (path: string) => readFileSync(resolve(locationApi, path), 'utf8');
const api = '/trade-api/v2/api_keys',
  socket = '/trade-api/ws/v2';
const provisionId = 'synthetic-provision-demo',
  venueId = 'synthetic-reader-key-id';
const reply = (url: string, body: object, status = 200) =>
  Object.defineProperty(Response.json(body, { status }), 'url', { value: url });

test('private Unix owner action: exact reconciled session, one current grant and a single verified subscription pair', async (context) => {
  assert.equal(process.env.NODE_ENV, 'test');
  assert.equal(process.env.STRATA_OFFLINE_ORDERS_DISABLED, 'true');
  for (const key of [
    'LIVE_EXECUTION_ENABLED',
    'V13_PRODUCTION_EXECUTION_ENABLED',
    'FORWARD_TEST_PRODUCTION_WORKER_ENABLED',
  ])
    assert.equal(process.env[key], 'false');
  assert.equal(process.env.DATABASE_URL, undefined);
  assert.equal(process.env.V13_DISPOSABLE_DATABASE_URL, undefined);
  assert.equal(process.env.KALSHI_PROVISIONING_PRIVATE_KEY, undefined);
  assert.equal(process.env.KALSHI_PROVISIONING_API_KEY_ID, undefined);
  const apiRoot = process.cwd();
  const releaseSha = verifiedFixtureRelease();
  const scenario = process.env.FIXTURE_PAIR_CASE;
  assert.ok(scenario && ['approved', 'revoked', 'restart', 'gap', 'gap-inventory', 'gap-revoked', 'gap-restart', 'gap-ack', 'gap-repeat', 'gap-late', 'gap-terminal', 'gap-inflight', 'gap-preapproved', 'gap-stale', 'gap-malformed', 'gap-regressed', 'gap-clock', 'gap-foreign', 'gap-predecessor', 'gap-wrong', 'gap-expired-after-close'].includes(scenario));
  const recovery = scenario.startsWith('gap');
  // Advance only the fixture wall clock after the recovered book is complete.
  // Keep real elapsed time, all stream deadlines and database clocks intact.
  let ageAfterClose = 0;
  if (scenario === 'gap-expired-after-close') {
    const wallClock = Date.now;
    context.mock.method(Date, 'now', () => wallClock() + ageAfterClose);
  }
  const root = process.env.SCRATCH;
  assert.ok(root && root === (await realpath(root)));
  for (const path of [root, join(root, 'pg')]) {
    const dir = await lstat(path);
    assert.ok(dir.isDirectory() && dir.uid === process.getuid?.() && (dir.mode & 0o077) === 0);
  }
  const dir = await realpath(await mkdtemp(join(root, 'reader-')));
  process.chdir(dir);
  const socketPath = 'reader.sock',
    localDb = resolve(dir, '../pg'),
    pgPath = '../pg/.s.PGSQL.48517';
  // Use a relative Unix path in this process only to stay under Darwin sun_path's length.
  const stream = () => {
    const s = new Socket(),
      connect = s.connect.bind(s);
    s.connect = ((name: string, host: undefined) => {
      assert.equal(host, undefined);
      assert.equal(name, localDb + '/.s.PGSQL.48517');
      assert.equal(resolve(pgPath), name);
      return connect({ path: pgPath });
    }) as typeof s.connect;
    return s;
  };
  const unix = { host: localDb, port: 48517, ssl: false, stream, connectionTimeoutMillis: 1500 };
  const database = 'v13_disposable_610';
  const init = new Pool({ ...unix, user: 'v13_test', database: 'postgres', max: 1 });
  try {
    assert.deepEqual(
      (
        await init.query(
          "select inet_server_addr() is null as unix, current_setting('listen_addresses')='' as tcp_off, current_setting('server_version_num')::integer / 10000 as major",
        )
      ).rows,
      [{ unix: true, tcp_off: true, major: 17 }],
    );
    assert.deepEqual(
      (
        await init.query(
          "select current_user as me, session_user as login, not exists(select from pg_database where datname not in ('template0','template1','postgres')) as fresh",
        )
      ).rows,
      [{ me: 'v13_test', login: 'v13_test', fresh: true }],
    );
    await init.query('CREATE DATABASE v13_disposable_610');
  } finally {
    await init.end();
  }
  const cust = new Pool({ ...unix, database, user: 'v13_test', max: 1 });
  const pool = new Pool({
    ...unix,
    database,
    user: role,
    max: 3,
    options: '-c search_path=pg_catalog -c row_security=on',
  });
  const q = (sql: string, args?: unknown[]) => cust.query(sql, args);
  const issuerBinding = hash(randomUUID()),
    issuerReviewDigest = hash(randomUUID());
  const subaccount = 1,
    order = hash(randomUUID()),
    owner = randomUUID(),
    session = randomUUID();
  const account = 'strata-account-' + hash(randomUUID()).slice(0, 24),
    ref = hash(JSON.stringify([owner, account]));
  const origin = 'https://' + 'x'.repeat(20) + '.supabase.co',
    sessionDigest = hash(JSON.stringify([owner, origin + '/auth/v1', session]));
  const financial = randomUUID(),
    provider = randomUUID(),
    expires = new Date(Date.now() + 90000);
  const provision = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const { publicKey, privateKey } = await generateKeyPair('ES256');
  const access = (subject = owner, sid = session, aal = 'aal2') =>
    new SignJWT({ session_id: sid, role: 'authenticated', aal })
      .setProtectedHeader({ alg: 'ES256' })
      .setIssuer(origin + '/auth/v1')
      .setAudience('authenticated')
      .setSubject(subject)
      .setExpirationTime('120s')
      .sign(privateKey);
  const auth = await access(),
    other = await access(randomUUID()),
    wrongSession = await access(owner, randomUUID());
  const intent = hash(randomUUID()),
    review = hash(randomUUID()),
    target = hash(randomUUID());
  const openMs = Math.floor(Date.now() / 1000) * 1000 - 60_000,
    closeMs = openMs + 900_000;
  let service: { close: () => Promise<unknown> } | null = null;
  let observedDurableClaim = false;
  let publicPem = '',
    fingerprint = '',
    posts = 0,
    reads = 0,
    pairs = 0,
    closed = 0;
  const subscriptions: unknown[] = [];
  const call = (route: string, token = auth, body = { id: ref, ticker }) =>
    new Promise<[number, Record<string, unknown>]>((ok, bad) => {
      const req = request(
        {
          socketPath,
          path: '/reader/' + route,
          method: 'POST',
          agent: false,
          headers: { 'Content-Type': 'application/json', authorization: 'Bearer ' + token },
        },
        (res) => {
          const chunks: Buffer[] = [];
          res.on('data', (d) => chunks.push(d));
          res.on('end', () => {
            try {
              ok([res.statusCode!, JSON.parse(Buffer.concat(chunks).toString())]);
            } catch (err) {
              bad(err);
            }
          });
        },
      );
      req.on('error', bad);
      req.setTimeout(4500, () => req.destroy(Error('reader fixture request timed out')));
      req.end(JSON.stringify(body));
    });
  async function denied(route: string, token = auth) {
    const [status, body] = await call(route, token);
    assert.ok([403, 409].includes(status), route + ' unexpectedly returned ' + status);
    assert.deepEqual(body, { ok: false });
  }
  function signature(headers: Headers, method: 'GET' | 'POST', path: string) {
    const stamp = headers.get('kalshi-access-timestamp');
    assert.ok(stamp && /^\d{13}$/.test(stamp));
    assert.ok(headers.get('kalshi-access-key') === (method === 'POST' ? provisionId : venueId));
    const proof = Buffer.from(headers.get('kalshi-access-signature') ?? '', 'base64');
    assert.equal(
      verify(
        'sha256',
        Buffer.from(stamp + method + path),
        {
          key: method === 'POST' ? provision.publicKey : createPublicKey(publicPem),
          padding: constants.RSA_PKCS1_PSS_PADDING,
          saltLength: 32,
        },
        proof,
      ),
      true,
    );
  }
  const registration: typeof fetch = async (url, init) => {
    posts++;
    assert.equal(url, 'https://external-api.kalshi.com' + api);
    assert.equal(init?.method, 'POST');
    assert.equal(init?.redirect, 'error');
    signature(new Headers(init.headers), 'POST', api);
    assert.equal(typeof init.body, 'string');
    const body = JSON.parse(String(init.body));
    publicPem = body.public_key;
    assert.deepEqual(body, {
      name: 'strata-reader-' + ref.slice(0, 24),
      public_key: publicPem,
      scopes: ['read'],
      subaccount,
    });
    assert.equal(hash(publicPem), fingerprint);
    const claim = await q(
      'SELECT outcome_unknown_at IS NOT NULL AS consumed FROM private.strata_reader_provider_one_post_v1 WHERE request_ref=$1 AND key_fingerprint=$2',
      [ref, fingerprint],
    );
    assert.deepEqual(claim.rows, [{ consumed: true }]);
    observedDurableClaim = true;
    return reply(String(url), { api_key_id: venueId }, 201);
  };
  const inventory: typeof fetch = async (url, init) => {
    reads++;
    assert.equal(url, 'https://api.elections.kalshi.com' + api);
    assert.equal(init?.method, 'GET');
    assert.equal(init?.redirect, 'error');
    signature(new Headers(init.headers), 'GET', api);
    if (scenario==='gap-inventory' && reads===3) return reply(String(url), { api_keys: [] });
    return reply(String(url), {
      api_keys: [{ key_type: 'rsa', api_key_id: venueId, subaccount, scopes: ['read'] }],
    });
  };
  const feed = (url: string, headers: Readonly<Record<string, string>>) => {
    pairs++;
    assert.equal(url, 'wss://api.elections.kalshi.com' + socket);
    signature(new Headers(headers), 'GET', socket);
    const events = new EventTarget();
    const emit = (f: object) =>
      events.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(f) }));
    queueMicrotask(() => {
      events.dispatchEvent(new Event('open'));
      emit({ type: 'subscribed', id: 1, msg: { channel: 'market_lifecycle_v2', sid: 11 } });
      emit({ type: 'subscribed', id: 2, msg: { channel: 'orderbook_delta', sid: 12 } });
      if (pairs===2 && scenario==='gap-ack') return;
      if (pairs===2 && scenario==='gap-inflight')
        void q('UPDATE private.strata_reader_recovery_review_v1 SET revoked_at=clock_timestamp()');
      const at = Date.now();
      emit({
        type: 'market_lifecycle_v2',
        sid: 11,
        seq: 1,
        sending_ts_ms: at - 8,
        msg: {
          market_ticker: ticker,
          exchange_index: 2,
          event_type: scenario==='gap-terminal' ? 'deactivated' : 'activated',
          open_ts: openMs / 1000,
          close_ts: closeMs / 1000,
          floor_strike: 25000,
          strike_type: 'greater_or_equal',
        },
      });
      emit({
        type: 'orderbook_snapshot',
        sid: 12,
        seq: 10,
        sending_ts_ms: at - 6,
        msg: {
          market_ticker: ticker,
          clock: 1,
          yes_dollars_fp: [['0.4700', '30.00']],
          no_dollars_fp: [['0.4800', '30.00']],
        },
      });
      emit({
        type: 'orderbook_delta',
        sid: 12,
        seq: scenario==='gap-regressed' ? 9 : recovery && (pairs===1 || scenario==='gap-repeat') ? 12 : 11,
        sending_ts_ms: at - 2,
        msg: {
          market_ticker: ticker,
          clock: scenario==='gap-clock' ? 0 : 2,
          ...(scenario==='gap-foreign' ? {exchange_index:3} : {}),
          ts_ms: at - (scenario==='gap-stale'?5001:2),
          side: 'no',
          price_dollars: '0.4800',
          delta_fp: scenario==='gap-malformed'?'1.005':'1.00',
        },
      });
    });
    return Object.assign(events, {
      send: (s: string) => subscriptions.push(JSON.parse(s)),
      close: () => {
        closed++;
        if (closed === 2 && scenario === 'gap-expired-after-close') ageAfterClose = 5001;
      },
    }) as unknown as WebSocket;
  };
  const volumeMasterKey = randomBytes(32),
    integrityKey = randomBytes(32);
  const authEnv = {
    KALSHI_PROVISIONING_API_KEY_ID: provisionId,
    KALSHI_PROVISIONING_PRIVATE_KEY: provision.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
  };
  const plan = { root: dir, releaseSha, issuerBinding, subaccount, issuerReviewDigest, supabaseUrl: origin };
  const start = (buildSha: string, pair = true) =>
    startVerifiedHost(
      {
        ...(pair
          ? {
              STRATA_READER_VERIFIED_PAIR_ENABLED: 'true',
              ...(recovery ? {STRATA_READER_GAP_RECOVERY_ENABLED: 'true'} : {}),
              RAILWAY_VOLUME_MOUNT_PATH: dir,
              RAILWAY_GIT_COMMIT_SHA: buildSha,
            }
          : {}),
        STRATA_HOSTED_MARKET_READER_MODE: 'private-market-reader-hosted-v1',
        STRATA_READER_PRIVATE_SERVICE: 'isolated-reader',
        LIVE_EXECUTION_ENABLED: 'false',
        V13_PRODUCTION_EXECUTION_ENABLED: 'false',
        FORWARD_TEST_PRODUCTION_WORKER_ENABLED: 'false',
        STRATA_PRIVATE_READER_PROVIDER_ENROLLMENT: 'explicit-owner-read-only-v1',
        STRATA_READER_STATE_INTEGRITY_KEY: integrityKey.toString('hex'),
        STRATA_READER_VOLUME_KEY: volumeMasterKey.toString('hex'),
        ...authEnv,
      },
      { ...plan, root: '.', releaseSha: buildSha },
      pool,
      async () => publicKey,
    );
  const mount = async (pair = true) => {
    const svc = await start(releaseSha, pair);
    assert.ok(svc.ok);
    return svc;
  };
  // Never delegate to the native transport. The child socket fence also remains in place.
  const fetchDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'fetch')!;
  const socketDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'WebSocket')!;
  const transport: typeof fetch = (url, init) =>
    init?.method === 'POST' ? registration(url, init) : inventory(url, init);
  try {
    Object.defineProperty(globalThis, 'fetch', { ...fetchDescriptor, value: transport });
    Object.defineProperty(globalThis, 'WebSocket', {
      configurable: true,
      value: function (url: string, o: { headers: Record<string, string> }) {
        return feed(url, o.headers);
      },
    });
    await q('create role anon; create role authenticated; create role service_role;');
    await q(file('src/lib/strata/fixtures/ownerUnknownRecoveryPlatform.sql'));
    for (const m of [
      '0000_reviewed_release_schema',
      '0004_c52_entry_policy_and_configured_stake',
      '0009_v13_user_scoped_execution',
    ])
      await q(file('../../lib/db/drizzle/' + m + '.sql'));
    await q('ALTER TABLE public.v13_production_account ENABLE ROW LEVEL SECURITY');
    await q(file('../../lib/db/drizzle/0012_kalshi_connection_credentials.sql'));
    for (const name of [
      'reader-probe-grants',
      'providerOnePost',
      'restrictedReaderProbeGate',
      'restrictedEnrollAndPostGates',
      'restrictedProviderReadGuard',
    ])
      await q(file(reader + name + '.review-only.sql'));
    await q(file(reader + 'fixtures/readerScopeRls.disposable.sql'));
    await q(file(reader + 'restrictedHostEvidence.review-only.sql'));
    if(recovery) {
      await assert.rejects(start(releaseSha));
      await q(file(reader + 'readerGapRecovery.review-only.sql'));
      await assert.rejects(pool.query('SELECT * FROM private.strata_reader_recovery_event_v1'),{code:'42501'});
      await assert.rejects(pool.query('INSERT INTO private.strata_reader_recovery_event_v1 DEFAULT VALUES'),{code:'42501'});
      await assert.rejects(pool.query('INSERT INTO private.strata_reader_recovery_review_v1 DEFAULT VALUES'),{code:'42501'});
      await assert.rejects(pool.query('SELECT * FROM private.strata_reader_recovery_review_v1'),{code:'42501'});
      await assert.rejects(pool.query('SELECT * FROM private.strata_reader_recovery_claim_v1'),{code:'42501'});
    }
    assert.equal(await verifyNarrowConnection(pool, role), true);
    const { reviewedHostBodies } = await import(
      pathToFileURL(resolve(apiRoot, 'scripts/reader-host-pins.mjs')).href
    );
    const gates: Record<string, string> = reviewedHostBodies(resolve(apiRoot, reader));
    assert.equal(Object.keys(gates).length, 10);
    assert.equal(await checkHostCatalog(pool, gates), true);
    await q('INSERT INTO auth.users(id) VALUES($1)', [owner]);
    await q("INSERT INTO public.financial_accounts(id,user_id,provider) VALUES($1,$2,'kalshi')", [
      financial,
      owner,
    ]);
    await q('INSERT INTO private.provider_connections(id,financial_account_id) VALUES ($1,$2)', [
      provider,
      financial,
    ]);
    await q(
      `WITH v AS (INSERT INTO vault.secrets DEFAULT VALUES RETURNING id)
    INSERT INTO private.kalshi_connection_credentials(owner_user_id,financial_account_id,provider_connection_id,role,vault_secret_id,key_fingerprint,verified_at,verification_reason)
    SELECT $1,$2,$3,'restricted_execution',id,$4,now()-interval '5s','credential_verified' FROM v`,
      [owner, financial, provider, order],
    );
    await q(
      `INSERT INTO public.v13_production_account(id,owner_user_id,kalshi_connection_id,subaccount,exchange_index,key_fingerprint,cash_micros,initial_cash_micros)
    VALUES($1,$2,$3,1,2,$4,0,0)`,
      [account, owner, financial, order],
    );
    const seed = (grant: 'enrollment' | 'probe') =>
      q(
        'INSERT INTO private.strata_reader_' +
          grant +
          '_grants_v1 VALUES($1,$2,$3,$4,$5,$6,1,2,$7,$8,true,$9)',
        [
          ref,
          owner,
          account,
          sessionDigest,
          releaseSha,
          ticker,
          order,
          'KALSHI_MARKET_READER_' + grant.toUpperCase(),
          expires,
        ],
      );
    await seed('enrollment');
    await q(
      `INSERT INTO private.strata_reader_host_issuer_v1
   (issuer_binding,release_sha,issuer_review_digest,provisioning_fingerprint,provisioning_id_digest,reviewed_at,valid_until)
   VALUES($1,$2,$3,$4,$5,clock_timestamp(),$6)`,
      [
        issuerBinding,
        releaseSha,
        issuerReviewDigest,
        hash(provision.publicKey.export({ type: 'spki', format: 'der' })),
        hash(provisionId),
        expires,
      ],
    );
    await assert.rejects(pool.query('SELECT * FROM private.strata_reader_host_intent_v1'), { code: '42501' });

    const check = (p = plan, e = authEnv) => providerBound(pool, p, e, AbortSignal.timeout(1500));
    assert.equal(await check(), true);
    service = await mount(false);
    const invoke = (token = auth, body = '', suffix = '', operation = 'verify') =>
      new Promise<{ status: number; body: unknown }>((ok, bad) => {
        const req = request(
          {
            socketPath,
            path: '/reader/'+operation+'-current-pair' + suffix,
            method: 'POST',
            agent: false,
            headers: {
              ...(token ? { authorization: 'Bearer ' + token } : {}),
              'content-length': String(Buffer.byteLength(body)),
            },
          },
          (res) => {
            const chunks: Buffer[] = [];
            res.on('data', (b) => chunks.push(b));
            res.on('end', () => {
              try {
                assert.equal(res.headers['cache-control']?.includes('no-store'), true);
                assert.equal(res.headers.location, undefined);
                assert.equal(res.headers['set-cookie'], undefined);
                ok({ status: res.statusCode!, body: JSON.parse(Buffer.concat(chunks).toString()) });
              } catch (error) {
                bad(error);
              }
            });
          },
        );
        req.on('error', bad);
        req.setTimeout(4500, () => req.destroy(Error('fixture_response_missing')));
        req.end(body);
      });
    const refused = { status: 403, body: { ok: false } };
    assert.deepEqual(await invoke(), { status: 404, body: { ok: false } });
    const recover = (token=auth, body='', suffix='') => invoke(token,body,suffix,'recover');
    assert.equal((await recover()).status,404);
    const [status, stage] = await call('stage');
    assert.equal(status, 200);
    assert.ok(typeof stage.publicFingerprint === 'string' && /^[a-f0-9]{64}$/.test(stage.publicFingerprint));
    fingerprint = stage.publicFingerprint;
    assert.deepEqual(stage, { ok: true, publicFingerprint: fingerprint, executionAuthority: 'NONE' });
    assert.notEqual(fingerprint, order);
    // Only the fixture custodian can bind reviewed class terms. They are
    // absent from the owner HTTP body, including on the final probe.
    const reviewedIntent = (signalClass: string, ticks: number, start = openMs) =>
      q(
        `INSERT INTO private.strata_reader_host_intent_v1
    (request_ref,issuer_binding,release_sha,owner_id,account_id,session_digest,ticker,subaccount,exchange_index,order_fingerprint,public_fingerprint,intent_digest,reviewed_at,valid_until,
     signal_class,parameter_hash,open_ms,close_ms,strike,side,limit_ticks,contracts)
     VALUES($1,$2,$3,$4,$5,$6,$7,1,2,$8,$9,$10,clock_timestamp(),$11,
       $12,'314e7b49f5cd9782175dbb88fb7a05bbf80bb4c5e1458d0d48a15348b35f6161',$13,$14,25000,'YES',$15,27)`,
        [
          ref,
          issuerBinding,
          releaseSha,
          owner,
          account,
          sessionDigest,
          ticker,
          order,
          fingerprint,
          intent,
          expires,
          signalClass,
          start,
          start + 900_000,
          ticks,
        ],
      );
    const unspent = async (table: 'enrollment' | 'probe') => {
      const state = await q(
        'SELECT consumed_at FROM private.strata_reader_' + table + '_grants_v1 WHERE reference=$1',
        [ref],
      );
      assert.deepEqual(state.rows, [{ consumed_at: null }]);
    };
    await reviewedIntent('SCOUT', 5200);
    await q('INSERT INTO private.strata_reader_provider_one_post_v1 VALUES($1,$2,$3,$4,$5,$6,$7,1,2,$8)', [
      ref,
      fingerprint,
      issuerBinding,
      owner,
      account,
      sessionDigest,
      releaseSha,
      expires,
    ]);
    assert.deepEqual(await call('enroll'), [
      202,
      { ok: true, registrationVerified: false, reconcileOnly: true },
    ]);
    assert.equal(posts, 1);
    assert.ok(observedDurableClaim);
    // A create receipt and a local verified file alone can never approve registration.
    await service.close();
    service = await mount();
    await q(
      `INSERT INTO private.strata_reader_host_association_v1
    (request_ref,intent_digest,public_fingerprint,venue_key_ref,review_digest,reviewed_at,valid_until)
    VALUES($1,$2,$3,$4,$5,clock_timestamp(),$6)`,
      [ref, intent, fingerprint, venueId, review, expires],
    );
    assert.deepEqual(await call('reconcile'), [
      200,
      { ok: true, registrationVerified: true, executionAuthority: 'NONE' },
    ]);
    assert.deepEqual([posts, reads, pairs, closed], [1, 1, 0, 0]); // reconcile never starts a probe
    assert.deepEqual(await invoke(), refused);
    assert.deepEqual((await q('SELECT count(*)::int n FROM private.strata_reader_probe_grants_v1')).rows, [
      { n: 0 },
    ]);
    await seed('probe');
    assert.deepEqual(await invoke(), refused);
    await unspent('probe');
    const reviewedTarget = (ticks: number) =>
      q(
        `INSERT INTO private.strata_reader_host_target_v1
   (request_ref,intent_digest,review_digest,ticker,exchange_index,open_ms,close_ms,strike,side,limit_ticks,contracts,target_digest,reviewed_at,valid_until)
   VALUES($1,$2,$3,$4,2,$5,$6,25000,'YES',$9,27,$7,clock_timestamp(),$8)`,
        [ref, intent, review, ticker, openMs, closeMs, target, expires, ticks],
      );
    await reviewedTarget(5200);
    await unspent('probe');
    assert.deepEqual(await invoke(''), refused);
    assert.equal((await invoke(await access(owner, session, 'aal1'))).status, 401);
    assert.deepEqual(await invoke(auth, JSON.stringify({ ticker })), refused);
    assert.deepEqual(await invoke(auth, '', '?ticker=untrusted'), refused);
    assert.deepEqual(await invoke(other), refused);
    assert.deepEqual(await invoke(wrongSession), refused);
    await unspent('probe');
    assert.deepEqual([posts, reads, pairs, closed], [1, 1, 0, 0]);
    if (scenario === 'revoked' || scenario === 'restart') {
      if (scenario === 'revoked') {
        const r = await q(
          'UPDATE private.strata_reader_probe_grants_v1 SET revoked_at=clock_timestamp() WHERE reference=$1 AND consumed_at IS NULL',
          [ref],
        );
        assert.equal(r.rowCount, 1);
      } else {
        await service.close();
        service = await mount();
      }
      assert.deepEqual(await invoke(), refused);
      await unspent('probe');
      assert.deepEqual([posts, reads, pairs, closed], [1, 1, 0, 0]);
      assert.equal((await q('SELECT count(*)::int n FROM public.v13_production_intent')).rows[0].n, 0);
      console.log(
        'PAIR_REFUSED',
        JSON.stringify({
          scenario,
          refusal: 403,
          unspent: true,
          pairs,
          intents: 0,
          executionAuthority: 'NONE',
        }),
      );
      return;
    }
    if (recovery) {
      assert.deepEqual(await recover(),refused);
      if (scenario==='gap-preapproved')await q('BEGIN');
      assert.deepEqual(await invoke(),refused);
      assert.deepEqual([posts,reads,pairs,closed],[1,2,1,1]);
      const spent = async () => (await q('SELECT consumed_at::text AS t FROM private.strata_reader_probe_grants_v1 WHERE reference=$1',[ref])).rows[0].t;
      const original = await spent();
      assert.ok(original);
      assert.deepEqual(await invoke(),refused);
      assert.deepEqual(await recover(),refused); // no review yet
      assert.deepEqual([posts,reads,pairs,closed],[1,2,1,1]);
      const claims = async () => (await q('SELECT count(*)::int AS n FROM private.strata_reader_recovery_claim_v1')).rows[0].n;
      assert.equal(await claims(),0);
      const row = (await pool.query(
        'SELECT revision FROM private.read_reader_reconciliation_guard_v1($1,$2,$3,$4,$5,$6,$7)',
        [ref,owner,sessionDigest,releaseSha,ticker,issuerBinding,expires])).rows[0];
      const receipt=hash(randomUUID());
      const event=(await q(`SELECT event_id,observed_at>spent_at AS after,pg_xact_status(event_xid) AS old
        FROM private.strata_reader_recovery_event_v1 WHERE request_ref=$1`,[ref])).rows;
      const marked=!['gap-clock','gap-stale','gap-terminal','gap-foreign','gap-regressed','gap-malformed'].includes(scenario);
      assert.equal(event.length,marked?1:0);
      const eventId:string=event[0]?.event_id ?? randomUUID();
      const approve=(id=eventId,reviewedAt:Date|null=null)=>q(`INSERT INTO private.strata_reader_recovery_review_v1
        (event_id,request_ref,target_digest,registration_revision,grant_digest,spent_at,reviewed_at,expires_at,purpose,orders_disabled)
        VALUES($1,$2,$3,$4,$5,$6::timestamptz,$7::timestamptz,clock_timestamp()+
          CASE WHEN $8::boolean THEN interval '10 milliseconds' ELSE interval '35 seconds' END,
          'KALSHI_MARKET_READER_GAP_RECOVERY',true)`,
        [id,ref,target,scenario==='gap-wrong'?hash(randomUUID()):row.revision,receipt,original,reviewedAt,scenario==='gap-late']);
      if(scenario==='gap-preapproved'){
        await assert.rejects(approve(),{code:'P0001'});
        await q('ROLLBACK');
      }
      await assert.rejects(approve(randomUUID()),{code:'P0001'});
      await assert.rejects(approve(eventId,new Date(Date.now()-1)),{code:'P0001'});
      await assert.rejects(approve(eventId,new Date(Date.now()+1)),{code:'P0001'});
      if(marked){
        assert.deepEqual(event[0],{event_id:eventId,after:true,old:'committed'});
        await assert.rejects(q('UPDATE private.strata_reader_recovery_event_v1 SET observed_at=clock_timestamp()'));
        await assert.rejects(q('DELETE FROM private.strata_reader_recovery_event_v1'));
        const repeated=await pool.query(`SELECT * FROM private.reader_gap_recovery_guard_v1(
          $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,NULL,NULL)`,
          [ref,owner,sessionDigest,releaseSha,ticker,issuerBinding,expires,fingerprint,row.revision,target]);
        assert.equal(repeated.rowCount,0);
      }
      if(!marked || scenario==='gap-wrong')await assert.rejects(approve(),{code:'P0001'});
      else if(scenario!=='gap-preapproved'){
        await approve();
        await assert.rejects(approve(),{code:'23505'});
        await assert.rejects(q('UPDATE private.strata_reader_recovery_review_v1 SET grant_digest=$1',[hash(randomUUID())]));
        await assert.rejects(q('DELETE FROM private.strata_reader_recovery_review_v1'));
        assert.deepEqual((await q(`SELECT r.reviewed_at>e.observed_at AS later,
          r.review_xid<>e.event_xid AS distinct_tx, pg_xact_status(r.review_xid) AS status
          FROM private.strata_reader_recovery_review_v1 r JOIN private.strata_reader_recovery_event_v1 e
          USING (request_ref,event_id)`)).rows,[{later:true,distinct_tx:true,status:'committed'}]);
      }
      if(scenario==='gap-restart'){await service.close(); service=await mount();}
      if(scenario==='gap-late')await new Promise(resolve=>setTimeout(resolve,25));
      if(scenario==='gap-revoked')await q('UPDATE private.strata_reader_recovery_review_v1 SET revoked_at=clock_timestamp()');
      if(scenario==='gap-predecessor')await q('UPDATE private.strata_reader_probe_grants_v1 SET revoked_at=clock_timestamp()');
      assert.equal((await recover('')).status,401);
      assert.equal((await recover(await access(owner,session,'aal1'))).status,401);
      assert.deepEqual(await recover(other),refused);
      assert.deepEqual(await recover(wrongSession),refused);
      assert.deepEqual(await recover(auth,'{}'),refused);
      assert.deepEqual(await recover(auth,'','?ticker=untrusted'),refused);
      assert.equal(await claims(),0);
      assert.deepEqual([posts,reads,pairs,closed],[1,2,1,1]);
      const t0=performance.now();
      const results=await Promise.all([recover(),recover()]);
      const elapsedMs=+(performance.now()-t0).toFixed(3);
      const statuses=results.map(r=>r.status).sort();
      const success=scenario==='gap';
      const claim=['gap','gap-repeat','gap-ack','gap-inventory','gap-inflight','gap-expired-after-close'].includes(scenario);
      const newPair=claim && scenario!=='gap-inventory';
      if (scenario === 'gap-expired-after-close') assert.equal(ageAfterClose, 5001);
      const claimCount=await claims();
      console.log('RECOVERY_OBSERVED', JSON.stringify({scenario,statuses,elapsedMs,posts,reads,pairs,closed,claimCount}));
      assert.deepEqual(statuses,success?[200,403]:[403,403]);
      if(success) {
        assert.deepEqual(results.find(r=>r.status===200)?.body,
          {ok:true,paired:true,observationsVerified:true,executionAuthority:'NONE'});
        assert.ok(elapsedMs<1500);
      }
      assert.equal(claimCount,claim?1:0);
      if(claim){
        const inspect=(id:string,token:string|null)=>pool.query(`SELECT * FROM private.reader_gap_recovery_guard_v1(
          $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
          [ref,owner,sessionDigest,releaseSha,ticker,issuerBinding,expires,fingerprint,row.revision,target,id,token]);
        assert.equal((await inspect(eventId,null)).rowCount,0);
        assert.equal((await inspect(randomUUID(),receipt)).rowCount,0);
        assert.equal((await inspect(eventId,hash(randomUUID()))).rowCount,0);
        assert.equal((await claims()),1);
      }
      assert.deepEqual(await recover(),refused);
      assert.deepEqual(await invoke(),refused);
      assert.equal(original,await spent());
      assert.deepEqual([posts,reads,pairs,closed],[1,claim?3:2,newPair?2:1,newPair?2:1]);
      assert.equal((await q('SELECT count(*)::int n FROM public.v13_production_intent')).rows[0].n,0);
      assert.equal((await q(`SELECT count(*)::int n FROM public.v13_production_account WHERE
         execution_enabled OR NOT kill_switch OR commissioned OR reserved_micros<>0 OR cash_micros<>0 OR revision<>0`)).rows[0].n,0);
      console.log('RECOVERY_CONFIRMED',JSON.stringify({scenario,originalGrantUnchanged:true,claims:claimCount,
        retries:0,orders:0,executionAuthority:'NONE'}));
      return;
    }
    assert.equal((await recover()).status,404);
    assert.equal(scenario, 'approved');
    const at = performance.now();
    const [one, two] = await Promise.all([invoke(), invoke()]);
    assert.deepEqual([one.status, two.status].sort(), [200, 403]);
    const result = one.status === 200 ? one : two;
    const elapsed = +(performance.now() - at).toFixed(3);
    const used = await q(
      'SELECT consumed_at IS NOT NULL AS used FROM private.strata_reader_probe_grants_v1 WHERE reference=$1',
      [ref],
    );
    console.log(
      'PAIR_OBSERVED',
      JSON.stringify({
        status: result.status,
        elapsedMs: elapsed,
        readOnlyClaimUsed: used.rows[0]?.used === true,
        posts,
        reads,
        pairs,
        closed,
      }),
    );
    assert.deepEqual(result, {
      status: 200,
      body: { ok: true, paired: true, observationsVerified: true, executionAuthority: 'NONE' },
    });
    assert.deepEqual(used.rows, [{ used: true }]);
    assert.ok(elapsed < 1500);
    assert.deepEqual([posts, reads, pairs, closed], [1, 2, 1, 1]);
    assert.deepEqual(await invoke(auth), refused); // cannot repeat
    await service.close();
    service = await mount();
    assert.deepEqual(await invoke(auth), refused); // no locator on restart
    const [deniedCode, deniedBody] = await call('verify-pair');
    assert.equal(deniedCode, 403);
    assert.deepEqual(deniedBody, { ok: false });
    assert.deepEqual([posts, reads, pairs, closed], [1, 2, 1, 1]);
    assert.deepEqual(subscriptions, [
      { id: 1, cmd: 'subscribe', params: { channels: ['market_lifecycle_v2'] } },
      { id: 2, cmd: 'subscribe', params: { channels: ['orderbook_delta'], market_ticker: ticker } },
    ]);
    assert.equal((await q('SELECT count(*)::int n FROM public.v13_production_intent')).rows[0].n, 0);
    assert.equal(
      (
        await q(`SELECT count(*)::int n FROM public.v13_production_account
   WHERE execution_enabled OR NOT kill_switch OR commissioned OR reserved_micros<>0 OR cash_micros<>0 OR revision<>0`)
      ).rows[0].n,
      0,
    );
    console.log(
      'PAIR_CONFIRMED',
      JSON.stringify({
        resolver: 'restricted-current',
        disabledByDefault: 404,
        missingGrant: 403,
        missingTarget: 403,
        missingAuth: 403,
        aal1: 401,
        nonemptyBody: 403,
        query: 403,
        parallel: [200, 403],
        otherOwner: 403,
        otherSession: 403,
        replay: 403,
        restartLocator: 403,
        unixOnly: true,
        dbMajor: 17,
        restrictedReader: true,
        paired: true,
        observationsVerified: true,
        oneClaim: true,
        afterRestart: deniedCode,
        subscriptions: subscriptions.length,
        intents: 0,
        enabledAccounts: 0,
        executionAuthority: 'NONE',
      }),
    );
  } finally {
    Object.defineProperty(globalThis, 'WebSocket', socketDescriptor);
    Object.defineProperty(globalThis, 'fetch', fetchDescriptor);
    await service?.close();
    await Promise.all([pool.end(), cust.end()]);
    process.chdir(apiRoot);
    await rm(dir, { recursive: true, force: true });
  }
});

test('ambiguous recovery locators reject both choices through the longer deadline',()=>{
  const gaps=gapLocators(), now=Date.now();
  const first={id:'id-a',ticker,revision:'v',fingerprint:'k',target:'t',
    eventId:'event',until:now+2000,sessionUntil:now+3000};
  const second={...first,id:'id-b',until:now+2500};
  gaps.remember('login',first);
  assert.equal(gaps.get('login'),first);
  gaps.remember('login',second);
  assert.equal(gaps.get('login'),undefined);
  assert.equal(gaps.take('login',first),false);
  assert.equal(gaps.take('login',second),false);
  gaps.remember('login',first);
  assert.equal(gaps.get('login'),undefined);
  gaps.clear();
  gaps.remember('login',second);
  assert.equal(gaps.get('login'),undefined);
});
