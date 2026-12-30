import assert from "node:assert/strict";
import test from "node:test";
import {constants,createVerify,generateKeyPairSync} from "node:crypto";
import type {Pool} from "@workspace/db";
import {dedicatedSignerFingerprint} from "../../strata/commissioning";
import {memberReadCost} from "../../strata/kalshiMemberReadBudget";
import {createStrikeMarketJsonReader,StrikeMarketReadError} from "./authenticatedMarketRead";
import {currentStrikeMarketReader,withStrikeMarketReader} from "./marketReadContext";
import {withStrikeArmMarketReads} from "./armMarketReads";
import {fetchPublicMarket,bookFrame,bookReadinessReason,executableBookPrices} from "./marketFeed";

const keys=generateKeyPairSync("rsa",{modulusLength:2048});
const credentials={keyId:"fixture-key",privateKey:keys.privateKey.export({type:"pkcs8",format:"pem"}).toString()};
const fingerprint=dedicatedSignerFingerprint(credentials.keyId,credentials.privateKey)!;
const ownerId="11111111-1111-4111-8111-111111111111";
const marketPath="/markets?series_ticker=KXBTC15M&status=open&limit=5";
const json=(body:unknown,status=200)=>new Response(JSON.stringify(body),{status,headers:{"content-type":"application/json"}});
async function quota<T>(run:()=>Promise<T>){
 const names=["STRATA_MEMBER_READ_BUDGET","STRATA_PUBLIC_SELF_SERVICE_ENABLED"] as const;
 const previous=names.map(n=>process.env[n]);
 process.env.STRATA_MEMBER_READ_BUDGET="experimental_v1";process.env.STRATA_PUBLIC_SELF_SERVICE_ENABLED="true";
 try{return await run();}finally{names.forEach((n,i)=>previous[i]===undefined?delete process.env[n]:process.env[n]=previous[i]);}
}

test("signed STRIKE market GET consumes the owner quota and uses the official read host/signature path",()=>quota(async()=>{
 const events:string[]=[],args:unknown[][]=[];
 const read=createStrikeMarketJsonReader({ownerId,credentials,fingerprint,
  query:async(_sql,a)=>{events.push("admit");args.push(a);return {rows:[{admitted:true,binding_verified:true,binding_token:"fixture"}]};},
  fetchImpl:async(url,init)=>{
   events.push("fetch");assert.equal(String(url),"https://external-api-read.kalshi.com/trade-api/v2"+marketPath);
   assert.equal(init?.method,"GET");assert.equal(init?.redirect,"error");assert.equal(init?.body,undefined);
   const h=new Headers(init?.headers);
   assert.equal(h.get("KALSHI-ACCESS-KEY"),credentials.keyId);
   const verify=createVerify("sha256");verify.update(h.get("KALSHI-ACCESS-TIMESTAMP")+"GET/trade-api/v2/markets");verify.end();
   assert.equal(verify.verify({key:keys.publicKey,padding:constants.RSA_PKCS1_PSS_PADDING,saltLength:32},
     Buffer.from(h.get("KALSHI-ACCESS-SIGNATURE")!,"base64")),true);
   return json({markets:[]});
  }});
 assert.deepEqual(await read(marketPath),{markets:[]});
 assert.deepEqual(events,["admit","fetch"]);assert.equal(args[0]![1],ownerId);assert.equal(args[0]![3],fingerprint);assert.equal(args[0]![5],10);
 assert.equal(memberReadCost("/trade-api/v2/events/KXBTC15M-26DEC281500"),10);
 assert.equal(memberReadCost("/trade-api/v2/events/fee_changes"),10);
 assert.equal(memberReadCost("/trade-api/v2/series/fee_changes"),10);
}));

test("unbound owners, invalid paths and refused quota cannot send a signed request",()=>quota(async()=>{
 let reads=0;
 const transport:typeof fetch=async()=>{reads++;return json({});};
 assert.throws(()=>createStrikeMarketJsonReader({ownerId,credentials,fingerprint:"0".repeat(64),fetchImpl:transport}),/identity_unverified/);
 const read=createStrikeMarketJsonReader({ownerId,credentials,fingerprint,fetchImpl:transport,
  query:async()=>({rows:[{admitted:false,binding_verified:false}]})});
 for(const path of ["https://other.invalid/markets","/portfolio/orders","/markets/OTHER-MARKET","/api_keys","/markets?series_ticker=OTHER&status=open&limit=5"])
  await assert.rejects(read(path),/scope_invalid/);
 await assert.rejects(read(marketPath),/signed_market_read_unavailable/);
 assert.equal(reads,0);
}));

