import test from 'node:test';import assert from 'node:assert/strict';import {mkdtempSync,writeFileSync,rmSync} from 'node:fs';import {tmpdir} from 'node:os';import {join} from 'node:path';
import {FinalMinuteReplay} from './engine';import {parsePlan,digest,type Event} from './contract';import {DualReferences} from './references';import {replayCapture} from './journal';
import {capture,plan,START,CLOSE,TICKER,ref,book,fee} from './fixtures';
const run=(f:ReturnType<typeof capture>)=>{const e=new FinalMinuteReplay(f.p);for(const row of f.events)e.push(row);return e.finish();};
test('same-market comparison uses unchanged Champion classifier, counts displacements and never exits early',()=>{
 const r=run(capture());assert.equal(r.coverage[0]?.eligible,true,JSON.stringify(r.coverage));assert.equal(r.lanes.length,18);
 for(const c of r.comparisons){assert.equal(c.eligibleMarkets,1);assert.equal(c.displacedChampionTrades.length,1);assert.equal(BigInt(c.incrementalAfterFeeMicros),BigInt(c.combinedNetMicros)-BigInt(c.championNetMicros));}
 for(const l of r.lanes){assert.equal(l.trades.length,1,JSON.stringify(l));const t=l.trades[0]!;assert.ok(t.quantityHundredths>0&&BigInt(t.costMicros)<=15000000n);assert.equal(t.modeledFill,true);assert.ok(t.payoutMicros!==null);assert.equal(BigInt(t.netMicros!),BigInt(t.payoutMicros!)-BigInt(t.costMicros));if(l.variant==='COMBINED')assert.equal(t.origin,'FINAL_30S');}
 assert.equal(r.executionAuthority,'NONE');assert.equal(r.qualifyingCapture,false,'synthetic fixtures are not empirical proof');assert.equal(r.profitabilityEstablished,false);
});
test('matched shadow additions are report-only and no common evidence means UNSCORED',()=>{
 const price=(at:number)=>CLOSE-at>27000?50002:CLOSE-at>26000?49999:50001;
 const r=run(capture({price}));assert.equal(r.ordersSubmitted,0);
 for(const c of r.comparisons){
  assert.equal(c.comparisonStatus,'SCORED');
  assert.deepEqual(c.addedMarkets,[TICKER]);
  assert.deepEqual(c.shadowHandoffs,[{kind:'CHAMPION_PLUS_SHADOW_HANDOFF_V1',source:'FINAL_30S',destination:'CHAMPION_AUDIT',market:TICKER,side:'yes',
    qualifiedAtMs:CLOSE-26000+5,executionAuthority:'NONE',delivery:'REPORT_ONLY'}]);
 }
 for(const c of run(capture()).comparisons)assert.deepEqual(c.shadowHandoffs,[]);
 const missing=run(capture({price,alter:e=>e.kind==='FEE'&&e.payload.mode==='DURABLE'?null:e}));
 for(const c of missing.comparisons){assert.equal(c.comparisonStatus,'UNSCORED');assert.deepEqual(c.shadowHandoffs,[]);}
});
test('after-fee edge attributes late additions and overlap separately, never scoring missing data',()=>{
 const addition=(at:number)=>CLOSE-at>27000?50002:CLOSE-at>26000?49999:50001;
 for(const result of [run(capture({price:addition})),run(capture())]){
  for(const c of result.comparisons){
   const e=c.afterFeeEvidence!;assert.ok(e);
   const p=e.plusBreakdown;
   assert.equal(BigInt(p.plusOnly.deltaMicros)+BigInt(p.championOnly.deltaMicros)+BigInt(p.bothFilled.deltaMicros),BigInt(c.incrementalAfterFeeMicros));
   assert.equal(e.finalOnlyVersusChampionMicros,String(BigInt(c.finalOnlyNetMicros)-BigInt(c.championNetMicros)));
   assert.equal(p.plusOnly.marketCount,c.shadowHandoffs.length);
  }
 }
 for(const c of run(capture({price:addition,alter:e=>e.kind==='FEE'&&e.payload.mode==='DURABLE'?null:e})).comparisons){
  assert.equal(c.comparisonStatus,'UNSCORED');assert.equal(c.afterFeeEvidence,null);
 }
});
test('Champion keeps tie priority, with one entry per market and no delayed replacement',()=>{
 const r=run(capture({price:at=>CLOSE-at>26000?50002:CLOSE-at>25000?49990:50010}));
 assert.ok(r.signals.some(s=>s.champion&&s.final30));
 for(const l of r.lanes.filter(l=>l.variant==='COMBINED'))assert.equal(l.trades[0]?.origin,'CHAMPION');
 for(const l of r.lanes)assert.ok(l.trades.length<=1);
});
test('no final entry before last thirty seconds or after close, no quote-only retrigger',()=>{
 const r=run(capture({price:at=>CLOSE-at>120000?50002:CLOSE-at>119000?49999:50001}));
 for(const l of r.lanes.filter(l=>l.variant==='FINAL_30S'))assert.equal(l.trades.length,0);
 for(const s of r.signals.filter(s=>s.final30))assert.ok(CLOSE-s.at<=30000&&s.at<CLOSE);
});
test('NO outcomes lose the actual bounded purchase cost, with no invented payout',()=>{
 const r=run(capture({result:'no'}));for(const l of r.lanes){assert.equal(l.trades.length,1);const t=l.trades[0]!;assert.equal(t.payoutMicros,t.side==='no'?String(BigInt(t.quantityHundredths)*10000n):'0');assert.equal(BigInt(t.netMicros!),BigInt(t.payoutMicros!)-BigInt(t.costMicros));}
});
test('dispatch cannot reuse disappeared decision-time depth or buy above the original price',()=>{
 const r=run(capture({p:plan({latencyMs:[1000]}),bookEveryTick:true,bookPrice:at=>({yes:'0.4900',no:CLOSE-at<26000&&CLOSE-at>=24000?'0.4000':'0.5000'})}));
 for(const l of r.lanes.filter(l=>l.variant==='FINAL_30S')){
  assert.ok(!l.trades.some(t=>t.decisionAt===CLOSE-26000+5));assert.ok((l.refusals.ZERO_SUPPORTED_FILL??0)>0);
 }
});
test('unsupported zero depth cannot become a filled trade',()=>{
 const r=run(capture({quantity:'0.01'}));for(const l of r.lanes)assert.equal(l.trades.length,0);
});
for(const channel of ['cfbenchmarks_value','cfbenchmarks_value_5hz'])test('missing '+channel+' cannot be silently replaced',()=>{
 const r=run(capture({alter:e=>e.kind==='REFERENCE'&&e.payload.channel===channel?null:e}));assert.equal(r.coverage[0]!.eligible,false);
 for(const l of r.lanes.filter(l=>l.variant==='FINAL_30S'))assert.equal(l.trades.length,0);
});
test('a gap resets reference continuity and excludes the common market, not just the loser',()=>{
 const r=run(capture({alter:e=>{if(e.kind==='REFERENCE'&&e.payload.channel==='cfbenchmarks_value_5hz'&&e.availableAtMs===CLOSE-40000+5)(e.payload.frame as any).seq+=20;return e;}}));
 assert.equal(r.coverage[0]!.eligible,false);assert.ok(r.gaps.length>0);for(const c of r.comparisons){assert.equal(c.eligibleMarkets,0);assert.equal(c.incrementalAfterFeeMicros,'0');}
});
test('determined is not final settlement and never closes a position',()=>{
 const r=run(capture({alter:e=>{if(e.kind==='MARKET'&&(e.payload.market as any).status==='finalized')(e.payload.market as any).status='determined';return e;}}));
 assert.equal(r.coverage[0]!.eligible,false);for(const l of r.lanes)for(const t of l.trades)assert.equal(t.netMicros,null);
});
test('missing fee mode excludes all comparisons and never creates free trading',()=>{
 const r=run(capture({alter:e=>e.kind==='FEE'&&e.payload.mode==='DURABLE'?null:e}));assert.equal(r.coverage[0]!.eligible,false);
 for(const l of r.lanes.filter(l=>l.mode==='DURABLE'))assert.equal(l.trades.length,0);
});
test('original exact market strike changes invalidate the market',()=>{
 const r=run(capture({alter:e=>{if(e.kind==='MARKET'&&e.availableAtMs>=CLOSE-30000)(e.payload.market as any).floor_strike=50001;return e;}}));
 assert.equal(r.coverage[0]!.eligible,false);assert.ok(r.coverage[0]!.reasons.includes('OFFICIAL_MARKET_IDENTITY_CHANGED'));
});
for(const change of [{stakeMicros:'16000000'},{finalWindowMs:60000},{captureStartMs:START+1},{datasetKind:'LIVE'},{feeModes:[]},{latencyMs:[250,250]},{liquidityHaircutPpm:1000001}])
 test('invalid preregistration rejected '+JSON.stringify(change),()=>assert.throws(()=>parsePlan({...plan(),...change})));
