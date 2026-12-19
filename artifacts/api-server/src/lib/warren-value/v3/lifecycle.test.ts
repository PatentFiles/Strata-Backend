import test from 'node:test';import assert from 'node:assert/strict';
import {transition,initialLifecycle,encodeOrderPreview,type LifecycleState,type LifecycleEvent,type EvidenceFill} from './lifecycle';
import {plan,event,AT,CLOSE,TICKER,ACCOUNT,POLICY,ID,ORDER,clone} from './fixtures.test-support';import {digest} from './spec';
const client='wv3-'+ID;
function machine(){let s=initialLifecycle(ACCOUNT,POLICY,'7'),index=0;return {get state(){return s;},push(type:string,atMs:number,extra:Record<string,unknown>={}){
 const e={id:'00000000-0000-4000-8000-'+(++index).toString(16).padStart(12,'0'),atMs,type,...extra} as LifecycleEvent;const r=transition(s,e);s=r.state;return {...r,event:e};},replace(next:LifecycleState){s=next;}};}
function sent(){const m=machine(),p=plan();m.push('PLAN',AT+5,{plan:p});m.push('SEND_STARTED',AT+10,{clientOrderId:client});return {m,p};}
const fill=(id='fill-1',q=100,at=AT+15):EvidenceFill=>({id,quantityHundredths:q,priceMicros:500000,feeMicros:String(q*175),occurredAtMs:at});
function observation(p:ReturnType<typeof plan>,at=AT+20,rows:EvidenceFill[]=[fill()],terminal=true){return {accountBinding:ACCOUNT,policyHash:POLICY,fence:'7',orderId:ORDER,clientOrderId:client,
 planDigest:p.planDigest,complete:true,observedAtMs:at,terminal,filledHundredths:rows.reduce((n,f)=>n+f.quantityHundredths,0),fills:rows,proofDigest:digest(rows)};}
