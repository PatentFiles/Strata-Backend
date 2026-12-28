import test from 'node:test';import assert from 'node:assert/strict';
import {captureFinalComparison,isFinalComparisonDiagnostics,finalAskAboveSealedLimit} from './finalComparisonDiagnostics';
import {entryCashRiskFeeFixture} from './entryCashRisk.fixture';
import {cashRiskModelFingerprint,cashRiskFeeFingerprint,samePinnedCashModel} from '../v13EntryCashRisk';
import {beginExecutionStage,type StageTiming} from './stageTiming';import type {MarketEvidence} from './types';
const fee=(price:number)=>entryCashRiskFeeFixture({now:10000,market:'KXBTC15M-TEST',side:'NO',price,contracts:13,policyHash:'a'.repeat(64)});
const book=(price:number):MarketEvidence=>({observedAtMs:10000,bestAskDollars:price.toFixed(4),bestBidDollars:(price-.01).toFixed(4),asks:[],bids:[],fee:fee(price)});
const input=()=>({cashEntry:true,stored:book(.38),fresh:book(.40),pinnedFingerprint:fee(.38).fingerprint,requestContracts:3,pinnedLimitMicros:380000,
 source:{entry_offer:.44,evaluated_at:new Date(9000),btc_provider_age_ms:1225,btc_receive_age_ms:0,market_age_ms:0},maxQuoteAgeMs:5000,maxFeeEvidenceAgeMs:15000,sampledAtMs:11000});
test('38 to40 bounce below44 source is categorized against pinned38, not preliminary13 versus requested3',()=>{
 const i=input(),d=captureFinalComparison(i)!;assert.equal(samePinnedCashModel(i.stored.fee,i.fresh.fee),false);
 assert.ok(d.categories.includes('fresh_fee_limit_above_pinned'));assert.equal(d.pinnedLimitMicros,380000);assert.equal(d.sourceReferenceOffer,.44);
 assert.equal(d.requestContracts,3);assert.equal(d.storedFeeContracts,13);assert.equal(d.freshBestAsk,.40);assert.equal(d.flags.modelEqual,true);assert.equal(d.originalBtcProviderAgeMs,1225);
});
test('semantic model change and malformed evidence have separate categories',()=>{
 const i=input();i.fresh=book(.38);i.fresh.fee.cashRisk!.gridDigest='f'.repeat(64);i.fresh.fee.cashRisk!.modelFingerprint=cashRiskModelFingerprint(i.fresh.fee.cashRisk!);i.fresh.fee.fingerprint=cashRiskFeeFingerprint(i.fresh.fee);
 assert.ok(captureFinalComparison(i)!.categories.includes('semantic_model_or_scope_changed'));i.fresh.fee.cashRisk!.entryCashDebitPerContractMicros=1;assert.ok(captureFinalComparison(i)!.categories.includes('cash_evidence_invalid'));
});
test('age sample is not guard clock; stale/future/unknown never zero',()=>{
 const i=input();i.fresh=book(.38);i.sampledAtMs=30001;let d=captureFinalComparison(i)!;assert.ok(d.categories.includes('quote_age_outside_limit_at_sample'));assert.ok(d.categories.includes('fee_age_outside_limit_at_sample'));
 assert.equal(d.semantics,'post_failure_diagnostic_sample_not_guard_clock');assert.equal(d.bookAgeAtSampleMs,20001);i.sampledAtMs=9000;assert.equal(captureFinalComparison(i)!.bookAgeAtSampleMs,-1000);i.sampledAtMs=NaN;assert.equal(captureFinalComparison(i)!.bookAgeAtSampleMs,null);
});
test('immutable allowlist excludes payloads and copied/fake objects',()=>{
 const i=input();Object.assign(i.fresh,{credentials:'secret-password',providerBody:'secret-body'});const d=captureFinalComparison(i)!;
 assert.doesNotMatch(JSON.stringify(d),/secret|https:|[a-f0-9]{64}|KXBTC/i);assert.ok(Object.isFrozen(d)&&Object.isFrozen(d.flags)&&Object.isFrozen(d.categories));assert.equal(isFinalComparisonDiagnostics({...d}),false);assert.equal(isFinalComparisonDiagnostics(d),true);
 Object.defineProperty(i.fresh,'fee',{get(){throw Error('poison');}});assert.equal(captureFinalComparison(i),undefined);
});
test('only branded rejected final diagnostics emit; failing observer never becomes ACK',async()=>{
 const events:StageTiming[]=[],d=captureFinalComparison(input())!;const observer=(e:StageTiming)=>{events.push(e);throw Error('observer');};
 for(const [outcome,value] of [['rejected',d],['completed',d],['rejected',{...d}]] as const)beginExecutionStage(observer,'final_preparation',{accountId:'test',mode:'LIVE'})(outcome,{finalComparison:value});
 await Promise.resolve();assert.equal(events[0]!.finalComparison,d);assert.equal(events[1]!.finalComparison,undefined);assert.equal(events[2]!.finalComparison,undefined);assert.ok(events.every(e=>e.stage!=='http_ack'));
});

