import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {MatchedReplay} from './engine';
import {replayJournal} from './journal';
import {OPEN,MARKET,Fixture} from './fixtures.test-support';
import {canonical} from './schema';
const replay=(f:Fixture)=>{const r=new MatchedReplay(f.exp);for(const e of f.events)r.push(e);return r.finish({journalIntegrityVerified:true});};
function complete(values:number[],options:{latencyMs?:number[];oneSidedExit?:boolean;missingFees?:boolean;missingTick?:number}={}){
 const f=new Fixture(options.latencyMs?{latencyMs:options.latencyMs}:{}).head();
 for(let i=0;i<900;i++){
  if(i===options.missingTick)continue;
  const buffer=values[i]??values.at(-1)!;
  if(options.missingFees){const at=OPEN+i*1000;f.market(at);f.book(at);f.btc(at+1,buffer);}
  else f.cycle(i,buffer,options.oneSidedExit&&i>=3?{no_dollars_fp:[]}:{});
 }
 return f.end();
}
const lane=(r:ReturnType<typeof replay>,variant='RETAIN_ALL',mode='REVIEWED',latency=0)=>r.lanes.find(x=>x.variant===variant&&x.feeMode===mode&&x.latencyMs===latency)!;
const row=(r:ReturnType<typeof replay>,variant='RETAIN_ALL',mode='REVIEWED',latency=0)=>lane(r,variant,mode,latency).markets.find(x=>x.market===MARKET)!;
test('persistence replay rejects one-tick reversals and prices sustained moves at the later book',()=>{
 const reversal=replay(complete([-1,3,10,-2]));
 const continuation=replay(complete([-1,3,10,11,-2]));
 for(const mode of ['REVIEWED','DURABLE']){
  const filtered=row(reversal,'PERSISTENT_DELAYED',mode);
  assert.equal(filtered.entryHundredths,0);
  assert.equal(row(reversal,'RETAIN_ALL',mode).entryHundredths,900);
  const confirmed=row(continuation,'PERSISTENT_DELAYED',mode);
  assert.equal(confirmed.entryHundredths,900);assert.equal(confirmed.lane,'WARREN_DELAYED');
  assert.equal(confirmed.signalAtMs,OPEN+3001);
  assert.equal(continuation.liveRolloutEnabled,false);
 }
});
test('complete matched trajectory counts truly added market and after-cost loss, never profits from signal count',()=>{
 const r=replay(complete([-1,3,10,-2]));
 assert.equal(r.coverage[0]!.eligible,true);
 const candidate=row(r),base=row(r,'CHAMPION');
 assert.equal(candidate.lane,'WARREN_DELAYED');assert.equal(candidate.entryHundredths,900);
 assert.equal(candidate.exitHundredths,900);assert.equal(candidate.netCashDeltaMicros,'-720000');
 assert.equal(base.entryHundredths,0);
 const c=r.comparisons.find(x=>x.variant==='RETAIN_ALL'&&x.feeMode==='REVIEWED'&&x.split==='HOLDOUT')!;
 assert.equal(c.addedMarkets,1);assert.equal(c.displacedChampionMarkets,0);assert.equal(c.positiveModeledDelta,false);
 assert.equal(r.executionAuthority,'NONE');assert.equal(r.liveRolloutEnabled,false);
 assert.ok(r.releaseBlocks.includes('SYNTHETIC_TEST_DATA_NOT_ECONOMIC_EVIDENCE'));
});
test('whole-market baseline labels a delayed entry that replaces a later Champion opportunity',()=>{
 const r=replay(complete([-1,3,10,-11]));
 assert.ok(row(r,'CHAMPION').entryHundredths>0);
 const c=r.comparisons.find(x=>x.variant==='RETAIN_ALL'&&x.feeMode==='REVIEWED'&&x.split==='HOLDOUT')!;
 assert.equal(c.addedMarkets,0);assert.equal(c.displacedChampionMarkets,1);
});
test('Champion priority and economic outcomes match both lanes on an immediate cross',()=>{
 const r=replay(complete([-1,10,-2]));
 assert.equal(row(r).lane,'C52_C53');assert.equal(row(r).netCashDeltaMicros,row(r,'CHAMPION').netCashDeltaMicros);
 assert.equal(row(r,'CLEAR_CONFIRM_ONLY').netCashDeltaMicros,row(r,'CHAMPION').netCashDeltaMicros);
 assert.equal(row(r,'RETAIN_ALL','DURABLE').netCashDeltaMicros,row(r).netCashDeltaMicros);
});
for(const size of ['0.50','0.00'])test(`latency models ${size==='0.00'?'zero':'fractional partial'} IOC fill instead of assuming full displayed execution`,()=>{
 const f=new Fixture({latencyMs:[250]}).head();f.cycle(0,-1);f.cycle(1,10);
 f.book(OPEN+1120,{no_dollars_fp:size==='0.00'?[]:[['0.4800',size]]});
 for(let i=2;i<900;i++)f.cycle(i,-2);
 const r=replay(f.end()),c=row(r,'CHAMPION','REVIEWED',250);
 assert.equal(c.entryHundredths,size==='0.00'?0:50);
 if(size==='0.00')assert.ok(c.zeroFillAttempts>0);else assert.ok(c.partialFillAttempts>0);
 assert.ok(BigInt(lane(r,'CHAMPION','REVIEWED',250).simulatedEndingCashMicros)>=0n);
});
test('a better book received at the wire timestamp cannot rescue an earlier zero-fill decision',()=>{
 const f=new Fixture({latencyMs:[250]}).head();f.cycle(0,-1);f.cycle(1,10);
 f.book(OPEN+1120,{no_dollars_fp:[]});f.book(OPEN+1251);
 for(let i=2;i<900;i++)f.cycle(i,-2);
 const r=replay(f.end());assert.equal(row(r,'CHAMPION','REVIEWED',250).entryHundredths,0);
});
test('held-side reduce-only simulation is not blocked by an empty opposite ladder',()=>{
 const r=replay(complete([-1,3,10,-2],{oneSidedExit:true}));
 assert.equal(row(r).exitHundredths,row(r).entryHundredths);assert.equal(lane(r).unresolvedPosition,null);
});
test('missing contemporaneous fees exclude the paired cohort instead of assuming zero costs',()=>{
 const r=replay(complete([-1,3,10,-2],{missingFees:true}));
 assert.equal(row(r).entryHundredths,0);
 assert.ok(row(r).excludedReasons.includes('ENTRY_FEE_EVIDENCE_MISSING_OR_STALE'));
 assert.equal(r.comparisons.find(c=>c.variant==='RETAIN_ALL'&&c.split==='HOLDOUT')!.commonEligibleMarkets,0);
});
test('broken journal sequence and excessive sampling gaps exclude their complete market',()=>{
 const f=complete([-1,3,10,-2]);
 const firstWs=f.events.find(e=>e.kind==='WS')!;
 const bad=structuredClone(f.events);bad.splice(bad.findIndex(e=>e.seq===firstWs.seq),1);
 const a=new MatchedReplay(f.exp);assert.throws(()=>{for(const e of bad)a.push(e);},/JOURNAL_SEQUENCE_GAP/);
 const g=new Fixture().head();g.cycle(0,-1);g.cycle(7,10);
 for(let i=8;i<900;i++)g.cycle(i,-2);
 const r=replay(g.end());assert.ok(r.coverage[0]!.reasons.includes('BTC_SAMPLING_GAP'));
 assert.equal(r.capture.btcSamplingGapsOverFiveSeconds,1);assert.equal(r.capture.maximumBtcReceiptGapMs,7000);
});
for(const status of ['determined','finalized'])test(`settlement ${status} ${status==='finalized'?'uses exact official result':'does not invent a fill or payout'}`,()=>{
 const f=new Fixture().head();
 for(let i=0;i<900;i++)f.cycle(i,i===0?-1:i===1?3:10+i/100);
 f.market(OPEN+901000,{status,result:'yes',settlement_ts:new Date(OPEN+901000).toISOString()});
 const r=replay(f.end(OPEN+902000)),c=row(r);
 assert.ok(c.entryHundredths>0);
 if(status==='finalized'){
  assert.equal(c.exitHundredths,c.entryHundredths);assert.ok(BigInt(c.netCashDeltaMicros!)>0n);
  assert.equal(c.reasons.OFFICIAL_FINALIZED_SETTLEMENT,1);
 }else{
  assert.equal(c.netCashDeltaMicros,null);assert.ok(c.excludedReasons.includes('UNRESOLVED_SIMULATED_POSITION'));
 }
});
test('source substitution and mutable target are not silently accepted',()=>{
 const f=new Fixture().head();f.cycle(0,-1);
 const corrupted=structuredClone(f.events);const btc=corrupted.find(e=>e.kind==='BTC')!;
 btc.payload.source='A_DIFFERENT_BENCHMARK';const r=new MatchedReplay(f.exp);
 assert.throws(()=>{for(const e of corrupted)r.push(e);},/BTC_SOURCE_MISMATCH/);
 const g=new Fixture().head();g.cycle(0,-1);g.market(OPEN+1000,{floor_strike:100001});
 const report=replay(g.end());assert.ok(report.coverage[0]!.reasons.includes('MARKET_IDENTITY_CHANGED'));
});
test('journal verifies original bytes and refuses tampering, truncation, trailing data and absent seals',async()=>{
 const directory=mkdtempSync(join(tmpdir(),'warren-journal-'));
 try{
  const f=complete([-1,3,10,-2]),config=join(directory,'experiment.json'),capture=join(directory,'capture.jsonl');
  writeFileSync(config,JSON.stringify(f.exp));
  const lines=f.events.slice(0,-1).map(e=>canonical(e)+'\n').join('');
  const hash=createHash('sha256').update(lines).digest('hex');
  const ending={...f.events.at(-1)!,payload:{...f.events.at(-1)!.payload,captureSha256:hash}};
  const body=lines+canonical(ending)+'\n';writeFileSync(capture,body);
  const report=await replayJournal(config,capture);assert.equal(report.capture.journalIntegrityVerified,true);
  assert.equal(report.captureFileSha256,createHash('sha256').update(body).digest('hex'));
  for(const invalid of [body.replace('100003','100004'),body.slice(0,-1),body+'\n',lines]){
   writeFileSync(capture,invalid);await assert.rejects(replayJournal(config,capture));
  }
 }finally{rmSync(directory,{recursive:true,force:true});}
});