test('resting order preview follows V2 YES-price semantics, GTC expiry seconds and explicit post-only',()=>{
 const yes=encodeOrderPreview(plan(),client);assert.equal(yes.side,'bid');assert.equal(yes.price,'0.5000');assert.equal(yes.time_in_force,'good_till_canceled');assert.equal(yes.post_only,true);
 assert.equal(yes.expiration_time,Math.floor((AT+3005)/1000));assert.equal(yes.count,'1.00');assert.equal(yes.reduce_only,false);
 const no=encodeOrderPreview(plan(AT+5,{side:'NO',priceMicros:400000}),client);assert.equal(no.side,'ask');assert.equal(no.price,'0.6000');
 const exit=encodeOrderPreview(plan(AT+5,{side:'NO',action:'SELL',mode:'IOC',quantityHundredths:75,expiresAtMs:AT+1005}),client);
 assert.equal(exit.side,'bid');assert.equal(exit.reduce_only,true);assert.equal(exit.post_only,false);assert.equal(exit.expiration_time,undefined);assert.equal(exit.count,'0.75');
});
test('one durable SEND_STARTED effect; acknowledgment cannot create a fill, release reserve or increase cash',()=>{
 const {m,p}=sent();const before=m.state;const ack=m.push('ACK',AT+12,{orderId:ORDER,clientOrderId:client});assert.equal(ack.state.position,null);assert.equal(ack.state.phase,'SUBMITTING');assert.equal(ack.effects[0]!.type,'RECONCILE_ONLY');
 assert.throws(()=>m.push('SEND_STARTED',AT+14,{clientOrderId:client}));assert.equal(m.state.order?.attemptedAtMs,AT+10);
 m.push('OBSERVED_ORDER',AT+20,observation(p));assert.equal(m.state.phase,'HELD');assert.equal(m.state.position?.quantityHundredths,100);assert.equal(m.state.position?.basisMicros,'517500');assert.equal(m.state.netPnlMicros,'0');
 assert.equal(before.executionAuthority,'NONE');assert.equal(m.state.order,null);
});
test('unknown send or restart retains uncertainty and never emits duplicate submission',()=>{
 for(const reason of ['SEND_UNKNOWN','RECOVER']){const {m}=sent();const r=m.push(reason,AT+20);assert.equal(r.state.phase,'UNKNOWN');assert.equal(r.effects[0]!.type,'RECONCILE_ONLY');
  m.replace(clone(m.state));assert.throws(()=>m.push('SEND_STARTED',AT+30,{clientOrderId:client}));assert.throws(()=>m.push('PLAN',AT+40,{plan:plan(AT+40)}));}
});
test('partial fill, expiry cancellation and late fill preserve quantity/basis without false finality',()=>{
 const {m,p}=sent();m.push('OBSERVED_ORDER',AT+20,observation(p,AT+20,[fill('a',40)],false));assert.equal(m.state.phase,'PARTIAL');
 const cancel=m.push('TICK',AT+4000,{latestDecisionDigest:null,quoteStillValuable:false});assert.equal(cancel.effects[0]!.type,'CANCEL_ONCE');assert.equal(m.state.order?.cancelAttemptedAtMs,AT+4000);
 const again=m.push('TICK',AT+4500,{latestDecisionDigest:null,quoteStillValuable:false});assert.equal(again.effects.some(e=>e.type==='CANCEL_ONCE'),false);
 m.push('CANCEL_UNKNOWN',AT+4600);assert.equal(m.state.phase,'UNKNOWN');
 m.push('OBSERVED_ORDER',AT+5000,observation(p,AT+5000,[fill('a',40),fill('b',20,AT+3900)],true));
 assert.equal(m.state.phase,'HELD');assert.equal(m.state.position?.quantityHundredths,60);assert.equal(m.state.position?.basisMicros,'310500');
 assert.throws(()=>m.push('PLAN',AT+6000,{plan:plan(AT+6000)}));
});
test('STOP cancels a known resting entry once, blocks reentry and never fakes flatness',()=>{
 const {m,p}=sent();m.push('OBSERVED_ORDER',AT+20,observation(p,AT+20,[],false));const stop=m.push('STOP',AT+25);assert.equal(stop.state.stopped,true);assert.equal(stop.effects[0]!.type,'CANCEL_ONCE');
 const repeated=m.push('STOP',AT+30);assert.equal(repeated.effects.some(e=>e.type==='CANCEL_ONCE'),false);
 assert.throws(()=>m.push('RECONCILED_FLAT',AT+40,{accountBinding:ACCOUNT,policyHash:POLICY,fence:'7',openOrders:0,quantityHundredths:0,reservedMicros:'0',observedAtMs:AT+40,proofDigest:'f'.repeat(64)}));
});
test('KILL before transport withdraws plan and cannot be cleared by an arbitrary event',()=>{
 const m=machine();m.push('PLAN',AT+5,{plan:plan()});m.push('KILL',AT+10);assert.equal(m.state.order,null);assert.equal(m.state.killed,true);
 assert.throws(()=>m.push('SEND_STARTED',AT+20,{clientOrderId:client}));assert.throws(()=>m.push('UN-KILL',AT+30));
});
test('same-market reentry needs terminal evidence plus zero-reserve reconciliation, delay, and a new decision',()=>{
 const {m,p}=sent();m.push('OBSERVED_ORDER',AT+20,observation(p,AT+20,[],true));assert.equal(m.state.phase,'AWAITING_FLAT');
 assert.throws(()=>m.push('PLAN',AT+25,{plan:plan(AT+25)}));
 m.push('RECONCILED_FLAT',AT+30,{accountBinding:ACCOUNT,policyHash:POLICY,fence:'7',openOrders:0,quantityHundredths:0,reservedMicros:'0',observedAtMs:AT+30,proofDigest:'f'.repeat(64)});
 assert.throws(()=>m.push('PLAN',AT+100,{plan:plan(AT+100)}));
 assert.throws(()=>m.push('PLAN',AT+6000,{plan:plan(AT+6000,{decisionDigest:p.decisionDigest})}));
 m.push('PLAN',AT+6000,{plan:plan(AT+6000)});const submit=m.push('SEND_STARTED',AT+6010,{clientOrderId:'wv3-'+ORDER});assert.equal(submit.effects[0]!.type,'SUBMIT_ONCE');assert.equal(m.state.cycle,2);
});
test('settlement is only at/after close, exact quantity/outcome payout, and requires later flat reconciliation',()=>{
 const {m,p}=sent();m.push('OBSERVED_ORDER',AT+20,observation(p));
 const settled={accountBinding:ACCOUNT,market:TICKER,side:'YES',quantityHundredths:100,payoutMicros:'1000000',feeMicros:'0',observedAtMs:CLOSE+1000,proofDigest:'f'.repeat(64)};
 assert.throws(()=>m.push('SETTLED',AT+30,{...settled,observedAtMs:AT+30}));
 assert.throws(()=>m.push('SETTLED',CLOSE+1000,{...settled,payoutMicros:'1500000'}));
 m.push('SETTLED',CLOSE+1000,settled);assert.equal(m.state.netPnlMicros,'482500');assert.equal(m.state.phase,'AWAITING_FLAT');assert.equal(m.state.position,null);
});
for(const [name,change] of [['foreign account',{accountBinding:'f'.repeat(64)}],['policy',{policyHash:'f'.repeat(64)}],['fence',{fence:'8'}],['false completeness',{complete:false}],['wrong quantity',{filledHundredths:101}],['wrong client',{clientOrderId:'wv3-'+ORDER}],['wrong digest',{planDigest:'0'.repeat(64)}]] as const)
 test('signed-order-shaped evidence refuses '+name,()=>{const {m,p}=sent();const before=clone(m.state);assert.throws(()=>m.push('OBSERVED_ORDER',AT+20,{...observation(p),...change}));assert.deepEqual(m.state,before);});
