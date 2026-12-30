import test from 'node:test';
import assert from 'node:assert/strict';
import {cashReservation} from './cashReservation';
import {cashReservation as legacyReservation,feeTermsDigest,fillCash,type FeeEvidence} from '../../warren-value/v3/fees';
const body={version:'WV3_FEE_EVIDENCE' as const,market:'KXBTC15M-26DEC281745-45',accountBinding:'a'.repeat(64),
 verifiedAtMs:1,validUntilMs:5001,scheduleDigest:'b'.repeat(64),marketMetadataDigest:'c'.repeat(64),
 precision:'DIRECT_0_0001' as const,makerRatePpm:0,takerRatePpm:70000,settlementFeeMicrosPerHundredth:'0'};
const fees:FeeEvidence={...body,termsDigest:feeTermsDigest(body)};
test('six-contract 77c entry retains the complete 8.09c fee of its 74c exit',()=>{
 const old=legacyReservation(fees,'IOC',770000,600),next=cashReservation(fees,'IOC',770000,600);
 const actual=fillCash(fees,'IOC','SELL',740000,600);
 assert.equal(old.exitCashMicros,'60000');assert.equal(actual.netFeeMicros,'80900');
 assert.ok(BigInt(old.exitCashMicros)<BigInt(actual.netFeeMicros));
 assert.equal(next.exitCashMicros,'164400');
 assert.ok(BigInt(next.exitCashMicros)>=BigInt(actual.netFeeMicros));
 assert.equal(BigInt(next.allInMicros),BigInt(next.entryCashMicros)+BigInt(next.settlementCashMicros)+BigInt(next.exitCashMicros));
 assert.equal(next.entryCashMicros,old.entryCashMicros,'entry fee formula is unchanged');
});
test('every centicent exit price and worst centicontract fragmentation fit the full reserve',()=>{
 for(const precision of ['DIRECT_0_0001','NON_DIRECT_0_01'] as const){
  const f={...fees,precision},reserve=BigInt(cashReservation(f,'IOC',770000,600).exitCashMicros);
  for(let px=100;px<1000000;px+=100){
   const sale=fillCash(f,'IOC','SELL',px,1);
   // Even the smallest possible sale cannot increase the purchase loss.
   assert.ok(BigInt(sale.cashMicros)>=0n);
   const fragmented=600n*BigInt(sale.netFeeMicros);
   assert.ok(fragmented<=reserve,precision+' '+px);
  }
 }
});
test('complete exit reserve refuses malformed fee rates before accepting a budget',()=>{
 for(const rate of [-1,1000001,NaN,Infinity,0.5])assert.throws(()=>cashReservation({...fees,takerRatePpm:rate},'POST_ONLY_GTC',770000,600));
});
