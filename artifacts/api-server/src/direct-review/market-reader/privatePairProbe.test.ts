import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import {
  chmodSync,
  mkdtempSync,
  realpathSync,
  rmdirSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import type { Request, Response } from 'express';
import { generateKeyPair, SignJWT } from 'jose';
import { bindPrivatePairProbe } from './privatePairProbe';

// Standalone synthetic test, no owner records, provider calls or auth/network dependencies.
test('verify-pair only, using a private Unix socket and synthetic AAL2 sessions', async (t) => {
  const cwd = process.cwd();
  const root = realpathSync(mkdtempSync(join(cwd, 'pair-test-')));
  process.chdir(root); // Avoid AF_UNIX path truncation on long checkout paths.
  const plan = Object.freeze({
    root,
    releaseSha: 'a'.repeat(40),
    issuerBinding: 'b'.repeat(64),
    subaccount: 3,
    supabaseUrl: 'https://' + 'x'.repeat(20) + '.supabase.co',
  });
  const env = {
    STRATA_HOSTED_MARKET_READER_MODE: 'private-market-reader-hosted-v1',
    STRATA_READER_PRIVATE_SERVICE: 'isolated-reader',
    LIVE_EXECUTION_ENABLED: 'false',
    V13_PRODUCTION_EXECUTION_ENABLED: 'false',
    FORWARD_TEST_PRODUCTION_WORKER_ENABLED: 'false',
    RAILWAY_VOLUME_MOUNT_PATH: root,
    RAILWAY_GIT_COMMIT_SHA: plan.releaseSha,
  };
  const ownerId = randomUUID(),
    session = randomUUID(),
    accountId = 'synthetic_' + randomUUID();
  const issuer = plan.supabaseUrl + '/auth/v1';
  const hash = (fields: string[]) => createHash('sha256').update(JSON.stringify(fields)).digest('hex');
  const review = Object.freeze({
    ownerId,
    sessionDigest: hash([ownerId, issuer, session]),
    accountId,
    releaseSha: plan.releaseSha,
    issuerBinding: plan.issuerBinding,
    subaccount: plan.subaccount,
    exchangeIndex: 2 as const,
    ticker: 'KXBTC15M-TESTX-00',
    expiresMs: Date.now() + 60000,
    purpose: 'KALSHI_MARKET_READER_PROBE' as const,
    ordersDisabled: true as const,
  });
  const { publicKey, privateKey } = await generateKeyPair('ES256');
  const signed = (subject = ownerId, sid = session, aal = 'aal2', expiry = '60s') =>
    new SignJWT({ aal, session_id: sid, role: 'authenticated' })
      .setProtectedHeader({ alg: 'ES256' })
      .setSubject(subject)
      .setIssuer(issuer)
      .setAudience('authenticated')
      .setExpirationTime(expiry)
      .sign(privateKey);
  const token = await signed();
  const header = 'Bearer ' + token;
  const success = '{"ok":true,"paired":true,"observationsVerified":true}';
  type Options = {
    code?: number;
    payload?: string;
    redirect?: boolean;
    drop?: boolean;
    wait?: number;
    beforeReply?: () => void;
  };
  let options: Options = {},
    wireCount = 0,
    wrongWire = false;
  const listen = async () => {
    const server = createServer(async (req, res) => {
      const op = options;
      ++wireCount;
      let body = '';
      for await (const c of req) body += c.toString();
      wrongWire ||=
        req.method !== 'POST' ||
        req.url !== '/reader/verify-pair' ||
        req.headers.authorization !== header ||
        req.headers['content-type'] !== 'application/json' ||
        body !== JSON.stringify({ id: hash([ownerId, accountId]), ticker: review.ticker });
      if (op.drop) {
        res.destroy();
        return;
      }
      op.beforeReply?.();
      if (op.wait) await sleep(op.wait);
      res.writeHead(op.code ?? 200, {
        'Content-Type': 'application/json',
        'Cache-Control': 'private, no-store',
        ...(op.redirect ? { Location: '/reader/enroll' } : {}),
      });
      res.end(op.payload ?? success);
    });
    await new Promise<void>((ok, bad) => server.once('error', bad).listen('reader.sock', ok));
    chmodSync('reader.sock', 0o600);
    return () => new Promise<void>((ok, bad) => server.close((e) => (e ? bad(e) : ok())));
  };
  let stop = await listen();
  const bind = (delta: Record<string, unknown> = {}, before?: () => void) =>
    bindPrivatePairProbe(
      env,
      plan,
      async () => publicKey,
      async () => {
        before?.();
        return { ...review, ...delta };
      },
    );
  const handler = bind();
  function exchange(auth = header, url = '/local', len = '0') {
    let complete!: (value: { code: number; value: unknown }) => void;
    const done = new Promise<{ code: number; value: unknown }>((resolve) => {
      complete = resolve;
    });
    let status = 0;
    const request = {
      originalUrl: url,
      method: 'POST',
      headers: { 'content-length': len },
      socket: { destroyed: false },
      header: (name: string) => (name === 'authorization' ? auth : undefined),
    } as unknown as Request;
    const response = Object.assign(new EventEmitter(), {
      locals: {},
      destroyed: false,
      headersSent: false,
      writableEnded: false,
      setHeader() {},
      status(code: number) {
        status = code;
        return this;
      },
      json(value: unknown) {
        this.headersSent = this.writableEnded = true;
        complete({ code: status, value });
        return this;
      },
    }) as unknown as Response;
    const approve = (probe = handler) => {
      void probe(request, response, () => {
        throw Error('unexpected delegation');
      });
      return done;
    };
    return {
      approve,
      replace: (value: string) => {
        auth = value;
      },
      done,
      close: () => {
        Object.assign(request.socket, { destroyed: true });
        Object.assign(response, { destroyed: true });
        response.emit('close');
      },
    };
  }
  try {
    await t.test(
      'one exact request, fixed three-field reader response, explicitly no execution authority',
      async () => {
        options = {};
        const x = exchange(),
          start = wireCount;
        assert.deepEqual(await x.approve(), {
          code: 200,
          value: { ok: true, paired: true, observationsVerified: true, executionAuthority: 'NONE' },
        });
        await x.approve();
        assert.equal(wireCount - start, 1);
        assert.equal(wrongWire, false);
      },
    );
    await t.test(
      'unconfigured, active trading, other release, volume or profile refused before I/O',
      async () => {
        const start = wireCount;
        for (const k of Object.keys(env)) {
          assert.throws(() =>
            bindPrivatePairProbe(
              { ...env, [k]: 'different' },
              plan,
              async () => publicKey,
              async () => review,
            ),
          );
        }
        const drift = { ...env };
        const check = bindPrivatePairProbe(
          drift,
          plan,
          async () => publicKey,
          async () => review,
        );
        drift.STRATA_READER_PRIVATE_SERVICE = 'ordinary';
        assert.equal((await exchange().approve(check)).code, 403);
        assert.equal(wireCount, start);
      },
    );
    await t.test(
      'unsigned, wrong AAL, wrong owner, other session, expired or swapped bearer fail before socket',
      async () => {
        const start = wireCount;
        for (const raw of [
          'not-signed',
          await signed(ownerId, session, 'aal1'),
          await signed(randomUUID()),
          await signed(ownerId, randomUUID()),
          await signed(ownerId, session, 'aal2', '-1s'),
        ])
          assert.ok([401, 403].includes((await exchange('Bearer ' + raw).approve()).code));
        const x = exchange(),
          replaced = 'Bearer ' + (await signed(randomUUID()));
        assert.equal((await x.approve(bind({}, () => x.replace(replaced)))).code, 403);
        assert.equal(wireCount, start);
      },
    );
    await t.test(
      'refuses request targets, stale or missing reviews, wrong release, issuer, account, subaccount or purpose',
      async () => {
        const start = wireCount;
        assert.equal((await exchange(header, '/local?ticker=bad').approve()).code, 403);
        assert.equal((await exchange(header, '/local', '1').approve()).code, 403);
        for (const delta of [
          { releaseSha: 'c'.repeat(40) },
          { issuerBinding: 'e'.repeat(64) },
          { accountId: '../account' },
          { subaccount: 1 },
          { exchangeIndex: 1 },
          { purpose: 'other' },
          { ordersDisabled: false },
          { expiresMs: Date.now() - 1 },
          { ticker: 'not-a-ticker' },
        ])
          assert.equal((await exchange().approve(bind(delta))).code, 403);
        assert.equal(
          (
            await exchange().approve(
              bindPrivatePairProbe(
                env,
                plan,
                async () => publicKey,
                async () => null,
              ),
            )
          ).code,
          403,
        );
        assert.equal(wireCount, start);
      },
    );
    await t.test(
      'ambiguous, partial or conflicting successes and transport faults never retry or disclose a reply',
      async () => {
        for (const variant of [
          { code: 403 },
          { code: 409 },
          { code: 302, redirect: true },
          { redirect: true },
          { drop: true },
          { payload: success.replace('true', 'false') },
          { payload: '{"ok":true,"paired":true}' },
          { payload: success.replace('{', '{"ok":false,') },
          { payload: success + ' '.repeat(12000) },
        ]) {
          const start = wireCount;
          options = variant;
          assert.deepEqual(await exchange().approve(), { code: 403, value: { ok: false } });
          assert.equal(wireCount - start, 1);
        }
      },
    );
    await t.test(
      'current request and immutable expiry rechecked on completion, with no late success',
      async () => {
        const start = wireCount,
          x = exchange();
        options = { beforeReply: () => x.replace('Bearer ' + 'x'.repeat(32)) };
        assert.equal((await x.approve()).code, 403);
        options = { wait: 200 };
        assert.equal((await exchange().approve(bind({ expiresMs: Date.now() + 80 }))).code, 403);
        options = { wait: 1630 };
        assert.equal((await exchange().approve()).code, 403);
        assert.equal(wireCount - start, 3);
      },
    );
    await t.test('closed owner request before selection cannot send', async () => {
      const before = wireCount,
        x = exchange();
      void x.approve(bind({}, () => x.close()));
      await sleep(40);
      assert.equal(wireCount, before);
    });
    await t.test(
      'loss of authenticated owner while a reply is in flight cancels the only attempt',
      async () => {
        const before = wireCount,
          x = exchange();
        let notify!: () => void;
        const pending = new Promise<void>((ok) => {
          notify = ok;
        });
        options = {
          beforeReply: () => {
            x.close();
            notify();
          },
          wait: 15,
        };
        void x.approve();
        await Promise.race([
          pending,
          x.done.then(() => {
            throw Error('unexpected early completion');
          }),
        ]);
        await sleep(35);
        let received = false;
        void x.done.then(() => {
          received = true;
        });
        await sleep(1);
        assert.equal(received, false);
        assert.equal(wireCount - before, 1);
      },
    );
    await t.test('unsafe socket, untrusted parent, replacement, file or symlink fail closed', async () => {
      const before = wireCount;
      chmodSync('reader.sock', 0o660);
      assert.throws(() => bind());
      assert.equal((await exchange().approve()).code, 403);
      chmodSync('reader.sock', 0o600);
      chmodSync('.', 0o750);
      assert.throws(() => bind());
      chmodSync('.', 0o700);
      const first = bind();
      await stop();
      stop = await listen();
      assert.equal((await exchange().approve(first)).code, 403);
      await stop();
      stop = async () => {};
      writeFileSync('reader.sock', '');
      assert.throws(() => bind());
      unlinkSync('reader.sock');
      symlinkSync('.', 'reader.sock');
      assert.throws(() => bind());
      unlinkSync('reader.sock');
      assert.throws(() => bind());
      assert.equal(wireCount, before);
    });
    assert.equal(wrongWire, false);
  } finally {
    await stop();
    process.chdir(cwd);
    rmdirSync(root);
  }
});
