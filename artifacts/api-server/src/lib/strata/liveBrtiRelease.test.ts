import assert from "node:assert/strict";
import test from "node:test";
import { liveBrtiMode } from "./liveBrtiRelease";

const SHA="b".repeat(40);
const release={
 NODE_ENV:"production",RAILWAY_GIT_COMMIT_SHA:SHA,STRATA_LIVE_BRTI_ENABLED:"true",
 STRATA_LIVE_BRTI_SHA:SHA,STRATA_CF_BRTI_SHADOW_ENABLED:"true",
 STRATA_CF_BRTI_5HZ_SHADOW_ENABLED:"true",
} as const;

test("BRTI worker release is exact-SHA and requires the authenticated socket",()=>{
 assert.equal(liveBrtiMode(SHA,release),"kalshi_authenticated_5hz");
 for(const bad of [
  {...release,RAILWAY_GIT_COMMIT_SHA:"a".repeat(40)},
  {...release,STRATA_LIVE_BRTI_SHA:"c".repeat(40)},
  {...release,NODE_ENV:"test"},
  {...release,STRATA_CF_BRTI_SHADOW_ENABLED:"false"},
  {...release,STRATA_CF_BRTI_5HZ_SHADOW_ENABLED:"false"},
 ]){
  assert.throws(()=>liveBrtiMode(SHA,bad),/brti_execution_release_not_qualified/);
 }
 assert.throws(()=>liveBrtiMode("not-a-sha",release),/brti_execution_release_not_qualified/);
});

test("explicit unqualified BRTI does not fall back to unrelated BTC provider",()=>{
 assert.equal(liveBrtiMode(SHA,{...release,STRATA_LIVE_BRTI_ENABLED:"false"}),"legacy");
 assert.equal(liveBrtiMode(SHA,{...release,STRATA_LIVE_BRTI_ENABLED:undefined}),"legacy");
 assert.throws(()=>liveBrtiMode(SHA,{...release,STRATA_LIVE_BRTI_SHA:undefined}),
   /brti_execution_release_not_qualified/);
});
