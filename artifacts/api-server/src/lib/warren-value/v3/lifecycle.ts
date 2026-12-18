import {WARREN_VALUE_V3 as S,WARREN_VALUE_SPEC_HASH,NO_AUTHORITY,canonical,digest,dollars,signedDollars,hash,int,ticker,requireThat} from './spec';
import type {ProposedEntry} from './economics';
export type OrderPlan={version:'WV3_ORDER_PLAN';specHash:string;accountBinding:string;policyHash:string;fence:string;
 market:string;side:'YES'|'NO';action:'BUY'|'SELL';priceMicros:number;quantityHundredths:number;
 mode:'IOC'|'POST_ONLY_GTC';observedAtMs:number;expiresAtMs:number;closeMs:number;reserveMicros:string;
 decisionDigest:string;feeDigest:string;qualificationDigest:string;planDigest:string;};
export type EvidenceFill={id:string;quantityHundredths:number;priceMicros:number;feeMicros:string;occurredAtMs:number};
export type LifecycleEvent={id:string;atMs:number;type:'PLAN';plan:OrderPlan}|{id:string;atMs:number;type:'SEND_STARTED';clientOrderId:string}|
 {id:string;atMs:number;type:'ACK';clientOrderId:string;orderId:string}|{id:string;atMs:number;type:'SEND_UNKNOWN'|'CANCEL_UNKNOWN'|'RECOVER'}|
 {id:string;atMs:number;type:'OBSERVED_ORDER';accountBinding:string;policyHash:string;fence:string;orderId:string;clientOrderId:string;
  planDigest:string;complete:boolean;observedAtMs:number;terminal:boolean;filledHundredths:number;fills:EvidenceFill[];proofDigest:string}|
 {id:string;atMs:number;type:'RECONCILED_FLAT';accountBinding:string;policyHash:string;fence:string;openOrders:number;quantityHundredths:number;reservedMicros:string;observedAtMs:number;proofDigest:string}|
 {id:string;atMs:number;type:'TICK';latestDecisionDigest:string|null;quoteStillValuable:boolean}|
 {id:string;atMs:number;type:'STOP'|'KILL'}|
 {id:string;atMs:number;type:'SETTLED';accountBinding:string;market:string;side:'YES'|'NO';quantityHundredths:number;payoutMicros:string;feeMicros:string;observedAtMs:number;proofDigest:string};
export type LifecycleState={version:'WV3_ORDER_STATE';specHash:string;accountBinding:string;policyHash:string;fence:string;
 revision:number;lastAtMs:number;phase:'FLAT'|'PLANNED'|'SUBMITTING'|'RESTING'|'PARTIAL'|'CANCELING'|'UNKNOWN'|'HELD'|'AWAITING_FLAT';
 stopped:boolean;killed:boolean;position:null|{market:string;side:'YES'|'NO';quantityHundredths:number;basisMicros:string;parentDecisionDigest:string;closeMs:number};
 order:null|{plan:OrderPlan;clientOrderId:string|null;orderId:string|null;attemptedAtMs:number|null;cancelAttemptedAtMs:number|null;filledHundredths:number;fills:EvidenceFill[]};
 lastTerminalAtMs:number|null;flatProofAtMs:number|null;lastDecisionDigest:string|null;cycle:number;netPnlMicros:string;
 applied:{id:string;digest:string}[];executionAuthority:'NONE';};
