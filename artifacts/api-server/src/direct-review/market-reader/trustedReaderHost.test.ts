import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { rootCertificates } from 'node:tls';
import type { Pool } from 'pg';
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
