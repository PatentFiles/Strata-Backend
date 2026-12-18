import {WARREN_VALUE_V3 as S,WARREN_VALUE_SPEC_HASH,NO_AUTHORITY,digest,dollars,signedDollars,minMoney,maxMoney,hash,int,ticker,requireThat,fresh} from './spec';
import {fillCash,cashReservation,verifyFees,type FeeEvidence,type ExecutionMode} from './fees';
import {probabilityBounds,type QualifiedEvidence} from './qualification';
import {valueSettlement,type SettlementInput} from './model';
export type RiskSnapshot={accountBinding:string;observedAtMs:number;revision:string;ownerCapMicros:string;cashMicros:string;reservedMicros:string;
 liquidationEquityMicros:string;marketExposureMicros:string;dailyRemainingLossMicros:string;totalRemainingLossMicros:string;
 highWaterEquityMicros:string;openOrders:number;unknownOrders:number;openPositions:number;stop:boolean;kill:boolean;
 sizing:'FIXED_OWNER_CAP'|'ADAPTIVE_DOWNWARD';ownerSizingConfirmed:boolean;};
export type ValueBook={market:string;observedAtMs:number;providerAtMs:number;generation:string;sequence:number;clock:number;
 continuity:'CONTIGUOUS';priceTickMicros:number;yesBids:{priceMicros:number;quantityHundredths:number}[];noBids:{priceMicros:number;quantityHundredths:number}[];};
export type ProposedEntry={version:'WARREN_VALUE_ENTRY_PLAN_V3';specId:string;specHash:string;accountBinding:string;accountRevision:string;market:string;side:'YES'|'NO';mode:ExecutionMode;
 priceMicros:number;quantityHundredths:number;expectedCostMicros:string;feeMicros:string;settlementCostMicros:string;slippageMicros:string;
 cashReservationMicros:string;conservativeEdgeMicros:number;qualificationDigest:string;sourceDigest:string;bookDigest:string;feeDigest:string;
 observedAtMs:number;expiresAtMs:number;marketClosesAtMs:number;decisionDigest:string;};
export type Decision={version:'WARREN_VALUE_DECISION_V3';specHash:string;atMs:number;market:string;action:'PASS'|'CANDIDATE';reason:string;
 plans:ProposedEntry[];valuation:ReturnType<typeof valueSettlement>|null;budgetMicros:string;ordersSubmitted:0;financialWrites:0;workerStarted:false;executionAuthority:'NONE';profitabilityEstablished:false};
