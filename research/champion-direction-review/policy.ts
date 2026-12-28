// Separate research terms. A choice here has no authority to reserve or send.
// No authorization, user ID, or private credential is an input to this module.
import {createHash} from 'node:crypto';
import {evaluateV13Strategy,V13_CHAMPION_PARAMETER_HASH,V13_CHAMPION_PARAMETER_SET}
  from '../../lib/v13-strategy/src/index';
import {planV13IocEntry} from '../../artifacts/api-server/src/lib/v13ExecutionPlanner';
import {columns,replay,upperCost} from '../champion-side-replay/replay';

type Direction='UP'|'DOWN';
type Side='YES'|'NO';
type Signal='SCOUT'|'CONFIRM';
type Action=Side|'SKIP';
const slots=['SCOUT_UP','SCOUT_DOWN','CONFIRM_UP','CONFIRM_DOWN'] as const;
const actions=['YES','NO','SKIP'] as const;
const alphabet='YNS';
const fingerprint=(a:unknown)=>createHash('sha256').update(JSON.stringify(a)).digest('hex');
function requireInput(condition:unknown,reason:string):asserts condition {
 if(!condition)throw Error(reason);
}
export const asRecorded='YNYN',opposite='NYNY';
export function policy(code:string) {
 requireInput(typeof code==='string'&&/^[YNS]{4}$/.test(code),'policy_code');
 const mapping=Object.freeze(Array.from(code,x=>actions[alphabet.indexOf(x)]!));
 const id=fingerprint(['DIRECTION_RESEARCH_V1',V13_CHAMPION_PARAMETER_HASH,slots,mapping,
   'ORIGINAL_QUANTITY','PRICE_FROM_CHOSEN_BOOK','FULL_FILL_AT_PREPARE_THEN_HOLD','NO_AUTHORITY']);
 return Object.freeze({code,mapping,id,executionAuthority:'NONE' as const});
}
export const grid=Object.freeze(Array.from({length:81},(_,i)=>
  policy(Array.from({length:4},(_,k)=>alphabet[Math.floor(i/3**(3-k))%3]).join(''))));

// Only the signal is visible to direction selection. No submission, later
// quote, fill or market result is used to decide which contract to examine.
export function signalOnly(values:unknown[]) {
 requireInput(Array.isArray(values)&&values.length===columns.length,'schema');
 const num=(k:typeof columns[number])=>values[columns.indexOf(k)] as number;
 const ticker=values[0],at=num('evaluatedMs'),yes=num('yesAsk'),no=num('noAsk');
 requireInput(typeof ticker==='string'&&/^KXBTC15M-[0-9]{2}[A-Z]{3}[0-9]{6}-[0-9]{2}$/.test(ticker)
   &&Number.isSafeInteger(at)&&at>0&&Number.isSafeInteger(num('closeMs'))&&at<num('closeMs'),'identity');
 requireInput([yes,no].every(x=>Number.isSafeInteger(x)&&x>0&&x<10000)&&yes+no>10000,'offers');
 requireInput(['btcAge','marketAge','receiveAge'].every(k=>{
   const age=num(k as typeof columns[number]);
   return Number.isSafeInteger(age)&&age>=0&&age<=(k==='marketAge'?5000:3000);
 }),'clock');
 const btcPrice=num('btc'),target=num('target'),previousBuffer=num('previousBuffer'),velocity=num('velocity');
 requireInput([btcPrice,target,previousBuffer,velocity].every(Number.isFinite)&&btcPrice>0&&target>0,'source');
 const classified=evaluateV13Strategy({marketTicker:ticker,btcPrice,target,previousBuffer,velocity,
   upOffer:yes/10000,downOffer:no/10000,freshness:'current',position:null});
 const {signal,direction}=classified;
 requireInput(classified.qualifyingTrigger&&classified.freshCross&&(signal==='SCOUT'||signal==='CONFIRM')&&
   (direction==='UP'||direction==='DOWN')&&values[8]===signal&&values[9]===direction&&
   values[10]===(direction==='UP'?'YES':'NO')&&classified.entrySideOffer===num('entryAsk')/10000,'signal_conflict');
 return Object.freeze({ticker,at,signal,direction,yes,no});
}
export function select(code:string,signal:ReturnType<typeof signalOnly>) {
 const terms=policy(code);
 const ix=slots.indexOf((signal.signal+'_'+signal.direction) as typeof slots[number]);
 requireInput(ix>=0,'slot');
 const side:Action=terms.mapping[ix]!;
 const params=V13_CHAMPION_PARAMETER_SET.parameters;
 const cap=Math.round(10000*(signal.signal==='SCOUT'?params.scoutMaxOffer:params.confirmMaxOffer));
 const offer=side==='YES'?signal.yes:side==='NO'?signal.no:null;
 return Object.freeze({terms:terms.id,code,ticker:signal.ticker,at:signal.at,signal:signal.signal as Signal,
  observed:signal.direction as Direction,side,offer,cap,executionAuthority:'NONE' as const});
}