test("429 cooldown survives reopening the same owner reader and never switches transport",()=>quota(async()=>{
 let calls=0,admissions=0;
 const transport:typeof fetch=async()=>{calls++;return json({error:"limited"},429);};
 const make=()=>createStrikeMarketJsonReader({ownerId,credentials,fingerprint,fetchImpl:transport,
  query:async()=>{admissions++;return {rows:[{admitted:true,binding_verified:true}]};}});
 await assert.rejects(make()(marketPath),(e:unknown)=>e instanceof StrikeMarketReadError&&e.status===429);
 await assert.rejects(make()("/series/KXBTC15M"),/signed_market_read_cooldown/);
 assert.equal(calls,1);assert.equal(admissions,1);
}));

test("invalid response and pre-aborted calls fail closed without leaking provider bodies",()=>quota(async()=>{
 let calls=0;
 const read=createStrikeMarketJsonReader({ownerId,credentials,fingerprint,
  query:async()=>({rows:[{admitted:true,binding_verified:true}]}),
  fetchImpl:async()=>{calls++;return new Response("private provider text",{status:200,headers:{"content-type":"text/html"}});}});
 await assert.rejects(read(marketPath),(e:unknown)=>e instanceof StrikeMarketReadError&&e.message==="signed_market_response_invalid");
 const controller=new AbortController();controller.abort();
 await assert.rejects(read(marketPath,controller.signal));assert.equal(calls,1);
}));

test("market listing/book reads stay signed and preserve book failures as book failures",async()=>{
 let publicCalls=0,reads=0;
 const result=await fetchPublicMarket(async()=>{publicCalls++;throw Error("no public fallback");},{attempts:3,retryDelayMs:0,clock:()=>Date.parse("2026-12-28T19:50:00Z"),
  readJson:async(path)=>{
   reads++;
   if(path===marketPath)return {markets:[{ticker:"KXBTC15M-26DEC281500-00",status:"active",open_time:"2026-12-28T19:45:00Z",close_time:"2026-12-28T20:00:00Z",floor_strike:48491.07}]};
   throw new StrikeMarketReadError(429,"signed_market_http_rejected");
  }});
 assert.deepEqual(result,{ok:false,reason:"BOOK_UNAVAILABLE"});assert.equal(reads,2);assert.equal(publicCalls,0);
});

test("ARM read capability is asynchronous-owner scoped, expires, and leaves Champion untouched",async()=>{
 const one=async()=>({owner:"one"}),two=async()=>({owner:"two"});
 assert.equal(currentStrikeMarketReader(),undefined);
 await Promise.all([
  withStrikeMarketReader(one,async()=>{await Promise.resolve();assert.equal(currentStrikeMarketReader(),one);}),
  withStrikeMarketReader(two,async()=>{await Promise.resolve();assert.equal(currentStrikeMarketReader(),two);}),
 ]);
 assert.equal(currentStrikeMarketReader(),undefined);
 let detached:Promise<void>|undefined;
 await withStrikeMarketReader(one,async()=>{
  detached=new Promise<void>((resolve,reject)=>setImmediate(()=>{try{assert.throws(()=>currentStrikeMarketReader(),/scope_expired/);resolve();}catch(e){reject(e);}}));
 });
 await detached;
 const pool={query:async()=>{throw Error("Champion must not load STRIKE credentials");}} as unknown as Pool;
 assert.equal(await withStrikeArmMarketReads(pool,{botId:"v13-champion-2-c52-confirm53",accountId:"champion",ownerId,fingerprint},
  async()=>{assert.equal(currentStrikeMarketReader(),undefined);return "existing-path";}),"existing-path");
});

test("Warren ARM resolves only the already verified account/owner and refuses a fingerprint change",async()=>{
 // Imported order modules construct a lazy pool; this test supplies its own DB
 // and must never have an ambient production connection available.
 process.env.DATABASE_URL="postgresql://fixture@127.0.0.1:1/unused";
 let calls=0;
 const pool={query:async(_sql:string,args:unknown[])=>{
  calls++;assert.deepEqual(args,["strike-account",ownerId]);
  return {rows:[{key_fingerprint:fingerprint,subaccount:1,exchange_index:2,
    decrypted_secret:JSON.stringify({api_key_id:credentials.keyId,private_key:credentials.privateKey})}]};
 }} as unknown as Pool;
 const scope={botId:"strike-quantitative-v4",accountId:"strike-account",ownerId,fingerprint};
 assert.equal(await withStrikeArmMarketReads(pool,scope,async()=>typeof currentStrikeMarketReader()),"function");
 await assert.rejects(withStrikeArmMarketReads(pool,{...scope,fingerprint:"0".repeat(64)},async()=>{throw Error("must not enter");}),
  /owner_arm_market_reader_unverified/);
 assert.equal(calls,2);
});

