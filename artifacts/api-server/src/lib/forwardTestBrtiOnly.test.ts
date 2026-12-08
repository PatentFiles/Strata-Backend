import assert from "node:assert/strict";
import test from "node:test";
import {openDecisionBrtiConnection} from "./brtiDecisionPublisher";
import {parseKalshiFastBrtiTick} from "./cfBenchmarksFastReference";
import {createPublicForwardTestFeeds} from "./forwardTestFeeds";

test("operational server feed uses authenticated BRTI publisher and no spot fallback",async t=>{
 let now=Date.now()+10, calls=0;
 t.mock.method(Date,"now",()=>now);
 const feed=createPublicForwardTestFeeds(async()=>{calls++;throw Error("unexpected transport");});
 await assert.rejects(feed.btc(),/brti_decision_unavailable/);
 const socket=openDecisionBrtiConnection();
 try{
  socket.observe({type:"subscribed",id:3,msg:{sid:1,channel:"cfbenchmarks_value_5hz"}},now);
  socket.observe({type:"cfbenchmarks_value_5hz_indexlist",id:4,sid:1,msg:{index_ids:["BRTI"]}},now);
  const result=feed.btc();
  for(const seq of [1,2]){
   now+=200;
   const row={type:"cfbenchmarks_value_5hz",sid:1,seq,msg:{index_id:"BRTI",source_ts_ms:now-2,received_at:now-1,
    value_usd:"99",data:JSON.stringify({type:"value",id:"BRTI",time:now-2,value:"99"})}};
   socket.observe(row,now,parseKalshiFastBrtiTick(row,now));
  }
  assert.equal((await result).brti?.seq,2);
 } finally {socket.close();}
 await assert.rejects(feed.btc(),/brti_decision_unavailable/);
 assert.equal(calls,0);
});
