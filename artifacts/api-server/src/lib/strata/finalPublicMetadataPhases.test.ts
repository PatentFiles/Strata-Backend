import {test} from 'node:test';import assert from 'node:assert/strict';
import {CommittedPublicMetadataCoordinator} from './committedPublicMetadata';
import {FinalPublicMetadataPhases} from './finalPublicMetadataPhases';
const market='KXBTC15M-FIXTURE-000',event='KXBTC15M-FIXTURE';
const source={evaluationId:'evaluation-fixture',marketTicker:market,evaluatedAtMs:1000,btcProviderAgeMs:0,btcReceiveAgeMs:0,marketAgeMs:0};
const scope={accountId:'account-fixture',ownerId:'owner-fixture',holderId:'holder-fixture',releaseSha:'a'.repeat(40),fence:'1',policyHash:'b'.repeat(64)};
const context=()=>({intentId:'11111111-1111-4111-8111-111111111111',invocation:Symbol('test'),source});
function fixture(){let now=1100,allowed=true;const calls:string[]=[];const fetcher=(async(url)=>{const path=String(url).replace('https://external-api.kalshi.com/trade-api/v2','');calls.push(path);return Response.json(path===`/markets/${market}`?{market:{ticker:market,event_ticker:event,exchange_index:2}}:{});}) as typeof fetch;const coordinator=new CommittedPublicMetadataCoordinator(fetcher,()=>now,()=>0);const bound={...scope};const phases=new FinalPublicMetadataPhases(coordinator,()=>bound,()=>allowed);return {phases,coordinator,calls,bound,set now(n:number){now=n;},hold(){allowed=false;}};}
const settle=async()=>{for(let i=0;i<100;i++)await Promise.resolve();};
test('A and B use different fresh bodies/timestamps, release actual drained slots and never replay',async()=>{const f=fixture(),c=context();f.phases.start('FINAL_MARKET',c);await settle();let a:any;await f.phases.finalMarket(c,async()=>{const metadata=f.phases.consumeFinalMarket(market)!;await metadata.read(`/markets/${market}`);a=metadata.capture();});await settle();assert.equal(f.coordinator.diagnostics().accounts,0);f.now=1200;f.phases.start('WIRE_FEE',c);await settle();const b=f.phases.consumeWire('v13p-'+c.intentId,market)!;await b.read(`/markets/${market}`);assert.ok(b.capture().records.every(r=>r.requestStartedAtMs>=1200));assert.ok(a.records.every((r:any)=>r.requestStartedAtMs===1100));assert.equal(f.calls.length,10);assert.throws(()=>f.phases.consumeWire('v13p-'+c.intentId,market),/consumed/);f.phases.finish(c.intentId,c.invocation);await settle();assert.equal(f.coordinator.diagnostics().accounts,0);});
test('no-op concurrent invocation cannot cancel active attempt; wrong consumer and scope fail closed',async()=>{const f=fixture(),c=context(),other=context();f.phases.start('FINAL_MARKET',c);f.phases.finish(c.intentId,other.invocation);assert.equal(f.coordinator.diagnostics().accounts,1);await assert.rejects(f.phases.finalMarket(other,async()=>f.phases.consumeFinalMarket(market)),/invocation/);assert.equal(f.coordinator.diagnostics().accounts,1);assert.throws(()=>f.phases.consumeWire('v13p-'+c.intentId,market),/consumer/);f.bound.fence='2';await assert.rejects(f.phases.finalMarket(c,async()=>{const m=f.phases.consumeFinalMarket(market)!;await m.read(`/markets/${market}`);}),/scope/);await settle();assert.equal(f.coordinator.diagnostics().accounts,0);});
test('held state starts zero reads; hold after start refuses consumption and drains',async()=>{const f=fixture(),c=context();f.hold();f.phases.start('FINAL_MARKET',c);await settle();assert.equal(f.calls.length,0);const g=fixture();g.phases.start('WIRE_FEE',c);g.hold();assert.throws(()=>g.phases.consumeWire('v13p-'+c.intentId,market),/authority_hold/);g.phases.discardAll();await settle();assert.equal(g.coordinator.diagnostics().accounts,0);});
test('unknown wire identity cannot take another intent capture',async()=>{const f=fixture(),c=context();f.phases.start('WIRE_FEE',c);assert.throws(()=>f.phases.consumeWire('v13p-22222222-2222-4222-8222-222222222222',market),/intent_mismatch/);f.phases.discardAll();await settle();});
import {readFileSync} from 'node:fs';
import {readPublicMetadataPrefetchConfig} from './publicMetadataPrefetchConfig';
test('final phase rollout is independently exact-true/default-OFF at actual constructor',()=>{for(const value of [undefined,'false','TRUE','1',true,null])assert.equal(readPublicMetadataPrefetchConfig(value).enabled,false);assert.equal(readPublicMetadataPrefetchConfig('true').enabled,true);const source=readFileSync('src/lib/strata/sharedPersonalTradingControls.ts','utf8');assert.match(source,/readPublicMetadataPrefetchConfig\(process\.env\.STRATA_FINAL_PUBLIC_METADATA_PREFETCH_ENABLED\)/);assert.match(source,/finalPublicMetadataPrefetch:finalPublicMetadataPrefetch\.enabled/);const supervisor=readFileSync('src/lib/strata/personalExecutionSupervisor.ts','utf8');assert.match(supervisor,/\(apiSource\|\|durableSource\)&&options\.finalPublicMetadataPrefetch===true/);});

