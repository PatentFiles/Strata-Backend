import test from 'node:test';
import assert from 'node:assert/strict';
import {compareWarrenQuote,requiredRemainingAverage,valueWarrenSettlement,valueWarrenPublishedSettlement,warrenNormalCdf,WARREN_SETTLEMENT_V2,WarrenSettlementTracker} from './warrenSettlementV2';
const close=1_800_000_000_000,market={ticker:'KXBTC15M-FIXTURE',target:48000,openMs:close-900000,closeMs:close};
const make=(last:number,base=48030)=>Array.from({length:100},(_,i)=>({atMs:last-(99-i)*1000,price:base+(i%2?1:-1)}));
const now=close-15000;
test('remaining average equation and valid boundaries',()=>{
 assert.equal(requiredRemainingAverage(48000,Array(45).fill(48030)),47910);
 assert.equal(requiredRemainingAverage(48000,[]),48000);
 assert.equal(requiredRemainingAverage(48000,Array(60).fill(48030)),null);
 assert.equal(requiredRemainingAverage(48000,[NaN]),null);
 assert.ok(Math.abs(warrenNormalCdf(0)-0.5)<1e-7);
 assert.ok(Math.abs(warrenNormalCdf(1.96)-0.975)<0.0001);
});
test('settlement forecast uses exact closing seconds and correlated future price levels',()=>{
 const ticks=make(now),r=valueWarrenSettlement(market,ticks,now);
 assert.ok(r.ok);const v=r.value;
 assert.equal(v.observedClosingSamples,45);assert.equal(v.remainingClosingSamples,15);
 const expected=Math.sqrt(v.sigmaPerSqrtSecond**2*(15*16*31/6)/3600);
 assert.ok(Math.abs(v.settlementStdDev-expected)<1e-10);
 assert.ok(v.yesProbability>0.99&&v.yesProbability<1);
 assert.equal(v.orderAuthority,false);assert.equal(v.probabilityCalibrated,false);
 const early=valueWarrenSettlement(market,make(close-120000),close-120000);
 assert.ok(early.ok);assert.equal(early.value.remainingClosingSamples,60);
 assert.ok(early.value.settlementStdDev>v.settlementStdDev);
});
test('never fill gaps, duplicate seconds, future samples, stale ticks or partial windows',()=>{
 const ticks=make(now);
 for(const bad of [ticks.filter(t=>t.atMs!==now-1000),[...ticks,ticks.at(-1)!],
  [...ticks,{atMs:now+1000,price:48030}],ticks.map(t=>({...t,atMs:t.atMs+100})),
  ticks.slice(-10)]){
  assert.equal(valueWarrenSettlement(market,bad,now).ok,false);
 }
 assert.equal(valueWarrenSettlement(market,ticks,now+4000).ok,false);
 assert.equal(valueWarrenSettlement(market,ticks,close).ok,false);
 assert.equal(valueWarrenSettlement({...market,ticker:'OTHER'},ticks,now).ok,false);
});
test('YES/NO net expected value, exact fees and bounded whole contract sizing',()=>{
 const r=valueWarrenSettlement(market,make(now),now);assert.ok(r.ok);
 const value={...r.value,yesProbability:.65};
 const q={marketTicker:market.ticker,side:'YES' as const,priceMicros:520000,feesMicros:17500,slippageMicros:0,
  worstCaseDebitMicros:600000,wholeContractsAvailable:4,receivedAtMs:now};
 const limits={spendableMicros:15000000,approvedEntryMicros:15000000,remainingExposureMicros:15000000,
  remainingLossMicros:15000000,bankrollMicros:100000000};
 const a=compareWarrenQuote(value,q,limits,now);assert.ok(a.ok);
 assert.ok(Math.abs(a.netExpectedValuePerContract-.1125)<1e-10);
 assert.equal(a.breakEvenProbability,.5375);assert.equal(a.contracts,4);
 assert.ok(a.budgetMicros<=5000000);assert.equal(a.orderAuthority,false);
 const no=compareWarrenQuote(value,{...q,side:'NO'},limits,now);assert.ok(no.ok);assert.equal(no.contracts,0);
 const cap=compareWarrenQuote(value,q,{...limits,remainingLossMicros:600000},now);assert.ok(cap.ok);assert.equal(cap.contracts,1);
 assert.equal(compareWarrenQuote(value,{...q,worstCaseDebitMicros:1},limits,now).ok,false);
 assert.equal(compareWarrenQuote(value,{...q,receivedAtMs:now-1},limits,now).ok,false);
 assert.equal(compareWarrenQuote(value,q,{...limits,spendableMicros:-1},now).ok,false);
 assert.equal(compareWarrenQuote(value,{...q,marketTicker:'WRONG'},limits,now).ok,false);
 assert.equal(WARREN_SETTLEMENT_V2.id,'warren-buffett-settlement-ev-v2');
});