test('future, repeated, missing, mixed-index and spoofed feed data reset rather than authorize',()=>{
 for(const change of ['future','duplicate','index','price']){
  const r=new DualReferences();const event=(t:number,seq:number):Event=>({schemaVersion:1,seq,kind:'REFERENCE',availableAtMs:t+5,receivedAtMs:t+5,monotonicNs:'1',payload:ref('cfbenchmarks_value_5hz',t,50000,seq)});
  r.push(event(START,1));r.push(event(START+200,2));const e=event(START+400,3),f=e.payload.frame as any;
  if(change==='future')f.msg.source_ts_ms=START+100000;if(change==='duplicate')f.seq=2;if(change==='index')f.msg.index_id='ETHUSD_RTI';if(change==='price')f.msg.value_usd='60000';
  assert.ok(r.push(e).gap);assert.equal(r.fast,null);
 }
});
test('capture byte digest, sequence, truncation and input/output identity are enforced',async()=>{
 const tmp=mkdtempSync(join(tmpdir(),'strata-final-minute-'));try{
  const f=capture(),p=join(tmp,'plan.json'),c=join(tmp,'capture.ndjson');writeFileSync(p,JSON.stringify(f.p));writeFileSync(c,f.text);
  const result=await replayCapture(p,c);assert.equal(result.journalIntegrityVerified,true);assert.equal(result.coverage[0]!.eligible,true);
  writeFileSync(c,f.text.slice(0,-4));await assert.rejects(replayCapture(p,c));
  writeFileSync(c,f.text.replace('50002.00000000','50003.00000000'));await assert.rejects(replayCapture(p,c),/DIGEST/);
  const e=new FinalMinuteReplay(f.p);assert.throws(()=>e.push({...f.events[0]!,seq:2}),/SEQUENCE/);
 }finally{rmSync(tmp,{recursive:true,force:true});}
});