test('changed fill or missing old fill is not an update; cumulative cash cannot exceed risk proof',()=>{
 const {m,p}=sent();m.push('OBSERVED_ORDER',AT+20,observation(p,AT+20,[fill('a',40)],false));
 for(const rows of [[fill('a',40,AT+16)],[fill('b',60)],[{...fill('a',100),feeMicros:'9000000'}]])assert.throws(()=>m.push('OBSERVED_ORDER',AT+30,observation(p,AT+30,rows,false)));
});
test('exact historical event replay is an idempotent no-op even after subsequent events',()=>{
 const m=machine();const original=m.push('PLAN',AT+5,{plan:plan()}).event;m.push('SEND_STARTED',AT+10,{clientOrderId:client});const before=clone(m.state);
 const repeated=transition(m.state,original);assert.equal(repeated.effects[0]!.type,'NOOP');assert.deepEqual(repeated.state,before);
 assert.throws(()=>transition(m.state,{...original,atMs:AT+6}));
});

test('STOP preserves an in-flight protective IOC sell while preventing new entries',()=>{
 const {m,p}=sent();m.push('OBSERVED_ORDER',AT+20,observation(p));m.push('STOP',AT+25);
 const exit=plan(AT+30,{action:'SELL',mode:'IOC',expiresAtMs:AT+1030,priceMicros:450000});m.push('PLAN',AT+30,{plan:exit});
 m.push('SEND_STARTED',AT+35,{clientOrderId:'wv3-'+ORDER});
 const observed=observation(exit,AT+40,[],false);observed.clientOrderId='wv3-'+ORDER;observed.orderId=ID;
 const checked=m.push('OBSERVED_ORDER',AT+40,observed);assert.equal(checked.effects.some(e=>e.type==='CANCEL_ONCE'),false);
 assert.equal(m.state.order?.plan.action,'SELL');assert.equal(m.state.position?.quantityHundredths,100);
 const killed=m.push('KILL',AT+45);assert.equal(killed.effects.some(e=>e.type==='CANCEL_ONCE'),true);
});