export function evaluateRow(values:unknown[]){
 const src=signalOnly(values);
 const plans=grid.map(p=>select(p.code,src));
 const control=replay(values);
 requireInput(control.ticker===src.ticker&&control.evaluatedMs===src.at,'source_identity');
 const numeric=(k:typeof columns[number])=>values[columns.indexOf(k)] as number;
 const quantity=control.quantity;
 function price(leg:typeof control.original){
   // PREPARE is a snapshot. A leg is never re-sized, substituted or moved
   // to a later instant. Its opposite is priced from the original bid.
   if(leg.screenStatus!=='snapshot_only')return {status:leg.screenStatus,priced:false as const};
   const cash=numeric('cashBudgetCents')*10000,stake=numeric('stakeCents');
   const direct=values[columns.indexOf('model')]==='DIRECT_CENTICENT_FRAGMENTS_V1';
   const atLimit=upperCost(leg.ceiling,quantity,direct);
   const asDirection=leg.side==='YES'?'UP':'DOWN';
   const p=(leg.price/10000).toFixed(4);
   const plan=planV13IocEntry({signal:src.signal,direction:asDirection,
    referenceOffer:leg.ceiling/10000,maxStakeCents:stake,maxContracts:quantity,
    bestAskDollars:p,askLevels:[{priceDollars:p,availableContracts:(leg.size/100).toFixed(2)}],
    maxContractsAtLimit:(price,side)=>side===asDirection&&
      upperCost(Math.round(Number(price)*10000),quantity,direct).debitMicros<=cash?quantity:0});
   requireInput(plan.ok&&plan.plan.contracts===quantity&&Math.round(plan.plan.limitPrice*10000)===leg.price,
    'planner_disagreement');
   return {status:'PREPARE_ONLY',priced:true as const,price:leg.price,ceiling:leg.ceiling,quantity,
    grossMicros:leg.grossMicros,debitMicros:leg.debitMicros,feeMicros:leg.feeMicros,
    atLimitDebitMicros:atLimit.grossMicros<=stake*10000&&atLimit.debitMicros<=cash?atLimit.debitMicros:null};
 }
 const original=price(control.original),inverse=price(control.reversed);
 const variants=plans.map(choice=>{
  if(choice.side==='SKIP')return {code:choice.code,side:choice.side,priced:false as const,status:'SKIP'};
  const same=choice.side===control.original.side;
  const reference=same?control.original:control.reversed;
  requireInput(reference.offer===choice.offer&&reference.side===choice.side&&reference.ceiling<=choice.cap,'choice_mismatch');
  return Object.freeze({code:choice.code,side:choice.side,...(same?original:inverse)});
 });
 return Object.freeze({ticker:src.ticker,at:src.at,observed:src.direction,signal:src.signal,
  stakeCents:numeric('stakeCents'),variants,executionAuthority:'NONE' as const});
}

export function study(rows:unknown){
 requireInput(Array.isArray(rows)&&rows.length>=1&&rows.length<=1000,'sample');
 const seen=new Set<string>();
 let last=0;
 const decisions=rows.map(values=>{
  const item=evaluateRow(values);
  requireInput(!seen.has(item.ticker)&&item.at>last,'duplicate_or_out_of_order');
  seen.add(item.ticker);last=item.at;
  return item;
 });
 return {schema:'DIRECTION_RESEARCH_V1',slots,grid,decisions,executionAuthority:'NONE' as const};
}