test('fees are required even in a quiet market with no opportunities',()=>{
 const r=run(capture({price:()=>50002,alter:e=>e.kind==='FEE'?null:e}));assert.equal(r.coverage[0]!.eligible,false);assert.ok(r.coverage[0]!.reasons.includes('FEE_COVERAGE_MISSING_REVIEWED'));
});
test('an independently restored feed does not retroactively repair its missing window',()=>{
 const r=run(capture({alter:e=>e.kind==='REFERENCE'&&e.payload.channel==='cfbenchmarks_value'&&e.availableAtMs>=CLOSE-45000&&e.availableAtMs<=CLOSE-43000?null:e}));
 assert.equal(r.coverage[0]!.eligible,false);assert.ok(r.coverage[0]!.reasons.includes('RUNNING_AVERAGE_COVERAGE_MISSING'));
 assert.ok(r.metrics.fastFrames>4000);for(const c of r.comparisons)assert.equal(c.eligibleMarkets,0);
});
test('a book sequence gap cannot be filled by subsequent deltas without a new WS snapshot',()=>{
 const r=run(capture({alter:e=>{if(e.kind==='WS'&&e.availableAtMs>=CLOSE-28000&&e.availableAtMs<CLOSE-24000){const f=e.payload.frame as any;f.type='orderbook_delta';f.seq+=4;f.msg={market_ticker:TICKER,clock:f.msg.clock,ts_ms:e.availableAtMs-5,side:'no',price_dollars:'0.5000',delta_fp:'1.00'};}return e;}}));
 assert.equal(r.coverage[0]!.eligible,false);assert.ok(r.gaps.some(g=>g.reason.includes('SEQUENCE')||g.reason.includes('SNAPSHOT')));
});
test('partial fills consume the market slot and never refill on a later snapshot',()=>{
 const r=run(capture({p:plan({latencyMs:[1000]}),bookEveryTick:true,alter:e=>{if(e.kind==='WS'&&e.availableAtMs>=CLOSE-26500&&e.availableAtMs<CLOSE-24000)(e.payload.frame as any).msg.no_dollars_fp=[['0.5000','3.50']];return e;}}));
 for(const l of r.lanes.filter(l=>l.variant==='FINAL_30S')){assert.equal(l.trades.length,1);assert.ok(l.trades[0]!.quantityHundredths>0&&l.trades[0]!.quantityHundredths<200);assert.equal(l.attempts[TICKER],1);}
});
test('a fee change while a decision is pending cannot become a free or cheaper fill',()=>{
 const r=run(capture({p:plan({latencyMs:[1000]}),bookEveryTick:true,alter:e=>{
  if(e.kind==='REFERENCE'&&e.payload.channel==='cfbenchmarks_value_5hz'&&e.availableAtMs===CLOSE-25800+5)
   return {...e,kind:'FEE',payload:fee(e.availableAtMs,'REVIEWED',{entryRatePpm:100000})};return e;
 }}));
 assert.equal(r.coverage[0]!.eligible,false,'missing fast tick or changed fees is not a complete matched market');
 const lane=r.lanes.find(l=>l.mode==='REVIEWED'&&l.variant==='FINAL_30S')!;assert.ok(!lane.trades.some(t=>t.decisionAt===CLOSE-26000+5));
});
test('final-minute window metadata cannot import a future or fabricated running average',()=>{
 const r=run(capture({alter:e=>{if(e.kind==='REFERENCE'&&e.payload.channel==='cfbenchmarks_value'&&e.availableAtMs>CLOSE-50000){const w=(e.payload.frame as any).msg.last_60s_windowed_average_15min;if(w)w.value='99999.00000000';}return e;}}));
 assert.equal(r.coverage[0]!.eligible,false);assert.ok(r.gaps.some(x=>x.reason==='RUNNING_WINDOW_MEAN_MISMATCH'));
 for(const l of r.lanes.filter(l=>l.variant==='FINAL_30S'))assert.equal(l.trades.length,0);
});
test('simultaneous closing tick is not an entry or a settlement payout source',()=>{
 const r=run(capture({price:at=>at<CLOSE?49999:50010,alter:e=>e.kind==='MARKET'&&(e.payload.market as any).status==='finalized'?null:e}));
 assert.equal(r.coverage[0]!.eligible,false);assert.equal(r.signals.length,0);for(const l of r.lanes)assert.equal(l.trades.length,0);
});
test('the empirical report refuses synthetic fee provenance, not just mislabeled profit text',()=>{
 const f=capture({p:plan({datasetKind:'EMPIRICAL'})});assert.throws(()=>run(f),/SYNTHETIC_FEES/);
});
test('loopback DB, HTTP, fetch and WebSocket are unavailable in offline replay',async()=>{
 await assert.rejects(async()=>{await fetch('https://external-api.kalshi.com/trade-api/v2/portfolio/orders');},/OFFLINE_REPLAY_NETWORK_DENIED/);
 const net=await import('node:net');assert.throws(()=>net.connect(5432,'127.0.0.1'),/OFFLINE_REPLAY_NETWORK_DENIED/);
});