test('Warren-only tracker cannot manufacture settlement seconds or carry them across a market rollover',()=>{
 const tracker=new WarrenSettlementTracker(),ticks=make(now);
 let r=tracker.observe(market,ticks[0]!,ticks[0]!.atMs);
 for(const tick of ticks.slice(1))r=tracker.observe(market,tick,tick.atMs);
 assert.ok(r.ok);assert.equal(r.value.observedClosingSamples,45);
 const changed=tracker.observe({...market,ticker:'KXBTC15M-OTHER'},ticks.at(-1)!,now);
 assert.equal(changed.ok,false);
 tracker.reset();
 for(const tick of ticks.filter(t=>t.atMs!==now-1000))
  r=tracker.observe(market,tick,tick.atMs);
 assert.equal(r.ok,false);
 const noInterpolation=tracker.observe(market,{atMs:now+200,price:48030},now+200);
 assert.equal(noInterpolation.ok,false);
});

test('excluded start boundary, included closing tick; only 59 samples are available just before close',()=>{
 const boundary=close-60000;
 const a=valueWarrenSettlement(market,make(boundary),boundary);
 assert.ok(a.ok);assert.equal(a.value.observedClosingSamples,0);assert.equal(a.value.remainingClosingSamples,60);
 const b=valueWarrenSettlement(market,make(boundary+1000),boundary+1000);
 assert.ok(b.ok);assert.equal(b.value.observedClosingSamples,1);
 const c=valueWarrenSettlement(market,make(close-1000),close-1000);
 assert.ok(c.ok);assert.equal(c.value.observedClosingSamples,59);assert.equal(c.value.remainingClosingSamples,1);
});
test('authoritative source accumulator supplies observed sum even if worker did not see every prior tick',()=>{
 const ticks=make(now).filter((_,i)=>i%2===1);
 const instant={indexId:'BRTI' as const,sourceTimestampMs:now,receivedAtMs:now,currentIndexUsd:String(ticks.at(-1)!.price),settlementAuthority:false as const};
 const window={kind:'BRTI_FINAL_MINUTE_ESTIMATE' as const,indexId:'BRTI' as const,sourceTimestampMs:now,receivedAtMs:now,
  quarterCloseTimestampMs:close,windowSize:45,windowAverageUsd:'48030',currentIndexUsd:instant.currentIndexUsd,status:'PROVISIONAL' as const};
 const r=valueWarrenPublishedSettlement(market,ticks,instant,window,now);
 assert.ok(r.ok);assert.equal(r.value.windowSource,'KALSHI_1HZ_ACCUMULATOR');
 assert.equal(r.value.observedClosingSamples,45);assert.equal(r.value.requiredRemainingAverage,47910);
 assert.equal(r.value.orderAuthority,false);assert.equal(r.value.probabilityCalibrated,false);
 for(const bad of [null,{...window,windowSize:44},{...window,quarterCloseTimestampMs:close+900000},
  {...window,sourceTimestampMs:now-1000},{...window,receivedAtMs:now+1}]){
  assert.equal(valueWarrenPublishedSettlement(market,ticks,instant,bad,now).ok,false);
 }
 assert.equal(valueWarrenPublishedSettlement(market,ticks,instant,window,now+3001).ok,false);
 const tracker=new WarrenSettlementTracker();
 let latest:ReturnType<typeof valueWarrenPublishedSettlement>|undefined;
 for(const tick of ticks){
  const elapsed=Math.ceil((tick.atMs-(close-60000))/1000);
  const observed={...instant,sourceTimestampMs:tick.atMs,receivedAtMs:tick.atMs,currentIndexUsd:String(tick.price)};
  latest=tracker.observePublished(market,observed,elapsed>0?{...window,sourceTimestampMs:tick.atMs,
   receivedAtMs:tick.atMs,currentIndexUsd:String(tick.price),windowSize:elapsed}:null,tick.atMs);
 }
 assert.ok(latest?.ok);assert.equal(latest.value.observedClosingSamples,45);
});

