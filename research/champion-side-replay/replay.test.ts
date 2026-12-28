import test from 'node:test';
import assert from 'node:assert/strict';
import {batch,columns,replay,resolveScenarios} from './replay';

const seed=['KXBTC15M-26JAN011230-30',1000000,1010,1000,-2,3,5200,4900,'SCOUT','UP','YES',5200,
 1000110,5200,3700,5000,3700,5200,37,2000,2000,'DIRECT_CENTICENT_FRAGMENTS_V1',true,
 'standard-quadratic-0.07-v1',114,180,161,1600000,1000060,5000,5000];
function row(p:Record<string,unknown>={}) {
  return columns.map((k,i)=>Object.hasOwn(p,k)?p[k]:seed[i]);
}
test('UP maps to YES and the separate comparison uses the observed NO ask and YES bid',()=>{
 const x=replay(row());
 assert.equal(x.original.side,'YES'); assert.equal(x.reversed.side,'NO');
 assert.equal(x.reversed.offer,4900);assert.equal(x.reversed.price,5000);
 assert.equal(x.reversed.debitMicros,19147500);assert.equal(x.reversed.feeMicros,647500);
 assert.equal(x.reversed.screenStatus,'snapshot_only');
 assert.equal(x.oppositeFill,'UNKNOWN');assert.equal(x.executionAuthority,'NONE');
});
test('DOWN maps to NO and flips to YES, with CONFIRM and the full-size boundary',()=>{
 const x=replay(row({btc:978,previousBuffer:2,velocity:-4,signal:'CONFIRM',direction:'DOWN',side:'NO',
  yesAsk:5300,noAsk:4900,entryAsk:4900,limit:5300,bid:4700,ask:5000,bidQty100:3699}));
 assert.equal(x.original.side,'NO');assert.equal(x.reversed.side,'YES');
 assert.equal(x.reversed.offer,5300);assert.equal(x.reversed.price,5300);
 assert.equal(x.reversed.screenStatus,'top_depth_incomplete');
});
test('each side is priced separately and is constrained by its reference and limit',()=>{
 assert.equal(replay(row({noAsk:5300})).reversed.screenStatus,'signal_above_class');
 assert.equal(replay(row({bid:4700})).reversed.screenStatus,'above_sealed_limit');
 assert.equal(replay(row({classBound:false})).reversed.screenStatus,'above_reference');
 assert.equal(replay(row({bid:4800})).reversed.screenStatus,'snapshot_only');
 assert.equal(replay(row({cashBudgetCents:1914})).reversed.screenStatus,'over_budget');
 assert.equal(replay(row({cashBudgetCents:1915})).reversed.screenStatus,'snapshot_only');
 assert.equal(replay(row({stakeCents:1849})).reversed.screenStatus,'over_budget');
});
test('full-cent and centicent debit quantum stay distinct',()=>{
 assert.equal(replay(row({model:'NON_DIRECT_CENT_FRAGMENTS_V1'})).reversed.debitMicros,19150000);
 assert.equal(replay(row({bid:4900})).reversed.debitMicros,19517300);
});
test('clock boundaries are inclusive for age, exclusive for market close',()=>{
 assert.equal(replay(row({btcAge:2890,receiveAge:2890,marketAge:4890,feeMs:995110})).reversed.screenStatus,'snapshot_only');
 for(const p of [{btcAge:2891},{receiveAge:2891},{marketAge:4891},{feeMs:995109}])
  assert.equal(replay(row(p)).reversed.screenStatus,'stale_preparation');
 for(const p of [{closeMs:1000110},{btcAge:3001},{receiveAge:3001},{marketAge:5001},{preparedMs:999999}])
  assert.throws(()=>replay(row(p)));
});
test('no fallback for malformed, missing or conflicting source, price, fee, or depth',()=>{
 for(const p of [{velocity:-3},{previousBuffer:1},{side:'NO'},{direction:'DOWN'},{signal:'CONFIRM'},
  {noAsk:4800},{bid:5200},{entryAsk:5300},{askQty100:3699},{bidQty100:0},{bid:null},{cashBudgetCents:null},
  {formula:'unverified'},{model:'unsupported'},{limit:5300},{classBound:1}])assert.throws(()=>replay(row(p)));
});
test('reject duplicate sources, extra outcomes and incomplete batches',()=>{
 assert.throws(()=>batch([seed,seed]),/duplicate/);
 assert.throws(()=>batch([seed,[...seed,'YES']]),/schema/);
 assert.throws(()=>batch([]),/row_count/);
 assert.equal(batch([row(),row({evaluatedMs:1000001})]).length,2);
});

test('outcome cannot change screening and a snapshot is never a fill',()=>{
 const key=seed[0],scored=batch([seed]);
 const a=resolveScenarios(scored,[[key,'NO']])[0]!;
 const b=resolveScenarios(scored,[[key,'YES']])[0]!;
 assert.equal(a.reversed.screenStatus,b.reversed.screenStatus);
 assert.equal(a.reversed.hypotheticalHoldNetMicros,17852500);
 assert.equal(b.reversed.hypotheticalHoldNetMicros,-19147500);
 assert.equal(a.realizedOppositeNetMicros,null);
 assert.equal(a.oppositeFill,'UNKNOWN');
 assert.equal(resolveScenarios(batch([row({bid:4700})]),[[key,'NO']])[0]!.reversed.hypotheticalHoldNetMicros,null);
});
test('reject mismatched and missing settlement pairs',()=>{
 for(const pairs of [[],[['other','NO']],[[seed[0],'up']],[[seed[0],'YES'],[seed[0],'NO']]])
  assert.throws(()=>resolveScenarios(batch([seed]),pairs));
});
