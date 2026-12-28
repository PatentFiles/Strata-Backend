import assert from 'node:assert/strict';
import test from 'node:test';
import {asRecorded,opposite,policy,grid,study,evaluateRow,signalOnly,select} from './policy';
import {columns} from '../champion-side-replay/replay';
const original=['KXBTC15M-26JAN011230-30',1000000,1010,1000,-2,3,5200,4900,'SCOUT','UP','YES',5200,
 1000110,5200,3700,5000,3700,5200,37,2000,2000,'DIRECT_CENTICENT_FRAGMENTS_V1',true,
 'standard-quadratic-0.07-v1',114,180,161,1600000,1000060,5000,5000];
const row=(changes:Record<string,unknown>)=>columns.map((k,i)=>Object.hasOwn(changes,k)?changes[k]:original[i]);
const down={btc:978,previousBuffer:2,velocity:-4,signal:'CONFIRM',direction:'DOWN',side:'NO',
  yesAsk:5300,noAsk:4900,entryAsk:4900,limit:5300,bid:4800,ask:5000};
const leg=(change={},code=opposite)=>evaluateRow(row(change)).variants.find(x=>x.code===code)!;
test('81 unique mappings, distinct terms, inert and exhaustive',()=>{
 assert.equal(new Set(grid.map(x=>x.code)).size,81);
 assert.equal(new Set(grid.map(x=>x.id)).size,81);
 assert.ok(grid.every(p=>p.executionAuthority==='NONE'&&Object.isFrozen(p.mapping)));
 for(let k=0;k<4;k++)for(const side of ['YES','NO','SKIP'])assert.equal(grid.filter(p=>p.mapping[k]===side).length,27);
 for(const code of ['','NY','NYNY ','YNYA','YNYNN','LIVE'])assert.throws(()=>policy(code));
});
test('observed direction stays unchanged and purchase uses its own signal offer',()=>{
 for(const values of [original,row(down),row({btc:1022,limit:5300,signal:'CONFIRM'}),
   row({...down,btc:990,yesAsk:5200,signal:'SCOUT',limit:5200})]){
  const src=signalOnly(values);
  const normal=select(asRecorded,src),reverse=select(opposite,src);
  assert.equal(normal.side,values[10]);
  assert.notEqual(normal.side,reverse.side);
  assert.equal(normal.observed,reverse.observed);
  assert.equal(reverse.offer,reverse.side==='YES'?values[6]:values[7]);
  assert.notEqual(normal.terms,reverse.terms);
  assert.equal(select('SSSS',src).side,'SKIP');
 }
});
test('direction is fixed before preparation and cannot depend on fill or outcome',()=>{
 const a=select(opposite,signalOnly(original));
 assert.deepEqual(select(opposite,signalOnly(row({ask:9999,bid:10,quantity:121,feeMs:0}))),a);
 assert.throws(()=>study([{values:original,profit:1}]));
 assert.throws(()=>study([[...original,'FILLED']]));
 assert.throws(()=>study([original,original]));
 assert.throws(()=>study([original,row({ticker:'KXBTC15M-26JAN011245-45',evaluatedMs:999999})]));
});
test('guarded entry limits and reversed top depth are independent',()=>{
 const a=leg(),b=leg(down);
 assert.ok(a.priced&&b.priced);
 assert.equal(a.price,5000);assert.equal(b.price,5200);
 assert.equal(a.quantity,37);assert.equal(a.debitMicros,19147500);
 assert.equal(a.atLimitDebitMicros,19886500);
 assert.equal(leg({bidQty100:3699}).status,'top_depth_incomplete');
 assert.equal(leg({bid:4700}).status,'above_sealed_limit');
 assert.equal(leg({classBound:false}).status,'above_reference');
 assert.equal(leg({noAsk:5300}).status,'signal_above_class');
 assert.equal(leg({cashBudgetCents:1914}).status,'over_budget');
 assert.equal(leg({preparedMs:1002821}).status,'stale_preparation');
 assert.equal(leg({feeMs:995109}).status,'stale_preparation');
});
test('both fee lattices, both directions and no substitution',()=>{
 const n=leg({model:'NON_DIRECT_CENT_FRAGMENTS_V1'});
 assert.ok(n.priced);assert.equal(n.debitMicros,19150000);
 assert.equal(leg({bid:4700},asRecorded).priced,true);
 assert.equal(leg({bid:4700},opposite).priced,false);
 assert.equal(leg(down,'YYYY').side,'YES');
 assert.equal(leg({},'NNNN').side,'NO');
 assert.equal(leg({},'SSSS').priced,false);
});
test('invalid quote, stale source or side mismatch cannot become a proposal',()=>{
 for (const m of [{side:'NO'},{entryAsk:5300},{direction:'DOWN'},{btcAge:3001},{marketAge:5001},
  {yesAsk:4800,noAsk:5200},{bid:5200},{quantity:0},{formula:'unknown'},{limit:5300}])
  assert.throws(()=>evaluateRow(row(m)));
});