test('published volatility stays warm across adjacent markets without reusing a closing accumulator',()=>{
 const tracker=new WarrenSettlementTracker();
 const instant=(t:number,price=48030)=>({indexId:'BRTI' as const,sourceTimestampMs:t,receivedAtMs:t,
  currentIndexUsd:String(price),settlementAuthority:false as const});
 // Old market's last 45 seconds may inform volatility, but its close is
 // not the new market's settlement window or strike.
 for(let t=close-45000;t<close;t+=1000){
  tracker.observePublished(market,instant(t,48030+(t/1000%2)),null,t);
 }
 const next={ticker:'KXBTC15M-NEXT',target:48050,openMs:close,closeMs:close+900000};
 for(let t=close;t<close+5000;t+=1000){
  assert.equal(tracker.observePublishedReference(instant(t),t),null);
 }
 const t=close+5000,frame=instant(t);
 const oldWindow={kind:'BRTI_FINAL_MINUTE_ESTIMATE' as const,indexId:'BRTI' as const,
  sourceTimestampMs:t,receivedAtMs:t,quarterCloseTimestampMs:close,windowSize:59,
  windowAverageUsd:'49000',currentIndexUsd:frame.currentIndexUsd,status:'PROVISIONAL' as const};
 const r=tracker.observePublished(next,frame,oldWindow,t);
 assert.ok(r.ok);
 assert.equal(r.value.marketTicker,next.ticker);
 assert.equal(r.value.observedClosingSamples,0);
 assert.equal(r.value.remainingClosingSamples,60);
 assert.equal(r.value.requiredRemainingAverage,next.target);
 assert.equal(r.value.orderAuthority,false);
 assert.equal(r.value.probabilityCalibrated,false);
 // Changed identity must not reuse the warm buffer.
 assert.equal(tracker.observePublished({...next,target:48051},instant(t+1000),null,t+1000).ok,false);
});

test('reference history is discarded after stale data, a clock regression, or a long observation gap',()=>{
 const instant=(t:number)=>({indexId:'BRTI' as const,sourceTimestampMs:t,receivedAtMs:t,
  currentIndexUsd:'48030',settlementAuthority:false as const});
 for(const mode of ['stale','regressed','gap','explicit-reset']){
  const tracker=new WarrenSettlementTracker(),t=market.openMs+50000;
  for(let u=t-30000;u<=t;u+=1000)assert.equal(tracker.observePublishedReference(instant(u),u),null);
  const ready=tracker.observePublished(market,instant(t),null,t);
  assert.ok(ready.ok);
  if(mode==='stale')assert.ok(tracker.observePublishedReference(instant(t),t+3001));
  if(mode==='regressed')assert.ok(tracker.observePublishedReference(instant(t-1000),t));
  if(mode==='explicit-reset')tracker.reset();
  const next=t+5000;
  assert.equal(tracker.observePublished(market,instant(next),null,next).ok,false,mode);
 }
});