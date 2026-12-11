import test from "node:test";
import assert from "node:assert/strict";
import { repriceVerifiedEntryFee, validEntryFeePriceGrid, type EntryFeePriceGrid } from "./entryCashFeeRepricing";
import { maximumEntryCashDebitPerContractMicros, maximumEntryFeePerContractMicros,
  maximumExitFeePerContractMicros } from "./microLiveEntryFees";
import { ENTRY_CASH_RISK_VERSION, cashRiskFeeFingerprint, cashRiskModelFingerprint,
  entryCashProof, validEntryCashRisk } from "./v13EntryCashRisk";
import { digest } from "./v13-production/types";
import type { V13VerifiedFeeEvidence } from "./v13LiveMoneyEntryPreflight";

const full: EntryFeePriceGrid = { structure: "deci_cent", ranges: [{ start: "0.0000", end: "1.0000", step: "0.0001" }] };
const tapered: EntryFeePriceGrid = { structure: "tapered_deci_cent", ranges: [
  { start: "0.0000", end: "0.1000", step: "0.0010" },
  { start: "0.1000", end: "0.9000", step: "0.0100" },
  { start: "0.9000", end: "1.0000", step: "0.0010" },
] };
function ticks(grid: EntryFeePriceGrid): number[] {
  const values = new Set<number>();
  for (const r of grid.ranges) for (let t = Math.round(Number(r.start) * 10000);
    t <= Math.round(Number(r.end) * 10000); t += Math.round(Number(r.step) * 10000)) {
    if (t > 0 && t < 10000) values.add(t);
  }
  return [...values].sort((a, b) => a - b);
}
function fixture(grid = full, side: "YES" | "NO" = "YES", price = .37): V13VerifiedFeeEvidence {
  const identity = { version: ENTRY_CASH_RISK_VERSION, marketTicker: "KXBTC15M-TEST-000", side,
    policyHash: "a".repeat(64), artifactDigest: "b".repeat(64), feeMetadataDigest: "c".repeat(64),
    seriesDigest: "d".repeat(64), gridDigest: digest(grid) };
  const selectedSide = side === "YES" ? "yes" : "no";
  const cashRisk = { ...identity, modelFingerprint: cashRiskModelFingerprint(identity), gridEvidence: structuredClone(grid),
    entryCashDebitPerContractMicros: maximumEntryCashDebitPerContractMicros(1, price.toFixed(4), grid.ranges, selectedSide)!,
    entryTradeFeePerContractMicros: maximumEntryFeePerContractMicros(1, price.toFixed(4), ticks(grid), selectedSide)!,
    exitLossPerContractMicros: maximumExitFeePerContractMicros(1, ticks(grid), selectedSide)! };
  const result = { policyVersion: "verified-test-policy", sourceUrl: "https://invalid.test/fees", formulaVersion: "verified-formula",
    verifiedAtMs: 12345, contracts: 1, limitPrice: price, fingerprint: "", cashRisk,
    reservedEntryFeeCents: Math.ceil(cashRisk.entryTradeFeePerContractMicros / 10000),
    reservedExitFeeCents: Math.ceil(cashRisk.exitLossPerContractMicros / 10000) };
  result.fingerprint = cashRiskFeeFingerprint(result);
  assert.equal(validEntryCashRisk(result), true);
  return result;
}

test("selected 38-cent fee is recomputed from a verified 37-cent basis, not borrowed or capped to basis count", () => {
  for (const grid of [full, tapered]) for (const side of ["YES", "NO"] as const) {
    const old = fixture(grid, side), before = structuredClone(old);
    assert.equal(validEntryFeePriceGrid(old, grid), true);
    const selected = repriceVerifiedEntryFee(old, grid, 3, .38)!;
    assert.ok(selected); assert.equal(selected.contracts, 3); assert.equal(selected.limitPrice, .38);
    assert.equal(selected.cashRisk!.entryTradeFeePerContractMicros, 16500);
    assert.equal(old.cashRisk!.entryTradeFeePerContractMicros, 16400);
    assert.equal(selected.reservedEntryFeeCents, 5); assert.equal(selected.reservedExitFeeCents, 300);
    assert.equal(entryCashProof(selected, 3, 625)!.plannedAllInCents, 600);
    assert.equal(validEntryCashRisk(selected), true); assert.notEqual(selected.fingerprint, old.fingerprint);
    assert.deepEqual(old, before);
    assert.equal(selected.cashRisk!.modelFingerprint, old.cashRisk!.modelFingerprint);
    assert.equal(selected.cashRisk!.gridDigest, old.cashRisk!.gridDigest);
    for (const key of ["policyVersion", "sourceUrl", "formulaVersion", "verifiedAtMs"] as const) assert.equal(selected[key], old[key]);
  }
});

