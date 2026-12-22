import test from 'node:test';import assert from 'node:assert/strict';
import {parseDurableFeeSource,verifyDurableFeeStage,verifyDurableProtectiveAuthority} from './durableFeeConsumers';
import {readOwnerV3ProtectiveSource} from './ownerStandingFeeAuthorization';
import {DURABLE_FEE_VERSION} from './durableOwnerFeePolicy';
const id='11111111-1111-4111-8111-111111111111',source=`strata-durable-owner-fee://${id}`;
test('durable source requires exact versioned identity, not issuer URL or legacy scheme',()=>{
 assert.equal(parseDurableFeeSource(source),id);
 for(const value of [source+'/extra',source+'?owner=x','https://kalshi.com/docs/kalshi-fee-schedule.pdf','strata-owner-fee://'+id,'strata-durable-owner-fee://bad'])assert.equal(parseDurableFeeSource(value),null);
});
test('feature off never contacts DB or provider at startup, market or protective stages',async()=>{
 const prior=process.env.STRATA_DURABLE_OWNER_FEE_ENABLED;delete process.env.STRATA_DURABLE_OWNER_FEE_ENABLED;
 try{assert.equal((await verifyDurableFeeStage(id,'account',source,'ENTRY')).ok,false);
 assert.equal((await verifyDurableFeeStage(id,'account',source,'PROTECTIVE_EXIT','KXBTC15M-X')).ok,false);
 assert.equal((await verifyDurableProtectiveAuthority(id,'account','a'.repeat(40),{query:async()=>{throw Error('must not query')}})).ok,false);
 }finally{if(prior===undefined)delete process.env.STRATA_DURABLE_OWNER_FEE_ENABLED;else process.env.STRATA_DURABLE_OWNER_FEE_ENABLED=prior;}
});
test('durable protective mode selected only from exact approved policy identity',async()=>{
 const row={fee_policy_version:DURABLE_FEE_VERSION,fee_formula_version:'standard-quadratic-0.07-v1',fee_source_url:source,policy_hash:'b'.repeat(64)};
 const db={query:async(sql:string,args?:unknown[])=>{assert.ok(sql.includes("p.state='APPROVED'"));assert.deepEqual(args,[id,'account']);return {rows:[row]}}};
 assert.equal((await readOwnerV3ProtectiveSource(id,'account',db)).mode,'OWNER_DURABLE');
 for(const change of [{fee_formula_version:'unrecognized'},{fee_policy_version:'other'},{policy_hash:'bad'}]){
 const r=await readOwnerV3ProtectiveSource(id,'account',{query:async()=>({rows:[{...row,...change}]})});assert.notEqual(r.mode,'OWNER_DURABLE');}
});
test('supplied PREPARE metadata cannot initiate ticker discovery or protective authority reads',async()=>{
 const previous=process.env.STRATA_DURABLE_OWNER_FEE_ENABLED;process.env.STRATA_DURABLE_OWNER_FEE_ENABLED='true';
 const metadata={read:async()=>{throw Error('must_not_read');},capture:()=>{throw Error('must_not_capture');}};
 try{for(const [intent,ticker] of [['ENTRY',undefined],['PROTECTIVE_EXIT','KXBTC15M-X']] as const){
 const result=await verifyDurableFeeStage(id,'account',source,intent,ticker,metadata);
 assert.equal(result.ok,false);if(!result.ok)assert.equal(result.reason,'durable_fee_prefetch_scope_invalid');
 }}finally{if(previous===undefined)delete process.env.STRATA_DURABLE_OWNER_FEE_ENABLED;else process.env.STRATA_DURABLE_OWNER_FEE_ENABLED=previous;}
});
test('borrowed durable stage failure has no pool retry or transaction ownership',async()=>{
 const old=process.env.STRATA_DURABLE_OWNER_FEE_ENABLED;process.env.STRATA_DURABLE_OWNER_FEE_ENABLED='true';
 let queries=0,lifecycle=0;const borrowed={query:async()=>{queries++;throw Object.assign(Error('synthetic connection lost'),{code:'08006'});},release:()=>{lifecycle++;}};
 try{const result=await verifyDurableFeeStage(id,'account',source,'ENTRY','KXBTC15M-X',undefined,borrowed);
 assert.equal(result.ok,false);if(!result.ok)assert.equal(result.reason,'durable_fee_database_or_market_unavailable');
 assert.equal(queries,1);assert.equal(lifecycle,0);
 }finally{if(old===undefined)delete process.env.STRATA_DURABLE_OWNER_FEE_ENABLED;else process.env.STRATA_DURABLE_OWNER_FEE_ENABLED=old;}
});