test("empty exchange sides are diagnosed as unavailable liquidity without inventing a book",()=>{
 const ticker="KXBTC15M-26DEC281500-00";
 assert.equal(bookReadinessReason({orderbook_fp:{yes_dollars:[],no_dollars:[["0.01","10"]]}}),"BOOK_LIQUIDITY_UNAVAILABLE");
 assert.equal(bookFrame(ticker,{orderbook_fp:{yes_dollars:[],no_dollars:[["0.01","10"]]}},1000,1),null);
 assert.equal(bookReadinessReason({orderbook_fp:{yes_dollars:"invalid",no_dollars:[]}}),"BOOK_SCHEMA_INVALID");
 assert.equal(bookReadinessReason({orderbook_fp:{yes_dollars:[["0.59","10"]],no_dollars:[["0.40","10"]]}}),null);
});
const boundary = Date.parse("2026-12-30T03:45:00Z");
const listing = (ticker:string, start:number) => ({ticker, status:"active", floor_strike:48000,
  open_time:new Date(start).toISOString(),close_time:new Date(start+900_000).toISOString()});
const prior = listing("KXBTC15M-26DEC292245-45",boundary-900_000);
const next = listing("KXBTC15M-26DEC292300-00",boundary);
test("matching active interval wins regardless of listing order and a crossed book read is discarded",async()=>{
  for (const crossing of [true,false]) {
    let time=boundary+(crossing?-50:645);
    const paths:string[]=[];
    const got=await fetchPublicMarket(undefined,{clock:()=>time,retryDelayMs:0,readJson:async path=>{
      paths.push(path);
      if(path===marketPath)return {markets:[prior,next]};
      time=boundary+700;
      return {forTicker:path};
    }});
    assert.equal(got.ok,true);
    if(!got.ok)throw Error("market expected");
    assert.equal(got.ticker,next.ticker);
    assert.deepEqual(got.book,{forTicker:"/markets/"+next.ticker+"/orderbook"});
    assert.equal(paths.length,crossing?4:2);
  }
});
test("only a clean rollover gap may wait and genuine failures remain visible",async()=>{
  const read=(markets:unknown,offset=645)=>fetchPublicMarket(undefined,{attempts:1,clock:()=>boundary+offset,
    readJson:async()=>({markets})});
  for(const list of [[],[prior]])assert.deepEqual(await read(list),{ok:false,reason:"MARKET_ROLLOVER_PENDING"});
  for(const result of [await read([],5000),await read(null),await read([{}])])
    assert.deepEqual(result,{ok:false,reason:"MARKET_UNAVAILABLE"});
  assert.deepEqual(await read([next,next]),{ok:false,reason:"MARKET_CLOCK"});
  let i=0;
  const outage=await fetchPublicMarket(undefined,{clock:()=>boundary+645,retryDelayMs:0,readJson:async()=>{
    if(!i++)throw new Error("timeout");
    return {markets:[]};
  }});
  assert.deepEqual(outage,{ok:false,reason:"MARKET_UNAVAILABLE"});
  let reads=0;
  const recovered=await fetchPublicMarket(undefined,{clock:()=>boundary+645,retryDelayMs:0,
    readJson:async path=>path===marketPath?{markets:++reads<3?[]:[next]}:{orderbook_fp:{}}});
  assert.equal(recovered.ok,true);
  assert.equal(reads,3);
});
test("partial depth diagnoses the missing ask without fabricating an executable frame",()=>{
  const quote=[["0.9050","1.00"],["0.91","2"]];
  for (const [yes,no,side,up,down] of [
    [[],quote,"NO",90000,null],[quote,[],"YES",null,90000],[[],[],"BOTH",null,null],
  ] as const) {
    const book={orderbook_fp:{yes_dollars:yes,no_dollars:no}};
    assert.deepEqual(executableBookPrices(book),{missingAsk:side,yesAskMicros:up,noAskMicros:down});
    assert.equal(bookFrame(next.ticker,book,boundary,1),null);
  }
  for(const row of [["0.5","0.009"],["invalid","10"],["0.0","1"]]) {
    const bad={orderbook_fp:{yes_dollars:[row],no_dollars:[]}};
    assert.equal(bookReadinessReason(bad),"BOOK_SCHEMA_INVALID");
    assert.equal(executableBookPrices(bad),null);
  }
});
test("only the last listing retry is spaced across publication and never shortens backoff", async () => {
  const { listingRetryDelay } = await import("./marketFeed");
  assert.equal(listingRetryDelay(boundary + 420, 150, true, true), 590);
  assert.equal(listingRetryDelay(boundary + 420, 150, false, true), 150);
  assert.equal(listingRetryDelay(boundary + 100, 150, true, false), 150);
  assert.equal(listingRetryDelay(boundary + 2100, 150, true, true), 150);
  assert.equal(listingRetryDelay(boundary + 400, 1200, true, true), 1200);
  assert.equal(listingRetryDelay(boundary + 200, 0, true, true), 0);
});