test('non-tradable or already determined market cannot produce a modeled entry',()=>{
 for(const status of ['closed','determined','suspended']){
  const r=run(capture({alter:e=>{if(e.kind==='MARKET'&&e.availableAtMs<CLOSE)(e.payload.market as any).status=status;return e;}}));
  for(const lane of r.lanes)assert.equal(lane.trades.length,0);
 }
});
test('suspension during latency invalidates the pending modeled order',()=>{
 const r=run(capture({p:plan({latencyMs:[1000]}),alter:e=>{
  if(e.kind==='REFERENCE'&&e.payload.channel==='cfbenchmarks_value_5hz'&&e.availableAtMs===CLOSE-25800+5)
   return {...e,kind:'MARKET',payload:{source:'KALSHI_EXACT_MARKET',market:{ticker:TICKER,market_type:'binary',open_time:new Date(START).toISOString(),close_time:new Date(CLOSE).toISOString(),floor_strike:50000,status:'suspended',result:null}}};return e;
 }}));
 for(const lane of r.lanes.filter(l=>l.variant==='FINAL_30S'))assert.ok(!lane.trades.some(t=>t.decisionAt===CLOSE-26000+5));
});

test('latest 5Hz crossing and valid running average do not wait for a lagging 1Hz spot tick',()=>{
 const refs=new DualReferences();let slowSeq=0,fastSeq=0,total=0;
 const send=(payload:Record<string,unknown>,at:number)=>refs.push({schemaVersion:1,seq:1,kind:'REFERENCE',availableAtMs:at+5,receivedAtMs:at+5,monotonicNs:'1',payload});
 for(let n=0;n<=35;n++){
  const at=CLOSE-61000+n*1000,price=n===35?49999:50010;
  const count=Math.max(0,n-1);if(count>0)total+=price;
  send(ref('cfbenchmarks_value',at,price,++slowSeq,count?{sum:total,count}:undefined),at);
  send(ref('cfbenchmarks_value_5hz',at,price,++fastSeq),at);
 }
 const crossing=CLOSE-25800;send(ref('cfbenchmarks_value_5hz',crossing,50001,++fastSeq),crossing);
 assert.ok(refs.window);assert.equal(refs.slow?.price,49999);assert.equal(refs.fast?.price,50001);
 assert.equal(refs.finalAgreement(CLOSE,50000,'yes',crossing+5),true);
 assert.equal(refs.finalAgreement(CLOSE,50000,'no',crossing+5),false);
});

