import assert from "node:assert/strict";
import test from "node:test";
import { createVerify, generateKeyPairSync, constants } from "node:crypto";
import { cancelOutcomeUnknown, claimV5Cancel, digestV5OrderState,
  markV5FinanciallyReconciled, reconcileV5Order, type V5OrderRecord,
  type V5AuthenticatedSnapshot } from "./orderLifecycle";
import { cancelV5OrderPath, encodeV5Order, WarrenV5Venue,
  type V5OrderRequest } from "./venueOrders";

const NOW = Date.parse("2026-12-23T12:00:00Z");
const MARKET = "KXBTC15M-26DEC231215-15";
const hash = "a".repeat(64);
const orderId = "exch-001";
function state(): V5OrderRecord {
  return {
    version: "V5_ORDER_1", ownerId: "owner-111", accountId: "account-111",
    accountBinding: hash, policyHash: hash, intentId: "i-123",
    clientOrderId: "w5-123", exchangeOrderId: orderId,
    market: MARKET, side: "YES", action: "BUY", mode: "POST_ONLY_GTC",
    priceMicros: 450_000, requestedHundredths: 300,
    filledHundredths: 0, observedFillIds: [], observedFillDigests: {}, reservationMicros: "1360000",
    phase: "RESTING", revision: 1, cancelAttemptCount: 0,
    closeMs: NOW + 900_000, createdMs: NOW, lastObservedMs: NOW,
  };
}
function venueSnapshot(filled = 0, status: "RESTING" | "CANCELED" = "RESTING"): V5AuthenticatedSnapshot {
  const s = state();
  const fills = filled ? [{
    id:"fill-1",orderId,clientOrderId:s.clientOrderId,market:s.market,
    side:s.side,action:s.action,occurredAtMs:NOW + 2_000,
    priceMicros:450_000,quantityHundredths:filled,
    grossMicros:String(450_000 * filled / 100),feeMicros:"0",
  }] : [];
  return {
    accountBinding:hash,ownerId:s.ownerId,accountId:s.accountId,
    complete:true,authenticated:true,cashExact:true,cashMicros:"18000000",
    observedAtMs:NOW+3_000,historyExhaustiveFromMs:NOW-1,
    order: { orderId,clientOrderId:s.clientOrderId,market:s.market,
      side:s.side,action:s.action,status,initialHundredths:300,
      filledHundredths:filled,
      remainingHundredths:status==="CANCELED" ? 0 : 300-filled,
      priceMicros:s.priceMicros },
    fills,
  };
}
test("at most one durable local cancellation claim; ambiguous response preserves custody", () => {
  const first = claimV5Cancel(state(),NOW+100);
  assert.equal(first.claim,true);
  assert.equal(first.state.cancelAttemptCount,1);
  assert.equal(claimV5Cancel(first.state,NOW+150).claim,false);
  const ambiguous=cancelOutcomeUnknown(first.state);
  assert.equal(ambiguous.phase,"CANCEL_UNKNOWN");
  assert.equal(ambiguous.cancelAttemptCount,1);
  assert.equal(claimV5Cancel(ambiguous,NOW+200).claim,false);
  assert.equal(ambiguous.reservationMicros,state().reservationMicros);
});
test("zero fill, resting order and absent order cannot release funds", () => {
  const empty = venueSnapshot(0);
  assert.equal(reconcileV5Order(state(),empty).decision,"ACTIVE");
  const missing={...empty,order:null};
  assert.equal(reconcileV5Order(state(),missing).decision,"MISSING_ORDER_UNKNOWN");
  assert.equal(reconcileV5Order(state(),missing).releasesReservation,false);
});
test("partial fill while cancel is pending is counted once", () => {
  const claimed=claimV5Cancel(state(),NOW+5);
  assert.equal(claimed.claim,true);
  const s=cancelOutcomeUnknown(claimed.state);
  const fill=venueSnapshot(100,"CANCELED");
  const first=reconcileV5Order(s,fill);
  assert.equal(first.state.filledHundredths,100);
  assert.equal(first.state.phase,"TERMINAL_UNRECONCILED");
  assert.equal(first.newFills.length,1);
  assert.equal(first.releasesReservation,false);
  const again=reconcileV5Order(first.state,fill);
  assert.equal(again.newFills.length,0);
  assert.equal(again.state.filledHundredths,100);
  assert.equal(again.state.phase,"TERMINAL_UNRECONCILED");
  const changed = {...fill, fills: fill.fills.map(f=>({...f,feeMicros:"100"}))};
  assert.throws(()=>reconcileV5Order(first.state,changed),/changed_historical_fill_evidence/);
});
test("position, partial history and conflicting fills refuse financial finality", () => {
  const s=state(), data=venueSnapshot(100,"CANCELED");
  assert.throws(()=>reconcileV5Order(s,{...data,
    fills: data.fills.map(f=>({...f,feeMicros:"-1"}))}),/unverified_fill/);
  assert.throws(()=>reconcileV5Order(s,{...data,
    order:{...data.order!,filledHundredths:200}}),/fill_history_gap/);
  assert.throws(()=>reconcileV5Order(s,{...data,ownerId:"someone-else"}),/incomplete_snapshot/);
  assert.throws(()=>reconcileV5Order(s,{...data,historyExhaustiveFromMs:NOW+1}),/incomplete_snapshot/);
  const merged=reconcileV5Order(s,data).state;
  const proof = { accountBinding:hash,policyHash:hash,ownerId:s.ownerId,accountId:s.accountId,
    complete:true as const,availableCashMicros:"18000000",reservedMicros:"0",
    openExposureHundredths:"100",fillHistoryDigest:digestV5OrderState(merged),
    observedAtMs:NOW+4_000,ledgerRevision:12 };
  assert.throws(()=>markV5FinanciallyReconciled(merged,proof),/account_not_flat/);
  assert.equal(markV5FinanciallyReconciled(merged,{...proof,openExposureHundredths:"0"}).phase,"TERMINAL_RECONCILED");
});
test("zero-fill cancellation requires complete terminal order proof, then signed account reconciliation", () => {
  const completed = reconcileV5Order(state(),venueSnapshot(0,"CANCELED"));
  assert.equal(completed.decision,"TERMINAL_NO_POSITION");
  assert.equal(completed.releasesReservation,false);
  const p = { accountBinding:hash,policyHash:hash,ownerId:state().ownerId,accountId:state().accountId,
    complete:true as const,availableCashMicros:"20000000",reservedMicros:"0",
    openExposureHundredths:"0",fillHistoryDigest:digestV5OrderState(completed.state),
    observedAtMs:NOW+4_000,ledgerRevision:12 };
  const done=markV5FinanciallyReconciled(completed.state,p);
  assert.equal(done.phase,"TERMINAL_RECONCILED");
  assert.equal(reconcileV5Order(done,{...venueSnapshot(0,"CANCELED"),
    observedAtMs:NOW+5_000}).state.phase,"TERMINAL_RECONCILED");
});
const request = (): V5OrderRequest => ({
  market:MARKET,side:"YES",action:"BUY",mode:"POST_ONLY_GTC",
  priceMicros:450_000,quantityHundredths:300,clientOrderId:"w5-123",
  bestYesBidMicros:440_000,bestYesAskMicros:460_000,
  decisionAtMs:NOW,bookObservedAtMs:NOW,closeMs:NOW+900_000,
});
test("real Kalshi V2 maker order includes GTC and post_only at noncrossing bid", () => {
  const wire=encodeV5Order(request());
  assert.equal(wire.time_in_force,"good_till_canceled");
  assert.equal(wire.post_only,true);
  assert.equal(wire.side,"bid");
  assert.equal(wire.count,"3.00");
  assert.equal(wire.price,"0.4500");
  assert.equal(wire.subaccount,1);
  assert.equal(wire.exchange_index,2);
  assert.equal(wire.expiration_time,Math.floor((NOW+890_000)/1000));
  assert.throws(()=>encodeV5Order({...request(),bookObservedAtMs:NOW-1001}),/v5_order_evidence/);
  assert.throws(()=>encodeV5Order(request(),NOW+3100),/v5_order_evidence/);
  assert.throws(()=>encodeV5Order({...request(),priceMicros:460000}),/passive_quote_would_cross/);
});
test("NO-side passive buy emits ASK at complement YES price",()=>{
  const x={...request(),side:"NO" as const,priceMicros:550000};
  const wire=encodeV5Order(x);
  assert.equal(wire.side,"ask");
  assert.equal(wire.price,"0.4500");
  assert.throws(()=>encodeV5Order({...x,priceMicros:560000}),/passive_quote_would_cross/);
});
test("cancel path identifies exact v2 market, account, shard and exchange order",()=>{
  const path=cancelV5OrderPath({market:MARKET,orderId,subaccount:1,exchangeIndex:2});
  assert.equal(path,"/trade-api/v2/portfolio/events/orders/exch-001?market_ticker="+MARKET+"&subaccount=1");
  assert.equal(path.includes("exchange_index"),false);
  assert.throws(()=>cancelV5OrderPath({market:MARKET,orderId:"../bad",subaccount:1,exchangeIndex:2}),/cancel_scope_invalid/);
});
test("signed cancel callback runs before a single DELETE; response is not terminal evidence",async()=>{
  const {privateKey,publicKey}=generateKeyPairSync("rsa",{modulusLength:2048,
    publicKeyEncoding:{type:"spki",format:"pem"},privateKeyEncoding:{type:"pkcs8",format:"pem"}});
  let sent=0,final=0;
  const venue=new WarrenV5Venue({keyId:"TEST_KEY",privateKeyPem:privateKey,
    subaccount:1,exchangeIndex:2},async(url,init)=>{
      sent++;assert.equal(final,1);
      assert.equal(init?.method,"DELETE");
      const headers=init!.headers as Record<string,string>;
      const path=String(url).replace("https://external-api.kalshi.com","");
      const v=createVerify("sha256");
      v.update(headers["KALSHI-ACCESS-TIMESTAMP"]+"DELETE"+path.split("?")[0]);
      v.end();
      assert.equal(v.verify({key:publicKey,padding:constants.RSA_PKCS1_PSS_PADDING,saltLength:32},
        headers["KALSHI-ACCESS-SIGNATURE"],"base64"),true);
      const incorrectlySignedQuery=createVerify("sha256");
      incorrectlySignedQuery.update(headers["KALSHI-ACCESS-TIMESTAMP"]+"DELETE"+path);
      incorrectlySignedQuery.end();
      assert.equal(incorrectlySignedQuery.verify({key:publicKey,
        padding:constants.RSA_PKCS1_PSS_PADDING,saltLength:32},
        headers["KALSHI-ACCESS-SIGNATURE"],"base64"),false);
      return new Response(null,{status:204});
    },()=>NOW);
  const result=await venue.cancel({market:MARKET,orderId,subaccount:1,exchangeIndex:2},
    async()=>{final++});
  assert.equal(result.finality,"UNVERIFIED_GET_REQUIRED");
  assert.equal(sent,1);
});
test("missing one-use final check rejects before HTTP",async()=>{
  const {privateKey}=generateKeyPairSync("rsa",{modulusLength:2048,
    publicKeyEncoding:{type:"spki",format:"pem"},privateKeyEncoding:{type:"pkcs8",format:"pem"}});
  let sent=0;
  const venue=new WarrenV5Venue({keyId:"TEST",privateKeyPem:privateKey,subaccount:1,exchangeIndex:2},
    async()=>{sent++;return new Response(null,{status:204})},()=>NOW);
  await assert.rejects(()=>venue.cancel({market:MARKET,orderId,subaccount:1,exchangeIndex:2},
    async()=>{throw new Error("FENCE_REFUSED")}),/FENCE_REFUSED/);
  assert.equal(sent,0);
});