export function riskBudget(r:RiskSnapshot,now:number){
 requireThat(r&&hash(r.accountBinding)&&/^[1-9][0-9]{0,15}$/.test(r.revision)&&fresh(r.observedAtMs,now,S.referenceMaxAgeMs)&&
  [r.openOrders,r.unknownOrders,r.openPositions].every(x=>int(x,0,100000))&&[r.stop,r.kill,r.ownerSizingConfirmed].every(x=>typeof x==='boolean')&&
  ['FIXED_OWNER_CAP','ADAPTIVE_DOWNWARD'].includes(r.sizing),'risk_snapshot_unverified');
 const cap=dollars(r.ownerCapMicros),cash=dollars(r.cashMicros),reserved=dollars(r.reservedMicros),equity=dollars(r.liquidationEquityMicros),
  exposure=dollars(r.marketExposureMicros),daily=dollars(r.dailyRemainingLossMicros),total=dollars(r.totalRemainingLossMicros),high=dollars(r.highWaterEquityMicros);
 requireThat(reserved<=cash&&high>=equity&&equity<=cash+exposure,'risk_cash_or_high_water_mismatch');
 if(r.stop||r.kill||r.openOrders||r.unknownOrders||r.openPositions)return {budgetMicros:'0',reason:'existing_exposure_or_control_prevents_entry'};
 if(!r.ownerSizingConfirmed)return {budgetMicros:'0',reason:'owner_sizing_confirmation_required'};
 if(high>0n&&(high-equity)*1000000n>high*BigInt(S.maximumDrawdownPpm))return {budgetMicros:'0',reason:'drawdown_limit_reached'};
 const free=cash-reserved;
 if(r.sizing==='FIXED_OWNER_CAP'&&free<cap)return {budgetMicros:'0',reason:'fixed_owner_budget_unfunded'};
 const fractional=equity*BigInt(S.bankrollFractionPpm)/1000000n,aggregate=maxMoney(0n,equity*BigInt(S.aggregateLossFractionPpm)/1000000n-exposure);
 const budget=minMoney(cap,free,fractional,aggregate,daily,total);
 return {budgetMicros:String(budget),reason:budget>0n?'budget_verified':'risk_capacity_exhausted'};
}
function bookState(b:ValueBook,market:string,now:number){
 requireThat(b&&b.market===market&&b.continuity==='CONTIGUOUS'&&typeof b.generation==='string'&&/^[A-Za-z0-9:_-]{1,100}$/.test(b.generation)&&
  int(b.sequence,1)&&int(b.clock,1)&&fresh(b.observedAtMs,now,S.bookMaxAgeMs)&&fresh(b.providerAtMs,b.observedAtMs,S.bookMaxAgeMs)&&
  int(b.priceTickMicros,100,10000)&&1000000%b.priceTickMicros===0,'book_identity_clock_or_grid_invalid');
 const ladder=(a:ValueBook['yesBids'])=>{requireThat(Array.isArray(a)&&a.length>0&&a.length<=1000,'book_ladder_missing');let last=1000000;
  for(const l of a){requireThat(int(l.priceMicros,1,last-1)&&l.priceMicros%b.priceTickMicros===0&&int(l.quantityHundredths,1,100000000),'book_ladder_invalid');last=l.priceMicros;}return a[0]!;};
 const yes=ladder(b.yesBids),no=ladder(b.noBids);requireThat(yes.priceMicros+no.priceMicros<1000000,'book_crossed_or_locked');return {yes,no};
}
/** Rank BOTH sides by conservative settlement value after actual expected
 * costs. Entry risk reserves are separate from those costs. Neither crossing
 * nor C52 ceilings/velocity determine the new strategy's action. */
