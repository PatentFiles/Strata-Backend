import assert from "node:assert/strict";
import test from "node:test";
import type { Pool } from "@workspace/db";
import { readV5OwnerReadiness } from "./ownerReadiness";
import { STRIKE_WARREN_BOT } from "../../strategies/warrenStrikeIdentity";

const owner = "11111111-1111-4111-8111-111111111111";
const foreign = "22222222-2222-4222-8222-222222222222";
const NOW = Date.UTC(2026, 11, 23, 14, 0, 0);
const account = "synthetic-owner-scoped-account";
function fake(options: {
  hasSchema?: boolean;
  markets?: number;
  ownerFound?: boolean;
  release?: boolean;
  eligible?: boolean;
  selection?: string | null;
  latest?: string | null;
} = {}) {
  const calls: { sql:string; args:unknown[] }[] = [];
  const db = { query: async (sql:string, args:unknown[]=[]) => {
    assert.match(sql, /^\s*SELECT\b/i);
    assert.doesNotMatch(sql, /\b(?:INSERT|UPDATE|DELETE|DROP|ALTER|CREATE|TRUNCATE)\b/i);
    calls.push({sql,args});
    if (sql.includes("FROM public.v13_production_account")) {
      assert.deepEqual(args, [owner]);
      return { rows: options.ownerFound===false ? [] :
        [{id:account,selected_bot:options.selection===undefined ? STRIKE_WARREN_BOT:options.selection}] };
    }
    if (sql.includes("strata_live_decision_log_v1")) {
      assert.deepEqual(args,[account,owner]);
      assert.match(sql,/PASS','BLOCKED/);
    assert.match(sql,/5\.0\.0-data/);
      assert.match(sql,/COUNT\(DISTINCT market_ticker\)/);
      return {rows:[{market_count:options.markets??20,
        last_observed: options.latest ?? "2026-12-22T22:00:00.000Z"}]};
    }
    if (sql.includes("to_regclass")) {
      const b=options.hasSchema??false;
      return {rows:[{source_ready:b,model_ready:b,intent_ready:b}]};
    }
    if (sql.includes("strata_warren_v5_model_release")) {
      assert.equal(args[0],account);
      assert.equal(args[1],owner);
      assert.match(String(args[2]),/^[a-f0-9]{64}$/);
      return {rows: options.release===true ? [{
        admitted:options.eligible??false,
        expires_at:new Date(NOW+3600000).toISOString(),
        qualification_report:{admitted:options.eligible??false},
      }] : []};
    }
    throw Error("unexpected_query");
  } } as unknown as Pick<Pool,"query">;
  return {db,calls};
}
test("read-only V5 status shows 20 genuine markets, zero financial writes and unqualified ARM",async()=>{
  const {db,calls}=fake();
  const result=await readV5OwnerReadiness(db,owner,NOW);
  assert.equal(result.originalIndependentMarkets,20);
  assert.equal(result.targetIndependentMarkets,400);
  assert.equal(result.independentMarketsRemaining,380);
  assert.equal(result.hasV5Schema,false);
  assert.equal(result.v5ArmReady,false);
  assert.equal(result.v5StartReady,false);
  assert.equal(result.v5LiveOrdersEnabled,false);
  assert.equal(result.submittedOrders,0);
  assert.equal(result.financialWrites,0);
  assert.equal(result.v4RemainsSelected,true);
  assert.ok(result.reasons.includes("V5_PRODUCTION_SCHEMA_NOT_APPLIED"));
  assert.ok(result.reasons.includes("V5_ORIGINAL_MARKET_SAMPLE_INSUFFICIENT"));
  assert.equal(calls.length,3);
});
test("an unsigned admitted flag cannot qualify a release or change the V4 selection",async()=>{
  const {db,calls}=fake({hasSchema:true,markets:500,release:true,eligible:true});
  const result=await readV5OwnerReadiness(db,owner,NOW);
  assert.equal(result.hasV5Schema,true);
  assert.equal(result.hasOwnerModelRelease,true);
  assert.equal(result.modelReleaseAdmitted,false);
  assert.equal(result.independentMarketsRemaining,0);
  assert.equal(result.v5ArmReady,false);
  assert.equal(result.v5StartReady,false);
  assert.ok(result.reasons.includes("V5_EXACT_OWNER_SELECTION_REQUIRED"));
  assert.equal(calls.length,4);
});
test("unauthorized owner, missing account, and inconsistent live receipts refuse",async()=>{
  await assert.rejects(readV5OwnerReadiness(fake().db,"bad",NOW),/readiness_owner_invalid/);
  await assert.rejects(readV5OwnerReadiness(fake({ownerFound:false}).db,owner,NOW),/readiness_account_unverified/);
  const {db}=fake({hasSchema:true,markets:0,release:true,eligible:false});
  const result=await readV5OwnerReadiness(db,owner,NOW);
  assert.equal(result.modelReleaseAdmitted,false);
  assert.equal(result.v5LiveOrdersEnabled,false);
});
test("readiness never allows an attacker supplied foreign user/account reference",async()=>{
  const {db}=fake();
  await assert.rejects(readV5OwnerReadiness(db,foreign,NOW));
});

test("saved trial never implies full admission and missing accounting fails closed",async()=>{
 const {db}=fake({hasSchema:true,selection:"strike-quantitative-v5-trial",markets:400});
 const info=await readV5OwnerReadiness(db,owner,NOW);
 assert.equal(info.trialReleaseVerified,false);
 assert.equal(info.modelReleaseAdmitted,false);
 assert.equal(info.v5ArmReady,false);
 assert.ok(info.reasons.includes("V5_TRIAL_BUDGET_UNAVAILABLE"));
});
