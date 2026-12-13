import assert from "node:assert/strict";
import test from "node:test";
import {readFileSync} from "node:fs";
import {selectedAllInCashBudgetFunded as funded} from "./selectedAllInCashBudget";
import {makeCashAllInAllocationPreset} from "./sharedPresets";
const cashAllocationPresetId=(percent:number)=>makeCashAllInAllocationPreset(percent).id;

test("an approved selected $50 budget refuses another entry after cash falls to 77 cents",()=>{
 const p=cashAllocationPresetId(100);
 const check=(cash:bigint,reserved=0n)=>funded({presetId:p,
   selectedBudgetCents:5000,cashMicros:cash,otherReservedMicros:reserved});
 assert.equal(check(50_000_000n),true);
 assert.equal(check(49_990_000n),false);
 assert.equal(check(770_000n),false);
 assert.equal(check(0n),false);
 assert.equal(check(50_000_000n,1n),false);
 assert.equal(check(50_010_000n,10_000n),true);
 assert.equal(check(50_000_000n,-1n),false);
 assert.equal(check(50_000_000n,50_000_001n),false);
});

test("selected stake is funded even at 1%, 6%, 20%, 100%; percent is not a 5x bankroll demand",()=>{
 for(const selected of [500,2000,10000,100000,800000,2500000]){
  for(const pct of [1,6,20,100]){
   const id=cashAllocationPresetId(pct);
   const cash=BigInt(selected)*10000n;
   assert.equal(funded({presetId:id,selectedBudgetCents:selected,
     cashMicros:cash,otherReservedMicros:0n}),true,
     `stake ${selected} pct ${pct}`);
   assert.equal(funded({presetId:id,selectedBudgetCents:selected,
     cashMicros:cash-1n,otherReservedMicros:0n}),false);
  }
 }
});

test("failed signed cash/readbacks never create trade authority; preapproved legacy policies are unchanged",()=>{
 const presetId=cashAllocationPresetId(6);
 for(const cash of ["not-a-microcash-string","NaN","-1"])
  assert.equal(funded({presetId,selectedBudgetCents:10000,
   cashMicros:cash,otherReservedMicros:"0"}),false);
 assert.equal(funded({presetId,selectedBudgetCents:10000,
   cashMicros:"100000000",otherReservedMicros:"garbage"}),false);
 assert.equal(funded({presetId,selectedBudgetCents:null,
   cashMicros:"100000000",otherReservedMicros:"0"}),false);
 // Historical policies need separate opt-in and are not reinterpreted.
 assert.equal(funded({presetId:"strata-test-c52c53-20pct-v1",
   selectedBudgetCents:10000,cashMicros:"770000",otherReservedMicros:"0"}),true);
});

test("initial preflight, inert V2 recross preparation and final wire use the exact cash funding proof",()=>{
 const source=readFileSync("src/lib/v13-production/executor.ts","utf8");
 // Verify each distinct guard and its inputs, rather than just counting calls.
 // The additional V2 preparation check does not grant order authority.
 assert.match(source,/requireProof\(selectedAllInCashBudgetFunded\(\{\s*presetId:stake\.presetId,\s*selectedBudgetCents:stake\.capitalCents,\s*cashMicros:money\(a\.cash_micros\),\s*otherReservedMicros:money\(a\.reserved_micros\),?\s*\}\),"production_selected_stake_budget_unfunded"\)/);
 assert.match(source,/requireProof\(stake\.cents<=p\.maxEntryStakeCents&&selectedAllInCashBudgetFunded\(\{\s*presetId:stake\.presetId,\s*selectedBudgetCents:stake\.capitalCents,\s*cashMicros:money\(a\.cash_micros\),\s*otherReservedMicros:money\(a\.reserved_micros\)\}\),\s*"v2_prepare_stake_unfunded"\)/);
 assert.match(source,/requireProof\(selectedAllInCashBudgetFunded\(\{\s*presetId:\(i\.decision\.riskPresetId as string\|null\|undefined\),\s*selectedBudgetCents:p\.capitalLimitCents,\s*cashMicros:money\(a\.cash_micros\),\s*otherReservedMicros:otherReserved,?\s*\}\),"production_final_selected_stake_budget_unfunded"\)/);
 assert.equal((source.match(/selectedAllInCashBudgetFunded\(/g)||[]).length,3);
});
