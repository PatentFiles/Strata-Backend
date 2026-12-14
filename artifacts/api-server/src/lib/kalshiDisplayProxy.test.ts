import test from "node:test";
import assert from "node:assert/strict";
import {createKalshiDisplayProxy} from "./kalshiDisplayProxy";

test("burst of chart refreshes uses one provider read, ages without restamping, then refreshes",async()=>{
 let now=0,calls=0;
 const proxy=createKalshiDisplayProxy(async(input,options)=>{
  calls++; assert.equal(new URL(String(input)).origin,"https://api.elections.kalshi.com");
  assert.equal(options?.credentials,"omit");
  return Response.json({market:{ticker:"BTC-A",sequence:calls}});
 },()=>now,()=>100_000+now);
 const rows=await Promise.all(Array.from({length:40},()=>proxy("BTC-A")));
 assert.equal(calls,1); assert.deepEqual(rows[0],{status:200,payload:{markets:[{ticker:"BTC-A",sequence:1}]},observedAtMs:100_000});
 assert.ok(rows.every(r=>r.observedAtMs===100_000));
 now=7999; assert.equal((await proxy("BTC-A")).observedAtMs,100_000);
 now=8000; assert.equal((await proxy("BTC-A")).observedAtMs,108_000); assert.equal(calls,2);
});
test("display traffic has a bounded request cadence independent of ticker",async()=>{
 let now=0,calls=0;
 const proxy=createKalshiDisplayProxy(async()=>{calls++;return Response.json({markets:[]});},()=>now,()=>now);
 assert.equal((await proxy("bad/ticker")).status,400);
 assert.equal((await proxy()).status,200);
 assert.equal((await proxy("BTC-B")).status,200); // normal cold discovery → detail pair
 assert.equal((await proxy("BTC-C")).status,429);
 now=500;assert.equal((await proxy("BTC-C")).status,200);
 assert.equal(calls,3);
});
test("429 retains Retry-After, clears the display cache and permits only fresh recovery",async()=>{
 let now=0,calls=0;
 const proxy=createKalshiDisplayProxy(async()=>{
  calls++; return calls===2?new Response("",{status:429,headers:{"Retry-After":"4"}}):Response.json({markets:[]});
 },()=>now,()=>now);
 assert.equal((await proxy()).status,200);
 now=500;assert.equal((await proxy("BTC-B")).retryAfterSeconds,4);
 now=4499;assert.equal((await proxy()).retryAfterSeconds,1);assert.equal(calls,2);
 now=4500;assert.equal((await proxy()).observedAtMs,4500);assert.equal(calls,3);
});
test("a late pre-throttle success cannot serve or repopulate a chart cache",async()=>{
 let now=0,calls=0,release!:()=>void;
 const gate=new Promise<void>(r=>{release=r;});
 const proxy=createKalshiDisplayProxy(async()=>{
  calls++;
  if(calls===1){await gate;return Response.json({markets:[]});}
  if(calls===2)return new Response("",{status:429});
  return Response.json({markets:[]});
 },()=>now,()=>now);
 const old=proxy();
 now=500;assert.equal((await proxy("BTC-B")).retryAfterSeconds,30);
 release();assert.equal((await old).status,429);
 now=30500;assert.equal((await proxy()).status,200);assert.equal(calls,3);
});

test("display 429 logs a fixed upstream or sampled local phase without changing Retry-After or requests",async()=>{
 let now=0,calls=0;
 const events:unknown[]=[];
 const proxy=createKalshiDisplayProxy(async(input)=>{
  calls++;
  if(calls===1)return new Response("sensitive-body",{status:429,headers:{"Retry-After":"4","x-private":"sensitive-header"}});
  assert.equal(new URL(String(input)).origin,"https://api.elections.kalshi.com");
  return Response.json({markets:[]});
 },()=>now,()=>now,event=>events.push(event));
 const expected={status:429,payload:{error:"Kalshi display data is temporarily rate-limited"}};
 assert.deepEqual(await proxy("sensitive-ticker"),{...expected,retryAfterSeconds:4});
 now=1;assert.deepEqual(await proxy(),{...expected,retryAfterSeconds:4});
 for(let i=0;i<20;i++)assert.equal((await proxy()).status,429);
 assert.equal(calls,1);
 now=4000;
 assert.equal((await proxy()).status,200);
 assert.equal((await proxy("SECOND")).status,200);
 for(let i=0;i<20;i++)assert.deepEqual(await proxy("THIRD"),{...expected,retryAfterSeconds:1});
 assert.equal(calls,3);
 assert.deepEqual(events,[
  {event:"kalshi_display_throttle",provider:"kalshi",endpoint:"market_detail",phase:"provider_429"},
  {event:"kalshi_display_throttle",provider:"kalshi",endpoint:"open_list",phase:"local_cooldown"},
  {event:"kalshi_display_throttle",provider:"kalshi",endpoint:"market_detail",phase:"local_budget"},
 ]);
});
test("a throwing display diagnostic sink cannot change upstream 429 or local cooldown responses",async()=>{
 let calls=0;
 const proxy=createKalshiDisplayProxy(async()=>{
  calls++;return new Response("",{status:429,headers:{"Retry-After":"7"}});
 },()=>0,()=>0,()=>{throw Error("broken sink");});
 assert.equal((await proxy()).retryAfterSeconds,7);
 assert.equal((await proxy()).retryAfterSeconds,7);
 assert.equal(calls,1);
});

test("open discovery cache expires at the verified BTC market boundary",async()=>{
 let mono=0,calls=0;
 const close=Date.parse("2026-12-14T18:15:00Z"),wall=()=>close-2000+mono;
 const proxy=createKalshiDisplayProxy(async()=>{
  calls++;
  const end=calls===1?close:close+900000;
  return Response.json({markets:[{ticker:"KXBTC15M-"+calls,status:"active",
   open_time:new Date(end-900000).toISOString(),close_time:new Date(end).toISOString()}]});
 },()=>mono,wall);
 const first=await proxy();
 mono=1999;assert.equal((await proxy()).observedAtMs,first.observedAtMs);
 assert.equal(calls,1);
 mono=2000;
 const next=await proxy();assert.equal(calls,2);assert.equal(next.observedAtMs,close);
 mono=9999;assert.equal((await proxy()).observedAtMs,close);assert.equal(calls,2);
});

test("empty, expired or malformed discovery uses a bounded short cache",async()=>{
 for(const markets of [[],[{ticker:"KXBTC15M-OLD",status:"active",
  open_time:"2026-12-14T18:00:00Z",close_time:"2026-12-14T18:15:00Z"}],
  [{ticker:"KXBTC15M-INVALID",status:"active",open_time:"invalid",close_time:"invalid"}]]){
  let mono=0,calls=0;
  const wall=()=>Date.parse("2026-12-14T18:15:00Z")+mono;
  const proxy=createKalshiDisplayProxy(async()=>{calls++;return Response.json({markets});},()=>mono,wall);
  await proxy();mono=2499;await proxy();assert.equal(calls,1);
  mono=2500;await proxy();assert.equal(calls,2);
 }
});