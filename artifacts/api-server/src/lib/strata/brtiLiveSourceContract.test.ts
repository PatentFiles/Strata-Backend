import assert from "node:assert/strict";
import test from "node:test";
import {readFileSync} from "node:fs";
import {parseKalshiFastBrtiTick} from "../cfBenchmarksFastReference";
import {openDecisionBrtiConnection,isCurrentDecisionBrti} from "../brtiDecisionPublisher";
import {createDecisionBrtiReader} from "./brtiDecisionFeed";
import {selectBrtiLiveSource} from "./brtiLiveRelease";

test("live source waits for new entitled BRTI 5Hz ticks; never adopts a cached price",async t=>{
 let now=Math.ceil(performance.timeOrigin)+5000;
 t.mock.method(Date,"now",()=>now);
 const socket=openDecisionBrtiConnection();
 t.after(()=>socket.close());
 socket.observe({type:"subscribed",id:3,msg:{sid:9,channel:"cfbenchmarks_value_5hz"}},now);
 socket.observe({type:"cfbenchmarks_value_5hz_indexlist",id:4,sid:9,msg:{index_ids:["BRTI"]}},now);
 const frame=(seq:number)=>{
  now+=200;
  const row={type:"cfbenchmarks_value_5hz",sid:9,seq,
   msg:{index_id:"BRTI",source_ts_ms:now-2,received_at:now-1,
    value_usd:"47628.12",data:JSON.stringify({type:"value",id:"BRTI",time:now-2,value:"47628.12"})}};
  socket.observe(row,now,parseKalshiFastBrtiTick(row,now));
 };
 frame(1); // warm-up is never executable
 const reader=createDecisionBrtiReader();
 const awaited=reader();
 frame(2);
 const price=await awaited;
 assert.equal(price.price,47628.12);
 assert.equal(price.providerAt.getTime(),now-2);
 assert.equal(price.receivedAt.getTime(),now);
 assert.ok(price.brti&&isCurrentDecisionBrti(price.brti));
 await assert.rejects(reader(AbortSignal.abort()),/abort/);
 now+=3100;
 assert.equal(isCurrentDecisionBrti(price.brti!),false,"expired proof is never executable");
});

test("live source rejects transport gaps and requires a newer provider sample each call",async t=>{
 let now=Math.ceil(performance.timeOrigin)+5500;
 t.mock.method(Date,"now",()=>now);
 const socket=openDecisionBrtiConnection();
 t.after(()=>socket.close());
 socket.observe({type:"subscribed",id:3,msg:{sid:8,channel:"cfbenchmarks_value_5hz"}},now);
 socket.observe({type:"cfbenchmarks_value_5hz_indexlist",id:4,sid:8,msg:{index_ids:["BRTI"]}},now);
 const frame=(seq:number)=>{
  now+=240;
  const row={type:"cfbenchmarks_value_5hz",sid:8,seq,
   msg:{index_id:"BRTI",source_ts_ms:now-2,received_at:now-1,
    value_usd:"47000.55",data:JSON.stringify({type:"value",id:"BRTI",time:now-2,value:"47000.55"})}};
  socket.observe(row,now,parseKalshiFastBrtiTick(row,now));
 };
 frame(1);
 const read=createDecisionBrtiReader();
 const first=read();frame(2);
 const observed=await first;
 assert.equal(observed.brti?.seq,2);
 const waiting=read();frame(4); // deliberate gap: continuity is broken
 await assert.rejects(waiting,/brti_decision_continuity_lost/);
 assert.equal(isCurrentDecisionBrti(observed.brti!),false);
 // A new eligible tick must re-prime before another source can be admitted.
 frame(5);
 const recovered=read();frame(6);
 const next=await recovered;
 assert.equal(next.brti?.seq,6);
 assert.ok(isCurrentDecisionBrti(next.brti!));
 assert.notEqual(next.brti?.continuity,observed.brti?.continuity);
});

test("production source pins BRTI at capture and final fence without touching live exit strategy",()=>{
 const base=process.cwd();
 const src=readFileSync(base+"/src/lib/v13-production/directEntrySource.ts","utf8");
 const reader=readFileSync(base+"/src/lib/strata/brtiDecisionFeed.ts","utf8");
 assert.match(src,/btc:createDecisionBrtiReader\(\)/);
 assert.match(src,/\#observeBrti\(btc\.brti\)/);
 assert.match(src,/!s\.brti\|\|!isCurrentDecisionBrti\(s\.brti\)/);
 assert.match(src,/readSharedDirectCurrentMarket/);
 assert.match(src,/const decision=evaluateV13Strategy\(input\)/);
 assert.doesNotMatch(src,/liveEmergencyPolicyBlockReason|brti_live_emergency_policy_unset/);
 assert.match(src,/brtiRequired\?\{btc:createDecisionBrtiReader\(\)\}/);
 assert.match(src,/createPublicForwardTestFeeds\(/);
 assert.match(reader,/waitForDecisionBrti/);
 assert.doesNotMatch(reader,/Coinbase|fallback/i);
});

test("only an exact, explicit release selects BRTI and malformed activation fails closed",()=>{
 const sha="b".repeat(40);
 assert.equal(selectBrtiLiveSource(sha,{}),false);
 assert.equal(selectBrtiLiveSource(sha,{STRATA_BRTI_LIVE_SOURCE_ENABLED:"false"}),false);
 const allowed={STRATA_BRTI_LIVE_SOURCE_ENABLED:"true",STRATA_BRTI_LIVE_SOURCE_SHA:sha,RAILWAY_GIT_COMMIT_SHA:sha};
 assert.equal(selectBrtiLiveSource(sha,allowed),true);
 assert.throws(()=>selectBrtiLiveSource(sha,{...allowed,STRATA_BRTI_LIVE_SOURCE_SHA:"a".repeat(40)}),/brti_live_source_release_mismatch/);
 assert.throws(()=>selectBrtiLiveSource(sha,{...allowed,RAILWAY_GIT_COMMIT_SHA:"a".repeat(40)}),/brti_live_source_release_mismatch/);
 assert.throws(()=>selectBrtiLiveSource(sha,{...allowed,STRATA_BRTI_LIVE_SOURCE_ENABLED:"TRUE"}),/brti_live_source_flag_invalid/);
});
