import assert from "node:assert/strict";
import {generateKeyPairSync} from "node:crypto";
import test from "node:test";
import {startTriangulatedMarketObserver} from "../strataResearchMarketObserver";
import {ASK_RETURN, UNMEASURED, observeChampionMarket, seedAskReturn} from "./askReturnObservation";

const epoch=1_800_000_000_000, ticker="KXBTC15M-26DEC181000-00";
const privateKey=generateKeyPairSync("rsa",{modulusLength:2048}).privateKey.export({type:"pkcs8",format:"pem"}).toString();
let run=0;
class MockWebSocket {
 static sockets:MockWebSocket[]=[];
 readyState=1;
 readonly sent:string[]=[];
 readonly listeners=new Map<string,Array<(event:{data?:string})=>void>>();
 constructor(readonly url:string){MockWebSocket.sockets.push(this);}
 addEventListener(type:string,callback:(event:{data?:string})=>void){
  this.listeners.set(type,[...(this.listeners.get(type)??[]),callback]);
 }
 emit(type:string,frame?:unknown){
  for(const listener of this.listeners.get(type)??[])listener({data:frame===undefined?undefined:JSON.stringify(frame)});
 }
 send(message:string){this.sent.push(message);}
 close(){if(this.readyState===3)return;this.readyState=3;this.emit("close");}
}
type Result = Parameters<Parameters<typeof seedAskReturn>[0]["report"]>[0];
function fixture(check:(x:{results:Result[];delta:(seq:number,clock:number,price:string,qty:string,offset?:number,side?:"yes"|"no")=>void;stopContinuity:()=>void; reset:()=>void})=>void, seedPrice="0.4600"){
 const realNow=Date.now,realSocket=globalThis.WebSocket;
 const base=epoch+(++run)*10000;
 let now=base+870, continuous=true, stop:()=>void=()=>{};
 Date.now=()=>now;
 globalThis.WebSocket=MockWebSocket as unknown as typeof WebSocket;
 MockWebSocket.sockets=[];
 try {
  observeChampionMarket(ticker,epoch-60000,epoch+840000,now);
  ({stop}=startTriangulatedMarketObserver({NODE_ENV:"production",KALSHI_API_ENVIRONMENT:"production",
   STRATA_TRIANGULATED_MARKET_RESEARCH_ENABLED:"true",STRATA_RESEARCH_KALSHI_ONLY:"true",
   STRATA_CHAMPION_ASK_RETURN_TELEMETRY:"true",KALSHI_INDEX2_API_KEY_ID:"synthetic-test-key",
   KALSHI_INDEX2_PRIVATE_KEY:privateKey}));
  assert.equal(MockWebSocket.sockets.length,1);
  const socket=MockWebSocket.sockets[0]!;
  assert.match(socket.url,/kalshi/);
  socket.emit("open");
  assert.deepEqual(JSON.parse(socket.sent[0]!).params,{channels:["orderbook_delta"],market_ticker:ticker});
  socket.emit("message",{type:"subscribed",id:101,msg:{channel:"orderbook_delta",sid:3}});
  socket.emit("message",{type:"orderbook_snapshot",seq:100,sid:3,sending_ts_ms:now-1,
   msg:{market_ticker:ticker,market_id:"market-A0",clock:400,yes_dollars_fp:[[seedPrice,"30.00"]],
    no_dollars_fp:[["0.4900","50.00"]]}});
  now=base+900;
  const results:Result[]=[];
  seedAskReturn({id:"synthetic-no",ticker,side:"NO",capTicks:5200,refusedAt:base+850,
   committedAt:now,originalOldest:base,brtiAt:base+300,closesAt:epoch+840000,
   current:()=>continuous,report:e=>results.push(e)});
  const delta=(seq:number,clock:number,price:string,qty:string,offset=930+(seq-101)*10,side:"yes"|"no"="yes")=>{
   now=base+offset;
   socket.emit("message",{type:"orderbook_delta",seq,sid:3,sending_ts_ms:now-1,
    msg:{market_ticker:ticker,market_id:"market-A0",clock,side,price_dollars:price,delta_fp:qty}});
  };
  check({results,delta,stopContinuity:()=>{continuous=false;},reset:()=>socket.close()});
 }finally{stop();Date.now=realNow;globalThis.WebSocket=realSocket;}
}
test("same-clock 28→14 at the same limit records 14, never the incomplete next action",()=>fixture(({delta,results})=>{
 delta(101,401,"0.4800","28.00");assert.equal(results.length,0);
 delta(102,401,"0.4800","-14.00");assert.equal(results.length,0);
 delta(103,402,"0.4800","50.00");
 assert.equal(results.length,1);
 const hit=results[0]!;
 assert.equal(hit.code,ASK_RETURN);assert.equal(hit.executionAuthority,"NONE");
 assert.equal(hit.bestAskQty100,1400);assert.equal(hit.visibleWithinCap100,1400);
 assert.equal(hit.seq,102);assert.equal(hit.actionClock,401);
 assert.equal(hit.confirmedSeq,103);assert.equal(hit.confirmedClock,402);
 assert.ok(hit.at>hit.quoteAt!);
}));
test("same-clock two-level 14+14→14 reports final complete depth, not intermediate 28",()=>fixture(({delta,results})=>{
 delta(101,401,"0.4800","14.00");delta(102,401,"0.4900","14.00");assert.equal(results.length,0);
 delta(103,401,"0.4800","-14.00");assert.equal(results.length,0);
 delta(104,402,"0.4900","20.00");
 assert.equal(results[0]?.askTicks,5100);assert.equal(results[0]?.visibleWithinCap100,1400);
 assert.equal(results[0]?.seq,103);
}));
test("the only mid-action in-range quote disappears before the action completes",()=>fixture(({delta,results,reset})=>{
 delta(101,401,"0.4800","27.00");delta(102,401,"0.4800","-27.00");
 delta(103,402,"0.4600","1.00");assert.equal(results.length,0);
 reset();assert.equal(results[0]?.code,UNMEASURED);
}));
test("higher-clock receipt at the inclusive BRTI deadline is still timely",()=>fixture(({delta,results})=>{
 delta(101,401,"0.4800","27.00",3299);assert.equal(results.length,0);
 delta(102,402,"0.4800","1.00",3300);
 assert.equal(results[0]?.code,ASK_RETURN);assert.equal(results[0]?.at,results[0]?.deadline);
}));
test("higher-clock receipt after original BRTI deadline cannot prove staged return",()=>fixture(({delta,results})=>{
 delta(101,401,"0.4800","27.00",3299);assert.equal(results.length,0);
 delta(102,402,"0.4800","1.00",3301);
 assert.equal(results[0]?.code,UNMEASURED);assert.equal(results[0]?.reason,"window_ended_no_observed_return");
}));
test("no confirmation after sequencing gap",()=>fixture(({delta,results})=>{
 delta(101,401,"0.4800","27.00");
 delta(103,402,"0.4800","1.00");
 assert.equal(results[0]?.code,UNMEASURED);assert.equal(results[0]?.reason,"book_reset");
}));
test("BRTI continuity must be true when confirming a completed action",()=>fixture(({delta,results,stopContinuity})=>{
 delta(101,401,"0.4800","27.00");stopContinuity();
 delta(102,402,"0.4800","1.00");
 assert.equal(results[0]?.code,UNMEASURED);assert.equal(results[0]?.reason,"brti_continuity_lost");
}));
test("clock regression cannot confirm the staged candidate",()=>fixture(({delta,results})=>{
 delta(101,401,"0.4800","27.00");delta(102,400,"0.4800","1.00");
 assert.equal(results[0]?.code,UNMEASURED);assert.equal(results[0]?.reason,"book_reset");
}));
test("starting already in range is not evidence of a return",()=>fixture(({delta,results,reset})=>{
 delta(101,401,"0.4800","27.00");delta(102,402,"0.4800","1.00");assert.equal(results.length,0);
 reset();assert.equal(results[0]?.code,UNMEASURED);
},"0.4800"));
test("two safely confirmed observations cannot double count one refusal",()=>fixture(({delta,results})=>{
 delta(101,401,"0.4800","27.00");delta(102,402,"0.4800","-27.00");
 delta(103,403,"0.4800","27.00");delta(104,404,"0.4800","1.00");
 assert.equal(results.length,1);assert.equal(results[0]?.seq,101);
}));