test('FINAL handle rejects discovery, protective or mixed metadata before any read',async()=>{
 const old=process.env.STRATA_DURABLE_OWNER_FEE_ENABLED;process.env.STRATA_DURABLE_OWNER_FEE_ENABLED='true';let queries=0;
 const db={query:async()=>{queries++;throw Error('unexpected query');}};
 const handle={kind:'DURABLE_PHASE_PUBLIC_BYTES' as const,read:async()=>{throw Error('read');},capture:()=>{throw Error('capture');}};
 try{for(const [intent,ticker,prepare] of [['ENTRY',undefined,undefined],['PROTECTIVE_EXIT','KXBTC15M-X',undefined],['ENTRY','KXBTC15M-X',handle]] as const){
 const result=await verifyDurableFeeStage(id,'account',source,intent,ticker,prepare,db,handle);assert.equal(result.ok,false);if(!result.ok)assert.equal(result.reason,'durable_fee_prefetch_scope_invalid');
 }assert.equal(queries,0);}finally{if(old===undefined)delete process.env.STRATA_DURABLE_OWNER_FEE_ENABLED;else process.env.STRATA_DURABLE_OWNER_FEE_ENABLED=old;}
});

test('known ticker selects one exact-source locked query; discovery retains original initial policy lookup',async()=>{
 const old=process.env.STRATA_DURABLE_OWNER_FEE_ENABLED;process.env.STRATA_DURABLE_OWNER_FEE_ENABLED='true';
 try{for(const ticker of ['KXBTC15M-X',undefined]){let queries=0;
 const result=await verifyDurableFeeStage(id,'account',source,'ENTRY',ticker,undefined,{async query(sql,args){queries++;if(ticker){assert.match(sql,/FOR SHARE OF m,s,a,p/);assert.match(sql,/m.approved_policy_hash=p.policy_hash AND p.fee_source_url=\$4/);assert.equal(args?.[3],source);}else{assert.match(sql,/SELECT p.policy_hash/);assert.deepEqual(args,['account',id,source]);}return {rows:[]};}});
 assert.equal(result.ok,false);assert.equal(queries,1);
 }}finally{if(old===undefined)delete process.env.STRATA_DURABLE_OWNER_FEE_ENABLED;else process.env.STRATA_DURABLE_OWNER_FEE_ENABLED=old;}
});


import {getFeeFailureDiagnostics} from './feeFailureDiagnostics';
import {KALSHI_API_ORIGIN} from './twoSourceFeeEvidence';