test('an entirely missing planned market is visible and invalidates apparent holdout coverage',()=>{
 const f=new Fixture({captureEndMs:OPEN+1800000,holdoutStartMs:OPEN+900000}).head();
 for(let i=0;i<900;i++)f.cycle(i,-1);
 const report=replay(f.end(OPEN+1800000));
 assert.deepEqual(report.missingMarketWindows,[{openMs:OPEN+900000,closeMs:OPEN+1800000}]);
 assert.ok(report.releaseBlocks.includes('MISSING_PLANNED_MARKET_WINDOW'));
 assert.ok(report.comparisons.filter(c=>c.split==='HOLDOUT').every(c=>c.commonEligibleMarkets===0));
});
test('a changed fee model before dispatch cannot silently replace the approved decision economics',()=>{
 const f=new Fixture({latencyMs:[250]}).head();f.cycle(0,-1);f.cycle(1,10);
 f.fees(OPEN+1120,{exitRatePpm:140000});
 for(let i=2;i<900;i++)f.cycle(i,-2);
 const report=replay(f.end()),c=row(report,'CHAMPION','REVIEWED',250);
 assert.equal(c.entryHundredths,0);assert.equal(c.reasons.WIRE_FEES_UNVERIFIED,1);
});
test('sampling cadence never relaxes the five-second final-wire reference cutoff',()=>{
 const report=replay(complete([-1,10],{latencyMs:[6000]}));
 const c=row(report,'CHAMPION','REVIEWED',6000);
 assert.equal(c.entryHundredths,0);assert.equal(c.reasons.WIRE_ORIGINAL_EVIDENCE_STALE,1);
});

