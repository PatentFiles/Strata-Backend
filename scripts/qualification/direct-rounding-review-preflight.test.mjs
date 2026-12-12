import test from 'node:test';
import assert from 'node:assert/strict';
import { sign, generateKeyPairSync, createHash } from 'node:crypto';
import { mkdtempSync, writeFileSync, symlinkSync, rmSync, unlinkSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const bin = join(dirname(fileURLToPath(import.meta.url)), 'direct-rounding-review-preflight.mjs');
const authority = generateKeyPairSync('ed25519');
const substitute = generateKeyPairSync('ed25519');
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const canonical = record => Buffer.from(JSON.stringify(Object.fromEntries(
  Object.keys(record).sort().map(k => [k, record[k]]),
)));
const pair = (key = authority) => key.publicKey.export({ type: 'spki', format: 'pem' });
const sig = (bytes, key = authority) => sign(null, bytes, key.privateKey).toString('base64') + '\n';
const expectedClear = { preflight: 'CLEAR', production_authority: 'NONE' };

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'direct-handoff-test-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const files = Object.fromEntries(['trusted-pins', 'review', 'public-key', 'signature', 'receipt']
    .map(x => [x, join(root, x)]));
  const receipt = Buffer.from('detached signed server diagnostic placeholder; synthetic test only\n');
  const scope = {
    account_id: 'synthetic-account',
    candidate_commit_sha: 'a'.repeat(40),
    diagnostic_receipt_sha256: hash(receipt),
    documentation_policy_sha256: 'd'.repeat(64),
    environment: 'PRODUCTION',
    exchange_index: 2,
    execution_credential_fingerprint: 'e'.repeat(64),
    owner_user_id: '11111111-1111-4111-8111-111111111111',
    reviewer_user_id: '22222222-2222-4222-8222-222222222222',
    rollout_commit_sha: 'b'.repeat(40),
    scope_generation: 4,
    subaccount: 1,
    verification_credential_fingerprint: 'f'.repeat(64),
  };
  const pins = {
    ...scope,
    kind: 'STRATA_DIRECT_ROUNDING_OUT_OF_BAND_PINS_V1',
    expected_railway_git_commit_sha: scope.rollout_commit_sha,
    reviewer_public_key_spki_sha256: hash(authority.publicKey.export({ type: 'spki', format: 'der' })),
  };
  const t0 = Date.now();
  const review = {
    ...scope,
    expires_at_utc: new Date(t0 + 300000).toISOString(),
    issued_at_utc: new Date(t0 - 1000).toISOString(),
    purpose: 'STRATA_DIRECT_ROUNDING_REVIEW_HANDOFF_V1',
  };
  const put = (field, data) => writeFileSync(files[field], data, { mode: 0o600 });
  put('trusted-pins', canonical(pins)); put('public-key', pair()); put('receipt', receipt);
  function signed(contents = review, key = authority, encoder = canonical) {
    const bytes = encoder(contents);
    put('review', bytes); put('signature', sig(bytes, key));
  }
  signed();
  const args = Object.entries(files).flatMap(([k, path]) => ['--' + k, path]);
  function execute(expected, selectedArgs = args) {
    const result = spawnSync(process.execPath, [bin, ...selectedArgs], {
      encoding: 'utf8', timeout: 8000, env: { PATH: '', LANG: 'C', TZ: 'UTC' },
    });
    assert.equal(result.error, undefined);
    assert.equal(result.stderr, '');
    const payload = expected === null ? expectedClear
      : { preflight: 'DENY', reason: expected, production_authority: 'NONE' };
    assert.equal(result.stdout, JSON.stringify(payload) + '\n');
    assert.equal(result.status, expected === null ? 0 : 1);
  }
  return { files, put, review, receipt, pins, t0, signed, execute, args };
}