test("V2 flat POST acknowledgement is accepted only as unverified order identity",async()=>{
  const {privateKey}=generateKeyPairSync("rsa",{modulusLength:2048,
    publicKeyEncoding:{type:"spki",format:"pem"},privateKeyEncoding:{type:"pkcs8",format:"pem"}});
  let calls=0;
  const venue=new WarrenV5Venue({keyId:"TEST",privateKeyPem:privateKey,subaccount:1,exchangeIndex:2},
    async(url,opts)=>{
      calls++;
      assert.equal(opts?.method,"POST");
      const req=JSON.parse(String(opts?.body));
      assert.equal(req.expiration_time,Math.floor((NOW+890_000)/1000));
      assert.equal(req.post_only,true);
      return Response.json({order_id:orderId,client_order_id:"w5-123",
        fill_count:"0.00",remaining_count:"3.00",ts_ms:NOW},{status:201});
    },()=>NOW);
  const outcome=await venue.submit(request(),async()=>{});
  assert.equal(outcome.acknowledgedOrderId,orderId);
  assert.equal(outcome.finality,"UNVERIFIED_GET_REQUIRED");
  assert.equal(calls,1);
});
test("stale order after finalCheck never transmits",async()=>{
  const {privateKey}=generateKeyPairSync("rsa",{modulusLength:2048,
    publicKeyEncoding:{type:"spki",format:"pem"},privateKeyEncoding:{type:"pkcs8",format:"pem"}});
  let calls=0;
  const venue=new WarrenV5Venue({keyId:"TEST",privateKeyPem:privateKey,subaccount:1,exchangeIndex:2},
    async()=>{calls++;return new Response(null,{status:201})},()=>NOW+3_100);
  await assert.rejects(()=>venue.submit(request(),async()=>{}),/v5_order_evidence_or_mode_invalid/);
  assert.equal(calls,0);
});
test("failed cancel HTTP cannot be interpreted as canceled or retried",async()=>{
  const {privateKey}=generateKeyPairSync("rsa",{modulusLength:2048,
    publicKeyEncoding:{type:"spki",format:"pem"},privateKeyEncoding:{type:"pkcs8",format:"pem"}});
  let calls=0;
  const venue=new WarrenV5Venue({keyId:"TEST",privateKeyPem:privateKey,subaccount:1,exchangeIndex:2},
    async()=>{calls++;return new Response(null,{status:503})},()=>NOW);
  await assert.rejects(()=>venue.cancel({market:MARKET,orderId,subaccount:1,exchangeIndex:2},async()=>{}),
    /v5_cancel_outcome_unknown/);
  assert.equal(calls,1);
});

