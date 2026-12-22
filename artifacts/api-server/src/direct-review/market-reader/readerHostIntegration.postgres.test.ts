// Run with scripts/run-v13-disposable-postgres.mjs in the no-egress test job.
// Only the disposable custodian seeds approvals. The reader login has no source
// table access. Every outbound transport is a local fixture, including enrollment.
import { verifiedFixtureRelease } from './fixtures/verifiedFixtureRelease';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { request } from 'node:http';
import { readFileSync } from 'node:fs';
import { mkdtemp, rm, realpath } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { checkHostCatalog, providerBound, startVerifiedHost } from './trustedReaderHost';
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
import { verifyNarrowConnection } from './hostedReaderMain';

const hash = (s: string | Buffer) => createHash('sha256').update(s).digest('hex');
const role = 'strata_private_market_reader_runtime_v1',
  ticker = 'KXBTC15M-TESTX-00';
const reader = './src/direct-review/market-reader/';
const file = (path: string) => readFileSync(path, 'utf8');
const api = '/trade-api/v2/api_keys',
  socket = '/trade-api/ws/v2';
const provisionId = 'synthetic-provision-demo',
  venueId = 'synthetic-reader-key-id';
const reply = (url: string, body: object, status = 200) =>
  Object.defineProperty(Response.json(body, { status }), 'url', { value: url });

