import {assessWarrenV2Entry} from '../strategies/warrenV2EntryAssessment';
import {WARREN_BOT,WARREN_BOT_HASH} from '../strategies/warrenBotIdentity';
import {WARREN_SETTLEMENT_V2,type WarrenValuation} from '../strategies/warrenSettlementV2';
import {planCashBoundEntry} from '../v13EntryCashRisk';
import test from 'node:test';import assert from 'node:assert/strict';
import {ownedMarketEvidence} from './personalExchangeRead';
import {validateMarketEvidence} from './personalMarketAdapter';
import {refreshSealedExitDepth} from './ownedProtectiveFinancialIntent';
import {directAccountRoundingIdentity} from './directAccountRoundingEvidence';
const now=Date.parse('2026-11-11T00:00:00Z');
const evidence={version:'KALSHI_DIRECT_NUMBERED_SUBACCOUNT_V1',accountId:'12345678-1234-1234-1234-123456789abc',subaccount:1,exchangeIndex:2,executionCredentialFingerprint:'a'.repeat(64),verificationCredentialFingerprint:'b'.repeat(64),documentationPolicyDigest:'c'.repeat(64),scopeGeneration:1,authorityIssuedAtMs:now-1000,authorityExpiresAtMs:now+100000,observedAtMs:now,expiresAtMs:now+15000,balanceResponseDigest:'d'.repeat(64),keyMetadataDigest:'e'.repeat(64)};
const directRounding={evidence,currentScope:directAccountRoundingIdentity(evidence)!};
const fixture=()=>({market:'KXBTC15M-TEST',side:'YES' as const,bookPayload:{orderbook_fp:{yes_dollars:[['0.4500','100']],no_dollars:[['0.4800','100']]}},seriesPayload:{series:{ticker:'KXBTC15M',exchange_index:2,fee_type:'quadratic',fee_multiplier:'1'}},marketPayload:{market:{ticker:'KXBTC15M-TEST',event_ticker:'KXBTC15M-TEST-EVENT',exchange_index:2,status:'active',price_level_structure:'deci_cent',price_ranges:[{start:'0.0000',end:'1.0000',step:'0.0010'}],close_time:new Date(now+900000).toISOString(),expiration_time:new Date(now+960000).toISOString(),latest_expiration_time:new Date(now+960000).toISOString(),expected_expiration_time:new Date(now+960000).toISOString()}},eventPayload:{event:{event_ticker:'KXBTC15M-TEST-EVENT',series_ticker:'KXBTC15M',exchange_index:2,fee_type_override:null,fee_multiplier_override:null}},seriesChangesPayload:{series_fee_change_arr:[],cursor:''},eventChangesPayload:{event_fee_changes:[],cursor:''},observedAtMs:now,nowMs:now,configuredStakeCents:500,policyVersion:'standing',sourceUrl:'https://kalshi.com/fees',formulaVersion:'quadratic',artifactDigest:'ab'.repeat(32),policyHash:'cd'.repeat(32),verifiedAtMs:now});
test('reader defaults conservative and accepts only explicit current precision evidence',()=>{const legacy=ownedMarketEvidence(fixture());const direct=ownedMarketEvidence({...fixture(),directRounding});assert.ok(legacy);assert.ok(direct);assert.notDeepEqual(direct.fee,legacy.fee);assert.equal(direct.fee.cashRisk?.version,'DIRECT_CENTICENT_FRAGMENTS_V1');assert.equal(legacy.fee.cashRisk?.version,'NON_DIRECT_CENT_FRAGMENTS_V1');});
test('reader rejects invalid supplied authority rather than reverting silently',()=>{for(const bad of [{...directRounding,evidence:undefined},{...directRounding,evidence:{...evidence,expiresAtMs:now}},{...directRounding,currentScope:{...directRounding.currentScope,scopeGeneration:2}}])assert.throws(()=>ownedMarketEvidence({...fixture(),directRounding:bad}),/direct_account_rounding_authority_unproven/);});

test('explicit malformed optional hook is rejected',()=>{for(const directRounding of [undefined,null,false,0,''])assert.throws(()=>ownedMarketEvidence({...fixture(),directRounding} as any),/direct_account_rounding_authority_unproven/);});

test('direct reader rejects missing explicit ranges',()=>{const f=fixture();delete (f.marketPayload.market as any).price_ranges;assert.throws(()=>ownedMarketEvidence({...f,directRounding}),/direct_account_rounding_grid_unproven/);});

test("book adapter uses the fee verifier's exact unit-multiplier encodings, without coercion", () => {
  const verify = (value: unknown) => {
    const input=fixture();
    return ownedMarketEvidence({...input,seriesPayload:{series:{...input.seriesPayload.series,fee_multiplier:value}}});
  };
  for (const v of [1,"1","1.0"]) assert.ok(verify(v).fee.cashRisk);
  for (const v of [null,false,0,"0","1.00","1e0"," 1 ",[1],{},2]) {
    assert.throws(()=>verify(v),/production_event_fee_evidence_unverified/);
  }
});

