import test from "node:test";
import assert from "node:assert/strict";
import {beginPublicMetadataRead, createPublicMetadataReadLimiter} from "./publicMetadataReadRateLimit";
import {beginPublicMetadataRead as beginWarrenPublicMetadataRead} from "../warren-runtime/v1/strata/publicMetadataReadRateLimit";
import {fetchPublicMarket} from "../strike/v4/marketFeed";
import {createPublicKalshiReadBackoff} from "../readOnlyRateLimit";
import {createEntryMetadataSnapshot} from "./entryMetadataSnapshot";
import {probeCurrentKalshiFeeApi} from "./twoSourceFeeEvidence";
const market="KXBTC15M-26OCT310100-00";
const sp="/series/KXBTC15M";
test("endpoint holds survive fresh snapshots and are scoped to stable public fetch transport",async()=>{
 let calls=0;const transport=(async()=>{calls++;return new Response("{}",{status:429,headers:{"retry-after":"60","content-type":"application/json"}});}) as typeof fetch;
 await assert.rejects(createEntryMetadataSnapshot(market,transport).read(sp));
 await assert.rejects(createEntryMetadataSnapshot(market,transport).read(sp));assert.equal(calls,1);
 let otherCalls=0;const other=(async()=>{otherCalls++;return Response.json({series:{}});}) as typeof fetch;
 await createEntryMetadataSnapshot(market,other).read(sp);assert.equal(otherCalls,1);
});
test("unshared listing honors its own observed429 across probe invocations",async()=>{
 let calls=0;const transport=(async()=>{calls++;return new Response("{}",{status:429,headers:{"retry-after":"60","content-type":"application/json"}});}) as typeof fetch;
 assert.equal((await probeCurrentKalshiFeeApi(transport,()=>0)).ok,false);
 assert.equal((await probeCurrentKalshiFeeApi(transport,()=>0)).ok,false);assert.equal(calls,1);
});
test("clock regression cannot expire hold; old success cannot erase concurrent429",()=>{
 let clock=10;const begin=createPublicMetadataReadLimiter(()=>0,()=>clock);
 const old=begin(sp),newer=begin(sp);newer.response(new Response(null,{status:429,headers:{"retry-after":"2"}}));
 old.success();clock=0;assert.throws(()=>begin(sp),/cooldown/);
 assert.throws(()=>begin(`/markets/${market}`),/cooldown/,"other unsigned endpoints honor the same provider hold");
 clock=2009;assert.throws(()=>begin(sp),/cooldown/);clock=2010;assert.doesNotThrow(()=>begin(sp));
});
test("public-only limiter rejects unsupported/private/changed query scope",()=>{
 const begin=createPublicMetadataReadLimiter(()=>0,()=>0);
 for(const path of ["/portfolio/orders","/markets/OTHER",sp+"?changed=1","https://evil.invalid",
  `/markets/${market}/orderbook?depth=10`, "/markets/OTHER/orderbook",
  "/markets?series_ticker=OTHER&status=open&limit=5", "/markets?series_ticker=KXBTC15M&status=open&limit=5&cursor=extra"])
  assert.throws(()=>begin(path),/scope_invalid/);
});

test("parallel endpoint 429 responses share one 30s origin hold without multiplying backoff", () => {
  let clock = 10;
  const begin = createPublicKalshiReadBackoff(() => 0, () => clock);
  const paths = [sp, "/events/" + market, "/events/fee_changes?event_ticker=" + market + "&limit=100"];
  const attempts = paths.map(path => begin(path));
  const lateSuccess = begin("/markets/" + market);
  for (const attempt of attempts) {
    assert.equal(attempt.blocked, null);
    if (attempt.blocked) throw Error("unexpected_cooldown");
    assert.equal(attempt.limited(null).remainingMs, 30_000);
  }
  assert.equal(lateSuccess.blocked, null);
  if (lateSuccess.blocked) throw Error("unexpected_cooldown");
  lateSuccess.success();
  assert.equal(begin("/markets/" + market + "/orderbook").blocked?.remainingMs, 30_000);
  clock = 30_009;
  assert.equal(begin("/markets?series_ticker=KXBTC15M&status=open&limit=5").blocked?.remainingMs, 1);
  clock = 30_010;
  const resumed = begin(sp);
  assert.equal(resumed.blocked, null);
  if (resumed.blocked) throw Error("unexpected_cooldown");
  resumed.success();
  // Recovery resets only this endpoint's history, preserving the existing
  // independent exponential policy on endpoints that have not recovered.
  const reset = begin(sp);
  if (reset.blocked) throw Error("unexpected_cooldown");
  assert.equal(reset.limited(null).remainingMs, 30_000);
});

test("origin cooldown preserves subsequent 60s endpoint backoff and accepted public scope", () => {
  let clock = 0;
  const begin = createPublicKalshiReadBackoff(() => 0, () => clock);
  const first = begin(sp);
  if (first.blocked) throw Error("unexpected_cooldown");
  assert.equal(first.limited(null).remainingMs, 30_000);
  clock = 30_000;
  const repeated = begin(sp);
  if (repeated.blocked) throw Error("unexpected_cooldown");
  assert.equal(repeated.limited(null).remainingMs, 60_000);
  clock = 89_999;
  assert.equal(begin("/markets/" + market + "/orderbook").blocked?.remainingMs, 1);
  clock = 90_000;
  assert.equal(begin("/markets/" + market + "/orderbook").blocked, null);
  assert.equal(begin("/markets?series_ticker=KXBTC15M&status=open&limit=5").blocked, null);
});

test("root and frozen Warren fee wrappers share unsigned backoff with STRIKE in both directions", async () => {
  for (const [source, other] of [
    [beginPublicMetadataRead, beginWarrenPublicMetadataRead],
    [beginWarrenPublicMetadataRead, beginPublicMetadataRead],
  ]) {
    let calls = 0;
    const transport = (async () => {
      calls++;
      return Response.json({}, { status: 429 });
    }) as typeof fetch;
    const attempt = source(transport, sp);
    attempt.response(await transport("https://external-api.kalshi.com/trade-api/v2" + sp));
    assert.throws(() => other(transport, "/markets/" + market), /cooldown/);
    assert.equal((await fetchPublicMarket(transport, { attempts: 3, retryDelayMs: 0 })).ok, false);
    assert.equal(calls, 1, "one wrapper's 429 blocks the other wrapper and background quote HTTP");
  }
});
