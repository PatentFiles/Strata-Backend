import test from 'node:test';
import assert from 'node:assert/strict';
import {fillCash,parseFees,parseExperiment,feesCurrent,digest} from './schema';
import {OrderBooks,fixed,offers,freshBook,visible,bestBid} from './book';
import {ChampionWarrenResearch} from '../championWarrenResearch';
import {OPEN,MARKET,experiment,fee,snapshot,delta} from './fixtures.test-support';
import type {WarrenObservation} from '../warrenBuffett';

test('experiment rejects unknown fields, changed Champion, invalid cash and duplicate latency assumptions',()=>{
 for(const patch of [{unknown:true},{championParameterHash:'0'.repeat(64)},{stakeMicros:'5000001'},
  {initialCashMicros:'1'},{latencyMs:[0,0]},{registeredAtMs:OPEN},{holdoutStartMs:OPEN+1}])
  assert.throws(()=>experiment(patch));
 assert.equal(digest(parseExperiment(experiment())),digest(experiment()));
});
test('exact fees conservatively round each fractional fill and charge both legs',()=>{
 const terms=parseFees(fee(OPEN),OPEN);
 const entry=fillCash(terms,'BUY',5200,100),exit=fillCash(terms,'SELL',4800,100);
 assert.deepEqual(entry,{grossMicros:520000n,feeMicros:17500n,cashMicros:540000n,roundingMicros:2500n});
 assert.deepEqual(exit,{grossMicros:480000n,feeMicros:17500n,cashMicros:460000n,roundingMicros:2500n});
 assert.equal(exit.cashMicros-entry.cashMicros,-80000n);
 assert.equal(fillCash(terms,'SELL',0,3).cashMicros,0n);
 assert.equal(fillCash(terms,'SELL',10000,100).cashMicros,1000000n);
});
test('fee arithmetic matches independent BigInt reference across the complete price grid',()=>{
 const terms=parseFees(fee(OPEN, 'REVIEWED',{entryRatePpm:123456,exitRatePpm:234567,entryMultiplierPpm:1234567,exitMultiplierPpm:2345678}),OPEN);
 for(let tick=0;tick<=10000;tick++)for(const action of ['BUY','SELL'] as const){
  const r=BigInt(action==='BUY'?terms.entryRatePpm:terms.exitRatePpm),m=BigInt(action==='BUY'?terms.entryMultiplierPpm:terms.exitMultiplierPpm);
  const top=r*m*BigInt(tick)*BigInt(10000-tick),f=(top+10n**16n-1n)/(10n**16n);
  const result=fillCash(terms,action,tick,17);
  assert.equal(result.feeMicros,f*17n);assert.ok(result.roundingMicros>=0n);
  const raw=(BigInt(tick)+(action==='BUY'?f:-f))*17n;
  assert.ok(action==='BUY'?result.cashMicros>=raw:result.cashMicros<=raw);
 }
});
test('fee digest, validity and original verification age cannot be laundered by ingestion time',()=>{
 const raw=fee(OPEN),terms=parseFees(raw,OPEN);
 assert.throws(()=>parseFees({...raw,entryRatePpm:0},OPEN),/DIGEST/);
 assert.equal(feesCurrent(terms,OPEN+5000),true);assert.equal(feesCurrent(terms,OPEN+5001),false);
 assert.throws(()=>parseFees(fee(OPEN+1),OPEN));
});
test('fixed point rejects mixed provider units, precision overflow and unsafe integers',()=>{
 assert.equal(fixed('0.5200',4),5200);assert.equal(fixed('-0.01',2,true),-1);
 for(const x of [0.52,'0.52001','1e3','NaN','01.0','999999999999999999999'])assert.throws(()=>fixed(x,4));
});
test('full snapshot and shared subscription sequence span multiple markets',()=>{
 const books=new OrderBooks();
 assert.equal(books.apply(snapshot(OPEN,1),OPEN,OPEN).reason,undefined);
 assert.equal(books.apply(snapshot(OPEN+1,2,{market_ticker:'KXBTC15M-OTHER'}),OPEN+1,OPEN+1).reason,undefined);
 assert.equal(books.apply(delta(OPEN+2,3),OPEN+2,OPEN+2).reason,undefined);
 assert.equal(books.books.get(MARKET)!.yes.get(4800),10100);
 assert.deepEqual(offers(books.books.get(MARKET)!),{upOffer:.52,downOffer:.52});
});
test('equal exchange clocks are valid ordered deltas; regression invalidates reconstruction',()=>{
 const b=new OrderBooks();b.apply(snapshot(OPEN,1),OPEN,OPEN);
 b.apply(delta(OPEN+1,2,{clock:5}),OPEN+1,OPEN+1);
 assert.equal(b.apply(delta(OPEN+2,3,{clock:5}),OPEN+2,OPEN+2).reason,undefined);
 assert.equal(b.apply(delta(OPEN+3,4,{clock:4}),OPEN+3,OPEN+3).reason,'EXCHANGE_CLOCK_REGRESSION');
 assert.equal(b.books.has(MARKET),false);
});
test('sequence gaps discard all affected books; only fresh replacement snapshots restore depth',()=>{
 const b=new OrderBooks();b.apply(snapshot(OPEN,1),OPEN,OPEN);
 const gap=b.apply(delta(OPEN+1,3),OPEN+1,OPEN+1);
 assert.equal(gap.resnapshotRequired,true);assert.equal(b.books.size,0);
 b.apply(delta(OPEN+2,4),OPEN+2,OPEN+2);assert.equal(b.books.size,0);
 b.apply(snapshot(OPEN+3,5,{yes_dollars_fp:[['0.4700','2.00']]}),OPEN+3,OPEN+3);
 assert.equal(b.books.get(MARKET)!.yes.has(4800),false);assert.equal(b.books.get(MARKET)!.yes.get(4700),200);
});
test('negative reconstructed quantity and duplicate snapshot levels fail closed',()=>{
 const b=new OrderBooks();b.apply(snapshot(OPEN,1),OPEN,OPEN);
 assert.equal(b.apply(delta(OPEN+1,2,{delta_fp:'-100.01'}),OPEN+1,OPEN+1).reason,'DELTA_QUANTITY_INVALID');
 assert.equal(b.books.size,0);
 assert.equal(b.apply(snapshot(OPEN+2,3,{yes_dollars_fp:[['0.48','1.00'],['0.4800','1.00']]}),OPEN+2,OPEN+2).reason,'SNAPSHOT_DUPLICATE_PRICE');
});
test('held-side exits remain visible without opposite-side quotes; stale and future books never qualify',()=>{
 const b=new OrderBooks();b.apply(snapshot(OPEN,1,{no_dollars_fp:[]}),OPEN,OPEN);
 const book=b.books.get(MARKET)!;
 assert.equal(offers(book),null);assert.equal(bestBid(book,'yes'),4800);
 assert.equal(visible(book,'yes','SELL',4800)[0]!.quantityHundredths,10000);
 assert.equal(freshBook(book,OPEN+5000),true);assert.equal(freshBook(book,OPEN+5001),false);
 assert.equal(freshBook(book,OPEN-1),false);
});
const observation=(i:number,buffer:number):WarrenObservation=>{
 const nowMs=OPEN+10000+i*2500;return {market:MARKET,btc:100000+buffer,target:100000,
  openMs:OPEN,closeMs:OPEN+900000,nowMs,providerAtMs:nowMs-100,receivedAtMs:nowMs-50,marketObservedAtMs:nowMs};
};
const stream=(o:WarrenObservation,offer=.52)=>({market:MARKET,providerAtMs:o.nowMs-100,receivedAtMs:o.nowMs-50,
 availableAtMs:o.nowMs,upOffer:offer,downOffer:offer});