// Exercise the public consumer with real provider parsing and locked model
// verification. The DB boundary is synthetic; every HTTP request is intercepted.
const stageClock=Date.parse('2026-10-15T22:00:00Z');
const stageTicker='KXBTC15M-26OCT15T2200';
const stageSha='a'.repeat(40),stagePolicy='b'.repeat(64);
const stageListing='/markets?series_ticker=KXBTC15M&status=open&limit=100';
const stageDetail='/markets/'+stageTicker;
const stageEventFees='/events/fee_changes?event_ticker='+stageTicker+'&limit=100';
const stagePages:Record<string,unknown>={
 [stageListing]:{markets:[{ticker:stageTicker,event_ticker:stageTicker,close_time:'2026-10-15T22:12:00Z',status:'open'}],cursor:''},
 [stageDetail]:{market:{ticker:stageTicker,event_ticker:stageTicker,exchange_index:2,status:'open',
  open_time:'2026-10-15T21:59:00Z',close_time:'2026-10-15T22:12:00Z',
  expiration_time:'2026-10-15T22:13:00Z',latest_expiration_time:'2026-10-15T22:13:00Z',expected_expiration_time:'2026-10-15T22:13:00Z'}},
 ['/events/'+stageTicker]:{event:{event_ticker:stageTicker,series_ticker:'KXBTC15M',fee_type_override:null,fee_multiplier_override:null}},
 '/series/KXBTC15M':{series:{ticker:'KXBTC15M',exchange_index:2,fee_type:'quadratic',fee_multiplier:1}},
 '/series/fee_changes?series_ticker=KXBTC15M&show_historical=false':{series_fee_change_arr:[],cursor:''},
 [stageEventFees]:{event_fee_changes:[],cursor:''},
};
const stageModel={
 owner_user_id:id,execution_account_id:'account',release_commit_sha:stageSha,
 approved_policy_hash:stagePolicy,official_source_digest:'c'.repeat(64),policy_version:DURABLE_FEE_VERSION,
 formula_version:'standard-quadratic-0.07-v1',effective_date_text:'2026-07-07',
 policy_state:'APPROVED',entry_revoked:false,genuine_source_verified:true,
 known_publication_change:false,monitor_state:'unavailable',
};
type StageFixture={
 calls:string[];wall:number;lockedReads:number;policyReads:number;
 model:Record<string,unknown>;pages:Record<string,unknown>;
 verify:(ticker?:string)=>ReturnType<typeof verifyDurableFeeStage>;
};
type StageFixtureOptions={
 status?:(path:string,state:StageFixture)=>number;
 afterBody?:(path:string,state:StageFixture)=>void;
};
async function withStageFixture(run:(state:StageFixture)=>Promise<void>,options:StageFixtureOptions={}){
 const savedFetch=globalThis.fetch,savedNow=Date.now;
 const savedFlag=process.env.STRATA_DURABLE_OWNER_FEE_ENABLED,savedSha=process.env.RAILWAY_GIT_COMMIT_SHA;
 process.env.STRATA_DURABLE_OWNER_FEE_ENABLED='true';process.env.RAILWAY_GIT_COMMIT_SHA=stageSha;
 const state:StageFixture={
  calls:[],wall:stageClock,lockedReads:0,policyReads:0,model:{...stageModel},
  pages:structuredClone(stagePages),verify:()=>{throw Error('fixture not initialized');},
 };
 const db={async query(sql:string,args?:unknown[]){
  if(sql.includes('SELECT p.policy_hash')){
   assert.deepEqual(args,['account',id,source]);state.policyReads++;return {rows:[{policy_hash:stagePolicy}]};
  }
  assert.match(sql,/FOR SHARE OF m,s,a,p/);state.lockedReads++;
  assert.deepEqual(args?.slice(0,3),[id,'account',stageSha]);return {rows:[{...state.model}]};
 }};
 Date.now=()=>state.wall;
 globalThis.fetch=(async(input,init)=>{
  const url=String(input);assert.ok(url.startsWith(KALSHI_API_ORIGIN+'/'));
  const path=url.slice(KALSHI_API_ORIGIN.length);state.calls.push(path);
  assert.equal(init?.method,'GET');assert.equal(init?.redirect,'error');assert.equal(init?.cache,'no-store');
  assert.ok(path in state.pages,'unexpected provider read '+path);
  const status=options.status?.(path,state)??200;
  const response=new Response(JSON.stringify(status===200?state.pages[path]:{secret:'must not escape'}),{
   status,headers:{'content-type':'application/json',...(status===429?{'retry-after':'60'}:{})},
  });
  const arrayBuffer=response.arrayBuffer.bind(response);
  Object.defineProperty(response,'arrayBuffer',{value:async()=>{
   const bytes=await arrayBuffer();options.afterBody?.(path,state);return bytes;
  }});
  return response;
 }) as typeof fetch;
 state.verify=(ticker?:string)=>verifyDurableFeeStage(id,'account',source,'ENTRY',ticker,undefined,db);
 try{await run(state);}finally{
  globalThis.fetch=savedFetch;Date.now=savedNow;
  if(savedFlag===undefined)delete process.env.STRATA_DURABLE_OWNER_FEE_ENABLED;else process.env.STRATA_DURABLE_OWNER_FEE_ENABLED=savedFlag;
  if(savedSha===undefined)delete process.env.RAILWAY_GIT_COMMIT_SHA;else process.env.RAILWAY_GIT_COMMIT_SHA=savedSha;
 }
}

test('ARM discovery selects once and validates exact fees once under a one-read provider budget',async()=>{
 await withStageFixture(async state=>{
  const proof=await state.verify();
  assert.equal(proof.ok,true,JSON.stringify(proof));
  assert.equal(state.calls.length,6,'one inventory plus five exact metadata bodies');
  assert.deepEqual([...state.calls].sort(),Object.keys(stagePages).sort());
  assert.equal(state.policyReads,1);assert.equal(state.lockedReads,1);
 },{status:(path,state)=>path===stageEventFees&&state.calls.filter(call=>call===path).length>1?429:200});
});

test('separate ARM fee invocations fetch fresh metadata and recheck locked consent',async()=>{
 await withStageFixture(async state=>{
  for(let invocation=0;invocation<2;invocation++){
   const proof=await state.verify();assert.equal(proof.ok,true,JSON.stringify(proof));
   if(proof.ok){assert.equal(proof.tradingAuthorized,false);assert.equal(proof.verifiedAtMs,stageClock+invocation*1000);}
   state.wall+=1000;
  }
  assert.equal(state.calls.length,12,'neither repeated probes nor a cross-attempt observation cache');
  for(const path of Object.keys(stagePages))assert.equal(state.calls.filter(call=>call===path).length,2,path);
  assert.equal(state.lockedReads,2);
  state.model.entry_revoked=true;
  const revoked=await state.verify();
  assert.equal(revoked.ok,false);
  if(!revoked.ok)assert.equal(revoked.reason,'durable_fee_entry_consent_revoked');
  assert.equal(state.lockedReads,3,'new consent must be read even after a recent successful proof');
 });
});

