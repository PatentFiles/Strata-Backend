import {createPublicFeedJsonReader} from "./publicFeedJson";
import test, {type TestContext} from "node:test";
import assert from "node:assert/strict";
import {readForwardCycleFeeds,feedAbortCause,FORWARD_FEED_DEADLINE_MS} from "./forwardFeedReadScope";
import {createPublicForwardTestFeeds,type ForwardTestFeeds} from "./forwardTestFeeds";
import {openDecisionBrtiConnection, decisionBrtiStatus} from "./brtiDecisionPublisher";
import {parseKalshiFastBrtiTick} from "./cfBenchmarksFastReference";
import {producerDelayMs} from "./forwardTestCadence";
const flush=async()=>{for(let i=0;i<12;i++)await Promise.resolve();};
const market={ticker:"KXBTC15M-TEST",target:100000};
const btc={price:100001,providerAt:new Date(),receivedAt:new Date()};
const make=(b:Function,m:Function)=>({btc:b,market:m} as unknown as ForwardTestFeeds);
function pending(signal:AbortSignal,done:()=>void=()=>{}) {
 return new Promise<never>((_,reject)=>{signal.addEventListener("abort",()=>{
  queueMicrotask(()=>{done();reject(signal.reason);});
 },{once:true});});
}
test("demonstration: old Promise.all returns while a sibling remains in flight",async()=>{
 const c=new AbortController();let settled=false;
 const sibling=pending(c.signal,()=>{settled=true;});
 await assert.rejects(Promise.all([Promise.reject(Error("market failed")),sibling]));
 assert.equal(settled,false);c.abort();await Promise.allSettled([sibling]);assert.equal(settled,true);
});
test("first feed failure cancels and settles sibling before returning, original error retained",async()=>{
 let settled=false,cause="";
 const feeds=make((signal:AbortSignal)=>{signal.addEventListener("abort",()=>{cause=feedAbortCause(signal);});
  return pending(signal,()=>{settled=true;});},()=>Promise.reject(Error("market failed")));
 await assert.rejects(readForwardCycleFeeds(feeds,undefined),/market failed/);
 assert.equal(settled,true);assert.equal(cause,"sibling_failure");
});
test("two deterministic8s timeouts then fresh recovery retain deadline and serialized retry floor",async()=>{
 assert.equal(FORWARD_FEED_DEADLINE_MS,8000);
 let active=0,maxActive=0,completed=0,attempt=0;
 const feeds=make((signal:AbortSignal)=>{
  attempt++;active++;maxActive=Math.max(maxActive,active);
  if(attempt<=2)return pending(signal,()=>{active--;});
  active--;return Promise.resolve(bc());
 },()=>Promise.resolve(market));
 function bc(){return {...btc,price:100123};}
 for(let i=0;i<2;i++){
  const deadline=new AbortController();
  const read=readForwardCycleFeeds(feeds,undefined,undefined,deadline.signal).then(x=>{completed++;return x;});
  await flush();deadline.abort(new DOMException("budget elapsed","TimeoutError"));
  await assert.rejects(read,{name:"TimeoutError"});
  assert.equal(active,0);assert.equal(completed,0);assert.equal(producerDelayMs(5000,8000),250);
 }
 const fresh=await readForwardCycleFeeds(feeds,undefined);completed++;
 assert.equal(fresh.btc.price,100123);assert.equal(completed,1);assert.equal(maxActive,1);
});
test("shutdown abort settles both readers and an already aborted scope starts no requests",async()=>{
 const parent=new AbortController();let settled=0,calls=0;
 const read=readForwardCycleFeeds(make((s:AbortSignal)=>{calls++;return pending(s,()=>settled++);},
 (s0:unknown,s:AbortSignal)=>{calls++;return pending(s,()=>settled++);}),undefined,parent.signal);
 await flush();parent.abort();await assert.rejects(read,{name:"ForwardFeedShutdown"});
 assert.equal(settled,2);assert.equal(calls,2);
 await assert.rejects(readForwardCycleFeeds(make(()=>{calls++;},()=>{calls++;}),undefined,parent.signal));
 assert.equal(calls,2);
});
test("owned-market read shares the same deadline; late resolved data cannot escape expired scope",async()=>{
 const deadline=new AbortController();let ownedSignal:AbortSignal|undefined;
 const feeds=make(()=>Promise.resolve(btc),(ticker:string|undefined,s:AbortSignal)=>{
  if(!ticker)return Promise.resolve(market);ownedSignal=s;return pending(s);
 });
 const read=readForwardCycleFeeds(feeds,"OWNED",undefined,deadline.signal);
 await flush();assert.ok(ownedSignal);deadline.abort(new DOMException("timeout","TimeoutError"));
 await assert.rejects(read,{name:"TimeoutError"});assert.equal(feedAbortCause(ownedSignal),"timeout");
 const expired=new AbortController();
 await assert.rejects(readForwardCycleFeeds(make(()=>{expired.abort(new DOMException("timeout","TimeoutError"));return btc;},()=>market),undefined,undefined,expired.signal));
});
test("held market remains readable when next-window discovery is unavailable",async()=>{
 const calls:Array<string|undefined>=[];
 const held={...market,ticker:"KXBTC15M-HELD",result:"yes",status:"settled"};
 const feeds=make(()=>Promise.resolve(btc),(ticker:string|undefined)=>{
  calls.push(ticker);
  if(!ticker)throw Error("Kalshi returned no current market");
  assert.equal(ticker,held.ticker);return Promise.resolve(held);
 });
 const result=await readForwardCycleFeeds(feeds,held.ticker);
 assert.equal(result.market,held);assert.deepEqual(calls,[held.ticker]);
});
test("held exact-read failure never falls back to a new current market",async()=>{
 const calls:Array<string|undefined>=[];
 const feeds=make(()=>Promise.resolve(btc),(ticker:string|undefined)=>{
  calls.push(ticker);if(ticker)throw Error("held market unavailable");return Promise.resolve(market);
 });
 await assert.rejects(readForwardCycleFeeds(feeds,"KXBTC15M-HELD"),/held market unavailable/);
 assert.deepEqual(calls,["KXBTC15M-HELD"]);
});
test("after the held position clears the next cycle resumes current-market discovery",async()=>{
 const calls:Array<string|undefined>=[];
 const feeds=make(()=>Promise.resolve(btc),(ticker:string|undefined)=>{
  calls.push(ticker);return Promise.resolve({...market,ticker:ticker??"KXBTC15M-NEW"});
 });
 assert.equal((await readForwardCycleFeeds(feeds,"KXBTC15M-HELD")).market.ticker,"KXBTC15M-HELD");
 assert.equal((await readForwardCycleFeeds(feeds,undefined)).market.ticker,"KXBTC15M-NEW");
 assert.deepEqual(calls,["KXBTC15M-HELD",undefined]);
});
// The publisher retains clock high-water marks across connections.
let fixtureTime = Date.now();
function brtiSession(t: TestContext) {
  t.mock.method(Date, "now", () => fixtureTime);
  const socket = openDecisionBrtiConnection();
  t.after(() => socket.close());
  const channel = "cfbenchmarks_value_5hz";
  const sid = 17;
  let requests = 0;
  let diagnostics = 0;
  const diagnostic = () => { diagnostics++; };
  const feeds = createPublicForwardTestFeeds(async () => {
    requests++;
    throw Error("unexpected HTTP request");
  }, undefined, undefined, undefined, diagnostic, {observeDirectBtcTiming: diagnostic});
  t.after(() => {
    assert.equal(requests, 0);
    assert.equal(diagnostics, 0);
  });
  function subscribe() {
    socket.observe({type:"subscribed", id:3, msg:{sid, channel}}, fixtureTime);
  }
  function entitlement() {
    socket.observe({type:channel + "_indexlist", id:4, sid, msg:{index_ids:["BRTI"]}}, fixtureTime);
  }
  function frame(seq: number, valid = true) {
    fixtureTime += 200;
    const source = fixtureTime - 8;
    const value = "100123";
    const msg = {index_id:"BRTI", source_ts_ms:source, received_at:fixtureTime-3,
      value_usd:value, data:JSON.stringify({type:"value", id:"BRTI", time:source, value:valid ? value : "1"})};
    const row = {type:channel, sid, seq, msg};
    socket.observe(row, fixtureTime, parseKalshiFastBrtiTick(row, fixtureTime));
  }
  return {feeds, subscribe, entitlement, frame, close:socket.close};
}

