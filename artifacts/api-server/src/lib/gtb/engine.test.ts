import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import {once} from "node:events";
import {flat, plan, risk, type Tape} from "./engine";
import {assessMarket, sharedFeed, readMarket} from "./feed";
import {gtbRouter} from "../../routes/gtb";
import {warrenOwnerBoundary} from "../strata/warrenRuntimeBoundary";

const closeMs=Date.UTC(2027,0,1,18,45), now=closeMs-300000;
const market="KXBTC15M-27JAN011345-45";
const tape:Tape={market,closeMs,bookMs:now-20,sourceMs:now-100,yesBid:480000,noBid:480000,
  yesDepth:50,noDepth:50,fairYes:500000,uncertainty:5000,adverseYes:0,moveBps:1};
const p=flat(market),b={stake:5_000_000n,cash:5_000_000n,portfolioRoom:5_000_000n};
const q=()=>plan(tape,p,b,now,10000);

test("both initial prices are passive and fit cash if both fill",()=>{
  const x=q();assert.equal(x.action,"QUOTE");
  assert.deepEqual(x.bids.map(v=>[v.side,v.count,v.price]),[["YES",5,480000],["NO",5,480000]]);
  const bound=risk({...p,pending:x.bids},b);
  assert.equal(bound.reserve,4900000n);assert.equal(bound.worst,2500000n);
  for(let a=0;a<=5;a++)for(let n=0;n<=5;n++){
    const cost=BigInt(a+n)*490000n;
    assert.ok(BigInt(a)*1000000n-cost>=bound.ifYes);
    assert.ok(BigInt(n)*1000000n-cost>=bound.ifNo);
  }
});
test("every affordable proposed pair covers the worst single leg, all fees and depth",()=>{
  for(let j=1;j<=1500;j++){
    const limit={...b,cash:BigInt(j*10000),stake:BigInt(5000*j),portfolioRoom:BigInt(3000*j)};
    const frame={...tape,yesBid:10000*(1+j%95),noBid:10000*(98-j%95),yesDepth:j%8};
    const x=plan(frame,p,limit,now,10000);
    const bound=risk({...p,pending:x.bids},limit);
    assert.ok(bound.within);
    for(const o of x.bids){
      assert.ok(o.price+(o.side==="YES"?frame.noBid:frame.yesBid)<1000000);
      assert.ok(o.count<=(o.side==="YES"?frame.yesDepth:frame.noDepth));
    }
  }
});
test("only replenishes the smaller side, respects partials and never rounds up inventory",()=>{
 const a=plan(tape,{...p,yes100:277,netCost:1300000n},b,now,10000);
 assert.deepEqual(a.bids.map(v=>[v.side,v.count]),[["NO",2]]);
 assert.equal(plan(tape,{...p,no100:1},b,now,10000).action,"WAIT");
});
test("clock, data, roll, shock and crossed-book failures request cancellation before repricing",()=>{
  const pending={...p,pending:q().bids};
  assert.equal(plan(tape,pending,b,now,10000).action,"KEEP");
  for(const patch of [{market:"OTHER"},{bookMs:now-1001},{sourceMs:now+1},{noBid:530000},
    {moveBps:-7},{fairYes:NaN},{uncertainty:1_000_000},{yesBid:410000}]){
    assert.equal(plan({...tape,...patch},pending,b,now,10000).action,"CANCEL");
  }
  const t=closeMs-18000;
  assert.equal(plan({...tape,bookMs:t,sourceMs:t},pending,b,t,0).reason,"CLOSING");
});
test("cash and loss headroom are independent and malformed money is rejected",()=>{
  for(const patch of [{cash:9000n},{portfolioRoom:0n},{stake:1n}])
    assert.equal(plan(tape,p,{...b,...patch},now,10000).action,"WAIT");
  assert.throws(()=>risk(p,{...b,cash:-1n}));
  assert.throws(()=>risk({...p,pending:[{side:"YES",price:123,count:1.1,feeEach:0}]},b));
  assert.throws(()=>assessMarket("STALE",NaN,now));
});
test("feed coalesces concurrent calls without caching user budgets and recovers",async()=>{
  let requests=0,ms=now;
  const feed=sharedFeed(async()=>{if(++requests===1)throw Error("offline");return "READY";},()=>ms);
  await Promise.all(Array.from({length:32},async()=>assert.equal(await feed(),"MARKET_UNAVAILABLE")));
  assert.equal(requests,1);ms+=700;assert.equal(await feed(),"READY");assert.equal(requests,2);
  const marketData={tape,brti:49055,strike:49050,observedSamples:0};
  assert.notDeepEqual(assessMarket(marketData,500,now),assessMarket(marketData,100,now));
  assert.equal(assessMarket(marketData,100,now).execution,"NONE");
});
test("benchmark and exchange book adapter accepts fresh data and rejects gaps",async()=>{
 const ticks=Array.from({length:121},(_,i)=>({sourceAtMs:now-121000+1000*i,
   receivedAtMs:now-120990+1000*i,priceUsd:(49000+Math.sin(i)*4).toFixed(2)}));
 const listing=async()=>({ok:true as const,ticker:market,openMs:closeMs-900000,closeMs,
   targetUsd:"49000.00",bookReceivedMs:now-100,book:{orderbook_fp:{
   yes_dollars:[["0.4800","12.00"]],no_dollars:[["0.4700","12.00"]]}}});
 const state=await readMarket(listing,()=>ticks,()=>now);
 assert.ok(typeof state!=="string",String(state));assert.equal(state.tape.noBid,470000);
 assert.equal(await readMarket(listing,()=>[],()=>now),"BRTI_WARMUP");
 ticks[90]!.sourceAtMs+=600;
 assert.equal(await readMarket(listing,()=>ticks,()=>now),"STALE_REFERENCE");
});
test("GET requires a verified owner and accepts only a bounded analysis budget",async()=>{
 const app=express();let reads=0;
 app.use("/gtb",gtbRouter((req,res,next)=>{if(req.header("x-test-owner"))res.locals.strata={subject:"owner"};next();},
   async()=>{reads++;return "BRTI_WARMUP";}));
 const server=app.listen(0,"127.0.0.1");
 try{
  await once(server,"listening");const address=server.address();assert.ok(address&&typeof address!=="string");
  const url="http://127.0.0.1:"+address.port+"/gtb?budgetCents=";
  const headers={"x-test-owner":"owner"};
  assert.equal((await fetch(url+"500")).status,401);
  for(const s of ["500&owner=other","0","5.00","-1","1&budgetCents=2","100000001"]){
   assert.equal((await fetch(url+s,{headers})).status,400);
  }
  assert.equal((await fetch(url+"500",{headers,method:"POST"})).status,405);
  const r=await fetch(url+"500",{headers});assert.equal(r.status,200);
  assert.match(r.headers.get("cache-control")!,/no-store/);assert.equal(((await r.json()) as {execution:string}).execution,"NONE");
  assert.equal(reads,1);
 }finally{server.close();}
});
test("only the exact GTB GET may use the market-data host independent of selection",async()=>{
 const app=express();
 app.use((req,res,next)=>{res.locals.strata={subject:"u"};next();});
 app.use(warrenOwnerBoundary({db:{query:async()=>({rows:[{bot_id:null}]})} as never,role:"WARREN"}));
 app.use((_req,res)=>res.json({ok:true}));
 const server=app.listen(0,"127.0.0.1");
 try{
  await once(server,"listening");const a=server.address();assert.ok(a&&typeof a!=="string");
  const u="http://127.0.0.1:"+a.port+"/api/strata/me/";
  assert.equal((await fetch(u+"gtb?budgetCents=250")).status,200);
  assert.equal((await fetch(u+"gtb",{method:"POST"})).status,409);
  for(const path of ["arm","gtb/arm","gtb-extra"])assert.equal((await fetch(u+path)).status,409);
 }finally{server.close();}
});

