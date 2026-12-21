import {randomUUID} from 'node:crypto';
import type {PoolClient} from '@workspace/db';
import {ProductionLedger,type Account} from '../../v13-production/ledger';
import {canonical,digest,dollars,hash,int,requireThat,WARREN_VALUE_SPEC_HASH,WARREN_VALUE_V3 as S} from '../../warren-value/v3/spec';
import {cashReservation,fillCash,verifyFees} from '../../warren-value/v3/fees';
import {initialLifecycle,transition,validateOrderPlan,type LifecycleEvent,type OrderPlan,type EvidenceFill} from '../../warren-value/v3/lifecycle';
import {accountBinding,NATIVE_BINDING_VERSION,type NativeScope,type NativeAdmission,type NativeTransport,type NativeWireGate,
 type NativeEvidenceReader,type NativeSnapshot,type NativeRuntime,type NativeResult,type WireRequest} from './contracts';

type IntentRow={id:string;parent_id:string|null;client_order_id:string;exchange_order_id:string|null;
 request:OrderPlan;state:string;terminal:boolean;filled_hundredths:string;reserved_micros:string;dispatch_at:Date|null};
type Command={id:string;request:WireRequest;planDigest:string;fence:string};
type LocalEvent=Extract<LifecycleEvent,{type:'PLAN'|'SEND_STARTED'|'TICK'|'STOP'|'KILL'|'RECOVER'|'SEND_UNKNOWN'|'CANCEL_UNKNOWN'}>;
const uuid=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(v);
const json=<T>(value:T):T=>JSON.parse(JSON.stringify(value)) as T;

/** Native durable coordinator, independent of all existing strategy decisions.
 * Shared production account/intent/position/event rows are the ONLY balances.
 * A committed wire claim precedes every irreversible transport; an unknown
 * COMMIT or lost process never reissues a claim. There is no startup hook,
 * migration runner, default signer, automatic selection or live enable flag. */