test('official active-market empty result normalizes narrowly without changing modeled entries',()=>{
 const baseline=run(capture());const observedFormat=run(capture({alter:e=>{if(e.kind==='MARKET'&&(e.payload.market as any).status==='active')(e.payload.market as any).result='';return e;}}));
 assert.deepEqual(observedFormat.comparisons,baseline.comparisons);assert.equal(observedFormat.coverage[0]!.eligible,true);
});
test('unknown or absent result content is not silently treated as unresolved',()=>{
 for(const value of [undefined,'pending',{},'YES']){
  const r=run(capture({alter:e=>{if(e.kind==='MARKET'&&(e.payload.market as any).status==='active'){if(value===undefined)delete (e.payload.market as any).result;else (e.payload.market as any).result=value;}return e;}}));
  for(const lane of r.lanes)assert.equal(lane.trades.length,0);
 }
});

test('temporary missing final-minute average cannot masquerade as a qualifying no-trade interval',()=>{
 const r=run(capture({alter:e=>{if(e.kind==='REFERENCE'&&e.payload.channel==='cfbenchmarks_value'&&e.availableAtMs>=CLOSE-30000&&e.availableAtMs<CLOSE-23000)
  delete (e.payload.frame as any).msg.last_60s_windowed_average_15min;return e;}}));
 assert.equal(r.coverage[0]!.eligible,false);assert.ok(r.coverage[0]!.reasons.includes('FINAL_MINUTE_REFERENCE_EVIDENCE_MISSING'));
 for(const c of r.comparisons){assert.equal(c.eligibleMarkets,0);assert.equal(c.incrementalAfterFeeMicros,'0');}
});
test('missing running-average field before the entry window is not a false loss of final-window coverage',()=>{
 const r=run(capture({alter:e=>{if(e.kind==='REFERENCE'&&e.payload.channel==='cfbenchmarks_value'&&e.availableAtMs>=CLOSE-50000&&e.availableAtMs<CLOSE-40000)
  delete (e.payload.frame as any).msg.last_60s_windowed_average_15min;return e;}}));
 assert.equal(r.coverage[0]!.eligible,true,JSON.stringify(r.coverage));
});
test('unknown or missing outcome metadata cannot qualify a zero-trade comparison',()=>{
 for(const value of [undefined,'unrecognized',{},'YES']){
  const r=run(capture({alter:e=>{if(e.kind==='MARKET'&&(e.payload.market as any).status==='active'){
   if(value===undefined)delete (e.payload.market as any).result;else (e.payload.market as any).result=value;}return e;}}));
  assert.equal(r.coverage[0]!.eligible,false);assert.ok(r.coverage[0]!.reasons.includes('OFFICIAL_MARKET_OUTCOME_INVALID'));
  for(const c of r.comparisons)assert.equal(c.eligibleMarkets,0);
 }
});
test('unknown market status is incomplete evidence while a known suspension is a valid no-entry interval',()=>{
 for(const [status,expected] of [['provider_new_state',false],['suspended',true]] as const){
  const r=run(capture({alter:e=>{if(e.kind==='MARKET'&&e.availableAtMs<CLOSE)(e.payload.market as any).status=status;return e;}}));
  assert.equal(r.coverage[0]!.eligible,expected,JSON.stringify(r.coverage));for(const lane of r.lanes)assert.equal(lane.trades.length,0);
 }
});
test('valid disagreement is measured abstention, not missing evidence',()=>{
 const r=run(capture({price:()=>49998}));assert.equal(r.coverage[0]!.eligible,true,JSON.stringify(r.coverage));
 for(const lane of r.lanes)assert.equal(lane.trades.length,0);for(const c of r.comparisons)assert.equal(c.eligibleMarkets,1);
});

test('dispatch uses the original BRTI timestamp through exactly 3000ms, independently of book and fee refresh',()=>{
 const f=capture({p:plan({latencyMs:[2994,2995,2996]}),price:at=>at<START+328000?50005:49985.6});
 const r=run(f);
 for(const lane of r.lanes.filter(l=>l.variant==='CHAMPION')){
  const late=lane.latencyMs===2996; // source arrives five milliseconds after provider
  assert.equal(lane.trades.length,late?0:1,lane.id);
  if(late)assert.equal(lane.refusals.DISPATCH_EVIDENCE_EXPIRED,1);
 }
});

