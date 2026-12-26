import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { rootCertificates } from 'node:tls';
import type { Pool } from 'pg';
import { privateReaderDirectory, readerMountRecord } from './readerMount';
import { trustedPlan, readerPoolConfig, providerBound, mountPrivateReader } from './trustedReaderHost';

const release = {
  version: 'STRATA_BUILD_V1',
  revision: 'b'.repeat(40),
  tree: 'c'.repeat(40),
  sourceSha256: 'd'.repeat(64),
  dirty: false,
  provenance: 'git-at-build',
  executionAuthority: 'NONE',
};
function mock() {
  const env: NodeJS.ProcessEnv = {
    NODE_ENV: 'production',
    STRATA_HOSTED_MARKET_READER_MODE: 'private-market-reader-hosted-v1',
    STRATA_READER_PRIVATE_SERVICE: 'isolated-reader',
    STRATA_PRIVATE_READER_PROVIDER_ENROLLMENT: 'explicit-owner-read-only-v1',
    STRATA_MARKET_READER_DECLARED_PURPOSE: 'MARKET_DATA_READ_ONLY',
    STRATA_MARKET_READER_DECLARED_SCOPE: 'read',
    STRATA_MARKET_READER_DECLARED_ENDPOINT: 'POST /trade-api/v2/api_keys',
    STRATA_MARKET_READER_DECLARED_SUBACCOUNT: '1',
    LIVE_EXECUTION_ENABLED: 'false',
    V13_PRODUCTION_EXECUTION_ENABLED: 'false',
    FORWARD_TEST_PRODUCTION_WORKER_ENABLED: 'false',
    RAILWAY_GIT_BRANCH: 'main',
    RAILWAY_GIT_REPO_OWNER: 'PatentFiles',
    RAILWAY_GIT_REPO_NAME: 'Strata-Backend',
    RAILWAY_GIT_COMMIT_SHA: release.revision,
    STRATA_READER_EXPECTED_TREE: release.tree,
    STRATA_READER_EXPECTED_DIGEST: release.sourceSha256,
    RAILWAY_DEPLOYMENT_ID: randomUUID(),
    RAILWAY_VOLUME_MOUNT_PATH: '/fixture',
    STRATA_READER_SUPABASE_PROJECT: 'x'.repeat(20),
    STRATA_READER_ISSUER_REVIEW_DIGEST: 'a'.repeat(64),
  };
  for (const k of ['PROJECT_ID', 'ENVIRONMENT_ID', 'SERVICE_ID', 'VOLUME_ID']) {
    env['RAILWAY_' + k] = env['STRATA_MARKET_READER_EXPECTED_' + k] = randomUUID();
  }
  return env;
}
test('trusted bootstrap binds release, dedicated Railway identity, volume, origin and nonprimary account', () => {
  const env = mock(),
    p = trustedPlan(env, release);
  assert.equal(p.subaccount, 1);
  for (const name of ['PROJECT_ID', 'ENVIRONMENT_ID', 'SERVICE_ID', 'VOLUME_ID']) {
    const id = randomUUID();
    assert.throws(() => trustedPlan({ ...env, ['RAILWAY_' + name]: id }, release));
    assert.notEqual(
      trustedPlan({ ...env, ['RAILWAY_' + name]: id, ['STRATA_MARKET_READER_EXPECTED_' + name]: id }, release)
        .issuerBinding,
      p.issuerBinding,
    );
  }
  assert.notEqual(
    trustedPlan({ ...env, STRATA_MARKET_READER_DECLARED_SUBACCOUNT: '2' }, release).issuerBinding,
    p.issuerBinding,
  );
  assert.notEqual(
    trustedPlan({ ...env, STRATA_READER_SUPABASE_PROJECT: 'y'.repeat(20) }, release).issuerBinding,
    p.issuerBinding,
  );
  assert.throws(() => trustedPlan(env, { ...release, dirty: true }));
  assert.throws(() => trustedPlan(env, { ...release, provenance: 'provider-commit-at-build' }));
  for (const field of ['tree', 'revision', 'sourceSha256'])
    assert.throws(() =>
      trustedPlan(env, { ...release, [field]: 'e'.repeat(field === 'sourceSha256' ? 64 : 40) }),
    );
});
test('disabled or mixed credentials, altered provider route and unsafe flags refuse before database or key access', async () => {
  let reads = 0;
  for (const [key, value] of Object.entries({
    STRATA_READER_PRIVATE_SERVICE: 'other',
    NODE_ENV: 'test',
    LIVE_EXECUTION_ENABLED: 'true',
    V13_PRODUCTION_EXECUTION_ENABLED: 'true',
    FORWARD_TEST_PRODUCTION_WORKER_ENABLED: 'true',
    RAILWAY_GIT_BRANCH: 'unreviewed',
    RAILWAY_GIT_REPO_OWNER: 'unrelated',
    STRATA_MARKET_READER_DECLARED_ENDPOINT: 'POST /trade-api/v2/portfolio/orders',
    STRATA_MARKET_READER_DECLARED_SCOPE: 'trade',
    RAILWAY_VOLUME_MOUNT_PATH: '/../wrong',
    STRATA_MARKET_READER_DECLARED_SUBACCOUNT: '0',
    NODE_TLS_REJECT_UNAUTHORIZED: '0',
    DATABASE_URL: 'ignored',
    PGHOST: 'ignored',
    SUPABASE_SERVICE_ROLE_KEY: 'ignored',
    KALSHI_PRIVATE_KEY: 'ignored',
    STRATA_READER_SUPABASE_PROJECT: 'bad/path',
    HTTPS_PROXY: 'ignored',
  })) {
    const e = new Proxy(
      { ...mock(), [key]: value },
      {
        get: (t, k, r) => {
          if (/PASSWORD|PROVISIONING|_KEY$/.test(String(k))) reads++;
          return Reflect.get(t, k, r);
        },
      },
    );
    await assert.rejects(mountPrivateReader(e, release, {}), /reader_host_unavailable/);
  }
  assert.equal(reads, 0);
});
test('dedicated direct TLS pool only, no URL or inherited login', () => {
  const env = mock(),
    p = trustedPlan(env, release);
  assert.throws(() => readerPoolConfig(p, env));
  const c = readerPoolConfig(p, {
    ...env,
    STRATA_READER_DB_PASSWORD: 'test-value',
    STRATA_READER_DB_CA: rootCertificates[0],
  });
  assert.equal(c.host, 'db.' + env.STRATA_READER_SUPABASE_PROJECT + '.supabase.co');
  assert.equal(c.user, 'strata_private_market_reader_runtime_v1');
  assert.equal(c.connectionString, undefined);
  assert.equal(c.port, 5432);
  assert.ok(
    c.ssl && typeof c.ssl === 'object' && c.ssl.rejectUnauthorized === true && c.ssl.servername === c.host,
  );
});
test('absent, ambiguous or expired custody cannot touch the provisioner', async () => {
  const env = mock(),
    p = trustedPlan(env, release);
  let reads = 0;
  const probe = new Proxy(env, {
    get() {
      reads++;
      throw Error('must_not_read');
    },
  });
  const v = {
    issuer_review_digest: p.issuerReviewDigest,
    provisioning_id_digest: 'f'.repeat(64),
    provisioning_fingerprint: 'b'.repeat(64),
    valid_until: new Date(Date.now() + 10000),
  };
  for (const rows of [
    [],
    [v, v],
    [{ ...v, valid_until: new Date(Date.now() - 1000) }],
    [{ ...v, issuer_review_digest: 'c'.repeat(64) }],
  ]) {
    const pool = { query: async () => ({ rows }) } as unknown as Pool;
    assert.equal(await providerBound(pool, p, probe, AbortSignal.timeout(300)), false);
  }
  assert.equal(reads, 0);
});

