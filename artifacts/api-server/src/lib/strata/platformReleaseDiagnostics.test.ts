import assert from 'node:assert/strict';
import test from 'node:test';
import { PLATFORM_RELEASE_PINS, platformReleaseDiagnostics } from './platformReleaseDiagnostics';

const sha = 'a'.repeat(40);
const qualified = (): NodeJS.ProcessEnv => ({
  NODE_ENV: 'production', RAILWAY_GIT_COMMIT_SHA: sha,
  STRATA_PUBLIC_SELF_SERVICE_ENABLED: 'true', STRATA_LIVE_BRTI_ENABLED: 'true',
  STRATA_CF_BRTI_SHADOW_ENABLED: 'true', STRATA_CF_BRTI_5HZ_SHADOW_ENABLED: 'true',
  ...Object.fromEntries(PLATFORM_RELEASE_PINS.map(name => [name, sha])),
});
test('reports every reviewed pin without granting execution authority', () => {
  const result = platformReleaseDiagnostics(qualified());
  assert.equal(result.executionAuthority, 'NONE');
  assert.equal(result.configurationOnly, true);
  assert.equal(result.executionSource, 'kalshi_authenticated_5hz');
  assert.ok(Object.values(result.pins).every(state => state === 'matches'));
});
test('detects stale startup-command overrides despite a healthy new build', () => {
  const env = qualified();
  for (const key of ['STRATA_ECONOMIC_SETTLEMENT_RECOVERY_SHA',
    'STRATA_ECONOMIC_EXIT_DISCHARGE_SHA', 'STRATA_PROTECTIVE_HISTORY_PREVIEW_SHA']) env[key] = 'b'.repeat(40);
  const result = platformReleaseDiagnostics(env);
  assert.equal(Object.values(result.pins).filter(state => state === 'mismatch').length, 3);
  assert.equal(result.executionAuthority, 'NONE');
});
test('BRTI mismatch is unqualified, never silently labelled as a legacy source', () => {
  const env = qualified(); env.STRATA_LIVE_BRTI_SHA = 'b'.repeat(40);
  assert.equal(platformReleaseDiagnostics(env).executionSource, 'unqualified');
});
test('disabled BRTI is reported truthfully instead of claiming authenticated execution', () => {
  const env = qualified(); env.STRATA_LIVE_BRTI_ENABLED = 'false';
  assert.equal(platformReleaseDiagnostics(env).executionSource, 'legacy');
});
test('missing runtime identity cannot qualify any configured pin', () => {
  const env = qualified(); delete env.RAILWAY_GIT_COMMIT_SHA;
  const result = platformReleaseDiagnostics(env);
  assert.equal(result.runtimeAvailable, false);
  assert.ok(Object.values(result.pins).every(state => state === 'runtime_unavailable'));
});
test('no secrets, arbitrary environment names or raw configured values are exposed', () => {
  const env = qualified(); env.DATABASE_URL = 'secret-database';
  env.KALSHI_PRIVATE_KEY = 'secret-signing-key'; env.STRATA_LIVE_BRTI_SHA = 'secret-invalid-pin';
  const serialized = JSON.stringify(platformReleaseDiagnostics(env));
  for (const secret of ['secret-database','secret-signing-key','secret-invalid-pin','KALSHI_PRIVATE_KEY','DATABASE_URL'])
    assert.equal(serialized.includes(secret), false);
  assert.equal(platformReleaseDiagnostics(env).pins.STRATA_LIVE_BRTI_SHA, 'invalid');
});
test('diagnostics do not mutate the environment or require a database', () => {
  const env = Object.freeze(qualified()); const before = JSON.stringify(env);
  platformReleaseDiagnostics(env); assert.equal(JSON.stringify(env), before);
  assert.equal(platformReleaseDiagnostics({}).pins.STRATA_LIVE_BRTI_SHA, 'not_configured');
});
test('malformed public flag is requested but never considered valid', () => {
  const result = platformReleaseDiagnostics({ ...qualified(), STRATA_PUBLIC_SELF_SERVICE_ENABLED: 'TRUE' });
  assert.equal(result.publicSelfServiceRequested, true);
  assert.equal(result.publicSelfServiceFlagValid, false);
});