function reconsiderFixture(detail: 'recovery'|'ioc'|'recross'|'fee'|'exact_tie'='recovery'){
 const f=new Fixture({latencyMs:[400]}).head();
 const ask=(value:string)=>({no_dollars_fp:[[value,'100.00']]});
 f.cycle(0,-1);f.cycle(1,3);f.cycle(2,10,ask('0.4900')); // 51c signal
 f.book(OPEN+(detail==='ioc'||detail==='exact_tie'?2250:2100),ask('0.4700')); // 53c recheck
 f.cycle(3,detail==='recross'?-10:11,ask('0.4800')); // 52c still above original
 if(detail==='fee')f.fees(OPEN+3500,{entryRatePpm:80000});
 if(detail==='fee'){
  f.market(OPEN+4000);f.book(OPEN+4000,ask('0.5000'));f.btc(OPEN+4001,12);
 }else f.cycle(4,12,ask('0.5000')); // 50c
 for(let i=5;i<900;i++)f.cycle(i,-2);
 return replay(f.end());
}
test('matched PREPARE split: 51c -> 53c refusal -> 52c watch -> 50c qualified once in both separate fee modes',()=>{
 const r=reconsiderFixture();
 assert.equal(r.executionAuthority,'NONE');assert.equal(r.liveRolloutEnabled,false);
 for(const mode of ['REVIEWED','DURABLE']){
  const get=(policy:string)=>r.lanes.find(l=>l.preparePolicy===policy&&l.variant==='RETAIN_ALL'&&l.feeMode===mode)!.markets[0]!;
  assert.equal(get('BASELINE').reasons.IOC_ZERO_VISIBLE_FILL,1);
  assert.equal(get('CONTROL').reasons.SHADOW_PREPARE_PRICE_ONLY,1);
  assert.equal(get('CONTROL').attempts,0);
  assert.equal(get('RECONSIDER').reasons.SHADOW_REQUALIFIED,1);
  assert.ok(get('RECONSIDER').entryHundredths>0);
  assert.equal(get('RECONSIDER').entryHundredths,get('RECONSIDER').exitHundredths);
  const paired=r.priceRetryComparisons.find(c=>c.feeMode===mode&&c.split==='HOLDOUT')!;
  assert.equal(paired.commonEligibleMarkets,1);assert.equal(paired.markets[0]!.controlFilled,0);
  assert.ok(paired.markets[0]!.candidateFilled>0);
 }
});
test('actual simulated zero fill at wire does not become a pre-intent watch',()=>{
 const r=reconsiderFixture('ioc');
 for(const l of r.lanes.filter(l=>l.preparePolicy==='RECONSIDER')){
  assert.equal(l.markets[0]!.reasons.IOC_ZERO_VISIBLE_FILL,1);
  assert.equal(l.markets[0]!.reasons.SHADOW_REQUALIFIED,undefined);
  assert.equal(l.markets[0]!.entryHundredths,0);
 }
});
test('freshness and fee changes cannot qualify another shadow opportunity',()=>{
 for(const scenario of ['recross','fee'] as const){
  const r=reconsiderFixture(scenario);
  for(const l of r.lanes.filter(l=>l.preparePolicy==='RECONSIDER')){
   assert.equal(l.markets[0]!.reasons.SHADOW_REQUALIFIED,undefined);
   assert.equal(l.markets[0]!.entryHundredths,0);
  }
 }
});