test('semantic component flags distinguish policy/artifact/fee/series changes without emitting digests',()=>{
 for(const field of ['policyHash','artifactDigest','feeMetadataDigest','seriesDigest','gridDigest'] as const){
  const i=input();i.fresh=book(.38);i.fresh.fee.cashRisk![field]='f'.repeat(64);
  i.fresh.fee.cashRisk!.modelFingerprint=cashRiskModelFingerprint(i.fresh.fee.cashRisk!);i.fresh.fee.fingerprint=cashRiskFeeFingerprint(i.fresh.fee);
  const d=captureFinalComparison(i)!;assert.equal(d.flags.modelEqual,false);
  const key=field==='gridDigest'?'gridEqual':field+'Equal';assert.equal(d.flags[key],false);
  assert.ok(d.categories.includes('semantic_model_or_scope_changed'));assert.doesNotMatch(JSON.stringify(d),/[a-f0-9]{64}/);
 }
});

test('direct cash bound changes do not conceal a confirmed above-limit ask',()=>{
 for(const freshPrice of [.53,.55]){
  const i=input();i.stored=book(.52);i.fresh=book(freshPrice);i.pinnedLimitMicros=520000;
  // Real supported model identity; its direct price-derived cash bound is a
  // separate scalar diagnostic. Verify the classifier without issuing orders.
  const d=captureFinalComparison(i)!;assert.equal(finalAskAboveSealedLimit(d),true);
  assert.equal(finalAskAboveSealedLimit({...d}),false);
 }
});
test('changed economics, below-limit ask, stale clocks and missing evidence are not price-only labels',()=>{
 assert.equal(finalAskAboveSealedLimit(undefined),false);
 const changed=input();changed.fresh.fee.cashRisk!.gridDigest='e'.repeat(64);
 changed.fresh.fee.cashRisk!.modelFingerprint=cashRiskModelFingerprint(changed.fresh.fee.cashRisk!);changed.fresh.fee.fingerprint=cashRiskFeeFingerprint(changed.fresh.fee);
 assert.equal(finalAskAboveSealedLimit(captureFinalComparison(changed)),false);
 const same=input();same.fresh=book(.38);assert.equal(finalAskAboveSealedLimit(captureFinalComparison(same)),false);
 const stale=input();stale.sampledAtMs=40000;assert.equal(finalAskAboveSealedLimit(captureFinalComparison(stale)),false);
});

import {directAccountRoundingIdentity} from '../strata/directAccountRoundingEvidence';
import {ownedMarketEvidence} from '../strata/personalExchangeRead';
test('a permitted lower Direct debit is not attributed as a failed bound after clock refusal',()=>{
 const now=Date.parse('2026-11-11T00:00:00Z');
 const evidence={version:'KALSHI_DIRECT_NUMBERED_SUBACCOUNT_V1',accountId:'12345678-1234-1234-1234-123456789abc',
  subaccount:1,exchangeIndex:2,executionCredentialFingerprint:'a'.repeat(64),verificationCredentialFingerprint:'b'.repeat(64),
  documentationPolicyDigest:'c'.repeat(64),scopeGeneration:1,authorityIssuedAtMs:now-1000,authorityExpiresAtMs:now+100000,
  observedAtMs:now,expiresAtMs:now+15000,balanceResponseDigest:'d'.repeat(64),keyMetadataDigest:'e'.repeat(64)};
 const cutoff=new Date(now+960000).toISOString();
 const direct=(bid:string)=>ownedMarketEvidence({
  directRounding:{evidence,currentScope:directAccountRoundingIdentity(evidence)!},
  market:'KXBTC15M-TEST',side:'YES',bookPayload:{orderbook_fp:{yes_dollars:[['0.4500','100']],no_dollars:[[bid,'100']]}},
  seriesPayload:{series:{ticker:'KXBTC15M',exchange_index:2,fee_type:'quadratic',fee_multiplier:'1'}},
  marketPayload:{market:{ticker:'KXBTC15M-TEST',event_ticker:'KXBTC15M-TEST-EVENT',exchange_index:2,status:'active',
   price_level_structure:'deci_cent',price_ranges:[{start:'0.0000',end:'1.0000',step:'0.0010'}],
   close_time:new Date(now+900000).toISOString(),expiration_time:cutoff,latest_expiration_time:cutoff,expected_expiration_time:cutoff}},
  eventPayload:{event:{event_ticker:'KXBTC15M-TEST-EVENT',series_ticker:'KXBTC15M',exchange_index:2,fee_type_override:null,fee_multiplier_override:null}},
  seriesChangesPayload:{series_fee_change_arr:[],cursor:''},eventChangesPayload:{event_fee_changes:[],cursor:''},
  observedAtMs:now,nowMs:now,configuredStakeCents:500,policyVersion:'test',sourceUrl:'https://invalid.test/fees',
  formulaVersion:'quadratic',artifactDigest:'ab'.repeat(32),policyHash:'cd'.repeat(32),verifiedAtMs:now});
 const stored=direct('0.4800'),fresh=direct('0.5000');
 const d=captureFinalComparison({...input(),stored,fresh,pinnedFingerprint:stored.fee.fingerprint,
  pinnedLimitMicros:520000,sampledAtMs:now+5001})!;
 assert.equal(d.flags.samePinnedCashModel,true);
 assert.equal(d.flags.cashBoundEqual,false);
 assert.deepEqual(d.categories,['quote_age_outside_limit_at_sample']);
 assert.equal(finalAskAboveSealedLimit(d),false);
});