for (const side of ['YES','NO'] as const) {
  test(`only protective ${side} accepts the opposite ladder being explicitly empty`, async () => {
    const levels=[['0.4500','1.30']];
    const raw={orderbook_fp:{yes_dollars:side==='YES'?levels:[],no_dollars:side==='NO'?levels:[]}};
    const held=ownedMarketEvidence({...fixture(),side,purpose:'EXIT',bookPayload:raw});
    assert.deepEqual([held.bestBidDollars,held.bestAskDollars,held.asks],['0.4500','',[]]);
    validateMarketEvidence(held,'EXIT');
    assert.throws(()=>validateMarketEvidence(held,'ENTRY'),/market_price_invalid/);
    assert.throws(()=>ownedMarketEvidence({...fixture(),side,bookPayload:raw}));
    assert.deepEqual(await refreshSealedExitDepth(side,()=>now,async()=>raw),{
      bestBidDollars:'0.4500',bids:[{priceDollars:'0.4500',availableContracts:'1.30'}]});
    const empty={orderbook_fp:{yes_dollars:[],no_dollars:[]}};
    assert.throws(()=>ownedMarketEvidence({...fixture(),side,purpose:'EXIT',bookPayload:empty}),/market_depth_missing/);
    await assert.rejects(refreshSealedExitDepth(side,()=>now,async()=>empty),/orderbook_changed/);
    const malformed={orderbook_fp:{yes_dollars:side==='YES'?levels:null,no_dollars:side==='NO'?levels:null}};
    await assert.rejects(refreshSealedExitDepth(side,()=>now,async()=>malformed),/market_book_malformed/);
  });
}

function warrenCandidateFixture(isDirect=true){
 const book=ownedMarketEvidence({...fixture(),...(isDirect?{directRounding}:{})});
 const hold=book.fee.cashRisk!.policyHash;
 const planned=planCashBoundEntry({signal:'SCOUT',direction:'UP',referenceOffer:.52,maxStakeCents:500,
   bestAskDollars:book.bestAskDollars,askLevels:book.asks,fee:book.fee,budgetCents:1500,holdPolicyHash:hold});
 assert.ok(planned.ok,planned.ok?'':planned.reason);
 const preparedBook={...book,fee:planned.feeEvidence};
 const preflight={ok:true as const,plan:planned.plan,cashRisk:planned.cashRisk,
  selectedFeeEvidence:planned.feeEvidence,plannedAllInCents:planned.cashRisk.plannedAllInCents,
  policyHash:hold,strategyParameterSetId:'fixture',strategyParameterHash:'fixture',
  feeEvidenceFingerprint:planned.feeEvidence.fingerprint};
 // Synthetic valuation only. Real production values are sealed by DirectEntrySource.
 const valuation:WarrenValuation={modelId:WARREN_SETTLEMENT_V2.id,marketTicker:fixture().market,
  closeMs:now+900000,observedAtMs:now-1000,latestTickMs:now-1000,
  observedClosingSamples:0,remainingClosingSamples:60,requiredRemainingAverage:100000,
  forecastClosingAverage:100100,sigmaPerSqrtSecond:1,settlementStdDev:2,zScore:2,yesProbability:.9,
  normalizedDistance:2,windowSource:'KALSHI_1HZ_ACCUMULATOR',probabilityCalibrated:false,orderAuthority:false};
 const source={bot_strategy_id:WARREN_BOT,bot_spec_hash:WARREN_BOT_HASH,market_ticker:valuation.marketTicker,
  market_close_ms:valuation.closeMs,direction:'UP' as const,warren_settlement_v2:valuation};
 const input={nowMs:now,availableCashCents:4500,capitalRemainingCents:4500,holdPolicyHash:hold,
  policy:{policyHash:hold,capitalLimitCents:4500} as Parameters<typeof assessWarrenV2Entry>[1]['policy']};
 return {source,input,preflight,book:preparedBook};
}
test('Warren counterfactual uses proved cash bound and existing price/size without authorizing a trade',()=>{
 const {source,input,preflight,book}=warrenCandidateFixture();
 const before=JSON.stringify({source,input,preflight,book});
 const result=assessWarrenV2Entry(source,input,preflight,book);
 assert.ok(result.ok,result.ok?'':result.reason);
 assert.equal(result.orderAuthority,false);
 assert.equal(result.probabilityCalibrated,false);
 assert.equal(result.priceMicros,preflight.cashRisk!.limitMicros);
 assert.equal(result.allInCostMicros,book.fee.cashRisk!.entryCashDebitPerContractMicros);
 assert.equal(result.originalContracts,preflight.plan.contracts);
 assert.ok(result.contracts>0&&result.contracts<=preflight.plan.contracts);
 assert.ok(result.candidateReserveCents*10000<=result.budgetMicros);
 assert.equal(JSON.stringify({source,input,preflight,book}),before);
});
test('Warren assessment rejects stale, wrong-market, active exit, unproved depth and conservative dollar bounds',()=>{
 const {source,input,preflight,book}=warrenCandidateFixture();
 for(const result of [
  assessWarrenV2Entry(source,{...input,nowMs:now+5000},preflight,book),
  assessWarrenV2Entry({...source,market_ticker:'KXBTC15M-OTHER'},input,preflight,book),
  assessWarrenV2Entry({...source,bot_strategy_id:undefined},input,preflight,book),
  assessWarrenV2Entry(source,{...input,holdPolicyHash:undefined},preflight,book),
  assessWarrenV2Entry(source,input,preflight,{...book,asks:[]}),
  assessWarrenV2Entry(source,input,preflight,{...book,fee:{...book.fee,fingerprint:'bad'}}),
 ]){assert.equal(result.ok,false);assert.equal(result.orderAuthority,false);}
 const legacy=warrenCandidateFixture(false);
 const result=assessWarrenV2Entry(legacy.source,legacy.input,legacy.preflight,legacy.book);
 assert.equal(result.ok,false);
 assert.equal(result.reason,'conservative_cost_bound_no_edge');
});