export class WarrenV3NativeExecution {
 readonly #commands=new WeakMap<object,Command>();
 static readonly #wireChecks=new WeakMap<NativeWireGate,{scope:string;request:string}>();
 static isActiveWireCheck(check:NativeWireGate,scope:NativeScope,request:WireRequest):boolean{
  const bound=this.#wireChecks.get(check);return Boolean(bound&&bound.scope===digest(scope)&&bound.request===digest(request));
 }
 constructor(readonly ledger:ProductionLedger,readonly scope:NativeScope,
             readonly admission:NativeAdmission,readonly reader:NativeEvidenceReader,
             readonly transport:NativeTransport,readonly now:()=>number=Date.now){
  this.scope=Object.freeze({...scope});
  requireThat(ledger.accountId===scope.accountId&&uuid(scope.ownerId)&&hash(scope.policyHash)&&
   hash(scope.keyFingerprint)&&/^[1-9][0-9]{0,15}$/.test(scope.fence)&&
   typeof scope.holderId==='string'&&scope.holderId.length>0,'native_scope_invalid');
 }
 private owner(a:Account){
  requireThat(a.id===this.scope.accountId&&a.owner_user_id===this.scope.ownerId&&
   a.key_fingerprint===this.scope.keyFingerprint&&Number(a.subaccount)===1&&Number(a.exchange_index)===2,
   'native_owner_scope_changed');
 }
 private async load(tx:Pick<PoolClient,'query'>):Promise<NativeRuntime|null>{
  const {rows}=await tx.query('SELECT * FROM private.strata_warren_v3_runtime WHERE account_id=$1',[this.scope.accountId]);
  if(!rows.length)return null;requireThat(rows.length===1&&rows[0].owner_user_id===this.scope.ownerId,'native_runtime_owner_changed');
  const r=rows[0],state=JSON.parse(r.state_bytes) as NativeRuntime['state'];
  requireThat(digest(state)===r.state_digest&&canonical(state)===r.state_bytes&&
   state.specHash===WARREN_VALUE_SPEC_HASH&&state.accountBinding===accountBinding(this.scope)&&
   state.policyHash===this.scope.policyHash&&String(state.revision)===String(r.revision),'native_state_corrupt');
  return {state,activeIntentId:r.active_intent_id,positionIntentId:r.position_intent_id};
 }
 async status():Promise<NativeRuntime|null>{return this.load(this.ledger.pool);}
 private async intent(tx:PoolClient,id:string):Promise<IntentRow>{
  const {rows}=await tx.query(`SELECT * FROM public.v13_production_intent
   WHERE id=$1 AND account_id=$2 AND warren_v3_source_id IS NOT NULL FOR UPDATE`,[id,this.scope.accountId]);
  requireThat(rows.length===1,'native_owned_intent_missing');return rows[0] as IntentRow;
 }
 private async save(tx:PoolClient,r:NativeRuntime,event:LifecycleEvent){
  await tx.query(`INSERT INTO private.strata_warren_v3_event
   (account_id,event_id,revision,event_bytes,event_digest,state_digest) VALUES($1,$2,$3,$4,$5,$6)`,
   [this.scope.accountId,event.id,r.state.revision,canonical(event),digest(event),digest(r.state)]);
  const saved=await tx.query(`INSERT INTO private.strata_warren_v3_runtime
   (account_id,owner_user_id,state_bytes,state_digest,revision,active_intent_id,position_intent_id)
   VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT(account_id) DO UPDATE SET
   state_bytes=EXCLUDED.state_bytes,state_digest=EXCLUDED.state_digest,revision=EXCLUDED.revision,
   active_intent_id=EXCLUDED.active_intent_id,position_intent_id=EXCLUDED.position_intent_id,
   updated_at=clock_timestamp() WHERE strata_warren_v3_runtime.owner_user_id=EXCLUDED.owner_user_id`,
   [this.scope.accountId,this.scope.ownerId,canonical(r.state),digest(r.state),r.state.revision,r.activeIntentId,r.positionIntentId]);
  requireThat(saved.rowCount===1,'native_runtime_scope_write_failed');
 }
 private async record(tx:PoolClient,r:NativeRuntime,event:LifecycleEvent){
  r.state=transition(r.state,event).state;await this.save(tx,r,event);
 }
 private async knownExposure(tx:PoolClient,r:NativeRuntime){
  const {rows}=await tx.query(`SELECT
   ARRAY(SELECT id FROM public.v13_production_intent WHERE account_id=$1 AND NOT terminal
    AND state NOT IN ('BLOCKED','TERMINAL')) AS unresolved,
   ARRAY(SELECT id FROM public.v13_production_position WHERE account_id=$1 AND quantity_hundredths>0) AS positions`,[this.scope.accountId]);
  const x=rows[0];
  requireThat(x&&canonical(x.unresolved.sort())===canonical(r.activeIntentId?[r.activeIntentId]:[])&&
   canonical(x.positions.sort())===canonical(r.state.position&&r.positionIntentId?[r.positionIntentId]:[]),
   'native_unattributed_or_unresolved_exposure');
 }
 private mint(command:Command|null):object|null{
  if(!command)return null;
  const token=Object.freeze({});this.#commands.set(token,json(command));return token;
 }
 async prepare(plan:OrderPlan,eventId=randomUUID()):Promise<NativeResult>{
  return this.local({type:'PLAN',id:eventId,atMs:this.now(),plan:json(plan)});
 }
 async claimSubmit(eventId=randomUUID()):Promise<NativeResult>{
  // The UUID comes from the immutable PREPARED intent, never a new retry UUID.
  const r=await this.status();requireThat(r?.activeIntentId,'native_no_prepared_order');
  const {rows}=await this.ledger.pool.query('SELECT client_order_id FROM public.v13_production_intent WHERE id=$1 AND account_id=$2',
   [r.activeIntentId,this.scope.accountId]);
  requireThat(rows.length===1,'native_prepared_intent_missing');
  return this.local({type:'SEND_STARTED',id:eventId,atMs:this.now(),clientOrderId:rows[0].client_order_id});
 }
 async control(type:'STOP'|'KILL'|'RECOVER',eventId=randomUUID()):Promise<NativeResult>{
  return this.local({type,id:eventId,atMs:this.now()});
 }
 async tick(quoteStillValuable:boolean,latestDecisionDigest:string|null,eventId=randomUUID()):Promise<NativeResult>{
  return this.local({type:'TICK',quoteStillValuable,latestDecisionDigest,id:eventId,atMs:this.now()});
 }
 private async local(event:LocalEvent):Promise<NativeResult>{
  const committed=await this.ledger.transaction(async(tx,a)=>{
   this.owner(a);await this.ledger.assertConservation(tx,a);
   let r=await this.load(tx);
   if(!r){
    requireThat(event.type==='PLAN'&&a.reserved_micros==='0','native_initial_flatness_required');
    r={state:initialLifecycle(accountBinding(this.scope),this.scope.policyHash,this.scope.fence),activeIntentId:null,positionIntentId:null};
   }
   const old=r.state,seen=old.applied.find(x=>x.id===event.id);
   if(seen){requireThat(seen.digest===digest(event),'native_event_id_reused');return {state:old,duplicate:true,claim:null};}
   const plan=event.type==='PLAN'?event.plan:old.order?.plan??null;
   await this.admission.lock(tx,a,event.type==='PLAN'?'PREPARE':event.type==='SEND_STARTED'?'SUBMIT':'CONTROL',plan,event.atMs);
   if(event.type==='PLAN'){
    requireThat(plan&&r.state.fence===this.scope.fence&&a.blocked_reason===null,'native_plan_scope_or_account_blocked');
    await this.knownExposure(tx,r);
    validateOrderPlan(plan,old,event.atMs);
    const fees=verifyFees(await this.admission.fees(tx,a,plan,event.atMs),plan.market,plan.accountBinding,event.atMs);
    requireThat(plan.feeDigest===fees.termsDigest,'native_fee_digest_changed');
    const entry=plan.action==='BUY';
    const reservation=entry?cashReservation(fees,plan.mode,plan.priceMicros,plan.quantityHundredths):null;
    if(entry){
     requireThat(plan.reserveMicros===reservation!.allInMicros&&dollars(a.cash_micros)-dollars(a.reserved_micros)>=dollars(plan.reserveMicros),
      'native_reservation_not_funded_or_exact');
    }else{
     requireThat(r.positionIntentId,'native_exit_parent_missing');
     const parent=await this.intent(tx,r.positionIntentId);
     const fragment=BigInt(fillCash(fees,'IOC','SELL',plan.priceMicros,1).cashMicros);
     const negative=fragment<0n?-fragment*BigInt(plan.quantityHundredths):0n;
     requireThat(dollars(parent.reserved_micros)>=negative&&dollars(plan.reserveMicros)<=dollars(parent.reserved_micros),
      'native_exit_reserve_missing');
    }
    const sourceId=randomUUID(),id=randomUUID(),clientId='wv3-'+randomUUID(),crossing=plan.market+':wv3:'+sourceId;
    await tx.query(`INSERT INTO private.strata_warren_v3_source
     (id,account_id,owner_user_id,crossing_key,plan_bytes,plan_digest) VALUES($1,$2,$3,$4,$5,$6)`,
     [sourceId,a.id,this.scope.ownerId,crossing,canonical(plan),digest(plan)]);
    const decision={nativeBindingVersion:NATIVE_BINDING_VERSION,planDigest:plan.planDigest,fees};
    const capability=digest({id,request:plan,decision,policyHash:plan.policyHash,fee:plan.feeDigest});
    await tx.query(`INSERT INTO public.v13_production_intent
     (id,account_id,warren_v3_source_id,crossing_key,parent_id,kind,market,side,request,decision,
      policy_hash,fee_fingerprint,capability_digest,client_order_id,reserved_micros,exit_fee_micros)
     VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)`,
     [id,a.id,sourceId,entry?crossing:null,entry?null:r.positionIntentId,entry?'ENTRY':'EXIT',plan.market,plan.side,
      JSON.stringify(plan),JSON.stringify(decision),plan.policyHash,plan.feeDigest,capability,clientId,
      entry?plan.reserveMicros:'0',entry?reservation!.exitCashMicros:'0']);
    if(entry){
     await tx.query(`INSERT INTO public.v13_production_position(id,account_id,market,side) VALUES($1,$2,$3,$4)`,[id,a.id,plan.market,plan.side]);
     a.reserved_micros=String(dollars(a.reserved_micros)+dollars(plan.reserveMicros));r.positionIntentId=id;
    }
    r.activeIntentId=id;
   }
   const next=transition(old,event);r.state=next.state;let claim:Command|null=null;
   for(const effect of next.effects){
    if(effect.type!=='SUBMIT_ONCE'&&effect.type!=='CANCEL_ONCE')continue;
    requireThat(r.activeIntentId&&plan,'native_wire_without_owned_intent');
    const i=await this.intent(tx,r.activeIntentId);
    if(effect.type==='SUBMIT_ONCE'){
     requireThat(i.state==='PREPARED'&&i.client_order_id===effect.clientOrderId,'native_submit_already_claimed');
     await tx.query(`UPDATE public.v13_production_intent SET state='DISPATCHED',dispatch_at=$2 WHERE id=$1`,[i.id,new Date(event.atMs)]);
    }else{
     requireThat(i.exchange_order_id===effect.orderId&&!i.terminal,'native_cancel_order_not_owned');
     await tx.query('UPDATE public.v13_production_intent SET cancel_attempted=true WHERE id=$1',[i.id]);
    }
    const request:WireRequest={operation:effect.type==='SUBMIT_ONCE'?'SUBMIT':'CANCEL',intentId:i.id,market:plan.market,
     orderId:effect.orderId??null,body:effect.wire??{}};
    const id=randomUUID();
    await tx.query(`INSERT INTO private.strata_warren_v3_wire_claim(id,account_id,intent_id,operation,body_bytes,body_digest)
     VALUES($1,$2,$3,$4,$5,$6)`,[id,a.id,i.id,request.operation,canonical(request),digest(request)]);
    claim={id,request,planDigest:plan.planDigest,fence:this.scope.fence};
   }
   // An unsent plan can be withdrawn, but its reservation remains until an
   // authenticated flat/cash reconciliation. Never clear funds on STOP alone.
   if(old.order&&r.state.order===null&&r.activeIntentId){
    await tx.query(`UPDATE public.v13_production_intent SET state='BLOCKED',terminal=true WHERE id=$1 AND state='PREPARED'`,[r.activeIntentId]);
    r.activeIntentId=null;
   }
   await this.save(tx,r,event);await this.ledger.persist(tx,a);await this.ledger.assertConservation(tx,a);
   return {state:r.state,duplicate:false,claim};
  });
  // This line is deliberately AFTER acknowledged COMMIT. Never mint from an
  // uncertain result, an existing claim row or a replayed journal effect.
  return {state:committed.state,duplicate:committed.duplicate,command:this.mint(committed.claim)};
 }

