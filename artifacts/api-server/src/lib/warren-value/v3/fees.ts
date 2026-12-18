import {ceilDiv,digest,dollars,fresh,hash,int,requireThat,WARREN_VALUE_V3 as S} from './spec';
export type ExecutionMode='IOC'|'POST_ONLY_GTC';
export type FeeEvidence={version:'WV3_FEE_EVIDENCE';market:string;accountBinding:string;verifiedAtMs:number;validUntilMs:number;
 scheduleDigest:string;marketMetadataDigest:string;precision:'DIRECT_0_0001'|'NON_DIRECT_0_01';
 makerRatePpm:number;takerRatePpm:number;settlementFeeMicrosPerHundredth:string;termsDigest:string;};
export function feeTermsDigest(f:Omit<FeeEvidence,'termsDigest'>):string{return digest(f);}
export function verifyFees(f:FeeEvidence,market:string,accountBinding:string,now:number){
 const {termsDigest,...body}=f;
 requireThat(f.version==='WV3_FEE_EVIDENCE'&&f.market===market&&hash(accountBinding)&&f.accountBinding===accountBinding&&
  hash(f.scheduleDigest)&&hash(f.marketMetadataDigest)&&hash(termsDigest)&&termsDigest===feeTermsDigest(body)&&
  fresh(f.verifiedAtMs,now,S.feeMaxAgeMs)&&int(f.validUntilMs,f.verifiedAtMs+1)&&now<f.validUntilMs&&
  ['DIRECT_0_0001','NON_DIRECT_0_01'].includes(f.precision)&&int(f.makerRatePpm,0,1000000)&&int(f.takerRatePpm,0,1000000),
  'fee_scope_clock_precision_or_digest_unverified');
 dollars(f.settlementFeeMicrosPerHundredth);return f;
}
/** Exact six-decimal money. A microdollar fee ceil and account balance-grid
 * ceil are charged on every modeled fill. The strategy NEVER counts rebates
 * before verified execution. Reserves are separate from economic trade fees. */
export function fillCash(f:FeeEvidence,mode:ExecutionMode,action:'BUY'|'SELL',priceMicros:number,quantityHundredths:number){
 requireThat(['IOC','POST_ONLY_GTC'].includes(mode)&&['BUY','SELL'].includes(action)&&int(priceMicros,1,999999)&&int(quantityHundredths,1,100000000),'fill_terms_invalid');
 const rate=BigInt(mode==='IOC'?f.takerRatePpm:f.makerRatePpm),px=BigInt(priceMicros),q=BigInt(quantityHundredths);
 requireThat(rate>=0n&&rate<=1000000n,'fee_rate_out_of_range');
 const exactNumerator=px*q;requireThat(exactNumerator%100n===0n,'unsupported_submicro_cash');const gross=exactNumerator/100n;
 const trade=ceilDiv(rate*px*(1000000n-px)*q,1000000n*1000000n*100n);
 const unit=f.precision==='DIRECT_0_0001'?100n:f.precision==='NON_DIRECT_0_01'?10000n:0n;requireThat(unit>0n,'balance_grid_unverified');
 const raw=action==='BUY'?gross+trade:gross-trade;
 const aligned=action==='BUY'?ceilDiv(raw,unit)*unit:(raw>=0n?raw/unit*unit:-ceilDiv(-raw,unit)*unit);
 const rounding=action==='BUY'?aligned-raw:raw-aligned;
 return {grossMicros:String(gross),tradeFeeMicros:String(trade),roundingMicros:String(rounding),
  cashMicros:String(aligned),netFeeMicros:String(trade+rounding)};
}
/** Account reservation assumes worst fragmentation into centicontracts. This
 * is not called an actual fee. Unknown precision is refused, never inferred
 * from a public FAQ or a trader's displayed balance. */
export function cashReservation(f:FeeEvidence,mode:ExecutionMode,priceMicros:number,quantityHundredths:number){
 requireThat(int(priceMicros,100,999900)&&priceMicros%100===0&&int(quantityHundredths,100,100000000)&&quantityHundredths%100===0,'whole_entry_and_verified_price_grid_required');
 const fragment=fillCash(f,mode,'BUY',priceMicros,1),entry=dollars(fragment.cashMicros)*BigInt(quantityHundredths);
 const settlement=dollars(f.settlementFeeMicrosPerHundredth)*BigInt(quantityHundredths);
 // Reserve possible cash-negative sell rounding separately. It is never
 // subtracted from bid value as though it were the expected selling fee.
 const grid=f.precision==='DIRECT_0_0001'?100n:10000n;
 const exit=grid*BigInt(quantityHundredths);
 return {entryCashMicros:String(entry),settlementCashMicros:String(settlement),exitCashMicros:String(exit),allInMicros:String(entry+settlement+exit)};
}