test("entry timeout never retries and cancellation never declares finality",async()=>{
 const {GtbOrders}=await import("./orders");
 const d={ownerId:"one",accountId:"a",accountBinding:"a".repeat(64),policyHash:"b".repeat(64),
  tape,inventory:p,budget:b,sequence:1,feeCeiling:10000,side:"YES" as const};
 const id="gtb-"+("a".repeat(48));
 let claims=0,submissions=0,checked=0,stops=0;
 const orders=new GtbOrders({
  claim:async()=>{
   if(++claims>1)throw Error("already claimed");
   return {clientOrderId:id,action:"BUY",side:"YES",market,mode:"POST_ONLY_GTC",priceMicros:480000,
    quantityHundredths:500,decisionAtMs:now,bookObservedAtMs:tape.bookMs,closeMs,bestYesAskMicros:520000,bestYesBidMicros:480000};
  },
  cancel:async()=>({market,orderId:"ex",subaccount:1 as const,exchangeIndex:2 as const}),
 },{
  submit:async(_,check)=>{await check();submissions++;throw Error("timeout");},
  cancel:async(_,check)=>{await check();throw Error("timeout");},
 },{
  entry:async()=>{checked++;},cancel:async()=>{stops++;},
 },()=>now);
 assert.equal((await orders.submit(d)).state,"UNKNOWN");
 await assert.rejects(orders.submit(d),/claimed/);
 assert.equal(submissions,1);assert.equal(checked,1);
 assert.equal((await orders.cancel(d,id)).next,"RECONCILE");assert.equal(stops,1);
});

test("unequal prices match shares and preserve the cash cap even with excess account cash",()=>{
 const marketState={...tape,yesBid:140000,noBid:850000,fairYes:205739,uncertainty:103477,
    adverseYes:0,yesDepth:1200,noDepth:1200};
 const cap={stake:50_000_000n,cash:200_000_000n,portfolioRoom:120_000_000n};
 const out=plan(marketState,p,cap,now,10000);
 assert.equal(out.bids.length,2);
 assert.equal(out.bids[0]!.count,out.bids[1]!.count);
 // 8¢ + 67¢ plus two 1¢ cost allowances = 77¢ per pair.
 assert.deepEqual(out.bids.map(q=>q.price),[80000,670000]);
 assert.equal(out.bids[0]!.count,64);
 const r=risk({...p,pending:out.bids},cap);
 assert.equal(r.reserve,49_280_000n);
 assert.ok(r.worst<=cap.stake);
 assert.equal(plan({...marketState,noDepth:0},p,cap,now,10000).action,"WAIT");
});
