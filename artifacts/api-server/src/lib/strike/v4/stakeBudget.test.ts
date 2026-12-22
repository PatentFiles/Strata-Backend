import test from "node:test";
import assert from "node:assert/strict";
import { approvedStrikeStakeMicros, stakeFloorReached } from "./stakeBudget";

const canStop = (cash: string, stake: string, reserved="0",heldPosition=false,unresolvedIntent=false) =>
  stakeFloorReached({cashMicros:cash,reservedMicros:reserved,approvedStakeMicros:stake,heldPosition,unresolvedIntent});

test("stake is the owner-approved fee-inclusive maximum; no hidden percentage",()=>{
  assert.equal(approvedStrikeStakeMicros(2000,2000),"20000000");
  assert.equal(approvedStrikeStakeMicros(4500,4500),"45000000");
  assert.equal(approvedStrikeStakeMicros(2000,1500),"15000000");
  assert.throws(()=>approvedStrikeStakeMicros(2000,0),/saved_stake_invalid/);
});
test("$100 balance with $50 stake stops after two complete losses",()=>{
  assert.equal(canStop("100000000","50000000"),false);
  assert.equal(canStop("50000000","50000000"),false);
  assert.equal(canStop("0","50000000"),true);
});
test("$50 balance with $20 stake stops when only $10 remains",()=>{
  assert.equal(canStop("50000000","20000000"),false);
  assert.equal(canStop("30000000","20000000"),false);
  assert.equal(canStop("10000000","20000000"),true);
  assert.equal(canStop("7300000","45000000"),true);
});
test("pending positions, unresolved orders, and reservations defer disarm",()=>{
  assert.equal(canStop("10000000","20000000","0",true),false);
  assert.equal(canStop("10000000","20000000","0",false,true),false);
  assert.equal(canStop("10000000","20000000","1000000"),false);
  assert.throws(()=>canStop("oops","20000000"),/evidence_invalid/);
  assert.throws(()=>canStop("10000000","20000000","20000000"),/evidence_invalid/);
});