test('SCOUT $11 requires preregistration, both fee modes and unchanged original journal',()=>{
 const p=plan({scoutChallengerUsd:11});
 for(const delta of [{scoutChallengerUsd:null},{scoutChallengerUsd:10},{feeModes:['DURABLE']}])
  assert.throws(()=>parsePlan({...p,...delta}),/PLAN_SCOUT_COMPARISON_INVALID/);
 const engine=new FinalMinuteReplay(p);
 assert.throws(()=>engine.push(capture().events[0]),/CAPTURE_PLAN_BINDING_INVALID/);
});
test('SCOUT $11 changes only the lower boundary, retains class caps and refuses delayed confirmations on either side',()=>{
 for(const side of ['yes','no'] as const){
  for(const [diff,ask,base,eleven] of [[7.99,52,false,false],[8,52,true,false],[10.99,52,true,false],[11,52,true,true],
   [14.4,52,true,true],[15,52,true,true],[15.01,52,false,false],[19.99,52,false,false],[20,53,true,true],[20,54,false,false],[11,53,false,false]] as const){
   const p=plan({scoutChallengerUsd:11,latencyMs:[250]});
   const other=(1-ask/100).toFixed(4),s=side==='yes'?1:-1;
   const r=run(capture({p,price:at=>at<START+328000?50000-5*s:at<START+333000?50000+diff*s:50000+25*s,
    bookPrice:()=>side==='yes'?{yes:'0.4600',no:other}:{yes:other,no:'0.4600'}}));
   for(const l of r.lanes){
    const expected=l.variant==='FINAL_30S'?false:l.variant.endsWith('_11')?eleven:base;
    assert.equal(l.trades.length,+expected,[side,diff,ask,l.id].join('/'));
    if(expected){assert.equal(l.trades[0]!.side,side);assert.ok(BigInt(l.trades[0]!.costMicros)<=15000000n);}
   }
   for(const c of r.comparisons){
    assert.equal(c.scout11?.core.changes.length,+(base!==eleven));
    assert.equal(c.scout11?.combined.changes.length,+(base!==eleven));
    if(base===eleven)assert.equal(c.scout11?.core.deltaFrom8Micros,'0');
   }
   assert.equal(r.qualifyingCapture,false);assert.equal(r.ordersSubmitted,0);
  }
 }
});
test('synthetic in-band NO SCOUT still takes the slot before an eligible opposing final cross in both fee modes',()=>{
 const p=plan({scoutChallengerUsd:11}),r=run(capture({p,
  price:at=>at<START+328000?50005:at<CLOSE-56000?49985.6:at<CLOSE-27000?50005:at<CLOSE-26000?49999:50001,
  bookPrice:()=>({yes:'0.4800',no:'0.5000'}),result:'yes'}));
 assert.equal(r.coverage[0]!.eligible,true);assert.equal(r.lanes.length,30);
 assert.ok(r.signals.some(s=>s.final30&&s.side==='yes'));
 for(const l of r.lanes.filter(l=>l.variant!=='FINAL_30S')){
  assert.equal(l.trades.length,1);const t=l.trades[0]!;
  assert.equal(t.side,'no');assert.equal(t.entryPriceTick,5200);assert.equal(t.decisionAt,START+328005);
  assert.equal(t.origin,'CHAMPION');assert.ok(BigInt(t.netMicros!)<0n);
 }
 for(const c of r.comparisons)assert.equal(c.scout11?.combined.deltaFrom8Micros,'0');
});
test('SCOUT $11 keeps independent final-lane eligibility and displaced capital, never scores missing dual evidence',()=>{
 const p=plan({scoutChallengerUsd:11}),price=(at:number)=>at<START+328000?50005:at<CLOSE-56000?49990:at<CLOSE-27000?50005:at<CLOSE-26000?49999:50001;
 const r=run(capture({p,price}));
 for(const c of r.comparisons){
  assert.equal(c.scout11?.core.after,0);assert.equal(c.scout11?.combined.after,1);
  const change=c.scout11!.combined.changes[0]!;
  assert.equal(change.baseline?.side,'no');assert.equal(change.challenger?.side,'yes');assert.equal(change.challenger?.origin,'FINAL_30S');
 }
 const missing=run(capture({p,price,alter:e=>e.kind==='FEE'&&e.payload.mode==='REVIEWED'?null:e}));
 for(const c of missing.comparisons){assert.equal(c.eligibleMarkets,0);assert.equal(c.scout11?.combined.changes.length,0);}
 assert.ok(missing.coverage[0]?.reasons.includes('FEE_COVERAGE_MISSING_REVIEWED'));
});

