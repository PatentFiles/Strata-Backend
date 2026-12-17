import test from "node:test";
import assert from "node:assert/strict";
import {independentClassCross,refusedAskMicros,renewedClassScope,type ClassRefusal} from "./championPriceRefusal";
import {CLASS_HASH,CLASS_IOC_V2,CLASS_SET,type ClassExecutionCeiling} from "../v13ClassIocTerms";
import type {DirectEvaluation} from "./directEntrySource";
import type {DecisionBrtiEvent} from "../brtiDecisionEvents";
import type {MarketEvidence} from "./types";
import type {V13ApprovedLiveMoneyPolicy} from "../v13LiveMoneyRisk";

const terms:ClassExecutionCeiling={version:CLASS_IOC_V2,signal:"SCOUT",observedOffer:.52,
  executionCeilingMicros:520000,scoutMicros:520000,confirmMicros:530000,parameterSetId:CLASS_SET,
  parameterHash:CLASS_HASH,ownerId:"owner",accountId:"account",policyId:"approved",policyHash:"p".repeat(64),
  releaseSha:"a".repeat(40),runId:"run",controlEpoch:"21",generation:2,rulesDigest:"b".repeat(64),
  ownerDecisionDigest:"d".repeat(64),cashModel:"e".repeat(64)};
const confirm={...terms,signal:"CONFIRM" as const,observedOffer:.53,executionCeilingMicros:530000};
const policy={maxFeeEvidenceAgeMs:5000,maxQuoteAgeMs:5000,feePolicyVersion:"v1",feeSourceUrl:"fixture",
  feeFormulaVersion:"formula"} as V13ApprovedLiveMoneyPolicy;
const makeBook=(ask:string)=>({observedAtMs:10000,bestAskDollars:ask,
  asks:[{priceDollars:ask,availableContracts:"27.00"}],
  fee:{verifiedAtMs:10000,policyVersion:"v1",sourceUrl:"fixture",formulaVersion:"formula",
    cashRisk:{modelFingerprint:terms.cashModel}}}) as MarketEvidence;
test("a refusal can be followed by a separately classified signal under the same terms",()=>{
  assert.ok(renewedClassScope(terms,{...terms,observedOffer:.5}));
  assert.ok(renewedClassScope(terms,confirm));assert.ok(renewedClassScope(confirm,terms));
  for(const key of Object.keys(terms) as Array<keyof ClassExecutionCeiling>){
    assert.equal(renewedClassScope(terms,{...terms,[key]:"changed"}),false,key);
  }
  assert.equal(renewedClassScope(terms,{...terms,observedOffer:.53}),false);
  assert.equal(renewedClassScope(terms,{...confirm,observedOffer:.54}),false);
});
test("only coherent out-of-class asks within the original book and fee clocks issue evidence",()=>{
  for(const c of [terms,confirm]){
    for(let tick=1;tick<10000;tick++){
      const ask=(tick/10000).toFixed(4);
      assert.equal(refusedAskMicros(makeBook(ask),c,policy,15000),tick*100>c.executionCeilingMicros?tick*100:null);
    }
    const b=makeBook("0.5400");
    for(const now of [9999,15001])assert.equal(refusedAskMicros(b,c,policy,now),null);
    for(const fee of [{policyVersion:"x"},{sourceUrl:"x"},{formulaVersion:"x"},{verifiedAtMs:9999},
        {verifiedAtMs:15001},{cashRisk:undefined}]){
      assert.equal(refusedAskMicros({...b,fee:{...b.fee,...fee}},c,policy,15000),null);
    }
    for(const asks of [[],[{priceDollars:"0.5300",availableContracts:"2"}],
        [{priceDollars:"0.5400",availableContracts:"0"}],[...b.asks,...makeBook("0.5100").asks]]){
      assert.equal(refusedAskMicros({...b,asks},c,policy,15000),null);
    }
  }
});
const event=(seq:number,ms:number,v:number):DecisionBrtiEvent=>({indexId:"BRTI",sourceTimestampMs:ms,
  upstreamReceivedAtMs:ms,receivedAtMs:ms,valueUsd:String(v),source:"KALSHI_CF_BENCHMARKS_5HZ",
  settlementAuthority:false,tradingAuthority:false,generation:"session",continuity:1,sid:1,seq});
for(const direction of ["UP","DOWN"] as const)test("new "+direction+" crossing requires two later same-stream samples and original clocks",()=>{
  const sign=direction==="UP"?1:-1;
  const r:ClassRefusal={id:"original",ticker:"market",direction,target:100,open:1000,close:99000,
    at:10000,event:event(1,9400,100+10*sign),terms};
  const prior=event(3,10001,100-sign);
  const s={id:"new",fresh_cross:true,qualifying_trigger:true,market_ticker:"market",crossing_key:"market:first",
    market_open_ms:r.open,market_close_ms:r.close,direction,account_id:terms.accountId,owner_user_id:terms.ownerId,
    worker_pin:{releaseSha:terms.releaseSha},strategy_parameter_hash:CLASS_HASH,strategy_parameter_set_id:CLASS_SET,
    target:100,original_oldest_ms:10003,direct_quote_evidence:{started:10004},btc_price:100+10*sign,
    previous_side:sign===1?"DOWN":"UP",brti:event(4,10110,100+10*sign)} as DirectEvaluation;
  assert.ok(independentClassCross(r,s,prior));
  for(const change of [{seq:1},{seq:4},{sid:2},{generation:"new"},{continuity:2},
    {sourceTimestampMs:10000},{receivedAtMs:10000},{valueUsd:String(100+sign)}]){
    assert.equal(independentClassCross(r,s,{...prior,...change}),false);
  }
  for(const change of [{id:r.id},{fresh_cross:false},{market_ticker:"different"},{target:101},
    {original_oldest_ms:10000},{strategy_parameter_hash:"other"},{account_id:"other"},{price_retry_of:"old"},
    {bot_strategy_id:"other"},{native_zero:{}},{direction:sign===1?"DOWN":"UP"},{brti:event(4,15002,s.btc_price)}]){
    assert.equal(independentClassCross(r,{...s,...change} as DirectEvaluation,prior),false);
  }
});