test("one signed request callback cannot be reused to issue a second cancellation",async()=>{
  const {privateKey}=generateKeyPairSync("rsa",{modulusLength:2048,
    publicKeyEncoding:{type:"spki",format:"pem"},privateKeyEncoding:{type:"pkcs8",format:"pem"}});
  let sent=0;
  const venue=new WarrenV5Venue({keyId:"TEST",privateKeyPem:privateKey,
    subaccount:1,exchangeIndex:2},async()=>{sent++;return new Response(null,{status:204})},()=>NOW);
  const fence=async()=>{};
  await venue.cancel({market:MARKET,orderId,subaccount:1,exchangeIndex:2},fence);
  await assert.rejects(()=>venue.cancel({market:MARKET,orderId,subaccount:1,exchangeIndex:2},fence),
    /v5_final_fence_missing_or_already_used/);
  assert.equal(sent,1);
});

test("V5 production order transport refuses real-money POST or DELETE even with injected credentials",async()=>{
  const {privateKey}=generateKeyPairSync("rsa",{modulusLength:2048,
    publicKeyEncoding:{type:"spki",format:"pem"},privateKeyEncoding:{type:"pkcs8",format:"pem"}});
  let calls=0;
  const venue=new WarrenV5Venue({keyId:"TEST",privateKeyPem:privateKey,subaccount:1,exchangeIndex:2},
    async()=>{calls++;return new Response(null,{status:201})},()=>NOW);
  const original=process.env.NODE_ENV;
  process.env.NODE_ENV="production";
  try {
    await assert.rejects(()=>venue.submit(request(),async()=>{}),/v5_live_execution_not_qualified/);
    await assert.rejects(()=>venue.cancel({market:MARKET,orderId,subaccount:1,exchangeIndex:2},
      async()=>{}),/v5_live_execution_not_qualified/);
  } finally {
    if (original === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV=original;
  }
  assert.equal(calls,0);
});
