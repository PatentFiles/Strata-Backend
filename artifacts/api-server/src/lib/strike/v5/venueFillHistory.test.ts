import assert from "node:assert/strict";
import test from "node:test";
import { createVerify, generateKeyPairSync, constants } from "node:crypto";
import { collectKalshiV5Fills, normalizeKalshiV5Fill } from "./venueFillHistory";
import { WarrenV5Venue } from "./venueOrders";
import type { V5OrderRecord } from "./orderLifecycle";

const NOW = Date.parse("2026-12-23T12:00:00Z");
const market = "KXBTC15M-26DEC231215-15";
function order(): V5OrderRecord {
  return {version:"V5_ORDER_1", accountBinding:"a".repeat(64),policyHash:"b".repeat(64),
    ownerId:"owner-111", accountId:"account-111",intentId:"i-123",
    clientOrderId:"w5-123",exchangeOrderId:"exch-001",market,side:"YES",
    action:"BUY",mode:"POST_ONLY_GTC",priceMicros:450_000,requestedHundredths:300,
    filledHundredths:0,observedFillIds:[],observedFillDigests:{},
    reservationMicros:"1360000",phase:"RESTING",revision:1,cancelAttemptCount:0,
    closeMs:NOW+900_000,createdMs:NOW,lastObservedMs:NOW};
}
function fill(id = "fill-1") {
  return {fill_id:id,trade_id:id,exchange_index:2,order_id:"exch-001",
    ticker:market,market_ticker:market,outcome_side:"yes",book_side:"bid",
    count_fp:"1.00",yes_price_dollars:"0.450000",no_price_dollars:"0.550000",
    is_taker:false,fee_cost:"0.001200",
    subaccount_number:1,created_time:new Date(NOW+1_000).toISOString()};
}
test("Kalshi V2 fill decodes precise contract cash and official fee, not a floating estimate",()=>{
  const normalized = normalizeKalshiV5Fill(fill(),order());
  assert.equal(normalized.quantityHundredths,100);
  assert.equal(normalized.priceMicros,450_000);
  assert.equal(normalized.grossMicros,"450000");
  assert.equal(normalized.feeMicros,"1200");
  assert.equal(normalized.occurredAtMs,NOW+1_000);
});
test("rejects cross-owner subaccount, shard, wrong order, wrong directional exposure",()=>{
  const f=fill();
  assert.throws(()=>normalizeKalshiV5Fill({...f,subaccount_number:0},order()),/owner_order_scope_invalid/);
  assert.throws(()=>normalizeKalshiV5Fill({...f,exchange_index:3},order()),/owner_order_scope_invalid/);
  assert.throws(()=>normalizeKalshiV5Fill({...f,order_id:"other"},order()),/owner_order_scope_invalid/);
  assert.throws(()=>normalizeKalshiV5Fill({...f,book_side:"ask"},order()),/direction_or_mode_mismatch/);
  assert.throws(()=>normalizeKalshiV5Fill({...f,is_taker:true},order()),/direction_or_mode_mismatch/);
});
test("refuses inconsistent complement prices, insufficient source time, and unexpected charges",()=>{
  const f=fill();
  assert.throws(()=>normalizeKalshiV5Fill({...f,no_price_dollars:"0.550100"},order()),/complement_price_invalid/);
  assert.throws(()=>normalizeKalshiV5Fill({...f,created_time:undefined},order()),/timestamp_missing/);
  assert.throws(()=>normalizeKalshiV5Fill({...f,fee_cost:"-0.03"},order()),/fixed_point_dollars/);
  assert.throws(()=>normalizeKalshiV5Fill({...f,yes_price_dollars:"0.460000",no_price_dollars:"0.540000"},order()),/exceeds_original_limit/);
});
test("NO-side and SELL-side normalization use canonical outcome exposure rather than deprecated action",()=>{
  const noOrder={...order(),side:"NO" as const,priceMicros:550_000};
  const noFill={...fill(),outcome_side:"no",book_side:"ask"};
  assert.equal(normalizeKalshiV5Fill(noFill,noOrder).priceMicros,550_000);
  const exitOrder={...order(),side:"YES" as const,action:"SELL" as const,
    mode:"IOC" as const,priceMicros:450_000};
  assert.equal(normalizeKalshiV5Fill({...fill(),outcome_side:"no",book_side:"ask",
    is_taker:true},exitOrder).action,"SELL");
});
test("all cursor pages required; duplicate identical IDs accepted, conflicting IDs rejected",async()=>{
  const expected=order();
  let read=0;
  const report=await collectKalshiV5Fills(expected,async cursor=>{
    read++;
    return cursor===null ? {fills:[fill("f1")],cursor:"next"} :
      {fills:[fill("f1"),fill("f2")],cursor:""};
  });
  assert.equal(read,2);
  assert.equal(report.historyComplete,true);
  assert.equal(report.financiallyReconciled,false);
  assert.deepEqual(report.fills.map(x=>x.id),["f1","f2"]);
  assert.match(report.historyDigest,/^[0-9a-f]{64}$/);
  await assert.rejects(()=>collectKalshiV5Fills(expected,async cursor=>
    cursor===null ? {fills:[fill("f1")],cursor:"next"} :
    {fills:[{...fill("f1"),fee_cost:"0.002000"}],cursor:""}),/conflicting_pages/);
});
test("cursor cycle or truncated data never marks fills complete",async()=>{
  await assert.rejects(()=>collectKalshiV5Fills(order(),async()=>({fills:[],cursor:"cycle"})),/cursor_cycle/);
  await assert.rejects(()=>collectKalshiV5Fills(order(),async cursor=>({fills:[],cursor:cursor===null?"later":"later2"}),2),/pagination_incomplete/);
  await assert.rejects(()=>collectKalshiV5Fills(order(),async()=>({fills:[],cursor:null as unknown as string})),/page_invalid/);
  await assert.rejects(()=>collectKalshiV5Fills(order(),async()=>({fills:Array(1001).fill(fill()),cursor:""})),/page_invalid/);
});
test("authenticated signed GET scans all order pages with fresh per-page check and ignores query in signing",async()=>{
  const {privateKey,publicKey}=generateKeyPairSync("rsa",{modulusLength:2048,
    publicKeyEncoding:{type:"spki",format:"pem"},privateKeyEncoding:{type:"pkcs8",format:"pem"}});
  let calls=0,authority=0;
  const venue=new WarrenV5Venue({keyId:"KEY",privateKeyPem:privateKey,
    subaccount:1,exchangeIndex:2},async(url,init)=>{
      calls++;
      const target=String(url);
      assert.equal(init?.method,"GET");
      if (calls === 1) assert.match(target,/historical\/cutoff$/);
      else {assert.match(target,/portfolio\/fills\?order_id=exch-001/);
        assert.match(target,/subaccount=1/);}
      const headers=init!.headers as Record<string,string>;
      const path=new URL(target).pathname;
      const verifier=createVerify("sha256");
      verifier.update(headers["KALSHI-ACCESS-TIMESTAMP"]+"GET"+path);
      verifier.end();
      assert.equal(verifier.verify({key:publicKey,padding:constants.RSA_PKCS1_PSS_PADDING,
        saltLength:32},headers["KALSHI-ACCESS-SIGNATURE"],"base64"),true);
      assert.equal(authority,calls);
      return Response.json(calls===1 ? {trades_created_ts:"2026-11-05T00:00:00Z"} :
        calls===2 ? {fills:[fill("f1")],cursor:"p2"} :
        {fills:[fill("f2")],cursor:""});
    },()=>NOW);
  const report=await venue.getFills(order(),async()=>{authority++});
  assert.equal(calls,3);
  assert.equal(report.fills.length,2);
  assert.equal(report.financiallyReconciled,false);
});

