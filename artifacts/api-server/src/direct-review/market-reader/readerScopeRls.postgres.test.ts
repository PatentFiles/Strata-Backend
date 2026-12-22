// Run from artifacts/api-server with scripts/run-v13-disposable-postgres.mjs.
// Only synthetic users, local JWTs and the five SQL guards. No provider client.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { EventEmitter } from 'node:events';
import { createHash, randomUUID } from 'node:crypto';
import { generateKeyPair, SignJWT } from 'jose';
import { readFileSync } from 'node:fs';
import { Pool } from 'pg';
import type { Request, Response } from 'express';
import { verifyNarrowConnection } from './hostedReaderMain';
import { bindReaderOwnerAuthorization } from './ownerGrantBinding';

test('row-secured account and credential visibility, two owners and five reader guards', async () => {
  const conn = process.env.V13_DISPOSABLE_DATABASE_URL;
  assert.ok(conn && /^postgresql:\/\/v13_test@127\.0\.0\.1:\d+\/v13_disposable_\d+$/.test(conn));
  assert.equal(process.env.DATABASE_URL, conn);
  assert.equal(process.env.NODE_ENV, 'test');
  for (const n of [
    'LIVE_EXECUTION_ENABLED',
    'V13_PRODUCTION_EXECUTION_ENABLED',
    'FORWARD_TEST_PRODUCTION_WORKER_ENABLED',
  ])
    assert.ok(!process.env[n] || process.env[n] === 'false');
  const file = (p: string) => readFileSync(p, 'utf8'),
    role = 'strata_private_market_reader_runtime_v1';
  const reader = './src/direct-review/market-reader/',
    drizzle = '../../lib/db/drizzle/';
  const native = new URL(conn);
  native.username = role;
  const pool = new Pool({
    connectionString: native.href,
    max: 3,
    options: '-c search_path=pg_catalog -c row_security=on',
  });
  const cust = new Pool({ connectionString: conn, max: 1 });
  const sha = (v: string) => createHash('sha256').update(v).digest('hex');
  const buildSha = sha('synthetic isolated reader').slice(0, 40);
  const binder = sha('synthetic issuer'),
    ticker = 'KXBTC15M-TESTX-00',
    url = 'https://synthetic.invalid';
  const expires = new Date(Date.now() + 180000);
  const { publicKey, privateKey } = await generateKeyPair('ES256');
  const binding = bindReaderOwnerAuthorization({
    pool,
    keys: async () => publicKey,
    supabaseUrl: url,
    buildSha,
    issuerBinding: binder,
  });
  type Subject = Awaited<ReturnType<typeof seed>>;
  async function auth<T>(x: Subject, fn: (owner: string) => Promise<T>, aal = 'aal2'): Promise<T> {
    const token = await new SignJWT({ session_id: x.session, role: 'authenticated', aal })
      .setProtectedHeader({ alg: 'ES256' })
      .setIssuer(url + '/auth/v1')
      .setAudience('authenticated')
      .setSubject(x.owner)
      .setExpirationTime('90s')
      .sign(privateKey);
    const req = { header: () => 'Bearer ' + token, socket: { destroyed: false }, aborted: false };
    const res = Object.assign(new EventEmitter(), {
      locals: {} as Response['locals'],
      destroyed: false,
      writableEnded: false,
      status(code: number): never {
        throw Error('synthetic_auth_' + code);
      },
    });
    let work: Promise<T> | undefined;
    await binding.authMiddleware(req as unknown as Request, res as unknown as Response, () => {
      work = fn(res.locals.strata.subject);
    });
    try {
      assert.ok(work);
      return await work;
    } finally {
      res.emit('close');
    }
  }
  const q = (sql: string, args?: unknown[]) => cust.query(sql, args);
  async function seed() {
    const owner = randomUUID(),
      session = randomUUID(),
      fa = randomUUID(),
      conn = randomUUID(),
      acc = 'fixture-' + randomUUID(),
      order = sha(randomUUID()),
      readerFp = sha(randomUUID());
    const ref = sha(JSON.stringify([owner, acc])),
      sd = sha(JSON.stringify([owner, url + '/auth/v1', session]));
    await q('INSERT INTO auth.users(id) VALUES($1)', [owner]);
    await q("INSERT INTO public.financial_accounts(id,user_id,provider) VALUES($1,$2,'kalshi')", [
      fa,
      owner,
    ]);
    await q('INSERT INTO private.provider_connections(id,financial_account_id) VALUES ($1,$2)', [
      conn,
      fa,
    ]);
    await q(
      "WITH v AS (INSERT INTO vault.secrets DEFAULT VALUES RETURNING id) INSERT INTO private.kalshi_connection_credentials(owner_user_id,financial_account_id,provider_connection_id,role,vault_secret_id,key_fingerprint,verified_at,verification_reason) SELECT $1,$2,$3,'restricted_execution',v.id,$4,now()-interval '5s','credential_verified' FROM v",
      [owner, fa, conn, order],
    );
    await q(
      'INSERT INTO public.v13_production_account(id,owner_user_id,kalshi_connection_id,subaccount,exchange_index,key_fingerprint,cash_micros,initial_cash_micros) VALUES($1,$2,$3,1,2,$4,0,0)',
      [acc, owner, fa, order],
    );
    for (const n of ['enrollment', 'probe'])
      await q(
        'INSERT INTO private.strata_reader_' +
          n +
          '_grants_v1 VALUES($1,$2,$3,$4,$5,$6,1,2,$7,$8,true,$9)',
        [
          ref,
          owner,
          acc,
          sd,
          buildSha,
          ticker,
          order,
          'KALSHI_MARKET_READER_' + n.toUpperCase(),
          expires,
        ],
      );
    await q(
      'INSERT INTO private.strata_reader_provider_one_post_v1 VALUES($1,$2,$3,$4,$5,$6,$7,1,2,$8)',
      [ref, readerFp, binder, owner, acc, sd, buildSha, expires],
    );
    return { owner, session, fa, conn, acc, order, readerFp, ref, sd };
  }
  try {
    await q('create role anon; create role authenticated; create role service_role;');
    await q(file('src/lib/strata/fixtures/ownerUnknownRecoveryPlatform.sql'));
    // The runner pushes Drizzle first. Restore the account RLS from migration 0000.
    await q('ALTER TABLE public.v13_production_account ENABLE ROW LEVEL SECURITY');
    await q(file(drizzle + '0012_kalshi_connection_credentials.sql'));
    for (const name of [
      'reader-probe-grants',
      'providerOnePost',
      'restrictedReaderProbeGate',
      'restrictedEnrollAndPostGates',
      'restrictedProviderReadGuard',
    ]) {
      await q(file(reader + name + '.review-only.sql'));
    }
    const a = await seed(),
      b = await seed();
    const baseline = await verifyNarrowConnection(pool, role);

    assert.equal(baseline, false);
    const enroll = (user: Subject, ref = a.ref, aal = 'aal2') =>
      auth(
        user,
        (id: string) =>
          binding.consumeEnrollmentOwnerGrant(id, ref, ticker, AbortSignal.timeout(1500)),
        aal,
      );
    await assert.rejects(enroll(a, a.ref, 'aal1'), /synthetic_auth_401/);
    assert.equal(await enroll(b), null);
    const matched = await enroll(a);

    const policies = await q(
      "SELECT count(*)::int AS n FROM pg_policies WHERE tablename in('v13_production_account','financial_accounts','provider_connections','kalshi_connection_credentials') AND EXISTS (SELECT 1 FROM unnest(roles) AS r WHERE r::text LIKE 'strata_reader_%')",
    );

    assert.equal(matched, null);
    assert.equal(policies.rows[0].n, 0);
    assert.equal(
      (
        await q(
          'SELECT count(*)::int AS n FROM private.strata_reader_enrollment_grants_v1 WHERE consumed_at IS NOT NULL',
        )
      ).rows[0].n,
      0,
    );
    console.log('PASS missing account policies refused with all five gates installed');
    await q(file(reader + 'fixtures/readerScopeRls.disposable.sql'));
    assert.equal(await verifyNarrowConnection(pool, role), true);
    for (const table of [
      'public.v13_production_account',
      'public.financial_accounts',
      'private.provider_connections',
      'private.kalshi_connection_credentials',
      'private.strata_reader_probe_grants_v1',
      'private.strata_reader_enrollment_grants_v1',
      'private.strata_reader_provider_one_post_v1',
    ]) {
      await assert.rejects(pool.query('SELECT * FROM ' + table), { code: '42501' });
    }
    await assert.rejects(pool.query('UPDATE public.v13_production_account SET id=id WHERE false'), {
      code: '42501',
    });
    assert.equal(await enroll(b), null);
    assert.equal(await enroll({ ...a, session: randomUUID() }), null);
    await assert.rejects(enroll(a, a.ref, 'aal1'), /synthetic_auth_401/);

    const x0 = await Promise.all([enroll(a), enroll(a)]);
    assert.equal(x0.filter(Boolean).length, 1);
    const won = x0.find(Boolean);
    assert.ok(won);
    assert.equal(won.scope.ownerId, a.owner);
    assert.equal(won.scope.subaccount, 1);
    assert.equal(won.scope.exchangeIndex, 2);
    assert.equal(await enroll(a), null);
    console.log(
      'PASS exact AAL2 middleware + five restricted functions, wrong principal/session/aal1 denied, enrollment race exactly one',
    );
    const authread = (x: Subject, ref = a.ref) =>
      auth(x, (id) => binding.resolveReconciliation(id, ref, ticker, AbortSignal.timeout(1500)));
    const probe = (x: Subject, ref = a.ref) =>
      auth(x, async (id) => {
        const grant = await binding.resolveCurrentOwnerGrant(
          id,
          ref,
          ticker,
          AbortSignal.timeout(1500),
        );
        return grant ? grant.admit() : false;
      });
    const postRead = (x: Subject, subaccount = 1) =>
      pool.query('SELECT * FROM private.read_reader_provider_post_guard_v1($1,$2,$3,$4,$5)', [
        x.ref,
        x.readerFp,
        binder,
        buildSha,
        subaccount,
      ]);
    const claim = (x: Subject, issuer = binder) =>
      pool.query(
        'SELECT private.consume_reader_provider_post_guard_v1($1,$2,$3,$4,$5,$6,1,2,$7,$8,$9,$10,$11) AS once',
        [
          x.ref,
          x.owner,
          x.acc,
          x.sd,
          buildSha,
          ticker,
          x.order,
          x.readerFp,
          issuer,
          expires,
          expires,
        ],
      );
    assert.equal(await authread(a), null);
    assert.equal((await postRead(a, 2)).rowCount, 0);
    assert.equal((await postRead(a)).rowCount, 1);
    assert.equal((await claim({ ...a, owner: b.owner })).rows[0].once, false);
    assert.equal((await claim(a, 'd'.repeat(64))).rows[0].once, false);
    const claims = await Promise.all([claim(a), claim(a)]);
    assert.equal(claims.filter((x) => x.rows[0].once).length, 1);
    assert.equal((await postRead(a)).rowCount, 0);
    assert.equal((await claim(a)).rows[0].once, false);
    console.log(
      'PASS exact subaccount, issuer binding, unknown locked pre-POST once; retry refused, no provider called',
    );
    assert.equal(await authread(b), null);
    assert.equal(await authread({ ...a, session: randomUUID() }), null);
    const assoc = await authread(a);
    assert.ok(assoc);
    assert.equal(assoc.publicFingerprint, a.readerFp);
    assert.equal(assoc.scope.orderFingerprint, a.order);
    assert.equal(assoc.scope.accountId, a.acc);
    assert.equal(assoc.scope.ownerId, a.owner);
    assert.equal(assoc.scope.subaccount, 1);
    assert.equal(assoc.scope.exchangeIndex, 2);
    assert.equal(await probe(b), false);
    const admitted = await Promise.all([probe(a), probe(a)]);
    assert.equal(admitted.filter(Boolean).length, 1);
    assert.equal(await probe(a), false);
    console.log('PASS post-unknown reconciliation for exact owner only, probe claim once, no replay');
    const c2 = randomUUID();
    await q('INSERT INTO private.provider_connections(id,financial_account_id) VALUES($1,$2)', [
      c2,
      a.fa,
    ]);
    await q(
      "WITH v AS (INSERT INTO vault.secrets DEFAULT VALUES RETURNING id) INSERT INTO private.kalshi_connection_credentials(owner_user_id,financial_account_id,provider_connection_id,role,vault_secret_id,key_fingerprint,verified_at,verification_reason) SELECT $1,$2,$3,'restricted_execution',v.id,$4,now()-interval '10s','credential_verified' FROM v",
      [a.owner, a.fa, c2, sha(randomUUID())],
    );
    assert.equal(await authread(a), null);
    await q(
      'UPDATE private.kalshi_connection_credentials SET revoked_at=now() WHERE provider_connection_id=$1',
      [c2],
    );
    assert.ok(await authread(a));
    await q(
      'UPDATE private.strata_reader_enrollment_grants_v1 SET revoked_at=now() WHERE owner_id=$1',
      [a.owner],
    );
    assert.equal(await authread(a), null);
    const grants = await q(
      'SELECT count(*)::int AS n FROM private.strata_reader_enrollment_grants_v1 WHERE consumed_at IS NULL AND owner_id=$1',
      [b.owner],
    );
    assert.equal(grants.rows[0].n, 1);
    assert.ok(await enroll(b, b.ref));
    assert.equal(
      (
        await q(
          'SELECT count(*)::int AS n FROM public.v13_production_account WHERE execution_enabled OR NOT kill_switch OR commissioned OR reserved_micros<>0 OR cash_micros<>0 OR revision<>0',
        )
      ).rows[0].n,
      0,
    );
    assert.equal(
      (await q('SELECT count(*)::int AS n FROM public.v13_production_intent')).rows[0].n,
      0,
    );
    console.log(
      'PASS duplicate credential or revoked grant denied, owner B independent, direct reads and writes denied; zero intents, no execution, no network',
    );

    // Commit disposable catalog changes so the separate login actually sees them.
    const guard = 'private.read_reader_provider_post_guard_v1(text,text,text,text,integer)';
    for (const [change, restore] of [
      [
        'GRANT SELECT (owner_user_id) ON public.v13_production_account TO ' + role,
        'REVOKE SELECT (owner_user_id) ON public.v13_production_account FROM ' + role,
      ],
      [
        'GRANT EXECUTE ON FUNCTION ' + guard + ' TO PUBLIC',
        'REVOKE EXECUTE ON FUNCTION ' + guard + ' FROM PUBLIC',
      ],
      [
        'ALTER POLICY reader_probe_account_lock_v1 ON public.v13_production_account WITH CHECK (true)',
        'ALTER POLICY reader_probe_account_lock_v1 ON public.v13_production_account WITH CHECK (false)',
      ],
    ]) {
      await q(change);
      assert.equal(await verifyNarrowConnection(pool, role), false);
      await q(restore);
      assert.equal(await verifyNarrowConnection(pool, role), true);
    }
    const last = 'reader_reconcile_credential_read_v1 ON private.kalshi_connection_credentials';
    await q('ALTER POLICY ' + last + ' USING (true)');
    assert.equal(await verifyNarrowConnection(pool, role), false);
    await q(
      'DROP POLICY reader_reconcile_credential_read_v1 ON private.kalshi_connection_credentials',
    );
    assert.equal(await verifyNarrowConnection(pool, role), false);
  } finally {
    await Promise.all([pool.end(), cust.end()]);
  }
});