test('discard retains owning cancellation tombstone: no fresh fallback at either consumer',async()=>{for(const phase of ['FINAL_MARKET','WIRE_FEE'] as const){const f=fixture(),c=context();f.phases.start(phase,c);await settle();const before=f.calls.length;f.phases.discardAll();if(phase==='FINAL_MARKET')await assert.rejects(f.phases.finalMarket(c,async()=>{const data=f.phases.consumeFinalMarket(market);assert.ok(data);await data.read(`/markets/${market}`);}),/cancelled/);else {const data=f.phases.consumeWire('v13p-'+c.intentId,market);assert.ok(data);await assert.rejects(data.read(`/markets/${market}`),/cancelled/);}assert.equal(f.calls.length,before);f.phases.finish(c.intentId,c.invocation);await settle();assert.equal(f.coordinator.diagnostics().accounts,0);}});

// Execute the actual supervisor callback with inert ports. This checks call
// order and the returned result without depending on statement formatting.
test('supervisor STOP and KILL discard metadata before disarming the lease',async()=>{
 const source=readFileSync('src/lib/strata/personalExecutionSupervisor.ts','utf8');
 const body=source.match(/disarm\s*:\s*\(action\)\s*=>\s*\{([\s\S]*?)\s*\},\s*\};/)?.[1];
 assert.ok(body,'actual worker disarm callback not found');
 const makeDisarm=new Function('recoveryAbort','finalPublicMetadata','disarmWorkerLease','db','input','now',
  'return (action) => {'+body+'}') as (...ports:unknown[])=>(action:'STOP'|'KILL')=>Promise<unknown>;
 const result={entriesBlocked:true,managingExposure:false};
 for(const action of ['STOP','KILL'] as const){
  const calls:string[]=[],db=Object.freeze({}),input={userId:scope.ownerId,accountId:scope.accountId};
  const disarm=makeDisarm({abort:()=>calls.push('abort')},{discardAll:()=>calls.push('discard')},
   async(actualDb:unknown,ownerId:string,accountId:string,actualAction:string)=>{
    assert.equal(actualDb,db);assert.equal(ownerId,input.userId);assert.equal(accountId,input.accountId);
    assert.equal(actualAction,action);calls.push('disarm');return result;
   },db,input,()=>1100);
  assert.equal(await disarm(action),result);
  assert.deepEqual(calls,action==='KILL'?['abort','discard','disarm']:['discard','disarm']);
 }
});

test('an early FINAL capture whose prepared policy differs from the worker scope performs no reads',async()=>{
 const f=fixture(),c=context();
 f.phases.start('FINAL_MARKET',{...c,policyHash:'c'.repeat(64)});
 await settle();
 assert.equal(f.calls.length,0);
 assert.equal(f.coordinator.diagnostics().accounts,0);
});

test('early public FINAL does not start a public WIRE capture',async()=>{
 const f=fixture(),c=context();
 f.phases.start('FINAL_MARKET',c);
 await settle();
 assert.equal(f.calls.length,5);
 await f.phases.finalMarket(c,async()=>{
   const a=f.phases.consumeFinalMarket(market)!;
   await a.read(`/markets/${market}`);
   assert.equal(a.capture().records.length,5);
 });
 await settle();assert.equal(f.calls.length,5);
 f.now=1700;f.phases.start('WIRE_FEE',c);await settle();
 const b=f.phases.consumeWire('v13p-'+c.intentId,market)!;
 await b.read(`/markets/${market}`);
 assert.ok(b.capture().records.every(record=>record.requestStartedAtMs>=1700));
 assert.equal(f.calls.length,10);
 f.phases.finish(c.intentId,c.invocation);await settle();
 assert.equal(f.coordinator.diagnostics().accounts,0);
});

test('pre-commit FINAL capture cannot cross to a different committed policy',async()=>{
 const f=fixture(),c=context();
 f.phases.start('FINAL_MARKET',c);
 await settle();
 await assert.rejects(f.phases.finalMarket({...c,policyHash:'d'.repeat(64)},async()=>f.phases.consumeFinalMarket(market)),/policy_changed/);
 await settle();
 assert.equal(f.coordinator.diagnostics().accounts,0);
});