export function evaluateDecision(input:SettlementInput,book:ValueBook,fees:FeeEvidence,risk:RiskSnapshot,proof:QualifiedEvidence|null):Decision{
 const result:Decision={version:'WARREN_VALUE_DECISION_V3',specHash:WARREN_VALUE_SPEC_HASH,atMs:input.nowMs,market:input.market,action:'PASS',reason:'evidence_unverified',plans:[],valuation:null,budgetMicros:'0',...NO_AUTHORITY};
 try{
  const v=valueSettlement(input);result.valuation=v;
  const bounds=probabilityBounds(proof,v.rawYesProbability,input.nowMs,input.closeMs);if(!bounds){result.reason='strategy_specific_probability_and_execution_evidence_required';return result;}
  const budget=riskBudget(risk,input.nowMs);result.budgetMicros=budget.budgetMicros;if(budget.budgetMicros==='0'){result.reason=budget.reason;return result;}
  const b=bookState(book,input.market,input.nowMs);verifyFees(fees,input.market,risk.accountBinding,input.nowMs);
  if(input.closeMs-input.nowMs<S.minimumRemainingMs){result.reason='entry_window_closed';return result;}
  const plans:ProposedEntry[]=[];
  for(const side of ['YES','NO'] as const){const bid=side==='YES'?b.yes:b.no,opposite=side==='YES'?b.no:b.yes,ask=1000000-opposite.priceMicros;
   const low=side==='YES'?bounds.yesLowMicros:1000000-bounds.yesHighMicros;
   for(const mode of bounds.supportedModes){
    const px=mode==='IOC'?ask:Math.min(ask-book.priceTickMicros,bid.priceMicros+book.priceTickMicros);
    if(px<=0||px>=1000000||mode==='POST_ONLY_GTC'&&px>=ask)continue;
    const quantity=Math.min(S.initialMaxEntryContracts,mode==='IOC'?Math.floor(opposite.quantityHundredths/100):S.initialMaxEntryContracts)*100;
    if(quantity<100)continue;
    const cost=fillCash(fees,mode,'BUY',px,quantity),reserve=cashReservation(fees,mode,px,quantity),settlement=dollars(fees.settlementFeeMicrosPerHundredth)*BigInt(quantity);
    const slippage=BigInt(mode==='IOC'?S.slippageAllowanceMicros:0)*BigInt(quantity)/100n;
    const payoutLower=BigInt(low-S.probabilityHaircutMicros)*BigInt(quantity)/100n;
    const edge=payoutLower-dollars(cost.cashMicros)-settlement-slippage;
    if(edge<BigInt(S.minimumNetEdgeMicros)*BigInt(quantity)/100n||dollars(reserve.allInMicros)>dollars(budget.budgetMicros))continue;
    const p={version:'WARREN_VALUE_ENTRY_PLAN_V3' as const,specId:S.id,specHash:WARREN_VALUE_SPEC_HASH,accountBinding:risk.accountBinding,accountRevision:risk.revision,market:input.market,side,mode,
     priceMicros:px,quantityHundredths:quantity,expectedCostMicros:cost.cashMicros,feeMicros:cost.netFeeMicros,settlementCostMicros:String(settlement),slippageMicros:String(slippage),
     cashReservationMicros:reserve.allInMicros,conservativeEdgeMicros:Number(edge*100n/BigInt(quantity)),qualificationDigest:bounds.qualificationDigest,
     sourceDigest:v.inputDigest,bookDigest:digest(book),feeDigest:fees.termsDigest,observedAtMs:input.nowMs,
     expiresAtMs:Math.min(input.nowMs+(mode==='POST_ONLY_GTC'?S.passiveQuoteLifetimeMs:S.bookMaxAgeMs),input.closeMs-S.passiveCancelBeforeCloseMs),marketClosesAtMs:input.closeMs};
    plans.push({...p,decisionDigest:digest(p)});
   }
  }
  // A maker candidate's better conditional value is not a promise it will fill.
  // Modes without independent positive-after-cost evidence never reach this set.
  plans.sort((a,b)=>b.conservativeEdgeMicros-a.conservativeEdgeMicros||a.mode.localeCompare(b.mode));result.plans=plans;
  result.action=plans.length?'CANDIDATE':'PASS';result.reason=plans.length?'independent_after_cost_value_candidate':'no_qualified_after_cost_opportunity';return result;
 }catch(e){result.reason=e instanceof Error&&/^wv3_[a-z_]+$/.test(e.message)?e.message:'wv3_unverified_input';return result;}
}
export type HeldPosition={market:string;side:'YES'|'NO';quantityHundredths:number;accountBinding:string;parentSpecHash:string;parentDecisionDigest:string;};
export function evaluateExit(input:SettlementInput,book:ValueBook,fees:FeeEvidence,position:HeldPosition,proof:QualifiedEvidence|null){
 const hold={action:'HOLD' as const,reason:'value_unverified_keep_protective_monitoring',netSaleMicros:null as string|null,...NO_AUTHORITY};
 try{requireThat(position.market===input.market&&position.parentSpecHash===WARREN_VALUE_SPEC_HASH&&hash(position.parentDecisionDigest)&&
  ['YES','NO'].includes(position.side)&&int(position.quantityHundredths,1,100000000),'held_identity_invalid');
  const v=valueSettlement(input),bounds=probabilityBounds(proof,v.rawYesProbability,input.nowMs,input.closeMs);if(!bounds)return hold;
  const b=bookState(book,input.market,input.nowMs);verifyFees(fees,input.market,position.accountBinding,input.nowMs);
  const bid=position.side==='YES'?b.yes:b.no;if(bid.quantityHundredths<position.quantityHundredths)return {...hold,reason:'held_exit_depth_insufficient'};
  const sale=fillCash(fees,'IOC','SELL',bid.priceMicros,position.quantityHundredths),upper=position.side==='YES'?bounds.yesHighMicros:1000000-bounds.yesLowMicros;
  const holding=BigInt(upper)*BigInt(position.quantityHundredths)/100n-dollars(fees.settlementFeeMicrosPerHundredth)*BigInt(position.quantityHundredths);
  if(signedDollars(sale.cashMicros)>=holding+BigInt(S.exitAdvantageMicros)*BigInt(position.quantityHundredths)/100n)
   return {action:'EXIT' as const,reason:'net_executable_sale_dominates_settlement_value',netSaleMicros:sale.cashMicros,limitPriceMicros:bid.priceMicros,quantityHundredths:position.quantityHundredths,
    parentDecisionDigest:position.parentDecisionDigest,sourceDigest:v.inputDigest,...NO_AUTHORITY};
  return {...hold,reason:'holding_value_not_dominated',netSaleMicros:sale.cashMicros};
 }catch{return hold;}
}