test('documented volume name and mount path alone cannot attest a volume UUID', () => {
  const env = mock();
  delete env.RAILWAY_VOLUME_ID;
  env.RAILWAY_VOLUME_NAME = 'reader-store';
  assert.throws(() => trustedPlan(env, release), /reader_host_unavailable/);
});

test('only a distinct, writable mount at the exact reader path passes the Linux record check', () => {
  const parent = 'pos:\t0\nmnt_id:\t101\n';
  const child = 'pos:\t0\nmnt_id:\t102\n';
  const volume = '102 101 8:16 / /fixture rw,nosuid shared:37 - ext4 /dev/example rw,data=ordered';
  const base = '101 77 0:1 / / rw - overlay overlay rw';
  const valid = base + '\n' + volume + '\n';
  assert.equal(readerMountRecord('/fixture', child, parent, valid), '102');
  for (const table of [
    '', base, valid + volume, valid + volume.replace('102 ', '201 '),
    valid.replace('/fixture', '/fixture-sub'), valid.replace('/fixture', '/parent/fixture'),
    valid.replace('102 101', '102 99'), valid.replace('102 101', '103 101'),
    valid.replace('rw,nosuid', 'ro,nosuid'), valid.replace('rw,data', 'ro,data'),
    valid.replace(' - ext4', ' ext4'), valid.replace('8:16', 'bad'),
  ]) assert.equal(readerMountRecord('/fixture', child, parent, table), null);
  assert.equal(readerMountRecord('/fixture', parent, parent, valid), null);
  for (const info of ['', 'mnt_id: fake\n', child + child]) {
    assert.equal(readerMountRecord('/fixture', info, parent, valid), null);
    assert.equal(readerMountRecord('/fixture', child, info, valid), null);
  }
  for (const path of ['/', '../fixture', '/fixture/', '/fixture/../fixture']) {
    assert.equal(readerMountRecord(path, child, parent, valid), null);
  }
});

test('reader directory requires non-root owner access only', () => {
  assert.equal(privateReaderDirectory(1001, 1001, 0o40700), true);
  for (const uid of [0, undefined, 1002]) assert.equal(privateReaderDirectory(uid, 1001, 0o40700), false);
  assert.equal(privateReaderDirectory(0, 0, 0o40700), false);
  for (const mode of [0o40750, 0o40701, 0o40777, 0o40500, 0o42700]) {
    assert.equal(privateReaderDirectory(1001, 1001, mode), false);
  }
});

test('missing runtime mount refuses before reading any database or custody configuration', async () => {
  const env = mock();
  env.RAILWAY_VOLUME_MOUNT_PATH = '/' + randomUUID();
  let reads = 0;
  const probe = new Proxy(env, {
    get(target, name, receiver) {
      if (/DB_CA|PASSWORD|PROVISIONING|_KEY$/.test(String(name))) reads++;
      return Reflect.get(target, name, receiver);
    },
  });
  await assert.rejects(mountPrivateReader(probe, release, {}), /reader_host_unavailable/);
  assert.equal(reads, 0);
});
