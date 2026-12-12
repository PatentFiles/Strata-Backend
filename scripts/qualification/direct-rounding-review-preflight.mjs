#!/usr/bin/env node
// Proposed offline handoff only. No database, network, signing or approval capability.
import { constants as fs, openSync, fstatSync, readSync, closeSync } from 'node:fs';
import { createHash, createPublicKey, timingSafeEqual, verify } from 'node:crypto';

const PURPOSE = 'STRATA_DIRECT_ROUNDING_REVIEW_HANDOFF_V1';
const TRUST_KIND = 'STRATA_DIRECT_ROUNDING_OUT_OF_BAND_PINS_V1';
const MAX_VALIDITY_MS = 24 * 60 * 60 * 1000;
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;
const sha40 = /^(?!0{40}$)[0-9a-f]{40}$/;
const hex64 = /^(?!0{64}$)[0-9a-f]{64}$/;
const account = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,159}$/;
const timestamp = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/;
const scope = {
  account_id: v => typeof v === 'string' && account.test(v),
  candidate_commit_sha: v => typeof v === 'string' && sha40.test(v),
  diagnostic_receipt_sha256: v => typeof v === 'string' && hex64.test(v),
  documentation_policy_sha256: v => typeof v === 'string' && hex64.test(v),
  environment: v => v === 'PRODUCTION',
  exchange_index: v => v === 2,
  execution_credential_fingerprint: v => typeof v === 'string' && hex64.test(v),
  owner_user_id: v => typeof v === 'string' && uuid.test(v),
  reviewer_user_id: v => typeof v === 'string' && uuid.test(v),
  rollout_commit_sha: v => typeof v === 'string' && sha40.test(v),
  scope_generation: v => Number.isSafeInteger(v) && v > 0,
  subaccount: v => v === 1,
  verification_credential_fingerprint: v => typeof v === 'string' && hex64.test(v),
};
const trustFields = {
  ...scope,
  kind: v => v === TRUST_KIND,
  expected_railway_git_commit_sha: v => typeof v === 'string' && sha40.test(v),
  reviewer_public_key_spki_sha256: v => typeof v === 'string' && hex64.test(v),
};
const reviewFields = {
  ...scope,
  purpose: v => v === PURPOSE,
  issued_at_utc: v => Number.isSafeInteger(exactTime(v)),
  expires_at_utc: v => Number.isSafeInteger(exactTime(v)),
};
const flags = {
  '--trusted-pins': 8192,
  '--review': 8192,
  '--public-key': 2048,
  '--signature': 256,
  '--receipt': 1048576,
};
const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
const digest = bytes => createHash('sha256').update(bytes).digest();
const sameDigest = (bytes, hex) => timingSafeEqual(digest(bytes), Buffer.from(hex, 'hex'));
const canonical = record => Buffer.from(JSON.stringify(Object.fromEntries(
  Object.keys(record).sort().map(k => [k, record[k]]),
)));
function exactTime(value) {
  if (typeof value !== 'string' || !timestamp.test(value)) return NaN;
  const ms = Date.parse(value);
  return Number.isSafeInteger(ms) && new Date(ms).toISOString() === value ? ms : NaN;
}
function parseCanonicalRecord(bytes, fields) {
  try {
    const input = JSON.parse(utf8.decode(bytes));
    const names = Object.keys(fields);
    if (!input || typeof input !== 'object' || Array.isArray(input) ||
        Object.keys(input).length !== names.length ||
        !names.every(k => Object.hasOwn(input, k) && fields[k](input[k])) ||
        input.execution_credential_fingerprint === input.verification_credential_fingerprint ||
        !bytes.equals(canonical(input))) return null;
    return input;
  } catch {
    return null;
  }
}
function canonicalBase64(value, length) {
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(value)) return null;
  const bytes = Buffer.from(value, 'base64');
  return (length === undefined || bytes.length === length) && bytes.toString('base64') === value
    ? bytes : null;
}
function lineEnding(bytes) {
  return utf8.decode(bytes).replace(/\r\n/g, '\n').replace(/\n$/, '');
}
function parsePublicKey(bytes) {
  try {
    const lines = lineEnding(bytes).split('\n');
    if (lines.pop() !== '-----END PUBLIC KEY-----' ||
        lines.shift() !== '-----BEGIN PUBLIC KEY-----' || lines.length !== 1) return null;
    const der = canonicalBase64(lines[0], 44);
    if (!der) return null;
    const key = createPublicKey({ key: der, type: 'spki', format: 'der' });
    if (key.asymmetricKeyType !== 'ed25519' ||
        !Buffer.from(key.export({ type: 'spki', format: 'der' })).equals(der)) return null;
    return { key, der };
  } catch {
    return null;
  }
}
function argumentsMap(argv) {
  if (argv.length !== 2 * Object.keys(flags).length) return null;
  const options = new Map();
  for (let i = 0; i < argv.length; i += 2) {
    const [flag, value] = [argv[i], argv[i + 1]];
    if (!Object.hasOwn(flags, flag) || options.has(flag) || !value ||
        value.startsWith('--') || value === '-' || value.includes('\0')) return null;
    options.set(flag, value);
  }
  return options;
}
function regularFile(path, max) {
  // Reject symlinks, pipes and special files. Nothing is created or altered.
  if (!Number.isInteger(fs.O_NOFOLLOW) || !Number.isInteger(fs.O_NONBLOCK)) return null;
  const fd = openSync(path, fs.O_RDONLY | fs.O_NOFOLLOW | fs.O_NONBLOCK);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size < 1 || stat.size > max) return null;
    const bytes = Buffer.alloc(max + 1);
    let size = 0;
    while (size < bytes.length) {
      const n = readSync(fd, bytes, size, bytes.length - size, null);
      if (!n) break;
      size += n;
    }
    return size > 0 && size <= max ? bytes.subarray(0, size) : null;
  } finally {
    closeSync(fd);
  }
}
function decided(argv) {
  const options = argumentsMap(argv);
  if (!options) return 'INPUTS_REQUIRED';
  const read = flag => {
    try { return regularFile(options.get(flag), flags[flag]); } catch { return null; }
  };
  // Validate independent trust and the public key before reading opaque evidence.
  const trustBytes = read('--trusted-pins');
  const trusted = trustBytes && parseCanonicalRecord(trustBytes, trustFields);
  if (!trusted) return 'TRUST_PINS_INVALID_OR_MISSING';
  if (trusted.rollout_commit_sha !== trusted.expected_railway_git_commit_sha) return 'ROLLOUT_PLATFORM_PIN_MISMATCH';
  const publicBytes = read('--public-key');
  const publicKey = publicBytes && parsePublicKey(publicBytes);
  if (!publicKey) return 'REVIEWER_PUBLIC_KEY_INVALID_OR_MISSING';
  if (!sameDigest(publicKey.der, trusted.reviewer_public_key_spki_sha256)) return 'REVIEWER_KEY_NOT_PINNED';
  const reviewBytes = read('--review');
  const review = reviewBytes && parseCanonicalRecord(reviewBytes, reviewFields);
  if (!review) return 'REVIEW_ENVELOPE_INVALID_OR_MISSING';
  const signatureBytes = read('--signature');
  let signature;
  try { signature = signatureBytes && canonicalBase64(lineEnding(signatureBytes), 64); }
  catch { return 'REVIEW_SIGNATURE_INVALID_OR_MISSING'; }
  if (!signature || !verify(null, reviewBytes, publicKey.key, signature)) return 'REVIEW_SIGNATURE_INVALID_OR_MISSING';
  if (!Object.keys(scope).every(k => review[k] === trusted[k])) return 'REVIEW_SCOPE_MISMATCH';
  const start = exactTime(review.issued_at_utc), end = exactTime(review.expires_at_utc);
  if (end <= start || end - start > MAX_VALIDITY_MS) return 'REVIEW_VALIDITY_INVALID';
  const receipt = read('--receipt');
  if (!receipt || !sameDigest(receipt, trusted.diagnostic_receipt_sha256)) return 'DIAGNOSTIC_RECEIPT_INVALID_OR_MISSING';
  const now = Date.now();
  if (!Number.isSafeInteger(now)) return 'REVIEW_VALIDITY_INVALID';
  if (now < start) return 'REVIEW_NOT_YET_VALID';
  if (now >= end) return 'REVIEW_EXPIRED';
  return null;
}
let reason;
try { reason = decided(process.argv.slice(2)); } catch { reason = 'PREFLIGHT_UNAVAILABLE'; }
process.exitCode = reason ? 1 : 0;
console.log(JSON.stringify(reason
  ? { preflight: 'DENY', reason, production_authority: 'NONE' }
  : { preflight: 'CLEAR', production_authority: 'NONE' }));
