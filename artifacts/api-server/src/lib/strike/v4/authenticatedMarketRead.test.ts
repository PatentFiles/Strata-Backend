import assert from "node:assert/strict";
import test from "node:test";
import {constants,createVerify,generateKeyPairSync} from "node:crypto";
import type {Pool} from "@workspace/db";
import {dedicatedSignerFingerprint} from "../../strata/commissioning";
import {memberReadCost} from "../../strata/kalshiMemberReadBudget";
import {createStrikeMarketJsonReader,StrikeMarketReadError} from "./authenticatedMarketRead";
import {currentStrikeMarketReader,withStrikeMarketReader} from "./marketReadContext";
import {withStrikeArmMarketReads} from "./armMarketReads";
import {fetchPublicMarket,bookFrame,bookReadinessReason} from "./marketFeed";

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
 const result=await fetchPublicMarket(async()=>{publicCalls++;throw Error("no public fallback");},{attempts:3,retryDelayMs:0,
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
