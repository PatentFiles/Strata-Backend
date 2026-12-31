import assert from "node:assert/strict";
import test from "node:test";
import { nextV5ObservationDelay, collectV5DataOnlyCycle } from "./dataOnlyWorker";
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

import {reversalBars,reversalListing,reversalCandlePath} from "./reversalMarket";

test("funded market reader accepts only completed bars and a scoped candle request",()=>{
 const end=Date.parse("2026-12-23T12:15:00Z");
 const m={ticker:"KXBTC15M-26DEC231215-15",status:"active",
  open_time:new Date(end-900000).toISOString(),close_time:new Date(end).toISOString(),
  strike_type:"greater_or_equal",floor_strike:50000,rules_primary:"BRTI",price_level_structure:"tapered_deci_cent",
  price_ranges:[{start:"0",end:"0.1",step:"0.001"},{start:"0.1",end:"0.9",step:"0.01"},
    {start:"0.9",end:"1.0",step:"0.001"}]};
 assert.equal(reversalListing([m],end)?.ticker,m.ticker);
 assert.equal(reversalListing([m,m],end),null);
 assert.equal(reversalListing([{...m,price_level_structure:"linear_cent"}],end),null);
 const bar={end_period_ts:end/1000-120,yes_ask:{close_dollars:"0.0600",low_dollars:"0.0150"},
   price:{low_dollars:"0.0140"},volume_fp:"20.00"};
 const second={...bar,end_period_ts:end/1000-60};
 assert.equal(reversalBars(m.ticker,end,[bar,second])?.recovery.closeAsk,60000);
 assert.equal(reversalBars(m.ticker,end,[bar,second,second]),null);
 assert.equal(reversalBars(m.ticker,end,[bar,{...second,end_period_ts:end/1000}]),null);
 const path=reversalCandlePath(m.ticker,end-60000);
 assert.equal(path,"/series/KXBTC15M/markets/"+m.ticker+"/candlesticks?start_ts="+(end/1000-179)+
   "&end_ts="+(end/1000-60)+"&period_interval=1");
 assert.throws(()=>reversalCandlePath(m.ticker+"&extra=true",end-60000));
 assert.throws(()=>reversalCandlePath(m.ticker,end));
});

test("collector targets the genuine one-second window without immediate retry loops",()=>{
 const target=CLOSE-59_000;
 for(const ms of [1,500,1900,2150,3899])assert.equal(nextV5ObservationDelay(target-ms),ms);
 for(const instant of [target,target+1,target+1100,CLOSE,CLOSE-70_000])
  assert.equal(nextV5ObservationDelay(instant),2_000);
 assert.equal(nextV5ObservationDelay(target+900_000-500),500);
});
