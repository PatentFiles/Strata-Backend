import { strict as assert } from 'node:assert';
import { EventEmitter } from 'node:events';
import { test } from 'node:test';
import type { Pool, PoolClient } from 'pg';
import { readerDb, withProbeClient } from './probeConnection';

function deferred<T>() {
  let resolve!: (value:T) => void;
  const promise = new Promise<T>((ok) => { resolve = ok; });
  return { promise, resolve };
}

function mock() {
  const releases: boolean[] = [];
  const client = Object.assign(new EventEmitter(), {
    release: (destroy = false) => releases.push(destroy),
  }) as unknown as PoolClient;
  const pool = { connect: async () => client } as unknown as Pool;
  return { pool, client, releases };
}

test('one client per concurrent owner and no ambient authority after return', async () => {
  const a = mock(), b = mock();
  await Promise.all([a, b].map(async ({ pool, client, releases }) => {
    const signal = AbortSignal.timeout(1500);
    const late = deferred<void>();
    let continuation!: Promise<void>;
    await withProbeClient(pool, signal, async () => {
      await Promise.resolve();
      assert.equal(readerDb(pool), client);
      assert.throws(() => readerDb(pool === a.pool ? b.pool : a.pool), /unavailable/);
      await assert.rejects(withProbeClient(pool, signal, async () => undefined), /nested/);
      continuation = late.promise.then(() => { assert.throws(() => readerDb(pool), /unavailable/); });
    });
    assert.equal(readerDb(pool), pool);
    late.resolve();
    await continuation;
    assert.deepEqual(releases, [false]);
  }));
});

test('an expired queued probe cannot spend its grant or leak the checkout', async () => {
  const { pool, client, releases } = mock();
  const waiting = deferred<PoolClient>();
  const queued = { connect: () => waiting.promise } as unknown as Pool;
  const ctl = new AbortController();
  let spent = 0;
  const run = withProbeClient(queued, ctl.signal, async () => ++spent);
  ctl.abort();
  await assert.rejects(run, /expired/);
  waiting.resolve(client);
  await waiting.promise;
  assert.deepEqual(releases, [false]);
  await assert.rejects(withProbeClient(pool, ctl.signal, async () => ++spent));
  assert.equal(spent, 0);
});

test('discard a failed, disconnected or expired checkout exactly once', async () => {
  for (const fault of ['failure', 'disconnect', 'expiry']) {
    const { pool, client, releases } = mock();
    const ctl = new AbortController();
    await assert.rejects(withProbeClient(pool, ctl.signal, async () => {
      if (fault === 'failure') throw Error('failed');
      if (fault === 'disconnect') client.emit('error', Error('gone'));
      else ctl.abort();
      assert.throws(() => readerDb(pool), /unavailable/);
      return true;
    }));
    assert.deepEqual(releases, [true]);
  }
});

test('deadline or disconnect ends a blocked grant read without exposing a concurrent owner', async () => {
  for (const failure of ['deadline', 'disconnect']) {
    const a = mock(), b = mock();
    const checkouts = [a.client, b.client];
    const pool = { connect: async () => checkouts.shift() } as unknown as Pool;
    const ctl = new AbortController(), second = new AbortController();
    const pending = deferred<void>(), firstEntered = deferred<void>(), finished = deferred<void>();
    let submissions = 0;
    const blocked = withProbeClient(pool, ctl.signal, async () => {
      assert.equal(readerDb(pool), a.client);
      submissions++;
      firstEntered.resolve();
      await pending.promise;
      assert.throws(() => readerDb(pool), /unavailable/);
      finished.resolve();
      return 'late';
    });
    const result = blocked.then(() => 'unexpected', () => 'rejected');
    await firstEntered.promise;
    try {
      await withProbeClient(pool, second.signal, async () => {
        assert.equal(readerDb(pool), b.client);
        if (failure === 'deadline') ctl.abort();
        else a.client.emit('error', Error('lost'));
        const turn = new Promise<string>((ok) => setImmediate(() => ok('still waiting')));
        assert.equal(await Promise.race([turn, result]), 'rejected');
        assert.deepEqual(a.releases, [true]);
        assert.equal(readerDb(pool), b.client);
        assert.deepEqual(b.releases, []);
      });
    } finally {
      pending.resolve();
      await result;
    }
    await finished.promise;
    assert.deepEqual(a.releases, [true]);
    assert.deepEqual(b.releases, [false]);
    assert.equal(submissions, 1);
  }
});