test('sealed SCOUT $11 replay binds the study flag to the exact plan and whole journal',async()=>{
 const tmp=mkdtempSync(join(tmpdir(),'strata-scout-11-'));
 try{
  const f=capture({p:plan({scoutChallengerUsd:11})}),p=join(tmp,'plan.json'),journal=join(tmp,'capture.ndjson');
  writeFileSync(p,JSON.stringify(f.p));writeFileSync(journal,f.text);
  const r=await replayCapture(p,journal);
  assert.equal(r.journalIntegrityVerified,true);assert.equal(r.lanes.length,30);
  for(const comparison of r.comparisons)assert.ok(comparison.scout11);
  assert.equal(r.qualifyingCapture,false);assert.equal(r.ordersSubmitted,0);
  writeFileSync(p,JSON.stringify(plan()));
  await assert.rejects(replayCapture(p,journal),/CAPTURE_PLAN_BINDING_INVALID/);
 }finally{rmSync(tmp,{recursive:true,force:true});}
});

test('first fee pair arriving after the first tradable decision never qualifies a whole window',()=>{
 const r=run(capture({alter:e=>e.kind==='FEE'&&e.availableAtMs<START+1000?null:e}));
 assert.equal(r.coverage[0]!.eligible,false);
 assert.ok(r.coverage[0]!.reasons.includes('MATCHED_FEE_BATCH_UNAVAILABLE'));
 for(const c of r.comparisons)assert.equal(c.eligibleMarkets,0);
});
test('fresh same-ticker receipts from different snapshots do not qualify or simulate orders',()=>{
 const r=run(capture({alter:e=>e.kind==='FEE'&&e.payload.mode==='DURABLE'?
   {...e,payload:fee(e.availableAtMs,'DURABLE',{apiEvidenceDigest:'d'.repeat(64)})}:e}));
 assert.ok(r.coverage[0]!.reasons.includes('MATCHED_FEE_BATCH_UNAVAILABLE'));
 for(const lane of r.lanes)assert.equal(lane.trades.length,0);
});

test('invalid active strike does not refresh or authorize a prior canonical strike',()=>{
 const r=run(capture({alter:e=>{if(e.kind==='MARKET'&&e.availableAtMs>=CLOSE-40000&&e.availableAtMs<CLOSE)delete (e.payload.market as any).floor_strike;return e;}}));
 assert.equal(r.coverage[0]!.eligible,false);assert.ok(r.coverage[0]!.reasons.includes('OFFICIAL_ACTIVE_STRIKE_INVALID'));
 assert.ok(!r.signals.some(s=>s.at>=CLOSE-35000));for(const l of r.lanes)assert.equal(l.trades.length,0);
});

test('invalid strike after a modeled decision cancels pending dispatch before recovery',()=>{
 const r=run(capture({p:plan({latencyMs:[1000]}),bookEveryTick:true,alter:e=>{
  if(e.kind==='REFERENCE'&&e.payload.channel==='cfbenchmarks_value_5hz'&&e.availableAtMs===CLOSE-25800+5)
   return {...e,kind:'MARKET',payload:{source:'KALSHI_EXACT_MARKET',market:{ticker:TICKER,open_time:new Date(START).toISOString(),
    close_time:new Date(CLOSE).toISOString(),market_type:'binary',status:'open',result:''}}};return e;
 }}));
 assert.ok(r.coverage[0]!.reasons.includes('OFFICIAL_ACTIVE_STRIKE_INVALID'));
 const lane=r.lanes.find(l=>l.mode==='REVIEWED'&&l.variant==='FINAL_30S')!;assert.ok(!lane.trades.some(t=>t.decisionAt===CLOSE-26000+5));
 assert.ok((lane.refusals.GAP_DURING_PENDING_DECISION??0)>0);
});