test("archive cutoff makes live-only fill history unqualified before any paginated fill read",async()=>{
  const {privateKey}=generateKeyPairSync("rsa",{modulusLength:2048,
    publicKeyEncoding:{type:"spki",format:"pem"},privateKeyEncoding:{type:"pkcs8",format:"pem"}});
  let calls=0;
  const venue=new WarrenV5Venue({keyId:"KEY",privateKeyPem:privateKey,
    subaccount:1,exchangeIndex:2},async()=>{
      calls++;
      return Response.json({trades_created_ts:new Date(NOW-30_000).toISOString()});
    },()=>NOW);
  await assert.rejects(()=>venue.getFills(order(),async()=>{}),/fill_archive_boundary_unverified/);
  assert.equal(calls,1);
});
test("bad historical cutoff result refuses all fills",async()=>{
  const {privateKey}=generateKeyPairSync("rsa",{modulusLength:2048,
    publicKeyEncoding:{type:"spki",format:"pem"},privateKeyEncoding:{type:"pkcs8",format:"pem"}});
  let calls=0;
  const venue=new WarrenV5Venue({keyId:"KEY",privateKeyPem:privateKey,
    subaccount:1,exchangeIndex:2},async()=>{
      calls++;
      return Response.json({trades_created_ts:null});
    },()=>NOW);
  await assert.rejects(()=>venue.getFills(order(),async()=>{}),/fill_archive_boundary_unverified/);
  assert.equal(calls,1);
});