 /** Consume a process-local capability exactly once. Reading a durable claim
  * is never sufficient to reconstruct this capability after a restart. */
 async execute(token:object):Promise<{status:'ACKNOWLEDGED'|'UNKNOWN'|'NO_LONGER_NEEDED'}>{
  const c=this.#commands.get(token);requireThat(c,'native_wire_capability_missing_or_spent');
  this.#commands.delete(token); // Burn before checkout, signing or any I/O.
  try{
   return await this.ledger.transaction(async(tx,a)=>{
    this.owner(a);const r=await this.load(tx);
    requireThat(r&&r.activeIntentId===c.request.intentId,'native_wire_intent_not_current');
    const i=await this.intent(tx,c.request.intentId),plan=i.request;
    if(i.terminal||!r.state.order)return {status:'NO_LONGER_NEEDED' as const};
    requireThat(c.fence===this.scope.fence&&plan.planDigest===c.planDigest&&
     r.state.order.plan.planDigest===c.planDigest,'native_wire_plan_changed');
    const claims=await tx.query(`SELECT *,pg_catalog.pg_current_xact_id_if_assigned()::text AS locked_xid
     FROM private.strata_warren_v3_wire_claim
     WHERE id=$1 AND account_id=$2 AND intent_id=$3`,[c.id,a.id,i.id]);
    requireThat(claims.rows.length===1&&claims.rows[0].body_bytes===canonical(c.request)&&
     claims.rows[0].body_digest===digest(c.request),'native_wire_claim_changed');
    if(c.request.operation==='SUBMIT'){
     requireThat(i.state==='DISPATCHED'&&r.state.phase==='SUBMITTING'&&
      !r.state.killed&&(!r.state.stopped||plan.action==='SELL'),'native_submit_no_longer_authorized');
     validateOrderPlan(plan,r.state,this.now());await this.knownExposure(tx,r);
    }else requireThat(i.exchange_order_id===c.request.orderId&&r.state.order.orderId===c.request.orderId,
      'native_cancel_identity_changed');
    await this.ledger.assertConservation(tx,a);
    const authority=await this.admission.lock(tx,a,c.request.operation,plan,this.now());
    this.ledger.setFinalWireClock(()=>authority.lastCheck());
    const xid=claims.rows[0].locked_xid,scope=this.ledger.currentWireScopeToken();
    requireThat(typeof xid==='string'&&/^[1-9][0-9]*$/.test(xid)&&scope,'native_wire_transaction_unbound');
    const sameScope=()=>this.ledger.currentTransaction()===tx&&this.ledger.currentWireScopeToken()===scope;
    let started=false,called=false,active=true;
    const request=json(c.request);Object.freeze(request.body);Object.freeze(request);
    const check:NativeWireGate=async<T>(send:()=>Promise<T>)=>{
     requireThat(active&&!started&&sameScope()&&typeof send==='function','native_wire_check_reused_or_expired');
     started=true;
     // A disconnect can precede the driver's error event. Probe the original
     // locked client after all transport preparation and never reconnect.
     const proof=await tx.query('SELECT pg_catalog.pg_current_xact_id_if_assigned()::text AS locked_xid');
     requireThat(active&&sameScope()&&proof.rows.length===1&&proof.rows[0].locked_xid===xid,
      'native_wire_transaction_changed');
     // No asynchronous gap from the original synchronous fence to I/O.
     this.ledger.assertFinalWireClock();
     if(c.request.operation==='SUBMIT'){
      validateOrderPlan(plan,r.state,this.now());
      if(plan.mode==='POST_ONLY_GTC')requireThat(Number(request.body.expiration_time)*1000>this.now(),
       'native_exchange_expiration_reached');
     }
     called=true;
     return send();
    };
    WarrenV3NativeExecution.#wireChecks.set(check,{scope:digest(this.scope),request:digest(request)});
    try{
     const response=await this.transport.execute(request,check);
     requireThat(called,'native_transport_omitted_final_fence');
     if(c.request.operation==='SUBMIT'&&response.orderId){
      requireThat(uuid(response.orderId),'native_ack_identity_invalid');
      const event:LifecycleEvent={type:'ACK',id:randomUUID(),atMs:this.now(),
       clientOrderId:i.client_order_id,orderId:response.orderId};
      await this.record(tx,r,event);
      await tx.query('UPDATE public.v13_production_intent SET exchange_order_id=$2 WHERE id=$1',[i.id,response.orderId]);
     }
     await this.ledger.observe(tx,c.request.operation==='SUBMIT'?'WV3_POST_ACK':'WV3_CANCEL_ACK',
      {id:i.id,claimId:c.id,accounted:false});
     return {status:'ACKNOWLEDGED' as const};
    }finally{active=false;WarrenV3NativeExecution.#wireChecks.delete(check);}
   });
  }catch{
   // A lost ACK or failed post-wire commit cannot undo the earlier durable
   // claim. Even failure to persist UNKNOWN leaves DISPATCHED non-retryable.
   try{await this.local({type:c.request.operation==='SUBMIT'?'SEND_UNKNOWN':'CANCEL_UNKNOWN',
    id:randomUUID(),atMs:this.now()});}catch{/* Existing claim remains authoritative. */}
   return {status:'UNKNOWN'};
  }
 }
 private validateSnapshot(s:NativeSnapshot,floor:number,now:number){
  requireThat(s&&s.accountBinding===accountBinding(this.scope)&&s.keyFingerprint===this.scope.keyFingerprint&&
   s.subaccount===1&&s.exchangeIndex===2&&s.complete===true&&s.authenticated===true&&s.unexplainedActivity===false&&
   hash(s.sourceDigest)&&int(s.observedAtMs,now-3000,now)&&int(s.historyFromMs,0,floor)&&
   Array.isArray(s.orders)&&s.orders.length<=100000&&Array.isArray(s.positions)&&s.positions.length<=10000&&
   Array.isArray(s.settlements)&&s.settlements.length<=100000,'native_snapshot_not_complete_owned_or_fresh');
  requireThat(dollars(s.cashMicros)===dollars(s.spendableCashMicros)+dollars(s.restingReserveMicros),
   'native_resting_cash_partition_unproven');
 }
 private normalizedFill(i:IntentRow,o:NativeSnapshot['orders'][number],f:EvidenceFill){
  const gross=BigInt(f.priceMicros)*BigInt(f.quantityHundredths);
  requireThat(gross%100n===0n,'native_submicro_fill');
  return {id:f.id,orderId:o.orderId,clientOrderId:i.client_order_id,market:i.request.market,
   side:i.request.side,action:i.request.action,quantityHundredths:String(f.quantityHundredths),
   priceMicros:f.priceMicros,grossMicros:String(gross/100n),feeMicros:f.feeMicros,occurredAtMs:f.occurredAtMs};
 }
 private async postFill(tx:PoolClient,a:Account,r:NativeRuntime,i:IntentRow,o:NativeSnapshot['orders'][number],f:EvidenceFill){
  const normalized=this.normalizedFill(i,o,f),eventId='fill:'+f.id;
  const known=await tx.query('SELECT digest FROM public.v13_production_event WHERE account_id=$1 AND event_id=$2',[a.id,eventId]);
  requireThat(known.rows.length===0,'native_fill_already_accounted_outside_current_state');
  const qty=BigInt(f.quantityHundredths),gross=dollars(normalized.grossMicros),fee=dollars(f.feeMicros);
  const parentId=i.request.action==='BUY'?i.id:i.parent_id;
  requireThat(parentId&&r.positionIntentId===parentId,'native_fill_parent_changed');
  const parent=await this.intent(tx,parentId);
  const position=await tx.query('SELECT * FROM public.v13_production_position WHERE id=$1 AND account_id=$2 FOR UPDATE',[parentId,a.id]);
  requireThat(position.rows.length===1,'native_fill_position_missing');
  const pos=position.rows[0];let delta:bigint,pnl=0n,release:bigint;
  if(i.request.action==='BUY'){
   delta=-(gross+fee);release=gross+fee;
   requireThat(release<=dollars(parent.reserved_micros),'native_fill_exceeds_reservation');
   await tx.query(`UPDATE public.v13_production_position SET quantity_hundredths=quantity_hundredths+$2,
    basis_micros=basis_micros+$3 WHERE id=$1`,[parentId,String(qty),String(-delta)]);
  }else{
   requireThat(qty<=BigInt(pos.quantity_hundredths)&&BigInt(pos.quantity_hundredths)>0n,'native_exit_exceeds_position');
   const basis=BigInt(pos.basis_micros)*qty/BigInt(pos.quantity_hundredths);
   delta=gross-fee;pnl=delta-basis;
   // Positive sell proceeds pay their own fees. Only a cash-negative fill
   // consumes the remaining cash reserve; unused protection stays reserved.
   release=delta<0n?-delta:0n;
   requireThat(release<=dollars(parent.reserved_micros),'native_negative_sell_exceeds_reservation');
   await tx.query(`UPDATE public.v13_production_position SET quantity_hundredths=quantity_hundredths-$2,
    basis_micros=basis_micros-$3,realized_pnl_micros=realized_pnl_micros+$4 WHERE id=$1`,
    [parentId,String(qty),String(basis),String(pnl)]);
  }
  await tx.query('UPDATE public.v13_production_intent SET reserved_micros=reserved_micros-$2 WHERE id=$1',[parentId,String(release)]);
  a.cash_micros=String(dollars(a.cash_micros)+delta);a.reserved_micros=String(dollars(a.reserved_micros)-release);
  await tx.query(`INSERT INTO public.v13_production_event
   (account_id,event_id,intent_id,kind,digest,payload,cash_delta_micros,pnl_micros,occurred_at)
   VALUES($1,$2,$3,'FILL',$4,$5,$6,$7,$8)`,
   [a.id,eventId,i.id,digest(normalized),JSON.stringify(normalized),String(delta),String(pnl),new Date(f.occurredAtMs)]);
 }
 private async cancelFromObservation(tx:PoolClient,r:NativeRuntime,plan:OrderPlan):Promise<Command>{
  requireThat(r.activeIntentId&&r.state.order?.orderId,'native_cancel_observation_without_order');
  const id=randomUUID(),request:WireRequest={operation:'CANCEL',intentId:r.activeIntentId,market:plan.market,
   orderId:r.state.order.orderId,body:{}};
  await tx.query('UPDATE public.v13_production_intent SET cancel_attempted=true WHERE id=$1',[r.activeIntentId]);
  await tx.query(`INSERT INTO private.strata_warren_v3_wire_claim(id,account_id,intent_id,operation,body_bytes,body_digest)
   VALUES($1,$2,$3,'CANCEL',$4,$5)`,[id,this.scope.accountId,r.activeIntentId,canonical(request),digest(request)]);
  return {id,request,planDigest:plan.planDigest,fence:this.scope.fence};
 }
 /** Read using the trusted authenticated adapter BEFORE locking, then reject
  * any stale account/runtime revision. Parsing a supplied object is not a read. */
 async reconcile():Promise<NativeResult>{
  const before=await this.status();requireThat(before,'native_runtime_missing');
  const floorRows=await this.ledger.pool.query(`SELECT min((request->>'observedAtMs')::bigint)::text AS floor
   FROM public.v13_production_intent WHERE account_id=$1 AND warren_v3_source_id IS NOT NULL`,[this.scope.accountId]);
  const floor=Number(floorRows.rows[0]?.floor);requireThat(int(floor,1),'native_history_floor_missing');
  const accountRows=await this.ledger.pool.query<Account>('SELECT * FROM public.v13_production_account WHERE id=$1',[this.scope.accountId]);
  requireThat(accountRows.rows.length===1,'native_account_missing');const accountBefore=accountRows.rows[0]!;this.owner(accountBefore);
  const snapshot=await this.reader.read(this.scope,floor),at=this.now();
  this.validateSnapshot(snapshot,floor,at);
  const committed=await this.ledger.transaction(async(tx,a)=>{
   this.owner(a);await this.ledger.assertConservation(tx,a);
   const r=await this.load(tx);
   requireThat(r&&a.revision===accountBefore.revision&&r.state.revision===before.state.revision&&
    snapshot.observedAtMs>=r.state.lastAtMs,'native_snapshot_revision_changed');
   await this.admission.lock(tx,a,'RECONCILE',r.state.order?.plan??null,at);
   await this.knownExposure(tx,r);
   const intents=(await tx.query(`SELECT * FROM public.v13_production_intent
    WHERE account_id=$1 AND warren_v3_source_id IS NOT NULL ORDER BY id FOR UPDATE`,[a.id])).rows as IntentRow[];
   const seenClients=new Set<string>(),seenOrders=new Set<string>(),seenFills=new Set<string>();
   const observations=new Map<string,NativeSnapshot['orders'][number]>();
   // Verify the ENTIRE native history, not only the newest order. A late
   // contradiction cannot silently disappear behind a newly flat lifecycle.
   for(const o of snapshot.orders){
    requireThat(uuid(o.orderId)&&!seenClients.has(o.clientOrderId)&&!seenOrders.has(o.orderId)&&
     typeof o.terminal==='boolean'&&int(o.filledHundredths,0)&&Array.isArray(o.fills),'native_order_identity_duplicate');
    seenClients.add(o.clientOrderId);seenOrders.add(o.orderId);
    const i=intents.find(x=>x.client_order_id===o.clientOrderId);
    requireThat(i&&i.dispatch_at&&o.planDigest===i.request.planDigest&&
     (!i.exchange_order_id||i.exchange_order_id===o.orderId),'native_unknown_or_changed_order');
    let total=0;
    for(const f of o.fills){
     requireThat(typeof f.id==='string'&&/^[A-Za-z0-9._:-]{1,128}$/.test(f.id)&&!seenFills.has(f.id)&&
      int(f.quantityHundredths,1,i.request.quantityHundredths)&&int(f.priceMicros,100,999900)&&f.priceMicros%100===0&&
      (i.request.action==='BUY'?f.priceMicros<=i.request.priceMicros:f.priceMicros>=i.request.priceMicros)&&
      int(f.occurredAtMs,new Date(i.dispatch_at).getTime(),snapshot.observedAtMs),'native_fill_identity_or_limit_invalid');
     dollars(f.feeMicros);seenFills.add(f.id);total+=f.quantityHundredths;
     const existing=await tx.query('SELECT digest,intent_id FROM public.v13_production_event WHERE account_id=$1 AND event_id=$2',[a.id,'fill:'+f.id]);
     if(existing.rows.length)requireThat(existing.rows[0].intent_id===i.id&&
      existing.rows[0].digest===digest(this.normalizedFill(i,o,f)),'native_immutable_fill_changed');
     else requireThat(i.id===r.activeIntentId&&!i.terminal,'native_late_fill_requires_recovery');
    }
    requireThat(total===o.filledHundredths&&total<=i.request.quantityHundredths,'native_fill_coverage_incomplete');
    if(i.terminal)requireThat(o.terminal&&String(total)===String(i.filled_hundredths),'native_terminal_history_changed');
    observations.set(o.clientOrderId,o);
   }
   for(const i of intents)if(i.dispatch_at)requireThat(observations.has(i.client_order_id),'native_submitted_order_absent');
   let claim:Command|null=null;
   if(r.activeIntentId&&r.state.order?.attemptedAtMs!==null){
    const i=intents.find(x=>x.id===r.activeIntentId)!;
    requireThat(i&&r.state.order,'native_active_intent_missing');
    if(i.dispatch_at){
     const o=observations.get(i.client_order_id)!;
     requireThat(o,'native_current_order_not_observed');
     const event:LifecycleEvent={type:'OBSERVED_ORDER',id:randomUUID(),atMs:at,accountBinding:r.state.accountBinding,
      policyHash:r.state.policyHash,fence:r.state.fence,orderId:o.orderId,clientOrderId:o.clientOrderId,
      planDigest:o.planDigest,complete:true,observedAtMs:snapshot.observedAtMs,terminal:o.terminal,
      filledHundredths:o.filledHundredths,fills:o.fills,proofDigest:snapshot.sourceDigest};
     const old=r.state,next=transition(old,event);
     for(const f of o.fills.filter(f=>!old.order!.fills.some(x=>x.id===f.id)))await this.postFill(tx,a,r,i,o,f);
     r.state=next.state;
     await tx.query(`UPDATE public.v13_production_intent SET exchange_order_id=$2,filled_hundredths=$3,
      terminal=$4,state=$5 WHERE id=$1`,[i.id,o.orderId,o.filledHundredths,o.terminal,o.terminal?'TERMINAL':'DISPATCHED']);
     if(next.effects.some(x=>x.type==='CANCEL_ONCE'))claim=await this.cancelFromObservation(tx,r,i.request);
     if(o.terminal)r.activeIntentId=null;
     await this.save(tx,r,event);
    }
   }
   const settlementsSeen=new Set<string>();
   for(const s of snapshot.settlements){
    requireThat(typeof s.id==='string'&&/^[A-Za-z0-9._:-]{1,128}$/.test(s.id)&&!settlementsSeen.has(s.id),
     'native_settlement_duplicate');settlementsSeen.add(s.id);
    const existing=await tx.query('SELECT digest FROM public.v13_production_event WHERE account_id=$1 AND event_id=$2',[a.id,'settlement:'+s.id]);
    if(existing.rows.length){requireThat(existing.rows[0].digest===digest(s),'native_settlement_changed');continue;}
    requireThat(r.positionIntentId&&r.state.position&&r.activeIntentId===null,'native_settlement_exposure_unverified');
    const parent=await this.intent(tx,r.positionIntentId);
    requireThat(parent.terminal&&int(s.occurredAtMs,r.state.position.closeMs,snapshot.observedAtMs),'native_settlement_before_terminal');
    const event:LifecycleEvent={type:'SETTLED',id:randomUUID(),atMs:at,accountBinding:r.state.accountBinding,
     market:s.market,side:s.side,quantityHundredths:s.quantityHundredths,payoutMicros:s.payoutMicros,feeMicros:s.feeMicros,
     observedAtMs:s.occurredAtMs,proofDigest:snapshot.sourceDigest};
    const old=r.state,next=transition(old,event),delta=dollars(s.payoutMicros)-dollars(s.feeMicros);
    const pnl=delta-dollars(old.position!.basisMicros);
    requireThat(delta>=0n||-delta<=dollars(parent.reserved_micros),'native_settlement_fee_exceeds_reservation');
    a.cash_micros=String(dollars(a.cash_micros)+delta);
    await tx.query(`UPDATE public.v13_production_position SET quantity_hundredths=0,basis_micros=0,
     realized_pnl_micros=realized_pnl_micros+$2 WHERE id=$1`,[parent.id,String(pnl)]);
    await tx.query(`INSERT INTO public.v13_production_event
     (account_id,event_id,intent_id,kind,digest,payload,cash_delta_micros,pnl_micros,occurred_at)
     VALUES($1,$2,$3,'SETTLEMENT',$4,$5,$6,$7,$8)`,
     [a.id,'settlement:'+s.id,parent.id,digest(s),JSON.stringify(s),String(delta),String(pnl),new Date(s.occurredAtMs)]);
    r.state=next.state;await this.save(tx,r,event);
   }
   requireThat(a.cash_micros===snapshot.cashMicros,'native_signed_cash_does_not_reconcile');
   const positions=(await tx.query(`SELECT market,side,quantity_hundredths::text AS quantity
    FROM public.v13_production_position WHERE account_id=$1 AND quantity_hundredths>0 ORDER BY market,side`,[a.id])).rows;
   const canonicalPositions=(items:{market:string;side:string;quantityHundredths:number}[])=>canonical(
    items.map(x=>({market:x.market,side:x.side,quantity:String(x.quantityHundredths)}))
     .sort((x,y)=>(x.market+':'+x.side).localeCompare(y.market+':'+y.side)));
   requireThat(snapshot.positions.every(x=>int(x.quantityHundredths,1))&&
    canonical(positions)===canonicalPositions(snapshot.positions),'native_signed_positions_do_not_reconcile');
   const open=snapshot.orders.filter(o=>!o.terminal);
   requireThat(open.length===(r.activeIntentId&&r.state.order?.attemptedAtMs!==null?1:0)&&
    (!open.length||open[0]!.clientOrderId===r.state.order?.clientOrderId),'native_open_order_coverage_changed');
   if(!r.state.order&&!r.state.position){
    requireThat(open.length===0&&snapshot.restingReserveMicros==='0','native_flat_exchange_reserve_remains');
    const total=(await tx.query(`SELECT coalesce(sum(reserved_micros),0)::text AS amount FROM public.v13_production_intent
     WHERE account_id=$1 AND warren_v3_source_id IS NOT NULL`,[a.id])).rows[0]!.amount as string;
    requireThat(total===a.reserved_micros,'native_foreign_reservation_present');
    await tx.query(`UPDATE public.v13_production_intent SET reserved_micros=0
     WHERE account_id=$1 AND warren_v3_source_id IS NOT NULL AND reserved_micros<>0`,[a.id]);
    a.reserved_micros='0';r.positionIntentId=null;
    if(r.state.lastTerminalAtMs!==null&&r.state.phase!=='FLAT'){
     await this.record(tx,r,{type:'RECONCILED_FLAT',id:randomUUID(),atMs:at,accountBinding:r.state.accountBinding,
      policyHash:r.state.policyHash,fence:r.state.fence,openOrders:0,quantityHundredths:0,reservedMicros:'0',
      observedAtMs:snapshot.observedAtMs,proofDigest:snapshot.sourceDigest});
    }
   }
   if(a.blocked_reason==='wv3_native_reconciliation_required'){
    const refused=(await tx.query(`SELECT max((payload->'snapshot'->>'observedAtMs')::bigint)::text AS at
     FROM public.v13_production_observation WHERE account_id=$1 AND kind='WV3_RECONCILE_REFUSED'`,[a.id])).rows[0]?.at;
    requireThat(refused&&snapshot.observedAtMs>Number(refused),'native_newer_recovery_evidence_required');
    // Clear only our own financial-evidence refusal, after a newer complete
    // proof. Never erase another subsystem's block or any historical record.
    a.blocked_reason=null;
   }
   await this.ledger.persist(tx,a);
   await tx.query('UPDATE public.v13_production_account SET reconciled_at=$2,evidence_digest=$3 WHERE id=$1',
    [a.id,new Date(snapshot.observedAtMs),snapshot.sourceDigest]);
   await this.ledger.assertConservation(tx,a);
   return {state:r.state,claim};
  }).catch(async(error:unknown)=>{
   const reason=error instanceof Error?error.message:'';
   const contradictions=new Set(['wv3_native_late_fill_requires_recovery','wv3_native_terminal_history_changed',
    'wv3_native_immutable_fill_changed','wv3_native_signed_cash_does_not_reconcile',
    'wv3_native_signed_positions_do_not_reconcile','wv3_native_unknown_or_changed_order']);
   if(contradictions.has(reason)){
    try{await this.ledger.transaction(async(tx,a)=>{
     this.owner(a);
     await this.admission.lock(tx,a,'RECONCILE',null,this.now());
     await this.ledger.observe(tx,'WV3_RECONCILE_REFUSED',{reason,snapshot});
     a.blocked_reason=a.blocked_reason??'wv3_native_reconciliation_required';
     await this.ledger.persist(tx,a);
    });}catch{/* Never replace the original refusal or invent recovery. */}
   }
   throw error;
  });
  return {state:committed.state,duplicate:false,command:this.mint(committed.claim)};
 }
}