test('streaming quotes use real availability rather than fabricated post-observation REST requests',()=>{
 const e=new ChampionWarrenResearch();e.observe(observation(0,-1));const o=observation(1,10);
 assert.equal(e.observe(o).status,'BOOK_REQUIRED');
 assert.equal(e.priceReconstructedBook(stream(o),o.nowMs).lane,'C52_C53');
 assert.equal(e.priceReconstructedBook(stream(o),o.nowMs).status,'NO_CANDIDATE');
});
test('stream future clocks, wrong market, expired reference and over-cap price are refused',()=>{
 for(const patch of [{availableAtMs:OPEN+999999},{market:'KXBTC15M-OTHER'},{providerAtMs:OPEN},{upOffer:.5201}]){
  const e=new ChampionWarrenResearch();e.observe(observation(0,-1));const o=observation(1,10);e.observe(o);
  assert.notEqual(e.priceReconstructedBook({...stream(o),...patch},o.nowMs).status,'SHADOW_MATCH');
 }
});
test('Confirm-only restriction affects delayed Scout only, never Champion priority',()=>{
 const e=new ChampionWarrenResearch('COMBINED',{delayedSignals:'CONFIRM_ONLY'});
 e.observe(observation(0,-1));e.observe(observation(1,3));assert.equal(e.observe(observation(2,10)).status,'NO_CANDIDATE');
 const o=observation(3,21);assert.equal(e.observe(o).status,'BOOK_REQUIRED');
 assert.equal(e.priceReconstructedBook(stream(o,.53),o.nowMs).signal,'CONFIRM');
 const c=new ChampionWarrenResearch('COMBINED',{delayedSignals:'CONFIRM_ONLY'});
 c.observe(observation(0,-1));const direct=observation(1,10);c.observe(direct);
 assert.equal(c.priceReconstructedBook(stream(direct),direct.nowMs).lane,'C52_C53');
});
test('lost momentum ablation clears only the pending cross while retain can recover before expiry',()=>{
 const retained=new ChampionWarrenResearch('COMBINED',{momentumPolicy:'RETAIN'});
 const cleared=new ChampionWarrenResearch('COMBINED',{momentumPolicy:'CLEAR'});
 // Older positive BTC anchors make the new UP cross initially have negative
 // 30-second velocity. A later recovery must NOT resurrect the cleared cross.
 const values=[14,12,10,8,6,4,2,-1,3,15];
 let last:WarrenObservation|undefined;
 values.forEach((v,i)=>{last=observation(i,v);retained.observe(last);cleared.observe(last);});
 assert.equal(retained.priceReconstructedBook(stream(last!),last!.nowMs).lane,'WARREN_DELAYED');
 assert.equal(cleared.priceReconstructedBook(stream(last!),last!.nowMs).status,'NO_CANDIDATE');
});