test('only a valid independently pinned signed envelope returns clear, never production authority', t => {
  const f = fixture(t); f.execute(null);
});
test('every input is mandatory, with no reporting of local paths or values', t => {
  const f = fixture(t);
  f.execute('INPUTS_REQUIRED', f.args.slice(0, -2));
  f.execute('INPUTS_REQUIRED', [...f.args.slice(0, -2), '--trusted-pins', f.files.receipt]);
  unlinkSync(f.files['trusted-pins']);
  f.execute('TRUST_PINS_INVALID_OR_MISSING');
});
test('a self-supplied substitute key or unverifiable signature never clears', t => {
  const f = fixture(t);
  f.signed(f.review, substitute);
  f.execute('REVIEW_SIGNATURE_INVALID_OR_MISSING');
  f.put('public-key', pair(substitute));
  f.execute('REVIEWER_KEY_NOT_PINNED');
  f.put('public-key', authority.privateKey.export({ type: 'pkcs8', format: 'pem' }));
  f.execute('REVIEWER_PUBLIC_KEY_INVALID_OR_MISSING');
  const wrongType = generateKeyPairSync('x25519');
  f.put('public-key', pair(wrongType));
  f.execute('REVIEWER_PUBLIC_KEY_INVALID_OR_MISSING');
});
test('tampering, missing signature and noncanonical signature are refused', t => {
  const f = fixture(t);
  f.put('review', canonical({ ...f.review, rollout_commit_sha: 'c'.repeat(40) }));
  f.execute('REVIEW_SIGNATURE_INVALID_OR_MISSING');
  f.signed();
  f.put('signature', sig(canonical(f.review)).trim().replace(/=+$/, '') + '\n');
  f.execute('REVIEW_SIGNATURE_INVALID_OR_MISSING');
  unlinkSync(f.files.signature); f.execute('REVIEW_SIGNATURE_INVALID_OR_MISSING');
});
test('valid signatures still cannot change any account, evidence, reviewer or release pin', t => {
  const f = fixture(t);
  for (const [field, value] of Object.entries({
    account_id:'different-test-account',
    candidate_commit_sha:'c'.repeat(40), rollout_commit_sha:'c'.repeat(40),
    diagnostic_receipt_sha256:'a'.repeat(64), documentation_policy_sha256:'a'.repeat(64),
    execution_credential_fingerprint:'a'.repeat(64), verification_credential_fingerprint:'a'.repeat(64),
    owner_user_id:'33333333-3333-4333-8333-333333333333',
    reviewer_user_id:'33333333-3333-4333-8333-333333333333',
    scope_generation:5,
  })) {
    f.signed({ ...f.review, [field]:value });
    f.execute('REVIEW_SCOPE_MISMATCH');
  }
});
test('old #492-only release cannot clear pins for a later integrated release', t => {
  const f = fixture(t);
  assert.notEqual(f.review.candidate_commit_sha, f.review.rollout_commit_sha);
  f.signed({ ...f.review, rollout_commit_sha:f.review.candidate_commit_sha });
  f.execute('REVIEW_SCOPE_MISMATCH');
  f.signed();
  f.put('trusted-pins', canonical({ ...f.pins, expected_railway_git_commit_sha:f.review.candidate_commit_sha }));
  f.execute('ROLLOUT_PLATFORM_PIN_MISMATCH');
  f.put('trusted-pins', canonical(f.pins));
  f.execute(null);
});
test('other purpose, environment, subaccount/index and duplicate credential identities are rejected', t => {
  const f = fixture(t);
  for (const [field, value] of Object.entries({
    purpose:'ARM_START', environment:'DEMO', subaccount:0, exchange_index:1,
    verification_credential_fingerprint:f.review.execution_credential_fingerprint,
    scope_generation:0,
  })) {
    f.signed({ ...f.review, [field]:value });
    f.execute('REVIEW_ENVELOPE_INVALID_OR_MISSING');
  }
});
test('missing, extra, duplicate, or noncanonical fields cannot produce a clear', t => {
  const f = fixture(t);
  const { reviewer_user_id: _, ...missing } = f.review;
  for (const input of [missing, { ...f.review, comment:'extra' }]) {
    f.signed(input); f.execute('REVIEW_ENVELOPE_INVALID_OR_MISSING');
  }
  const encodings = [
    v => Buffer.from(JSON.stringify(v, null, 2)),
    v => Buffer.concat([canonical(v), Buffer.from('\n')]),
    v => Buffer.from('{"subaccount":1,' + canonical(v).subarray(1).toString()),
    v => Buffer.concat([Buffer.from([0xef,0xbb,0xbf]), canonical(v)]),
    v => Buffer.concat([Buffer.from([0xff]), canonical(v)]),
  ];
  for (const encode of encodings) {
    f.signed(f.review, authority, encode); f.execute('REVIEW_ENVELOPE_INVALID_OR_MISSING');
  }
  f.signed();
  f.put('trusted-pins', Buffer.from('{"subaccount":1,' + canonical(f.pins).subarray(1).toString()));
  f.execute('TRUST_PINS_INVALID_OR_MISSING');
});
test('future, past, reversed, overlong and noncanonical UTC validity windows are rejected', t => {
  const f = fixture(t), date = offset => new Date(f.t0 + offset).toISOString();
  for (const [issued, expires, reason] of [
    [date(10000),date(30000),'REVIEW_NOT_YET_VALID'],
    [date(-30000),date(-10000),'REVIEW_EXPIRED'],
    [date(-1000),date(-1000),'REVIEW_VALIDITY_INVALID'],
    [date(-1000),date(86400000),'REVIEW_VALIDITY_INVALID'],
    ['2026-02-31T00:00:00.000Z',date(20000),'REVIEW_ENVELOPE_INVALID_OR_MISSING'],
    [f.review.issued_at_utc.replace('Z','+00:00'),date(20000),'REVIEW_ENVELOPE_INVALID_OR_MISSING'],
  ]) {
    f.signed({ ...f.review, issued_at_utc:issued, expires_at_utc:expires }); f.execute(reason);
  }
});
test('changed, oversized, absent, and symlinked receipt bytes are refused', t => {
  const f = fixture(t);
  f.put('receipt', Buffer.concat([f.receipt, Buffer.from('changed')]));
  f.execute('DIAGNOSTIC_RECEIPT_INVALID_OR_MISSING');
  f.put('receipt', Buffer.alloc(1048577, 'x'));
  f.execute('DIAGNOSTIC_RECEIPT_INVALID_OR_MISSING');
  unlinkSync(f.files.receipt);
  f.execute('DIAGNOSTIC_RECEIPT_INVALID_OR_MISSING');
  symlinkSync(f.files.signature, f.files.receipt);
  f.execute('DIAGNOSTIC_RECEIPT_INVALID_OR_MISSING');
});