test("an asymmetric YES grid is complemented for NO prices, including on-grid membership", () => {
  const grid: EntryFeePriceGrid = { structure: "deci_cent", ranges: [{ start: "0.2000", end: "0.4000", step: "0.1000" }] };
  const yes = fixture(grid, "YES", .2), no = fixture(grid, "NO", .6);
  assert.ok(repriceVerifiedEntryFee(yes, grid, 3, .3));
  assert.equal(repriceVerifiedEntryFee(yes, grid, 3, .7), null);
  assert.ok(repriceVerifiedEntryFee(no, grid, 3, .7));
  assert.equal(repriceVerifiedEntryFee(no, grid, 3, .3), null);
  assert.equal(repriceVerifiedEntryFee(no, grid, 3, .65), null);
});

test("missing, modified, reversed, overlapping, oversized and out-of-range grids fail closed", () => {
  const fee = fixture();
  const bad: unknown[] = [undefined, null, {}, { ...full, structure: "unknown" }, { ...full, extra: true },
    { ...full, ranges: [] }, { ...full, ranges: Array(101).fill(full.ranges[0]) },
    { ...full, ranges: [{ start: "0.0000", end: "1.0000", step: "0.0010" }] },
    { ...full, ranges: [{ start: "0.5000", end: "0.1000", step: "0.0100" }] },
    { ...full, ranges: [{ start: "-0.0010", end: "1.0000", step: "0.0100" }] },
    { ...full, ranges: [{ start: "0.0000", end: "1.0001", step: "0.0001" }] },
    { ...full, ranges: [{ start: "0.0000", end: "1.0000", step: "0.0000" }] },
    { ...full, ranges: [{ start: "0.0000", end: "0.9999", step: "0.0100" }] },
    { ...full, ranges: [{ start: "0", end: "1.0000", step: "0.0001" }] },
    { ...full, ranges: [{ start: "0.0000", end: "1.0000", step: "1e-4" }] },
    { ...full, ranges: [{ start: "0.0000", end: "1.0000", step: "0.0001", extra: true }] },
    { ...full, ranges: [{ start: "0.0000", end: "0.5000", step: "0.1000" }, { start: "0.4000", end: "1.0000", step: "0.1000" }] },
  ];
  for (const grid of bad) {
    assert.equal(validEntryFeePriceGrid(fee, grid), false); assert.equal(repriceVerifiedEntryFee(fee, grid, 3, .38), null);
  }
  // Malformed ranges remain rejected even if a caller repairs the unkeyed hashes.
  for (const grid of bad.filter(g => g && typeof g === "object" && (g as {ranges?:unknown}).ranges)) {
    const tampered = structuredClone(fee); tampered.cashRisk!.gridDigest = digest(grid);
    tampered.cashRisk!.modelFingerprint = cashRiskModelFingerprint(tampered.cashRisk!);
    tampered.fingerprint = cashRiskFeeFingerprint(tampered);
    if (JSON.stringify(grid) === JSON.stringify(bad[7])) continue; // valid but different grid: digest test above is sufficient
    assert.equal(repriceVerifiedEntryFee(tampered, grid, 3, .38), null);
  }
});

test("old basis under-reservation cannot be laundered by recomputing receipt checksums", () => {
  for (const field of ["entryTradeFeePerContractMicros", "exitLossPerContractMicros"] as const) {
    const fee = fixture(); fee.cashRisk![field] = 100;
    fee.reservedEntryFeeCents = Math.ceil(fee.cashRisk!.entryTradeFeePerContractMicros / 10000);
    fee.reservedExitFeeCents = Math.ceil(fee.cashRisk!.exitLossPerContractMicros / 10000);
    fee.fingerprint = cashRiskFeeFingerprint(fee);
    assert.equal(validEntryCashRisk(fee), true);
    assert.equal(validEntryFeePriceGrid(fee, full), false); assert.equal(repriceVerifiedEntryFee(fee, full, 3, .38), null);
  }
});

test("whole-count, four-decimal and actual tapered-grid boundaries remain exact", () => {
  const fee = fixture(tapered);
  for (const count of [0, -1, .01, 1.5, NaN, Infinity, 1000000000]) assert.equal(repriceVerifiedEntryFee(fee, tapered, count, .38), null);
  for (const price of [0, 1, -1, NaN, Infinity, .38001, .375]) assert.equal(repriceVerifiedEntryFee(fee, tapered, 3, price), null);
  for (const price of [.001, .1, .11, .38, .9, .901, .999]) assert.ok(repriceVerifiedEntryFee(fee, tapered, 3, price));
  const large = repriceVerifiedEntryFee(fee, tapered, 999999999, .38)!;
  assert.equal(large.reservedEntryFeeCents, Number((16500n * 999999999n + 9999n) / 10000n));
});

