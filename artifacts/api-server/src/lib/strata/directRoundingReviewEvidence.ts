import {createHash} from "node:crypto";

// Redacted completion event from the original guarded Railway deployment.
// Keep only the non-secret commitments. The omitted account and BOTH current
// fingerprints have to reproduce the original preflight digest byte for byte.
// This is historical review material. It has no expiry extension or wire use.
export type Diagnostic = Readonly<{
  deploymentId: string; diagnosticSha: string; observedAtMs: number;
  keyMetadataDigest: string; balanceResponseDigest: string; receiptDigest: string;
}>;
export const retainedDiagnostic: Diagnostic = Object.freeze({
  deploymentId: "d45975d8-79b5-4a96-b6c5-f4d7a81d5d48",
  diagnosticSha: "1d3acdb4841aff475346d48d22d2701377e40c80",
  observedAtMs: 1797036809539,
  keyMetadataDigest: "9d15dcda5d27d1afed5ee31ed322dde4f3f2ebba66d365505aca7f898ca71741",
  balanceResponseDigest: "71b7a0ea3c4bb64afa4f479943669330a6aaa0dc6b00ac191122415fde9c3a1d",
  receiptDigest: "6afb18765c65cef4513072f5cbb929e607850b56d8f889c1e831c21429f75e33",
});

export const roundingPolicy = Object.freeze({
  source: "https://docs.kalshi.com/getting_started/fee_rounding",
  directBalanceMicros: 100, nonDirectBalanceMicros: 10_000,
  tradeFee: "ceil_to_one_microdollar",
  balanceChange: "floor_signed_revenue_less_trade_fee_to_member_precision",
  futureRebateCredited: false,
});
export const sha256 = (bytes: string) => createHash("sha256").update(bytes).digest("hex");
export const policyDigest = sha256(JSON.stringify(roundingPolicy));
// Exact fee-rounding document plus the only qualified strategy and entry route.
export const controlledRunRules = sha256("DIRECT_OWNER_RUN_V2:1:2:CHAMPION:NATIVE_ZERO:"+policyDigest);
export const isDigest = (value: unknown): value is string =>
  typeof value === "string" && /^[0-9a-f]{64}$/.test(value);
export const isAccount = (value: unknown): value is string =>
  typeof value === "string" && /^strata-account-[0-9a-f]{24}$/.test(value);
export const isUser = (value: unknown): value is string =>
  typeof value === "string" && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(value);

export type Binding = {
  accountId: string; executionFingerprint: string; verificationFingerprint: string;
};

/** Exact V1 object insertion order from directRoundingPreflight and
 * directAccountRoundingRecords. A digest comparison alone cannot authenticate
 * a log. The diagnostic must come from the server's retained event above. */
export function matchesDiagnostic(event: Diagnostic, binding: Binding, nowMs: number) {
  const {accountId, executionFingerprint, verificationFingerprint} = binding;
  if (!isAccount(accountId) || !isUser(event.deploymentId) || !/^[0-9a-f]{40}$/.test(event.diagnosticSha)
    || !isDigest(executionFingerprint) || !isDigest(verificationFingerprint)
    || executionFingerprint === verificationFingerprint || !isDigest(event.receiptDigest)
    || !isDigest(event.balanceResponseDigest) || !isDigest(event.keyMetadataDigest)
    || !Number.isSafeInteger(event.observedAtMs) || event.observedAtMs <= 0
    || !Number.isSafeInteger(nowMs) || nowMs < event.observedAtMs) return false;
  return sha256(JSON.stringify({
    kind: "DIRECT_SCOPE_REVIEW_ONLY_V1", executionAuthority: "NONE",
    accountId, subaccount: 1, exchangeIndex: 2, executionFingerprint, verificationFingerprint,
    observedAtMs: event.observedAtMs, ok: true,
    balanceResponseDigest: event.balanceResponseDigest, keyMetadataDigest: event.keyMetadataDigest,
  })) === event.receiptDigest;
}
