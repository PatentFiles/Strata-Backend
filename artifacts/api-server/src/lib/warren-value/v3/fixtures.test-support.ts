/** SYNTHETIC TEST FIXTURES ONLY. No price, result, credential, signature or
 * queue record in this module is actual provider or financial evidence. */
import {WARREN_VALUE_SPEC_HASH,digest} from './spec';import type {SettlementInput} from './model';
import type {FeeEvidence} from './fees';import type {RiskSnapshot,ValueBook} from './economics';
import type {QualificationDataset,OutcomeRow} from './qualification';import type {OrderPlan,LifecycleEvent} from './lifecycle';
export const START=Date.UTC(2026,10,20,12),CLOSE=START+900000,AT=CLOSE-120000,TICKER='KXBTC15M-SYNTHETIC-00';
export const ACCOUNT='a'.repeat(64),POLICY='b'.repeat(64),ID='11111111-1111-4111-8111-111111111111',ORDER='22222222-2222-4222-8222-222222222222';
export const clone=<T>(v:T):T=>JSON.parse(JSON.stringify(v)) as T;
export function input(at=AT,target='50000.00000000'):SettlementInput{
 const ticks=Array.from({length:121},(_,i)=>({sourceAtMs:at-120000+i*1000,receivedAtMs:at-120000+i*1000+5,priceUsd:(50010+(i%2?0.5:0)).toFixed(8)}));
 const windowTicks=ticks.filter(t=>t.sourceAtMs>CLOSE-60000),count=windowTicks.length;
 return {market:TICKER,openMs:START,closeMs:CLOSE,targetUsd:target,officialTermsDigest:'c'.repeat(64),nowMs:at+5,reference:'BRTI_1HZ',ticks,
  window:count?{sourceAtMs:at,receivedAtMs:at+5,startMs:CLOSE-60000,closeMs:CLOSE,count,averageUsd:(windowTicks.reduce((s,t)=>s+Number(t.priceUsd),0)/count).toFixed(8),status:'PROVISIONAL'}:null};
}
export function fee(at=AT+5,changes:Partial<FeeEvidence>={}):FeeEvidence{
 const f={version:'WV3_FEE_EVIDENCE' as const,market:TICKER,accountBinding:ACCOUNT,verifiedAtMs:at,validUntilMs:at+5000,scheduleDigest:'d'.repeat(64),marketMetadataDigest:'e'.repeat(64),
  precision:'DIRECT_0_0001' as const,makerRatePpm:17500,takerRatePpm:70000,settlementFeeMicrosPerHundredth:'0',...changes};
 delete (f as Partial<FeeEvidence>).termsDigest;return {...f,termsDigest:digest(f)};
}
export const risk=(at=AT+5,changes:Partial<RiskSnapshot>={}):RiskSnapshot=>({accountBinding:ACCOUNT,observedAtMs:at,revision:'1',ownerCapMicros:'100000000',cashMicros:'100000000',reservedMicros:'0',
 liquidationEquityMicros:'100000000',marketExposureMicros:'0',dailyRemainingLossMicros:'10000000',totalRemainingLossMicros:'20000000',highWaterEquityMicros:'100000000',
 openOrders:0,unknownOrders:0,openPositions:0,stop:false,kill:false,sizing:'ADAPTIVE_DOWNWARD',ownerSizingConfirmed:true,...changes});
export const book=(at=AT+5,changes:Partial<ValueBook>={}):ValueBook=>({market:TICKER,observedAtMs:at,providerAtMs:at-2,generation:'fixture-generation',sequence:10,clock:4,continuity:'CONTIGUOUS',priceTickMicros:100,
 yesBids:[{priceMicros:490000,quantityHundredths:10000}],noBids:[{priceMicros:500000,quantityHundredths:10000}],...changes});
/** Even when exercising RECORDED input validation, all rows here remain fake.
 * Passing schema/statistical checks is not authentication or a wire permit. */
export function dataset(kind:QualificationDataset['dataKind']='SYNTHETIC_TEST'):QualificationDataset{
 const day=86400000,start=Date.UTC(2026,8,1),rows:OutcomeRow[]=[];
 for(let d=0;d<48;d++)for(let slot=0;slot<20;slot++){
  const close=start+d*day+(slot+1)*900000,resolvedYes=slot%10!==0;
  rows.push({market:'KXBTC15M-FIXTURE-'+d+'-'+slot,observedAtMs:close-120000,closeMs:close,settledAtMs:close+1000,
   predictedYes:0.96,marketYes:0.5,resolvedYes,sourceDigest:digest({d,slot}),
   execution:{mode:slot%2?'POST_ONLY_GTC':'IOC',side:'YES',quantityHundredths:100,priceMicros:300000,entryFeeMicros:'15000',exitPriceMicros:null,
    exitFeeMicros:'0',settlementFeeMicros:'0',fillAtMs:close-119000,closedAtMs:close+1000,orderEvidenceDigest:digest({fixtureOrder:d,slot}),
    queueEvidenceDigest:slot%2?digest({fixtureQueue:d,slot}):null,postFillMarkoutMicros:[10000,20000,30000]}});
 }
 return {version:'WARREN_VALUE_QUALIFICATION_DATA_V3',dataKind:kind,specHash:WARREN_VALUE_SPEC_HASH,registeredAtMs:start-1,
 trainEndMs:start+24*day-1,validationEndMs:start+36*day-1,testEndMs:start+48*day-1,rows};
}
export function plan(at=AT+5,changes:Partial<OrderPlan>={}):OrderPlan{
 const p={version:'WV3_ORDER_PLAN' as const,specHash:WARREN_VALUE_SPEC_HASH,accountBinding:ACCOUNT,policyHash:POLICY,fence:'7',market:TICKER,side:'YES' as const,action:'BUY' as const,
 priceMicros:500000,quantityHundredths:100,mode:'POST_ONLY_GTC' as const,observedAtMs:at,expiresAtMs:at+3000,closeMs:CLOSE,reserveMicros:'1000000',
 decisionDigest:digest({fixtureAt:at}),feeDigest:'e'.repeat(64),qualificationDigest:'f'.repeat(64),...changes};delete (p as Partial<OrderPlan>).planDigest;return {...p,planDigest:digest(p)};
}
export function event<T extends LifecycleEvent['type']>(type:T,atMs:number,fields:Omit<Extract<LifecycleEvent,{type:T}>,'id'|'type'|'atMs'>,index=1):Extract<LifecycleEvent,{type:T}>{
 return {id:'00000000-0000-4000-8000-'+index.toString(16).padStart(12,'0'),type,atMs,...fields} as Extract<LifecycleEvent,{type:T}>;
}