test("a BTC cycle requires BRTI entitlement and a post-request continuous frame", async t => {
  const s = brtiSession(t);
  s.subscribe();
  await assert.rejects(s.feeds.btc(), {message:"brti_decision_unavailable"});
  s.entitlement();
  const read = readForwardCycleFeeds(make(s.feeds.btc, () => market), undefined);
  await flush();
  s.frame(1);
  s.frame(2);
  const result = await read;
  assert.equal(result.btc.price, 100123);
  assert.equal(result.btc.brti?.seq, 2);
});

test("malformed frames and sequence gaps invalidate the decision until fresh continuity returns", async t => {
  const s = brtiSession(t);
  s.subscribe();
  s.entitlement();
  s.frame(1);
  const original = s.feeds.btc();
  s.frame(2);
  const event = (await original).brti!;
  for (const [seq, valid] of [[3, false], [5, true]] as const) {
    const interrupted = s.feeds.btc();
    s.frame(seq, valid);
    await assert.rejects(interrupted, {message:"brti_decision_continuity_lost"});
    assert.equal(decisionBrtiStatus(event), "invalid");
  }
  const recovered = s.feeds.btc();
  s.frame(6);
  s.frame(7);
  assert.equal((await recovered).brti?.seq, 7);
});

test("BTC decisions retain exact provider, relay and local receipt clocks through expiry", async t => {
  const s = brtiSession(t);
  s.subscribe();
  s.entitlement();
  const read = s.feeds.btc();
  s.frame(1);
  s.frame(2);
  const result = await read;
  const event = result.brti!;
  assert.equal(result.providerAt.getTime(), fixtureTime - 8);
  assert.equal(event.upstreamReceivedAtMs, fixtureTime - 3);
  assert.equal(result.receivedAt.getTime(), fixtureTime);
  fixtureTime = event.sourceTimestampMs + 3000;
  assert.equal(decisionBrtiStatus(event), "current");
  fixtureTime++;
  assert.equal(decisionBrtiStatus(event), "expired");
});