test('isolated reader host: owner staging, one unknown enrollment, independent association and a single paired probe across restart', async () => {
  const conn = process.env.V13_DISPOSABLE_DATABASE_URL;
  assert.ok(conn && /^postgresql:\/\/v13_test@127\.0\.0\.1:\d+\/v13_disposable_\d+$/.test(conn));
  assert.equal(process.env.NODE_ENV, 'test');
  assert.equal(process.env.DATABASE_URL, conn);
  for (const key of [
    'LIVE_EXECUTION_ENABLED',
    'V13_PRODUCTION_EXECUTION_ENABLED',
    'FORWARD_TEST_PRODUCTION_WORKER_ENABLED',
  ])
    assert.ok(!process.env[key] || process.env[key] === 'false');
  assert.ok(!process.env.KALSHI_PROVISIONING_PRIVATE_KEY && !process.env.KALSHI_PROVISIONING_API_KEY_ID);
  const native = new URL(conn);
  native.username = role;
  const cust = new Pool({ connectionString: conn, max: 1 });
  const pool = new Pool({
    connectionString: native.href,
    max: 3,
    options: '-c search_path=pg_catalog -c row_security=on',
  });
  const q = (sql: string, args?: unknown[]) => cust.query(sql, args);
  const dir = await realpath(await mkdtemp('/tmp/reader-int-')),
    socketPath = join(dir, 'reader.sock');
  const issuerBinding = hash(randomUUID()),
    releaseSha = verifiedFixtureRelease(),
    issuerReviewDigest = hash(randomUUID());
  const subaccount = 1,
    order = hash(randomUUID()),
    owner = randomUUID(),
    session = randomUUID();
  const account = 'strata-account-' + hash(randomUUID()).slice(0, 24),
    ref = hash(JSON.stringify([owner, account]));
  const origin = 'https://synthetic.invalid',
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
  let service: { close: () => Promise<void> } | null = null;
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
      const at = Date.now();
      emit({
        type: 'market_lifecycle_v2',
        sid: 11,
        seq: 1,
        sending_ts_ms: at - 8,
        msg: {
          market_ticker: ticker,
          exchange_index: 2,
          event_type: 'activated',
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
        seq: 11,
        sending_ts_ms: at - 2,
        msg: {
          market_ticker: ticker,
          clock: 2,
          ts_ms: at - 2,
          side: 'no',
          price_dollars: '0.4800',
          delta_fp: '1.00',
        },
      });
    });
    return Object.assign(events, {
      send: (s: string) => subscriptions.push(JSON.parse(s)),
      close: () => {
        closed++;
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
  const start = (buildSha: string) =>
    startVerifiedHost(
      {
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
      { ...plan, releaseSha: buildSha },
      pool,
      async () => publicKey,
    );
  const mount = async () => {
    const svc = await start(releaseSha);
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
    assert.equal(await verifyNarrowConnection(pool, role), true);
    const { reviewedHostBodies } = await import(pathToFileURL(resolve('scripts/reader-host-pins.mjs')).href);
    const gates: Record<string, string> = reviewedHostBodies(reader);
    assert.equal(Object.keys(gates).length, 10);
    assert.equal(await checkHostCatalog(pool, gates), true);
    assert.equal(
      await checkHostCatalog(pool, { ...gates, read_reader_host_evidence_v1: hash('unreviewed body') }),
      false,
    );
    await q('ALTER TABLE private.strata_reader_probe_grants_v1 DISABLE TRIGGER reader_probe_consumption_v1');
    assert.equal(await checkHostCatalog(pool, gates), false);
    await q('ALTER TABLE private.strata_reader_probe_grants_v1 ENABLE TRIGGER reader_probe_consumption_v1');
    assert.equal(await checkHostCatalog(pool, gates), true);
    const guard = 'private.read_reader_host_issuer_v1(text,text)';
    await q('GRANT EXECUTE ON FUNCTION ' + guard + ' TO PUBLIC');
    assert.equal(await checkHostCatalog(pool, gates), false);
    await q('REVOKE EXECUTE ON FUNCTION ' + guard + ' FROM PUBLIC');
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
    for (const grant of ['enrollment', 'probe'])
      await q(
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
    assert.equal(await check({ ...plan, issuerReviewDigest: hash('other review') }), false);
    assert.equal(await check({ ...plan, releaseSha: hash('old build').slice(0, 40) }), false);
    assert.equal(
      await check(plan, { ...authEnv, KALSHI_PROVISIONING_API_KEY_ID: 'other-synthetic-id' }),
      false,
    );
    const wrong = generateKeyPairSync('rsa', { modulusLength: 2048 });
    assert.equal(
      await check(plan, {
        ...authEnv,
        KALSHI_PROVISIONING_PRIVATE_KEY: wrong.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
      }),
      false,
    );
    const wrongBuild = await start(hash('stale release').slice(0, 40));
    assert.deepEqual(wrongBuild, { ok: false, reason: 'market_reader_provider_scope_preflight_required' });
    service = await mount();
    assert.equal((await call('stage', await access(owner, session, 'aal1')))[0], 401);
    await denied('stage', other);
    await denied('stage', wrongSession);
    const [status, stage] = await call('stage');
    assert.equal(status, 200);
    assert.ok(typeof stage.publicFingerprint === 'string' && /^[a-f0-9]{64}$/.test(stage.publicFingerprint));
    fingerprint = stage.publicFingerprint;
    assert.deepEqual(stage, { ok: true, publicFingerprint: fingerprint, executionAuthority: 'NONE' });
    assert.notEqual(fingerprint, order);
    await denied('enroll');
    assert.deepEqual([posts, reads, pairs], [0, 0, 0]);
    // Only the fixture custodian can bind reviewed class terms. They are
    // absent from the owner HTTP body, including on the final probe.
    const reviewedIntent = (signalClass: string, ticks: number, start = openMs) => q(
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
        expires, signalClass, start, start + 900_000, ticks,
      ],
    );
    const unspent = async (table: 'enrollment'|'probe') => {
      const state = await q('SELECT consumed_at FROM private.strata_reader_'+table+'_grants_v1 WHERE reference=$1',[ref]);
      assert.deepEqual(state.rows,[{consumed_at:null}]);
    };
    for (const [name, limit] of [['SCOUT',5201],['CONFIRM',5301],['UNKNOWN',4900]] as const) {
      await assert.rejects(reviewedIntent(name,limit),{code:'23514'});
      await denied('enroll');
      await unspent('enrollment');
    }
    await reviewedIntent('SCOUT',5200);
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
    // An in-flight withdrawal of issuer authority must leave this grant unspent.
    await q('BEGIN');
    try {
      await q('SELECT pg_advisory_xact_lock(hashtextextended($1,713542))',[issuerBinding]);
      await denied('enroll');
      await unspent('enrollment');
      assert.equal(posts,0);
    } finally { await q('ROLLBACK'); }
    await denied('enroll', other);
    await denied('enroll', wrongSession);
    assert.deepEqual(await call('enroll'), [
      202,
      { ok: true, registrationVerified: false, reconcileOnly: true },
    ]);
    assert.equal(posts, 1);
    assert.ok(observedDurableClaim);
    // A create receipt and a local verified file alone can never approve registration.
    await service.close();
    service = await mount();
    await denied('enroll');
    await denied('reconcile');
    await denied('verify-pair');
    assert.deepEqual([posts, reads, pairs], [1, 0, 0]);
    await q(
      `INSERT INTO private.strata_reader_host_association_v1
    (request_ref,intent_digest,public_fingerprint,venue_key_ref,review_digest,reviewed_at,valid_until)
    VALUES($1,$2,$3,$4,$5,clock_timestamp(),$6)`,
      [ref, intent, fingerprint, venueId, review, expires],
    );
    await denied('reconcile', other);
    assert.deepEqual(await call('reconcile'), [
      200,
      { ok: true, registrationVerified: true, executionAuthority: 'NONE' },
    ]);
    await denied('verify-pair');
    assert.deepEqual([posts, reads, pairs], [1, 1, 0]);
    const reviewedTarget = (ticks: number) => q(
      `INSERT INTO private.strata_reader_host_target_v1
   (request_ref,intent_digest,review_digest,ticker,exchange_index,open_ms,close_ms,strike,side,limit_ticks,contracts,target_digest,reviewed_at,valid_until)
   VALUES($1,$2,$3,$4,2,$5,$6,25000,'YES',$9,27,$7,clock_timestamp(),$8)`,
      [ref, intent, review, ticker, openMs, closeMs, target, expires, ticks],
    );
    await assert.rejects(reviewedTarget(5300),{code:'23503'});
    await unspent('probe');
    await reviewedTarget(5200);
    await q('BEGIN');
    try {
      await q('SELECT pg_advisory_xact_lock(hashtextextended($1,713543))',[ref]);
      await denied('verify-pair');
      await unspent('probe');
      assert.deepEqual([posts,reads,pairs],[1,1,0]);
    } finally { await q('ROLLBACK'); }
    await denied('verify-pair', wrongSession);
    await denied('verify-pair', other);
    const results = await Promise.all([call('verify-pair'), call('verify-pair')]);
    assert.deepEqual(results.map((x) => x[0]).sort(), [200, 403]);
    assert.deepEqual(results.find((x) => x[0] === 200)![1], {
      ok: true,
      paired: true,
      observationsVerified: true,
    });
    await service.close();
    service = await mount();
    await denied('verify-pair');
    await denied('enroll');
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
  } finally {
    Object.defineProperty(globalThis, 'WebSocket', socketDescriptor);
    Object.defineProperty(globalThis, 'fetch', fetchDescriptor);
    await service?.close();
    await Promise.all([pool.end(), cust.end()]);
    await rm(dir, { recursive: true, force: true });
  }
});