test("repricing never reads current time, renews a receipt, mutates source or aliases its stored grid", () => {
  const fee = fixture(), before = structuredClone(fee), now = Date.now;
  let result: V13VerifiedFeeEvidence | null;
  try {
    Date.now = () => { throw Error("must not refresh authority time"); };
    result = repriceVerifiedEntryFee(fee, full, 3, .38);
  } finally { Date.now = now; }
  assert.ok(result); assert.equal(result.verifiedAtMs, 12345); assert.deepEqual(fee, before);
  const stored = fee.cashRisk as NonNullable<V13VerifiedFeeEvidence["cashRisk"]> & {gridEvidence:EntryFeePriceGrid};
  const selected = result.cashRisk as typeof stored;
  assert.notEqual(selected.gridEvidence, stored.gridEvidence); stored.gridEvidence.ranges[0]!.step = "0.0010";
  assert.equal(selected.gridEvidence.ranges[0]!.step, "0.0001");
  const missing = { ...fee, cashRisk: undefined };
  assert.equal(repriceVerifiedEntryFee(missing, full, 3, .38), null);
});

import {prepareVerifiedEntryFeeRepricing} from './entryCashFeeRepricing';
test('invocation-local repricing preserves exact outputs and cannot retain caller aliases',()=>{
 for(const grid of [full,tapered])for(const side of ['YES','NO'] as const){
  const fee=fixture(grid,side),before=structuredClone(fee),inputGrid=structuredClone(grid);
  const selected=prepareVerifiedEntryFeeRepricing(fee,inputGrid)!;assert.ok(selected);
  fee.limitPrice=.99;fee.verifiedAtMs=999999;fee.cashRisk!.entryCashDebitPerContractMicros=1;inputGrid.ranges.length=0;
  for(const price of [.01,.37,.38,.50,.99])for(const contracts of [1,3,100]){
   const expected=repriceVerifiedEntryFee(before,grid,contracts,price);
   const actual=selected(contracts,price);assert.deepEqual(actual,expected);
   if(actual){actual.cashRisk!.gridEvidence!.ranges.length=0;assert.deepEqual(selected(contracts,price),expected);}
  }
 }
});
test('invocation-local repricing rejects malformed or under-reserved original proof before selection',()=>{
 const fee=fixture();fee.reservedEntryFeeCents=0;
 assert.equal(prepareVerifiedEntryFeeRepricing(fee,full),null);
 assert.equal(prepareVerifiedEntryFeeRepricing(fixture(),{...full,ranges:[]}),null);
});