test('a recross and return before PREPARE cannot open a reconsideration watch in either fee mode',()=>{
 const f=new Fixture({latencyMs:[400]}).head();
 const noBid=(n:string)=>({no_dollars_fp:[[n,'100.00']]});
 f.cycle(0,-1);f.cycle(1,3);f.cycle(2,10,noBid('0.4900'));
 f.btc(OPEN+2040,-2);f.btc(OPEN+2060,11);f.book(OPEN+2100,noBid('0.4700'));
 f.cycle(3,12,noBid('0.5000'));
 for(let i=4;i<900;i++)f.cycle(i,-2);
 const rows=replay(f.end()).lanes.filter(l=>l.preparePolicy!=='BASELINE');
 assert.equal(rows.length,4);
 for(const l of rows){
  const r=l.markets[0]!;
  assert.equal(r.reasons.SHADOW_PREPARE_CROSSING_INVALIDATED,1);
  assert.equal(r.reasons.SHADOW_REQUALIFIED,undefined);
  assert.equal(r.attempts,0);assert.equal(r.entryHundredths,0);
 }
});
test('a recross and return after PREPARE cannot fill a reconsidered order in either fee mode',()=>{
 const f=new Fixture({latencyMs:[400]}).head();
 const noBid=(n:string)=>({no_dollars_fp:[[n,'100.00']]});
 f.cycle(0,-1);f.cycle(1,3);f.cycle(2,10,noBid('0.4900'));
 f.book(OPEN+2100,noBid('0.4700'));f.cycle(3,11,noBid('0.5000'));
 f.btc(OPEN+3250,-2);f.btc(OPEN+3300,11);
 for(let i=4;i<900;i++)f.cycle(i,-2);
 for(const l of replay(f.end()).lanes.filter(l=>l.preparePolicy==='RECONSIDER')){
  const r=l.markets[0]!;
  assert.equal(r.reasons.SHADOW_REQUALIFIED,1);
  assert.equal(r.reasons.SHADOW_WIRE_CROSSING_INVALIDATED,1);
  assert.equal(r.attempts,0);assert.equal(r.entryHundredths,0);
 }
});
test('report shows a missing Champion fill when Warren consumed the market but its IOC got zero fills',()=>{
 const f=new Fixture({latencyMs:[400]}).head();
 f.cycle(0,-1);f.cycle(1,3);f.cycle(2,10);
 f.book(OPEN+2100,{no_dollars_fp:[]});
 f.cycle(3,-11);
 for(let i=4;i<900;i++)f.cycle(i,12);
 const r=replay(f.end());
 for(const mode of ['REVIEWED','DURABLE']){
  const c=row(r,'RETAIN_ALL',mode,400),baseline=row(r,'CHAMPION',mode,400);
  assert.equal(c.entryHundredths,0);
  assert.equal(c.reasons.IOC_ZERO_VISIBLE_FILL,1);
  assert.ok(baseline.entryHundredths>0);
  const comparison=r.comparisons.find(x=>x.variant==='RETAIN_ALL'&&x.feeMode===mode&&x.split==='HOLDOUT')!;
  assert.equal(comparison.displacedChampionMarkets,1);
  assert.equal(comparison.displacedChampionAfterWarrenNoFill,1);
  assert.equal(comparison.markets[0]!.attribution,'CHAMPION_FILL_ABSENT_AFTER_WARREN_NO_FILL');
 }
});
function safetyLane(scenario: 'second-refusal'|'expired-wire'|'prepare-tie'|'book-gap'){
 const f=new Fixture({latencyMs:[400]}).head();
 const price=(no:string)=>({no_dollars_fp:[[no,'100.00']]});
 f.cycle(0,-1);f.cycle(1,3);f.cycle(2,10,price('0.4900'));
 f.book(OPEN+(scenario==='prepare-tie'?2201:2100),price('0.4700'));
 if(scenario==='second-refusal') {
  f.cycle(3,11,price('0.5000'));
  f.book(OPEN+3100,price('0.4700'));
  f.cycle(4,12,price('0.5100'));
 }else if(scenario==='expired-wire') {
  for(let i=3;i<=6;i++)f.cycle(i,i+8,price('0.4800'));
  f.market(OPEN+6700);f.fees(OPEN+6700);f.book(OPEN+6700,price('0.5000'));f.btc(OPEN+6701,15);
 }else if(scenario==='book-gap') {
  f.cycle(3,11,price('0.4800'));
  f.add('GAP',OPEN+3500,{reason:'TEST_BOOK_GAP',market:MARKET});f.cycle(4,12,price('0.5000'));
 }else {
  f.cycle(3,11,price('0.4800'));f.cycle(4,12,price('0.5000'));
 }
 for(let i=scenario==='expired-wire'?7:5;i<900;i++)f.cycle(i,scenario==='expired-wire'&&i===7?15:-2);
 return replay(f.end()).lanes.filter(l=>l.preparePolicy==='RECONSIDER').map(l=>[l.feeMode,l.markets[0]!] as const);
}
test('both fee modes refuse a second reconsideration after the one retry reprices again at PREPARE',()=>{
 const result=safetyLane('second-refusal');
 assert.equal(result.length,2);
 for(const [,r] of result){
  assert.equal(r.reasons.SHADOW_REQUALIFIED,1);
  assert.equal(r.reasons.SHADOW_PREPARE_PRICE_ONLY,2);
  assert.equal(r.attempts,0);assert.equal(r.entryHundredths,0);
 }
});
test('both fee modes enforce the original evidence lifetime at wire after a fresh reconsideration',()=>{
 for(const [,r] of safetyLane('expired-wire')){
  assert.equal(r.reasons.SHADOW_REQUALIFIED,1);
  assert.equal(r.reasons.WIRE_REFERENCE_EXPIRED,1);
  assert.equal(r.entryHundredths,0);
 }
});
test('both fee modes give PREPARE priority over a quote arriving at the same timestamp',()=>{
 for(const [,r] of safetyLane('prepare-tie')){
  assert.equal(r.reasons.SHADOW_PREPARE_PRICE_ONLY,undefined);
  assert.equal(r.reasons.SHADOW_REQUALIFIED,undefined);
  assert.equal(r.reasons.IOC_ZERO_VISIBLE_FILL,1);
  assert.equal(r.entryHundredths,0);
 }
});
test('both fee modes refuse a resnapshot after a captured book gap instead of inferring continuity',()=>{
 for(const [,r] of safetyLane('book-gap')){
  assert.equal(r.reasons.SHADOW_REQUALIFIED,undefined);
  assert.equal(r.entryHundredths,0);assert.equal(r.eligible,false);
 }
});