export type Effect={type:'PREPARED'|'SUBMIT_ONCE'|'CANCEL_ONCE'|'RECONCILE_ONLY'|'ACCOUNTING_OBSERVATION'|'NOOP';reason:string;wire?:Record<string,unknown>;clientOrderId?:string;orderId?:string;planDigest?:string;executionAuthority:'NONE'};
const uuid=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(v);
export function initialLifecycle(accountBinding:string,policyHash:string,fence:string):LifecycleState{
 requireThat(hash(accountBinding)&&hash(policyHash)&&/^[1-9][0-9]{0,15}$/.test(fence),'lifecycle_scope_invalid');
 return {version:'WV3_ORDER_STATE',specHash:WARREN_VALUE_SPEC_HASH,accountBinding,policyHash,fence,revision:0,lastAtMs:0,phase:'FLAT',stopped:false,killed:false,
  position:null,order:null,lastTerminalAtMs:null,flatProofAtMs:null,lastDecisionDigest:null,cycle:0,netPnlMicros:'0',applied:[],executionAuthority:'NONE'};
}
export function entryOrderPlan(entry:ProposedEntry,policyHash:string,fence:string):OrderPlan{
 const {decisionDigest,...body}=entry;requireThat(entry.version==='WARREN_VALUE_ENTRY_PLAN_V3'&&entry.specHash===WARREN_VALUE_SPEC_HASH&&digest(body)===decisionDigest,'entry_plan_digest_invalid');
 const p={version:'WV3_ORDER_PLAN' as const,specHash:WARREN_VALUE_SPEC_HASH,accountBinding:entry.accountBinding,policyHash,fence,
  market:entry.market,side:entry.side,action:'BUY' as const,priceMicros:entry.priceMicros,quantityHundredths:entry.quantityHundredths,
  mode:entry.mode,observedAtMs:entry.observedAtMs,expiresAtMs:entry.expiresAtMs,closeMs:entry.marketClosesAtMs,reserveMicros:entry.cashReservationMicros,
  decisionDigest:entry.decisionDigest,feeDigest:entry.feeDigest,qualificationDigest:entry.qualificationDigest};
 return {...p,planDigest:digest(p)};
}
export function validateOrderPlan(p:OrderPlan,s:LifecycleState,now:number){
 const {planDigest,...body}=p;
 requireThat(p.version==='WV3_ORDER_PLAN'&&p.specHash===s.specHash&&p.accountBinding===s.accountBinding&&p.policyHash===s.policyHash&&p.fence===s.fence&&
  ticker(p.market)&&['YES','NO'].includes(p.side)&&['BUY','SELL'].includes(p.action)&&['IOC','POST_ONLY_GTC'].includes(p.mode)&&
  int(p.priceMicros,100,999900)&&p.priceMicros%100===0&&int(p.quantityHundredths,1,100000000)&&
  (p.action==='BUY'?p.quantityHundredths%100===0&&p.quantityHundredths<=S.initialMaxEntryContracts*100:p.mode==='IOC')&&
  [p.decisionDigest,p.feeDigest,p.qualificationDigest,planDigest].every(hash)&&digest(body)===planDigest&&
  int(p.observedAtMs,1,now)&&now-p.observedAtMs<=S.bookMaxAgeMs&&int(p.expiresAtMs,now+1)&&
  p.expiresAtMs<=p.closeMs-S.passiveCancelBeforeCloseMs&&p.expiresAtMs<=p.observedAtMs+(p.mode==='IOC'?S.bookMaxAgeMs:S.passiveQuoteLifetimeMs),
  'order_plan_scope_price_or_expiry_invalid');
 requireThat(dollars(p.reserveMicros)>0n,'order_reservation_missing');
 if(p.action==='BUY')requireThat(!s.position,'entry_with_held_position');
 else requireThat(s.position&&s.position.market===p.market&&s.position.side===p.side&&p.quantityHundredths<=s.position.quantityHundredths,'reduce_only_quantity_unverified');
}
/** Current documented V2 semantics, as a NON-AUTHORITATIVE request preview.
 * Expiration is seconds, NO converts to canonical YES price, and post-only is
 * legal only with GTC. The module has no signer, HTTP client or live permit. */
export function encodeOrderPreview(p:OrderPlan,clientOrderId:string){
 requireThat(/^wv3-[a-f0-9-]{36}$/.test(clientOrderId),'client_id_invalid');
 const yes=p.side==='YES'?p.priceMicros:1000000-p.priceMicros;
 const wire:Record<string,unknown>={ticker:p.market,client_order_id:clientOrderId,
  side:(p.action==='BUY')===(p.side==='YES')?'bid':'ask',count:(p.quantityHundredths/100).toFixed(2),price:(yes/1e6).toFixed(4),
  time_in_force:p.mode==='POST_ONLY_GTC'?'good_till_canceled':'immediate_or_cancel',post_only:p.mode==='POST_ONLY_GTC',
  self_trade_prevention_type:'taker_at_cross',cancel_order_on_pause:true,reduce_only:p.action==='SELL',subaccount:1,exchange_index:2};
 if(p.mode==='POST_ONLY_GTC')wire.expiration_time=Math.floor(p.expiresAtMs/1000);
 return wire;
}
const clone=<T>(x:T):T=>JSON.parse(JSON.stringify(x)) as T;
/** Deterministic event reducer. Its output is an integration contract and a
 * testable lifecycle, NOT live authority. Durable state must commit before any
 * real transport could consume SUBMIT_ONCE; the current app does not bind it
 * to the IOC-only production executor. Never translate UNKNOWN into retry. */