test("replay 49-cent qualifying NO, 48-cent preparation, then 49-cent executable book",async()=>{
 const {planCashBoundEntry,pinnedEntryDepthAvailable,samePinnedCashModel}=await import('./v13EntryCashRisk');
 const input={signal:"SCOUT" as const,direction:"DOWN" as const,referenceOffer:.49,
  maxStakeCents:500,bestAskDollars:"0.4800",askLevels:[
   {priceDollars:"0.4800",availableContracts:"5800.94"},
   {priceDollars:"0.4900",availableContracts:"2198.67"}],
  fee:fixture(tapered,"NO",.48),budgetCents:625};
 const baseline=planCashBoundEntry(input);
 const changed=planCashBoundEntry({...input,retainQualifiedReference:true});
 assert.ok(baseline.ok&&changed.ok);
 const final49=[{priceDollars:"0.4900",availableContracts:"3.00"}];
 assert.equal(baseline.plan.limitPrice,.48);
 assert.equal(pinnedEntryDepthAvailable("0.4900",final49,3,baseline.cashRisk.limitMicros),false);
 assert.equal(changed.plan.limitPrice,.49);
 assert.equal(changed.plan.contracts,baseline.plan.contracts);
 assert.equal(changed.plan.contracts,3);
 assert.equal(changed.plan.expectedGrossCents,144);
 assert.equal(changed.plan.worstCaseGrossCents,147);
 assert.equal(changed.cashRisk.plannedAllInCents,600);
 assert.equal(changed.feeEvidence.limitPrice,.49);
 assert.notEqual(changed.feeEvidence.fingerprint,baseline.feeEvidence.fingerprint);
 assert.equal(samePinnedCashModel(changed.feeEvidence,fixture(tapered,"NO",.49)),true);
 assert.equal(samePinnedCashModel(changed.feeEvidence,fixture(tapered,"NO",.48)),true);
 assert.equal(pinnedEntryDepthAvailable("0.4900",final49,3,changed.cashRisk.limitMicros),true);
 // Model liquidity changing AFTER the final read. A qualified signal itself
 // promises neither an executable book nor a fill at the actual matching engine.
 const match=(limitMicros:number,askMicros:number,depth:number)=>askMicros<=limitMicros?Math.min(3,depth):0;
 assert.equal(match(baseline.cashRisk.limitMicros,490000,3),0);
 assert.equal(match(changed.cashRisk.limitMicros,490000,3),3);
 assert.equal(match(changed.cashRisk.limitMicros,480000,3),3);
 assert.equal(match(changed.cashRisk.limitMicros,500000,3),0);
 for(const [ask,depth] of [["0.5000","100"],["0.4900","2.99"]])
  assert.equal(pinnedEntryDepthAvailable(ask!,[{priceDollars:ask!,availableContracts:depth!}],3,changed.cashRisk.limitMicros),false);
 const maxStake=planCashBoundEntry({...input,maxStakeCents:146,retainQualifiedReference:true});
 assert.ok(maxStake.ok);assert.equal(maxStake.plan.limitPrice,.48);
 const gap=planCashBoundEntry({...input,referenceOffer:.50,askLevels:[...input.askLevels,{priceDollars:"0.5000",availableContracts:"100"}],retainQualifiedReference:true});
 assert.ok(gap.ok);assert.equal(gap.plan.limitPrice,.49);
 const missing=planCashBoundEntry({...input,askLevels:[input.askLevels[0]!],retainQualifiedReference:true});
 assert.ok(missing.ok);assert.equal(missing.plan.limitPrice,.48);
 const unaffordable=planCashBoundEntry({...input,budgetCents:199,retainQualifiedReference:true});
 assert.equal(unaffordable.ok,false);
 const cap=planCashBoundEntry({...input,fee:fixture(tapered,"NO",.60),referenceOffer:.61,bestAskDollars:"0.6000",askLevels:[{priceDollars:"0.6000",availableContracts:"4"},{priceDollars:"0.6100",availableContracts:"4"}],retainQualifiedReference:true});
 assert.ok(cap.ok);assert.equal(cap.plan.limitPrice,.60);
});

test("original Scout 51, PREPARE 48 and FINAL 49: seal one visible cent under fixed HOLD budget",async()=>{
 const {planCashBoundEntry,pinnedEntryDepthAvailable,samePinnedCashModel}=await import('./v13EntryCashRisk');
 const fee=fixture(tapered,"YES",.48),holdPolicyHash=fee.cashRisk!.policyHash;
 const input={signal:"SCOUT" as const,direction:"UP" as const,referenceOffer:.51,maxStakeCents:1500,
  bestAskDollars:"0.4800",askLevels:[{priceDollars:"0.4800",availableContracts:"17496.83"},
   {priceDollars:"0.4900",availableContracts:"6566.09"},{priceDollars:"0.5000",availableContracts:"9017.36"}],
  retainQualifiedReference:true,fee,budgetCents:1500,holdPolicyHash};
 const result=planCashBoundEntry(input);
 assert.ok(result.ok);assert.equal(result.plan.limitPrice,.49);assert.equal(result.plan.contracts,15);
 assert.equal(result.cashRisk.plannedAllInCents,1500);
 assert.equal(samePinnedCashModel(result.feeEvidence,fixture(tapered,"YES",.49)),true);
 assert.equal(pinnedEntryDepthAvailable("0.4900",[{priceDollars:"0.4900",availableContracts:"15.00"}],15,result.cashRisk.limitMicros),true);
 assert.equal(pinnedEntryDepthAvailable("0.4900",[{priceDollars:"0.4900",availableContracts:"14.99"}],15,result.cashRisk.limitMicros),false);
 assert.equal(samePinnedCashModel(result.feeEvidence,fixture(tapered,"YES",.50)),false);
 const noIntermediate=planCashBoundEntry({...input,askLevels:[input.askLevels[0]!,input.askLevels[2]!]});
 assert.ok(noIntermediate.ok);assert.equal(noIntermediate.plan.limitPrice,.48);
 const capped=planCashBoundEntry({...input,referenceOffer:.48});
 assert.ok(capped.ok);assert.equal(capped.plan.limitPrice,.48);
});
