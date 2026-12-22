/** SYNTHETIC DISPOSABLE-POSTGRES FIXTURES. No data here proves a market edge,
 * real owner consent, provider authentication, live readiness or profitability. */
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {Pool} from 'pg';
import {ProductionLedger} from '../../v13-production/ledger';
import {computeV13LiveMoneyPolicyHash,type V13ApprovedLiveMoneyPolicy} from '../../v13LiveMoneyRisk';
import {V13_CHAMPION_PARAMETER_HASH,V13_CHAMPION_PARAMETER_SET} from '@workspace/v13-strategy';
import {canonical,digest,WARREN_VALUE_SPEC_HASH,WARREN_VALUE_V3 as S} from '../../warren-value/v3/spec';
import {cashReservation,type FeeEvidence} from '../../warren-value/v3/fees';
import type {OrderPlan} from '../../warren-value/v3/lifecycle';
import {accountBinding,type NativeScope,type NativeSnapshot,type NativeTransport} from './contracts';
import {LockedOwnerAdmission} from './admission';
import {WarrenV3NativeExecution} from './native';

const url=process.env.V13_DISPOSABLE_DATABASE_URL;
assert.ok(url&&/^postgresql:\/\/v13_test@127\.0\.0\.1:\d+\/v13_disposable_\d+$/.test(url),'new loopback disposable cluster required');
export const pool=new Pool({connectionString:url,max:8});
export const clone=<T>(x:T):T=>JSON.parse(JSON.stringify(x)) as T;
export function fee(scope:NativeScope,plan:Pick<OrderPlan,'market'|'observedAtMs'>):FeeEvidence{
 const body={version:'WV3_FEE_EVIDENCE' as const,market:plan.market,accountBinding:accountBinding(scope),
  verifiedAtMs:plan.observedAtMs,validUntilMs:plan.observedAtMs+5000,scheduleDigest:'d'.repeat(64),
  marketMetadataDigest:'e'.repeat(64),precision:'DIRECT_0_0001' as const,makerRatePpm:17500,
  takerRatePpm:70000,settlementFeeMicrosPerHundredth:'0'};
 return {...body,termsDigest:digest(body)};
}
export function admission(scope:NativeScope,now:()=>number){
 return new LockedOwnerAdmission(scope,{async lock(_tx,_account,plan,at){
  return {fees:fee(scope,plan),maximumReservationMicros:'1000000',validUntilMs:at+5000,
   originalSourceDigest:digest({SYNTHETIC_TEST_ONLY:true}),acceptedModes:['IOC','POST_ONLY_GTC'],
   lastCheck:()=>assert.ok(now()<=at+5000)};
 }},now);
}
export function makePlan(scope:NativeScope,at:number,changes:Partial<OrderPlan>={}):OrderPlan{
 const close=Math.floor(at/900000)*900000+900000;
 const body={version:'WV3_ORDER_PLAN' as const,specHash:WARREN_VALUE_SPEC_HASH,accountBinding:accountBinding(scope),
  policyHash:scope.policyHash,fence:scope.fence,market:'KXBTC15M-NATIVE-FIXTURE',side:'YES' as const,action:'BUY' as const,
  priceMicros:500000,quantityHundredths:100,mode:'POST_ONLY_GTC' as const,observedAtMs:at,
  expiresAtMs:at+3000,closeMs:close,reserveMicros:'0',decisionDigest:digest({scope:scope.accountId,at,request:randomUUID()}),
  feeDigest:'0'.repeat(64),qualificationDigest:'f'.repeat(64),...changes};
 const f=fee(scope,body);body.feeDigest=f.termsDigest;
 if(changes.reserveMicros===undefined)body.reserveMicros=body.action==='BUY'?
  cashReservation(f,body.mode,body.priceMicros,body.quantityHundredths).allInMicros:'100';
 delete (body as Partial<OrderPlan>).planDigest;
 return {...body,planDigest:digest(body)};
}
export async function fixture(options:{keyFingerprint?:string}={}){
 let at=Math.floor(Date.now()/900000)*900000+10000;
 const ownerId=randomUUID(),accountId='wv3-'+randomUUID(),keyFingerprint=options.keyFingerprint??digest(ownerId);
 const p:V13ApprovedLiveMoneyPolicy & {executionAccountId:string}={
  id:'policy-'+randomUUID(),version:1,supersedesPolicyId:null,state:'APPROVED',strategyVersion:'V1.3',
  strategyParameterSetId:V13_CHAMPION_PARAMETER_SET.id,strategyParameterHash:V13_CHAMPION_PARAMETER_HASH,
  championSelectionReviewId:'DISPOSABLE_TEST_ONLY',championSelectionEvidenceHash:'a'.repeat(64),
  championSelectedBy:ownerId,championSelectedAt:new Date(at-1000),capitalLimitCents:10000,maxEntryStakeCents:100,
  maxEntryAllInCents:100,maxOpenPositions:1,maxDailyLossCents:1000,maxTotalLossCents:2000,
  maxQuoteAgeMs:1000,maxFeeEvidenceAgeMs:5000,feePolicyVersion:'fixture-fees',
  feeSourceUrl:'https://invalid.test/fees',feeFormulaVersion:'fixture',requireFullDepth:true,
  entryTimeInForce:'IOC',entryLimitSource:'SIGNAL_REFERENCE_OFFER',policyHash:null,createdBy:ownerId,
  approvedBy:ownerId,approvedAt:new Date(at),executionAccountId:accountId,
 };
 p.policyHash=computeV13LiveMoneyPolicyHash(p);
 const keys=Object.keys(p);
 await pool.query('INSERT INTO public.v13_live_money_policy('+keys.map(k=>k.replace(/[A-Z]/g,c=>'_'+c.toLowerCase())).join(',')+
  ') VALUES('+keys.map((_,i)=>'$'+(i+1)).join(',')+')',Object.values(p));
 await pool.query(`INSERT INTO public.v13_production_account
  (id,owner_user_id,policy_id,subaccount,exchange_index,key_fingerprint,commissioning_digest,minimum_exit_micros,
   fee_artifact_digest,cash_precision_verified,commissioned,kill_switch,execution_enabled,cash_micros,initial_cash_micros,reconciled_at)
  VALUES($1,$2,$3,1,2,$4,$4,100,$4,true,true,false,true,100000000,100000000,$5)`,
  [accountId,ownerId,p.id,keyFingerprint,new Date(at)]);
 const scope:NativeScope={accountId,ownerId,policyHash:p.policyHash!,keyFingerprint,fence:'7',holderId:'wv3-test-worker'};
 await pool.query(`INSERT INTO private.kalshi_account_worker_lease
  (execution_account_id,owner_user_id,holder_id,fencing_token,state,heartbeat_at,account_kill,arm_requested,credential_fingerprint)
  VALUES($1,$2,$3,7,'owned',$4,false,true,$5)`,[accountId,ownerId,scope.holderId,new Date(at),keyFingerprint]);
 await pool.query(`INSERT INTO private.strata_owner_bot_selection(execution_account_id,owner_user_id,bot_id,policy_hash)
  VALUES($1,$2,$3,$4)`,[accountId,ownerId,S.id,p.policyHash]);
 let snapshot:NativeSnapshot={accountBinding:accountBinding(scope),keyFingerprint,subaccount:1,exchangeIndex:2,
  complete:true,authenticated:true,unexplainedActivity:false,observedAtMs:at,historyFromMs:0,sourceDigest:'a'.repeat(64),
  cashMicros:'100000000',spendableCashMicros:'100000000',restingReserveMicros:'0',orders:[],positions:[],settlements:[]};
 const plans=new Map<string,OrderPlan>(),posts:string[]=[],cancels:string[]=[];
 let throwPost=false,throwCancel=false,beforeWire:(()=>Promise<void>)|null=null,afterRead:(()=>Promise<void>)|null=null;
 const partition=()=>{
  const resting=snapshot.orders.filter(o=>!o.terminal).reduce((sum,o)=>{
   const plan=plans.get(o.clientOrderId)!;
   return sum+(plan.action==='BUY'?BigInt(plan.priceMicros)*BigInt(plan.quantityHundredths-o.filledHundredths)/100n:0n);
  },0n);
  snapshot.restingReserveMicros=String(resting);snapshot.spendableCashMicros=String(BigInt(snapshot.cashMicros)-resting);
 };
 const transport:NativeTransport={async execute(request,lastCheck){
  const i=(await pool.query('SELECT request,client_order_id FROM public.v13_production_intent WHERE id=$1',[request.intentId])).rows[0];
  if(beforeWire)await beforeWire();
  return lastCheck(async()=>{
   if(request.operation==='SUBMIT'){
    posts.push(request.intentId);plans.set(i.client_order_id,i.request);
    const orderId=randomUUID();
    snapshot.orders.push({orderId,clientOrderId:i.client_order_id,planDigest:i.request.planDigest,
     terminal:false,filledHundredths:0,fills:[]});partition();
    if(throwPost)throw Error('SYNTHETIC_ACK_LOST');
    return {orderId};
   }
   cancels.push(request.orderId!);
   if(throwCancel)throw Error('SYNTHETIC_CANCEL_ACK_LOST');
   return {};
  });
 }};
 const reader={async read(){
  const result=clone({...snapshot,observedAtMs:at,sourceDigest:digest({...snapshot,at})});
  if(afterRead)await afterRead();return result;
 }};
 const ledger=new ProductionLedger(pool,accountId),auth=admission(scope,()=>at);
 const create=(l=ledger)=>new WarrenV3NativeExecution(l,scope,auth,reader,transport,()=>at);
 const engine=create();
 return {scope,engine,ledger,auth,reader,transport,posts,cancels,create,
  get at(){return at;},set at(value:number){at=value;},
  advance(ms=1){at+=ms;},
  plan(changes:Partial<OrderPlan>={}){return makePlan(scope,at,changes);},
  get snapshot(){return snapshot;},set snapshot(value:NativeSnapshot){snapshot=value;},
  set throwPost(value:boolean){throwPost=value;},set throwCancel(value:boolean){throwCancel=value;},
  set beforeWire(value:(()=>Promise<void>)|null){beforeWire=value;},
  set afterRead(value:(()=>Promise<void>)|null){afterRead=value;},
  async account(){return (await pool.query('SELECT * FROM public.v13_production_account WHERE id=$1',[accountId])).rows[0];},
  async send(plan=makePlan(scope,at)){
   await engine.prepare(plan);const claimed=await engine.claimSubmit();assert.ok(claimed.command);
   assert.equal((await engine.execute(claimed.command)).status,throwPost?'UNKNOWN':'ACKNOWLEDGED');
   return snapshot.orders.at(-1)!;
  },
  fill(qty:number,feeMicros='0',terminal=true,orderIndex=snapshot.orders.length-1,price?:number){
   const o=snapshot.orders[orderIndex]!,p=plans.get(o.clientOrderId)!;const px=price??p.priceMicros;
   const f={id:randomUUID(),quantityHundredths:qty,priceMicros:px,feeMicros,occurredAtMs:at};
   o.fills.push(f);o.filledHundredths+=qty;o.terminal=terminal;
   const gross=BigInt(px)*BigInt(qty)/100n,feeValue=BigInt(feeMicros);
   snapshot.cashMicros=String(BigInt(snapshot.cashMicros)+(p.action==='BUY'?-gross-feeValue:gross-feeValue));
   let position=snapshot.positions.find(x=>x.market===p.market&&x.side===p.side);
   if(!position){position={market:p.market,side:p.side,quantityHundredths:0};snapshot.positions.push(position);}
   position.quantityHundredths+=p.action==='BUY'?qty:-qty;
   snapshot.positions=snapshot.positions.filter(x=>x.quantityHundredths!==0);partition();return f;
  },
  terminal(index=snapshot.orders.length-1){snapshot.orders[index]!.terminal=true;partition();},
  settle(win:boolean){
   const pos=snapshot.positions[0]!;const payout=win?String(BigInt(pos.quantityHundredths)*10000n):'0';
   snapshot.settlements.push({id:randomUUID(),...pos,payoutMicros:payout,feeMicros:'0',occurredAtMs:at});
   snapshot.cashMicros=String(BigInt(snapshot.cashMicros)+BigInt(payout));snapshot.positions=[];partition();
  },
  async conservation(){await ledger.transaction(async(tx,a)=>{await ledger.assertConservation(tx,a);});},
 };
}