test('an explicit durable market requires five exact reads and no discovery inventory',async()=>{
 await withStageFixture(async state=>{
  const proof=await state.verify(stageTicker);assert.equal(proof.ok,true,JSON.stringify(proof));
  assert.equal(state.calls.length,5);assert.ok(!state.calls.includes(stageListing));
  assert.equal(state.policyReads,0);assert.equal(state.lockedReads,1);
 });
});

test('discovery is not fee authority: a live listed market with changed exact fees still refuses',async()=>{
 await withStageFixture(async state=>{
  (state.pages['/series/KXBTC15M'] as {series:{fee_multiplier:number}}).series.fee_multiplier=2;
  const proof=await state.verify();assert.equal(proof.ok,false);
  assert.equal(state.lockedReads,1,'current model lock remains before semantic fee verification');
  assert.equal(state.calls.length,6);
 });
});

test('exact provider 404 is retained without caching an unverified failure as evidence',async()=>{
 await withStageFixture(async state=>{
  for(let invocation=0;invocation<2;invocation++){
   const proof=await state.verify(stageTicker);assert.equal(proof.ok,false);
   assert.deepEqual(getFeeFailureDiagnostics(proof),{
    version:1,phase:'provider_transport',reason:'provider_http_rejected',endpoint:'event_fee_changes',httpStatus:404,
   });
   assert.ok(!JSON.stringify(proof).includes('secret'));
  }
  assert.equal(state.calls.filter(path=>path===stageEventFees).length,2);
 },{status:path=>path===stageEventFees?404:200});
});

test('provider 429 and its cooldown survive discovery and locked fee refusal without retry',async()=>{
 for(const ticker of [undefined,stageTicker]){
  await withStageFixture(async state=>{
   for(let invocation=0;invocation<2;invocation++){
    const proof=await state.verify(ticker);assert.equal(proof.ok,false);
    assert.deepEqual(getFeeFailureDiagnostics(proof),{
     version:1,phase:'provider_transport',reason:invocation===0?'provider_http_rejected':'provider_cooldown',
     endpoint:invocation===0?'event_fee_changes':ticker?'market_detail':'markets_listing',httpStatus:invocation===0?429:null,
    });
    assert.ok(!JSON.stringify(proof).includes('secret'));
   }
   assert.equal(state.calls.filter(path=>path===stageEventFees).length,1,
    'a fresh invocation respects the original transport cooldown');
   assert.equal(state.calls.length,ticker?5:6,
    'the origin cooldown prevents every new public HTTP request on the second invocation');
  },{status:path=>path===stageEventFees?429:200});
 }
});

test('discovery transport failure preserves status and blocks the exact fee proof',async()=>{
 await withStageFixture(async state=>{
  const proof=await state.verify();assert.equal(proof.ok,false);
  assert.deepEqual(getFeeFailureDiagnostics(proof),{
   version:1,phase:'provider_transport',reason:'provider_http_rejected',endpoint:'markets_listing',httpStatus:429,
  });
  assert.deepEqual(state.calls,[stageListing]);assert.equal(state.lockedReads,0);
 },{status:path=>path===stageListing?429:200});
});

test('ARM exact fee age remains bounded at five seconds and cannot be renewed by discovery',async()=>{
 for(const delay of [5000,5001,-1]){
  await withStageFixture(async state=>{
   const proof=await state.verify();
   assert.equal(proof.ok,delay===5000,JSON.stringify({delay,proof}));
   if(proof.ok){
    assert.equal(proof.verifiedAtMs,stageClock,'retain the oldest exact request clock');
    assert.equal(proof.sourceFresh(),true);state.wall++;assert.equal(proof.sourceFresh(),false);
   }else assert.equal(proof.reason,'durable_fee_market_observation_deadline_exceeded');
  },{afterBody:(path,state)=>{if(path===stageEventFees)state.wall+=delay;}});
 }
});


test('a failed diagnostic logger cannot replace a real provider refusal',async()=>{
 await withStageFixture(async state=>{
  const savedWarn=console.warn;
  console.warn=()=>{throw Error('synthetic logging sink unavailable');};
  try{
   const proof=await state.verify(stageTicker);
   assert.equal(proof.ok,false);
   if(!proof.ok)assert.equal(proof.reason,'durable_fee_current_market_unverified');
   assert.equal(getFeeFailureDiagnostics(proof)?.httpStatus,404);
   assert.equal(getFeeFailureDiagnostics(proof)?.endpoint,'event_fee_changes');
  }finally{console.warn=savedWarn;}
 },{status:path=>path===stageEventFees?404:200});
});
