import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { test } from 'node:test';
import type { Request, Response } from 'express';
import { generateKeyPair, SignJWT } from 'jose';
import type { Pool } from 'pg';
import { createStrataAccess, verifySupabaseAccessToken } from '../../lib/strata/supabaseAuth';
import { reconciledPairScope } from './reconciledPairScope';

test('restricted selector never reuses a pending reconciliation as authority', async (t) => {
  const ownerId = randomUUID(), sid = randomUUID(), account = randomUUID();
  const hash = (v: string[]) => createHash('sha256').update(JSON.stringify(v)).digest('hex');
  const supabaseUrl = 'https://synthetic.invalid', issuer = supabaseUrl + '/auth/v1';
  const sessionDigest = hash([ownerId, issuer, sid]);
  const releaseSha = 'a'.repeat(40), revision = 'b'.repeat(64);
  const reference = hash([ownerId, account]), ticker = 'KXBTC15M-TESTX-00';
  const client = { ownerId, sessionDigest, releaseSha };
  const { publicKey, privateKey } = await generateKeyPair('ES256');
  const token = await new SignJWT({ session_id: sid, role: 'authenticated', aal: 'aal2' })
    .setProtectedHeader({ alg: 'ES256' }).setSubject(ownerId).setAudience('authenticated')
    .setIssuer(issuer).setExpirationTime('60s').sign(privateKey);
  const { requireUser } = createStrataAccess({
    verifyToken: (value) => verifySupabaseAccessToken(value, { supabaseUrl, keys: async () => publicKey }),
    roleOf: async () => null,
  });
  const req = { socket: { destroyed: false }, header: () => 'Bearer ' + token } as unknown as Request;
  const res = Object.assign(new EventEmitter(), { locals: {} }) as unknown as Response;
  const open = Math.floor(Date.now() / 1000) * 1000 - 30_000;
  const until = Date.now() + 30000;
  const row = {
    account_id: account, expires_at: new Date(until + 1000), subaccount: 1, exchange_index: 2,
    target_digest: hash([ticker]), signal_class: 'SCOUT', strike: 25000, limit_ticks: 5200,
    parameter_hash: '314e7b49f5cd9782175dbb88fb7a05bbf80bb4c5e1458d0d48a15348b35f6161',
    side: 'YES', contracts: 27, open_ms: String(open), close_ms: String(open + 900000),
  };
  const issuerBinding = hash(['binding']), issuerReviewDigest = hash(['review']);
  let rows: unknown[] = [row], lookups = 0;
  let interrupt = () => {};
  const pool = {
    async query(sql: string, args: unknown[]) {
      ++lookups;
      assert.match(sql, /read_reader_reconciliation_guard_v1/);
      assert.match(sql, /read_reader_host_evidence_v1/);
      assert.match(sql, /read_reader_host_issuer_v1/);
      assert.doesNotMatch(sql, /consume|insert|delete|update/i);
      assert.deepEqual(args.slice(0, 6), [reference, ownerId, sessionDigest, releaseSha, ticker, issuerBinding]);
      assert.deepEqual(args.slice(7), [issuerReviewDigest, revision]);
      interrupt();
      return { rows };
    },
  } as unknown as Pool;
  const pending = () => {
    const p = reconciledPairScope({ pool, releaseSha, issuerBinding, issuerReviewDigest, subaccount: 1 });
    p.remember(sessionDigest, reference, ticker, revision, until);
    return p;
  };
  const signal = new AbortController().signal;
  await assert.rejects(pending().resolve(client, signal), /owner_arm_current_session_required/);
  await new Promise<void>((ok, bad) => {
    void requireUser(req, res, () => {
      void (async () => {
        await t.test('ambiguous choice, stale release and canceled request never read', async () => {
          const p = pending();
          assert.equal(await p.resolve({ ...client, releaseSha: '0'.repeat(40) }, signal), null);
          assert.equal(await p.resolve(client, AbortSignal.abort()), null);
          p.remember(sessionDigest, hash(['other']), ticker, revision, until);
          assert.equal(await p.resolve(client, signal), null);
          assert.equal(lookups, 0);
        });
        await t.test('revoked, multiple, changed, expired or above-cap evidence is unusable', async () => {
          for (const invalid of [[], [row, row], [{...row,account_id:randomUUID()}],
              [{...row,expires_at:new Date(0)}], [{...row,limit_ticks:5300}]]) {
            rows = invalid;
            assert.equal(await pending().resolve(client, signal), null);
          }
          rows = [row];
        });
        await t.test('shutdown or replacement while a query is pending closes the handoff', async () => {
          const p = pending(), q = pending();
          interrupt = () => p.close();
          assert.equal(await p.resolve(client, signal), null);
          interrupt = () => q.remember(sessionDigest, hash(['other']), ticker, revision, until);
          assert.equal(await q.resolve(client, signal), null);
          interrupt = () => {};
        });
        await t.test('two concurrent reads yield one locator bounded by the original expiry', async () => {
          const p = pending();
          const a = await Promise.all([p.resolve(client, signal), p.resolve(client, signal)]);
          assert.equal(a.filter(Boolean).length, 1);
          assert.equal(a.find(x => x !== null)?.expiresMs, until);
          assert.equal(await p.resolve(client, signal), null);
        });
      })().then(ok, bad);
    });
  });
});
