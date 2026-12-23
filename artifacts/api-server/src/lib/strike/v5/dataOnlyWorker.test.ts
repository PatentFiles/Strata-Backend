import assert from "node:assert/strict";
import test from "node:test";
import { collectV5DataOnlyCycle } from "./dataOnlyWorker";
import { digest } from "../../warren-value/v3/spec";
import { WARREN_V5_DATA_BOT_ID, WARREN_V5_DATA_PARAMETER_HASH } from "./spec";
import { collectV5LiveMarketEvidence } from "./liveMarketEvidence";

const NOW = Date.UTC(2026,11,23,12,10), OPEN=NOW-600_000,CLOSE=OPEN+900_000;
const MARKET="KXBTC15M-26DEC231215-15";
const OWNER="11111111-1111-4111-8111-111111111111";
const HASH="a".repeat(64),SHA="b".repeat(40);
const account={ownerId:OWNER,accountId:"account-owner",policyHash:HASH};
const market=async()=>({ok:true as const,ticker:MARKET,openMs:OPEN,
  closeMs:CLOSE,targetUsd:"100000.00",
  bookReceivedMs:NOW,book:{
    orderbook_fp:{yes_dollars:[["0.4900","4.50"]],
      no_dollars:[["0.4900","5.00"]]},
  }});
const ticks=()=>Array.from({length:121},(_,i)=>({
  sourceAtMs:NOW-(120-i)*1000,receivedAtMs:NOW-(120-i)*1000,
  priceUsd:String(100000+Math.sin(i/8)*10+(i/20)),
}));
test("genuine public Kalshi book + BRTI source makes ORIGINAL V5 data row, not an order",async()=>{
  let captured:any=null;
  const result=await collectV5DataOnlyCycle(account,{
    market,ticks,now:()=>NOW,releaseSha:SHA,
    write:async row=>{captured=row;return true;},
  });
  assert.equal(result.recorded,true,result.reason);
  assert.equal(captured.strategy_version,"5.0.0-data");
  assert.equal(captured.facts.botId,WARREN_V5_DATA_BOT_ID);
  assert.equal(captured.strategy_parameter_hash,WARREN_V5_DATA_PARAMETER_HASH);
  assert.equal(captured.facts.v5YesBidMicros,490000);
  assert.equal(captured.facts.v5YesAskMicros,510000);
  assert.equal(captured.facts.v5YesBidDepthHundredths,450);
  assert.equal(captured.facts.v5BRTISourceAtMs,NOW);
  assert.equal(captured.facts.ordersSubmitted,0);
  assert.equal(captured.facts.actualFillObserved,false);
  assert.equal(captured.facts.probabilityCalibrated,false);
  assert.equal(captured.facts.modelQualification,"UNQUALIFIED");
  assert.equal(captured.outcome,"PASS");
});
test("missing source history returns BLOCKED before any insert or market-model estimate",async()=>{
  let writes=0;
  const result=await collectV5DataOnlyCycle(account,{
    market,ticks:()=>ticks().slice(0,20),now:()=>NOW,releaseSha:SHA,
    write:async()=>{writes++;return true;},
  });
  assert.equal(result.recorded,false);
  assert.equal(writes,0);
  assert.equal(result.reason,"GENUINE_BRTI_HISTORY_UNAVAILABLE");
});
test("wrong owner account, stale book and contradictory book each reject without financial changes",async()=>{
  let calls=0;
  const write=async()=>{calls++;return true;};
  const bad=await collectV5DataOnlyCycle({...account,ownerId:"wrong"},{
    market,ticks,now:()=>NOW,releaseSha:SHA,write,
  });
  assert.equal(bad.recorded,false);
  const stale=await collectV5DataOnlyCycle(account,{
    market:async()=>({...await market(),bookReceivedMs:NOW-7000}),
    ticks,now:()=>NOW,releaseSha:SHA,write,
  });
  assert.equal(stale.recorded,false);
  const crossed=await collectV5DataOnlyCycle(account,{
    market:async()=>({...await market(),book:{
      orderbook_fp:{yes_dollars:[["0.6700","4.50"]],no_dollars:[["0.6600","5.00"]]}}}),
    ticks,now:()=>NOW,releaseSha:SHA,write,
  });
  assert.equal(crossed.recorded,false);
  assert.equal(calls,0);
});
test("no source price can be substituted by a missing-book or guessed record",async()=>{
  let calls=0;
  const result=await collectV5DataOnlyCycle(account,{
    market:async()=>({ok:false as const,reason:"BOOK_UNAVAILABLE"}),
    ticks,now:()=>NOW,releaseSha:SHA,
    write:async()=>{calls++;return true;},
  });
  assert.equal(result.recorded,false);
  assert.equal(calls,0);
});
