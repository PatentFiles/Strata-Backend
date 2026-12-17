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
