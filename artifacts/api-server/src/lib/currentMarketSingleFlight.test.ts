import test from "node:test";
import assert from "node:assert/strict";
import {createCurrentMarketSingleFlight} from "./currentMarketSingleFlight";
import {createPublicFeedJsonReader} from "./publicFeedJson";
import {createPublicForwardTestFeeds} from "./forwardTestFeeds";
import {getSourceQuoteProvenance} from "./sourceQuoteProvenance";
function latch(){
 let release!:()=>void;
 const waiting=new Promise<void>(resolve=>{release=resolve;});
 return {release,waiting};
}
test("coalesces simultaneous current-market readers with the original timestamp and no result cache",async()=>{
 let calls=0,now=60_000;
 const gate=latch();
 const read=createCurrentMarketSingleFlight(async()=>{
  calls++;const fetchedAt=now;
  await gate.waiting;
  return {fetchedAt};
 },()=>now);
 const pair=[read(),read(),read(),read()];
 await Promise.resolve();
 assert.equal(calls,1);
 now+=400;gate.release();
 assert.deepEqual(await Promise.all(pair),Array(4).fill({fetchedAt:60_000}));
 assert.deepEqual(await read(),{fetchedAt:60_400});
 assert.equal(calls,2);
});
test("one cancelled reader cannot cancel another, but cancelling all aborts the upstream read",async()=>{
 const gate=latch();
 let upstream!:AbortSignal;
 const read=createCurrentMarketSingleFlight(async signal=>{
  upstream=signal;
  await gate.waiting;signal.throwIfAborted();return 1;
 },()=>60_000);
 const first=new AbortController(),second=new AbortController();
 const cancelled=read(first.signal),continuing=read(second.signal);
 await Promise.resolve();
 first.abort(Error("first caller stopped"));
 await assert.rejects(cancelled,/first caller stopped/);
 assert.equal(upstream.aborted,false);
 gate.release();assert.equal(await continuing,1);
 const last=new AbortController(), another=read(last.signal);
 await Promise.resolve();
 last.abort(Error("last caller stopped"));
 await assert.rejects(another,/last caller stopped/);
 assert.equal(upstream.aborted,true);
 assert.equal(await read(),1);
});
test("market rollover cannot join the old window",async()=>{
 let now=899_999;
 const gate=latch();
 let requests=0;
 const read=createCurrentMarketSingleFlight(async()=>{
  const n=++requests;
  if(n===1)await gate.waiting;
  return n;
 },()=>now);
 const old=read();await Promise.resolve();
 now=900_000;assert.equal(await read(),2);
 gate.release();assert.equal(await old,1);
});
test("one provider 429 is shared, cooldown is honored, and recovery reads upstream again",async()=>{
 let now=1000,requests=0;
 const transport=createPublicFeedJsonReader(async()=>{
  requests++;
  return requests===1?new Response("",{status:429,headers:{"Retry-After":"2"}}):Response.json({fresh:true});
 },()=>now,()=>now);
 const read=createCurrentMarketSingleFlight(signal=>transport("kalshi","market_detail","https://example.invalid/market",signal),()=>now);
 const outcomes=await Promise.allSettled([read(),read(),read()]);
 assert.equal(requests,1);
 assert.ok(outcomes.every(o=>o.status==="rejected"&&/HTTP 429/.test(String(o.reason))));
 now=2999;
 await assert.rejects(read(),/cooldown remainingMs=1/);
 assert.equal(requests,1);
 now=3000;assert.deepEqual(await read(),{fresh:true});
 assert.equal(requests,2);
});

test("shared exact feed preserves provider origin and explicit-read isolation",async()=>{
 const w=Date.parse("2026-11-30T03:00:00Z"),ticker="KXBTC15M-26NOV292215-15";
 let now=w+5000,details=0,discovery=0;
 const gate=latch();
 const m={ticker,status:"active",open_time:new Date(w).toISOString(),close_time:new Date(w+900_000).toISOString(),
  floor_strike:60_000,yes_bid_dollars:"0.4900",yes_ask_dollars:"0.5000",no_bid_dollars:"0.5000",no_ask_dollars:"0.5100"};
 const feeds=createPublicForwardTestFeeds(async(input,options)=>{
  assert.equal(options?.credentials,"omit");
  const url=new URL(String(input));
  if(url.search){discovery++;return Response.json({markets:[m]});}
  details++;if(details===1)await gate.waiting;
  return Response.json({market:m});
 },()=>new Date(now),()=>now-w);
 const read=createCurrentMarketSingleFlight(signal=>feeds.market(undefined,signal),()=>now);
 const first=read(),second=read();gate.release();
 const [a,b]=await Promise.all([first,second]);
 assert.deepEqual([discovery,details],[1,1]);
 assert.equal(a.fetchedAt.getTime(),w+5000);
 assert.equal(b.fetchedAt.getTime(),a.fetchedAt.getTime());
 assert.equal(getSourceQuoteProvenance(a)?.parsedDetailReceivedAtMs,w+5000);
 assert.equal(getSourceQuoteProvenance(b)?.httpStatus,200);
 now+=2500;
 assert.equal((await read()).fetchedAt.getTime(),now);
 await feeds.market(ticker);
 assert.deepEqual([discovery,details],[1,3]);
});