test("quiet cycles cannot reuse cached ticks or emit HTTP diagnostics", async t => {
  const s = brtiSession(t);
  s.subscribe();
  s.entitlement();
  s.frame(1);
  for (let seq = 2; seq <= 67; seq++) {
    const read = s.feeds.btc();
    s.frame(seq);
    assert.equal((await read).brti?.seq, seq);
  }
  const deadline = new AbortController();
  const quiet = s.feeds.btc(deadline.signal);
  deadline.abort();
  await assert.rejects(quiet, {message:"brti_decision_aborted"});
  const pending = s.feeds.btc();
  s.close();
  await assert.rejects(pending, {message:"brti_decision_continuity_lost"});
  await assert.rejects(s.feeds.btc(), {message:"brti_decision_unavailable"});
});

test("diagnostics identify the first failing reader, keep the original error private, and await sibling cleanup",async()=>{
 for(const source of ["btc","market"] as const){
  const secret=Error("private provider response");
  const events:unknown[]=[];let settled=false;
  const wait=(signal:AbortSignal)=>pending(signal,()=>{settled=true;});
  const fail=()=>{throw secret;};
  const feeds=source==="btc"?make(fail,(_:unknown,s:AbortSignal)=>wait(s)):make(wait,fail);
  await assert.rejects(readForwardCycleFeeds(feeds,undefined,undefined,undefined,e=>{events.push(e);throw Error("sink failed");}),err=>err===secret);
  assert.equal(settled,true);
  assert.deepEqual(events,[{source,cause:"none",btcPending:true,marketPending:true}]);
 }
});
test("deadline diagnoses the outstanding reader; next cycle uses fresh inputs without extending the deadline",async()=>{
 const deadline=new AbortController(),events:unknown[]=[];
 const read=readForwardCycleFeeds(make(()=>btc,(_:unknown,s:AbortSignal)=>pending(s)),undefined,undefined,deadline.signal,e=>events.push(e));
 await flush();deadline.abort(new DOMException("expired","TimeoutError"));
 await assert.rejects(read,{name:"TimeoutError"});
 assert.deepEqual(events,[{source:"scope",cause:"timeout",btcPending:false,marketPending:true}]);
 const freshBtc={...btc,price:100012};
 assert.equal((await readForwardCycleFeeds(make(()=>freshBtc,()=>market),undefined)).btc,freshBtc);
});

test("provider 429 and local cooldown remain distinct, are provider-scoped, and never release stale data",async()=>{
 let now=0,calls=0;const events:unknown[]=[];
 const reader=createPublicFeedJsonReader(async()=>new Response(++calls===1?"":JSON.stringify({ok:true}),{status:calls===1?429:200}),()=>now,()=>now);
 const feeds=make(()=>reader("coinbase","btc_ticker","https://example.invalid"),()=>market);
 const run=()=>readForwardCycleFeeds(feeds,undefined,undefined,undefined,e=>events.push(e));
 await assert.rejects(run(),/HTTP 429/);
 now=2500;await assert.rejects(run(),/cooldown remainingMs=27500/);
 assert.equal(calls,1);
 assert.deepEqual(await reader("kalshi","market_detail","https://example.invalid"),{ok:true});
 now=30000;await run();assert.equal(calls,3);
 assert.deepEqual(events.map(e=>(e as {throttle:unknown}).throttle),[
  {provider:"coinbase",endpoint:"btc_ticker",phase:"provider_429",remainingMs:30000},
  {provider:"coinbase",endpoint:"btc_ticker",phase:"local_cooldown",remainingMs:27500},
 ]);
});