export function transition(previous:LifecycleState,event:LifecycleEvent):{state:LifecycleState;effects:Effect[]}{
 requireThat(previous.version==='WV3_ORDER_STATE'&&previous.specHash===WARREN_VALUE_SPEC_HASH&&previous.executionAuthority==='NONE'&&
  event&&uuid(event.id)&&int(event.atMs,1)&&Array.isArray(previous.applied)&&previous.applied.length<100000&&
  ['PLAN','SEND_STARTED','ACK','SEND_UNKNOWN','CANCEL_UNKNOWN','RECOVER','OBSERVED_ORDER','RECONCILED_FLAT','TICK','STOP','KILL','SETTLED'].includes(event.type),
  'event_scope_clock_or_capacity_invalid');
 const eventDigest=digest(event),seen=previous.applied.find(e=>e.id===event.id);
 if(seen){requireThat(seen.digest===eventDigest,'idempotency_id_reused');return {state:previous,effects:[{type:'NOOP',reason:'duplicate_exact_event',executionAuthority:'NONE'}]};}
 requireThat(event.atMs>=previous.lastAtMs,'event_clock_regression');
 const s=clone(previous),effects:Effect[]=[];s.lastAtMs=event.atMs;s.revision++;
 const effect=(type:Effect['type'],reason:string,extra:Partial<Effect>={})=>effects.push({type,reason,...extra,executionAuthority:'NONE'});
 const cancel=(reason:string)=>{
  if(!s.order)return;
  if(s.phase==='PLANNED'){s.order=null;s.lastTerminalAtMs=event.atMs;s.flatProofAtMs=null;s.phase=s.position?'HELD':'AWAITING_FLAT';effect('NOOP','unsubmitted_plan_withdrawn');return;}
  if(!s.order.orderId||s.order.cancelAttemptedAtMs!==null||s.phase==='SUBMITTING'||s.phase==='UNKNOWN'){
   effect('RECONCILE_ONLY',reason);return;
  }
  s.order.cancelAttemptedAtMs=event.atMs;s.phase='CANCELING';effect('CANCEL_ONCE',reason,{orderId:s.order.orderId,planDigest:s.order.plan.planDigest});
 };
 if(event.type==='PLAN'){
  requireThat(!s.order&&!s.killed&&(!s.stopped||event.plan.action==='SELL'),'order_or_control_prevents_plan');validateOrderPlan(event.plan,s,event.atMs);
  if(event.plan.action==='BUY')requireThat(s.phase==='FLAT','entry_before_reserve_release');
  if(event.plan.action==='BUY'&&s.cycle>0){requireThat(s.phase==='FLAT'&&s.flatProofAtMs!==null&&s.lastTerminalAtMs!==null&&
   s.flatProofAtMs>=s.lastTerminalAtMs&&event.atMs>=s.flatProofAtMs+S.minimumReentryDelayMs&&event.plan.observedAtMs>s.flatProofAtMs&&
   event.plan.decisionDigest!==s.lastDecisionDigest,'fresh_reconciled_reentry_required');}
  s.order={plan:clone(event.plan),clientOrderId:null,orderId:null,attemptedAtMs:null,cancelAttemptedAtMs:null,filledHundredths:0,fills:[]};s.phase='PLANNED';
  effect('PREPARED','persist_exact_plan_before_transport',{planDigest:event.plan.planDigest});
 }else if(event.type==='SEND_STARTED'){
  requireThat(s.phase==='PLANNED'&&s.order&&!s.killed&&(!s.stopped||s.order.plan.action==='SELL')&&s.order.attemptedAtMs===null&&
   /^wv3-[a-f0-9-]{36}$/.test(event.clientOrderId),'send_not_admitted');validateOrderPlan(s.order.plan,s,event.atMs);
  const wire=encodeOrderPreview(s.order.plan,event.clientOrderId);
  if(s.order.plan.mode==='POST_ONLY_GTC')requireThat(Number(wire.expiration_time)*1000>event.atMs,'subsecond_quote_already_expired');
  s.order.clientOrderId=event.clientOrderId;s.order.attemptedAtMs=event.atMs;s.phase='SUBMITTING';s.lastDecisionDigest=s.order.plan.decisionDigest;
  if(s.order.plan.action==='BUY')s.cycle++;effect('SUBMIT_ONCE','persisted_at_most_once_submission',{wire,clientOrderId:event.clientOrderId,planDigest:s.order.plan.planDigest});
 }else if(event.type==='ACK'){
  requireThat(s.order&&s.order.attemptedAtMs!==null&&s.order.clientOrderId===event.clientOrderId&&uuid(event.orderId)&&
   (!s.order.orderId||s.order.orderId===event.orderId),'ack_identity_invalid');
  s.order.orderId=event.orderId;effect('RECONCILE_ONLY','ack_is_not_fill_or_cash_authority');
 }else if(event.type==='SEND_UNKNOWN'||event.type==='CANCEL_UNKNOWN'||event.type==='RECOVER'){
  if(s.order&&s.order.attemptedAtMs!==null){s.phase='UNKNOWN';effect('RECONCILE_ONLY','uncertain_transport_never_resubmits');}
  else effect('NOOP','no_attempted_transport');
 }else if(event.type==='OBSERVED_ORDER'){
  const o=s.order;requireThat(o&&o.attemptedAtMs!==null&&event.accountBinding===s.accountBinding&&event.policyHash===s.policyHash&&event.fence===s.fence&&
   event.clientOrderId===o.clientOrderId&&event.planDigest===o.plan.planDigest&&uuid(event.orderId)&&(!o.orderId||event.orderId===o.orderId)&&
   event.complete===true&&hash(event.proofDigest)&&int(event.observedAtMs,o.attemptedAtMs,event.atMs)&&int(event.filledHundredths,o.filledHundredths,o.plan.quantityHundredths)&&
   typeof event.terminal==='boolean'&&Array.isArray(event.fills)&&event.fills.length<=10000,'order_evidence_invalid');
  const ids=new Set<string>();let filled=0;for(const f of event.fills){requireThat(typeof f.id==='string'&&/^[A-Za-z0-9._:-]{1,128}$/.test(f.id)&&!ids.has(f.id)&&
   int(f.quantityHundredths,1,o.plan.quantityHundredths)&&int(f.priceMicros,100,999900)&&f.priceMicros%100===0&&
   (o.plan.action==='BUY'?f.priceMicros<=o.plan.priceMicros:f.priceMicros>=o.plan.priceMicros)&&int(f.occurredAtMs,o.attemptedAtMs,event.observedAtMs),'fill_evidence_invalid');
   dollars(f.feeMicros);ids.add(f.id);filled+=f.quantityHundredths;
   const old=o.fills.find(x=>x.id===f.id);requireThat(!old||canonical(old)===canonical(f),'immutable_fill_changed');
  }
  requireThat(filled===event.filledHundredths&&o.fills.every(f=>ids.has(f.id)),'fill_coverage_missing');
  if(o.plan.action==='BUY')requireThat(event.fills.reduce((sum,f)=>sum+BigInt(f.priceMicros)*BigInt(f.quantityHundredths)/100n+dollars(f.feeMicros),0n)<=dollars(o.plan.reserveMicros),'fill_cash_exceeds_reserved_bound');
  for(const f of event.fills.filter(f=>!o.fills.some(old=>old.id===f.id))){
   const gross=BigInt(f.priceMicros)*BigInt(f.quantityHundredths)/100n,fee=dollars(f.feeMicros);
   if(o.plan.action==='BUY'){
    if(!s.position)s.position={market:o.plan.market,side:o.plan.side,quantityHundredths:0,basisMicros:'0',parentDecisionDigest:o.plan.decisionDigest,closeMs:o.plan.closeMs};
    requireThat(s.position.market===o.plan.market&&s.position.side===o.plan.side,'fill_position_changed');
    s.position.quantityHundredths+=f.quantityHundredths;s.position.basisMicros=String(dollars(s.position.basisMicros)+gross+fee);
   }else{requireThat(s.position&&f.quantityHundredths<=s.position.quantityHundredths,'exit_fill_exceeds_owned_quantity');
    const basis=dollars(s.position.basisMicros)*BigInt(f.quantityHundredths)/BigInt(s.position.quantityHundredths);
    s.position.quantityHundredths-=f.quantityHundredths;s.position.basisMicros=String(dollars(s.position.basisMicros)-basis);
    s.netPnlMicros=String(signedDollars(s.netPnlMicros)+gross-fee-basis);if(s.position.quantityHundredths===0)s.position=null;
   }
  }
  o.orderId=event.orderId;o.fills=clone(event.fills);o.filledHundredths=event.filledHundredths;
  if(event.terminal){s.lastTerminalAtMs=event.observedAtMs;s.flatProofAtMs=null;s.order=null;s.phase=s.position?'HELD':'AWAITING_FLAT';}
  else{s.phase=filled?'PARTIAL':'RESTING';if(s.stopped&&o.plan.action==='BUY'||s.killed||event.atMs>=o.plan.expiresAtMs)cancel('control_or_quote_lifetime_reached');}
  effect('ACCOUNTING_OBSERVATION','verified_evidence_requires_authoritative_ledger_commit');
 }else if(event.type==='RECONCILED_FLAT'){
  requireThat(!s.order&&!s.position&&s.lastTerminalAtMs!==null&&event.accountBinding===s.accountBinding&&event.policyHash===s.policyHash&&event.fence===s.fence&&
   event.openOrders===0&&event.quantityHundredths===0&&event.reservedMicros==='0'&&hash(event.proofDigest)&&
   int(event.observedAtMs,s.lastTerminalAtMs,event.atMs),'flatness_not_verified');
  s.phase='FLAT';s.flatProofAtMs=event.observedAtMs;effect('NOOP','flat_reconciled_no_auto_entry');
 }else if(event.type==='STOP'||event.type==='KILL'){
  s.stopped=true;if(event.type==='KILL')s.killed=true;
  if(s.order?.plan.action==='BUY'||event.type==='KILL')cancel('owner_control_cancels_resting_entry');effect('NOOP','new_entries_disabled');
 }else if(event.type==='TICK'){
  requireThat(typeof event.quoteStillValuable==='boolean'&&(event.latestDecisionDigest===null||hash(event.latestDecisionDigest)),'tick_value_invalid');
  if(s.order&&(event.atMs>=s.order.plan.expiresAtMs||!event.quoteStillValuable||s.stopped&&s.order.plan.action==='BUY'||s.killed))cancel('quote_stale_or_no_longer_valuable');
 }else if(event.type==='SETTLED'){
  requireThat(!s.order&&s.position&&event.accountBinding===s.accountBinding&&event.market===s.position.market&&event.side===s.position.side&&
   event.quantityHundredths===s.position.quantityHundredths&&hash(event.proofDigest)&&int(event.observedAtMs,s.position.closeMs,event.atMs),'settlement_identity_or_exposure_invalid');
  const payout=dollars(event.payoutMicros),fee=dollars(event.feeMicros);requireThat(payout===0n||payout===BigInt(event.quantityHundredths)*10000n,'settlement_payout_invalid');
  s.netPnlMicros=String(signedDollars(s.netPnlMicros)+payout-fee-dollars(s.position.basisMicros));s.position=null;s.phase='AWAITING_FLAT';s.lastTerminalAtMs=event.observedAtMs;
  effect('ACCOUNTING_OBSERVATION','settlement_requires_authoritative_cash_reconciliation');
 }
 s.applied.push({id:event.id,digest:eventDigest});return {state:s,effects:effects.length?effects:[{type:'NOOP',reason:'no_action',executionAuthority:'NONE'}]};
}
export function lifecycleDigest(state:LifecycleState){return digest(state);}
