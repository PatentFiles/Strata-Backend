import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {createRequire} from "node:module";
import {compileFunction} from "node:vm";
import test from "node:test";

const require = createRequire(import.meta.url);
const ts = require("typescript/lib/typescript.js");

// Exercise the actual producer, classifier, source validation and seal/readback.
// Keep the clock, environment, database, readers and analytics sink in memory.
// No client, transport, credential, process settings or live service is used.
function fixture({price, offer, latency}) {
  const open=1_800_000_000_000, ticker="KXBTC15M-CLOCK";
  let now=open+10_000, last, receipt, books=0;
  const sha="a".repeat(40), ownerId="00000000-0000-4000-8000-000000000000";
  const feeds={
    btc:async()=>({price,providerAt:new Date(now-40),receivedAt:new Date(now)}),
    market:async()=>({ticker,target:100000,status:"open",result:null,
      startsAt:new Date(open),endsAt:new Date(open+900000),fetchedAt:new Date(now+=10)}),
    book:async()=>{
      books++;
      const requestStartedAtMs=now;
      now+=latency;
      return {ticker,source:"KALSHI_PUBLIC_REST",timestampAuthority:"LOCAL_RECEIPT_ONLY",
        requestStartedAtMs,receivedAtMs:now,bodyCompletedAtMs:now,rawResponseDigest:"0".repeat(64),
        yesBids:[{priceTicks:4100,contractsHundredths:5000}],
        noBids:[{priceTicks:10000-offer,contractsHundredths:5000}]};
    }
  };
  const db={async query(sql,params){
    if(sql.startsWith("SELECT l.execution_account_id"))return {rows:[{execution_account_id:params[0]}]};
    if(sql.startsWith("INSERT INTO public.strata_direct_entry_source")){
      const [id,,market_ticker,crossing_key,observed_at,oldest_source_at,closes_at,evidence_bytes,evidence_sha256,owner_id]=params;
      receipt={id,market_ticker,crossing_key,observed_at,oldest_source_at,closes_at,evidence_bytes,evidence_sha256,owner_id};
      return {rows:[{id}]};
    }
    if(sql.startsWith("SELECT s.*,a.owner_user_id"))return {rows:[receipt]};
    assert.fail("Unexpected query");
  }};
  class Clock extends Date { static now(){return now;} }
  const modules={
    "node:crypto":require("node:crypto"),
    "../forwardTestFeeds":{createPublicForwardTestFeeds:()=>feeds},
    "../forwardTestOrderbookDepth":{createPublicBookReader:()=>feeds.book},
    "./liveDecisionAnalytics":{enqueueLiveDecision:row=>{last=row;},liveAnalyticsFailure:e=>e.message},
    "../strategies/warrenBotIdentity":{WARREN_BOT:"other"}
  };
  function load(name,parent=import.meta.url) {
    if(Object.hasOwn(modules,name))return modules[name];
    if(name==="@workspace/v13-strategy")name="../../../../../lib/v13-strategy/src/index";
    else if(!["./directEntrySource","./directBookDepthAudit","./directTargetReadiness",
      "../strata/liveBrtiRelease","../currentMarketSingleFlight","../forwardFeedReadScope",
      "./sourceReference","./types","./parameters","./entryPolicy","./release"].includes(name))
      return {}; // Unused modules are inert. An unexpected call fails the test.
    const url=new URL(name+".ts",parent);
    const {outputText}=ts.transpileModule(readFileSync(url,"utf8"),{
      compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}});
    const exports={};
    compileFunction(outputText,["exports","require","Date","process","fetch"],{filename:url.pathname})(
      exports,specifier=>load(specifier,url),Clock,{env:{RAILWAY_GIT_COMMIT_SHA:sha}},()=>assert.fail("Unexpected network call"));
    return exports;
  }
  const source=load("./directEntrySource").DirectEntrySource.marketObservation({
    accountId:"clock-fixture",ownerId,worker:{holderId:"clock",fencingToken:"1",
      credentialFingerprint:"b".repeat(64),releaseSha:sha}});
  return async()=>{
    const next=price;
    price=99999;
    assert.equal(await source.capture(db),null);
    assert.equal(last.reasonCode,"continuous_crossing_history_required");
    now+=2000;
    price=next;
    const start=now;
    try { await source.capture(db); }
    catch(error){assert.equal(error.message,"direct_entry_original_source_expired");}
    return {last,books,start,sealed:receipt&&JSON.parse(receipt.evidence_bytes).source};
  };
}

for(const [name,price,offer,latency,outcome] of [
  ["qualified SCOUT",100010,5200,300,"QUALIFIED"],
  ["qualified CONFIRM",100020,5300,170,"QUALIFIED"],
  ["above SCOUT cap",100010,5300,230,"PASS"],
  ["no price needed",100005,5100,0,"PASS"],
  ["stale source rejected",100010,5100,4980,"ERROR"],
]) test("observation clock — "+name,async()=>{
  const {last,books,start,sealed}=await fixture({price,offer,latency})();
  assert.equal(last.outcome,outcome);
  if(outcome==="QUALIFIED"){
    assert.equal(last.reasonCode,"qualifying_live_trigger");
    assert.equal(last.signal,price===100020?"CONFIRM":"SCOUT");
  }
  if(outcome==="ERROR")assert.equal(last.reasonCode,"direct_entry_original_source_expired");
  assert.equal(books,latency?1:0);
  assert.equal(last.observedAtMs,start+10+(outcome==="ERROR"?0:latency));
  const {btcProviderAgeMs,btcReceiveAgeMs,marketAgeMs}=last.facts;
  const ages=[btcProviderAgeMs,btcReceiveAgeMs,marketAgeMs];
  assert.deepEqual(ages,[start-40,start,start+10].map(t=>last.observedAtMs-t));
  if(outcome==="QUALIFIED"){
    assert.equal(Date.parse(sealed.evaluated_at),last.observedAtMs);
    assert.deepEqual(ages,[sealed.btc_provider_age_ms,sealed.btc_receive_age_ms,sealed.market_age_ms]);
  } else assert.equal(sealed,undefined);
});