const EVENT_TICKER='KXBTC15M-SYNTHETIC';
function addLifecycle(f:ReturnType<typeof capture>,at:number,payload:Event['payload']){
 const i=f.events.findIndex(e=>e.availableAtMs>=at),ref=f.events[i]!;
 f.events.splice(i,0,{...ref,kind:'FEE_LIFECYCLE',availableAtMs:at,receivedAtMs:at,
  monotonicNs:String(BigInt(at-(START-10000))*1000000n),payload});
 f.events.forEach((v,idx)=>v.seq=idx+1);f.events.at(-1)!.payload.eventCount=f.events.length-1;
 return f;
}
test('official fee override invalidates pending exact-market dispatch; neither old receipts nor one fresh mode can fill',()=>{
 const at=CLOSE-25500, f=capture({p:plan({latencyMs:[1000]}),bookEveryTick:true,alter:e=>{
  if(e.kind==='MARKET')(e.payload.market as any).event_ticker=EVENT_TICKER;
  if(e.kind==='FEE'&&e.availableAtMs>at&&e.payload.mode==='REVIEWED')e.payload=fee(e.availableAtMs,'REVIEWED',{receiptId:'replacement-reviewed'});
  return e;
 }});
 const r=run(addLifecycle(f,at,{action:'OVERRIDE',eventTicker:EVENT_TICKER}));
 assert.equal(r.coverage[0]!.eligible,false);
 assert.ok(r.coverage[0]!.reasons.includes('FEE_COVERAGE_MISSING_DURABLE'));
 for(const l of r.lanes){assert.equal(l.trades.length,0);if(l.variant==='FINAL_30S')assert.equal(l.refusals.DISPATCH_FEE_OVERRIDE_INVALIDATED,1);}
});
test('replacement fee pair permits later evaluation but cannot restore a market with a missing decision interval',()=>{
 const at=CLOSE-27001, f=capture({alter:e=>{
  if(e.kind==='MARKET')(e.payload.market as any).event_ticker=EVENT_TICKER;
  if(e.kind==='FEE'&&e.availableAtMs>=CLOSE-25000)e.payload=fee(e.availableAtMs,String(e.payload.mode),{receiptId:'replacement-'+e.payload.mode});
  return e;
 }});
 const r=run(addLifecycle(f,at,{action:'OVERRIDE',eventTicker:EVENT_TICKER}));
 assert.ok(r.lanes.some(l=>l.trades.some(t=>t.decisionAt>=CLOSE-25000)));
 assert.ok(r.coverage[0]!.reasons.includes('MATCHED_FEE_BATCH_UNAVAILABLE'));
 assert.equal(r.coverage[0]!.eligible,false);
});
test('unrelated event override does not affect matched ticker receipts; a lifecycle gap invalidates both',()=>{
 const make=()=>capture({alter:e=>{if(e.kind==='MARKET')(e.payload.market as any).event_ticker=EVENT_TICKER;return e;}});
 const at=CLOSE-50000;
 const unaffected=run(addLifecycle(make(),at,{action:'OVERRIDE',eventTicker:'KXBTC15M-OTHER'}));
 assert.equal(unaffected.coverage[0]!.eligible,true);
 const affected=run(addLifecycle(make(),at,{action:'GAP'}));
 assert.equal(affected.coverage[0]!.eligible,false);
 assert.ok(affected.coverage[0]!.reasons.includes('FEE_LIFECYCLE_CONTINUITY_UNPROVEN'));
 for(const l of affected.lanes)assert.equal(l.trades.length,0);
});


for(const variant of ['delayed','expired','override','wrong-digest'] as const)
test('fee rotation while a decision is pending: '+variant,()=>{
 const at=CLOSE-26000+5,due=at+250,batch=due-40;
 const f=capture({p:plan({latencyMs:[250]}),bookEveryTick:true,alter:e=>{
   if(e.kind==='MARKET')(e.payload.market as any).event_ticker=EVENT_TICKER;
   if(variant==='expired'&&e.kind==='FEE'&&e.availableAtMs===at)e.payload=fee(at,String(e.payload.mode),{validUntilMs:due});
   return e;
 }});
 const add=(mode:string,when:number,d:string)=>{
  const i=f.events.findIndex(e=>e.availableAtMs>=when);
  f.events.splice(i,0,{...f.events[i]!,kind:'FEE',availableAtMs:when,receivedAtMs:when,
   monotonicNs:String(BigInt(when-(START-10000))*1000000n),
   payload:fee(when,mode,{receiptId:'rotate-'+mode,marketVerifiedAtMs:batch,apiEvidenceDigest:d.repeat(64)})});
 };
 add('REVIEWED',due-30,'e');
 add('DURABLE',due+40,variant==='wrong-digest'?'f':'e');
 f.events.forEach((e,i)=>e.seq=i+1);f.events.at(-1)!.payload.eventCount=f.events.length-1;
 if(variant==='override')addLifecycle(f,due-10,{action:'OVERRIDE',eventTicker:EVENT_TICKER});
 const r=run(f), expected=variant==='delayed'||variant==='wrong-digest';
 assert.equal(r.ordersSubmitted,0);
 for(const l of r.lanes.filter(l=>l.variant==='FINAL_30S')){
   assert.equal(l.trades.some(t=>t.decisionAt===at),expected,JSON.stringify(l));
   if(!expected)assert.equal(l.refusals[variant==='override'?'DISPATCH_FEE_OVERRIDE_INVALIDATED':'DISPATCH_FEE_CHANGED_OR_STALE'],1);
 }
});
