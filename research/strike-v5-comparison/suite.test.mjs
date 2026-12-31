import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadVersions } from './versions.mjs';
import { ONE, payoutPass, frame, decide, charge, costs, budget, strategies } from './rules.mjs';
import { score, select, qualifies } from './study.mjs';
import { replay } from './replay.mjs';
import { EXTREME_REVERSAL, reversalEdge } from '../../artifacts/api-server/src/lib/strike/v5/extremeReversal.ts';

const engines = await loadVersions(), api = engines['4.6.0'];
const funds = { limit:15_000_000n, spendable:50_000_000n, equity:50_000_000n };
const args = {stake:15*ONE,cash:50000000,mode:'confirm',cadence:'minute',capacity:10000};
const q = px => [px,ONE-px+1000];
const row = (i,d,p,px,open=px) => [i*60000,q(px),q(open),[p,.05,d,0,0],100,null];
const bars = [row(1,-20,.10,38000),row(2,-40,.03,15000),row(3,-30,.12,20000)];
const frames = bars.map(r=>frame(r,900000,10000));

test('classifier is non-executable, symmetric and requires a turn',()=>{
  assert.equal(EXTREME_REVERSAL.executionAuthority,'NONE');
  const mirrored=frames.map(f=>({...f,prices:[...f.prices].reverse(),distance:-f.distance,
    noProbability:f.yesProbability,yesProbability:f.noProbability}));
  const edge=reversalEdge(frames,'YES',22000);
  assert.ok(edge>0);
  assert.equal(reversalEdge(mirrored,'NO',22000),edge);
  assert.equal(reversalEdge(frames,'NO',22000),null);
  for (const edit of [{distance:-44},{yesProbability:NaN},{ms:180001},{ms:1},
    {prices:[50000,951000]},{prices:[20000,979000]},{prices:[20000,991000]},
    {uncertainty:1},{remainingMs:10000}]) {
    assert.equal(reversalEdge([...frames.slice(0,2),{...frames[2],...edit}],'YES',22000),null);
  }
  assert.equal(reversalEdge(frames,'YES',19999),null);
});
test('confirmation cannot use a high, low, crossed price or the final result',()=>{
  const a = replay(engines,bars,900000,true,args).Reversal;
  const b = replay(engines,bars,900000,false,args).Reversal;
  assert.equal(a.position.px,20000);
  assert.equal(a.position.cost,b.position.cost);
  assert.equal(a.position.pnl-b.position.pnl,a.position.size*ONE);
  assert.ok(a.position.reserve <= args.stake);
  const late=structuredClone(bars);
  late[2][2]=q(21000);
  assert.equal(replay(engines,late,900000,true,args).Reversal.position,undefined);
  late[2][2]=null;
  assert.equal(replay(engines,late,900000,true,args).Reversal.position,undefined);
  assert.equal(replay(engines,bars,900000,true,{...args,mode:'delayed'}).Reversal.position,undefined);
});
test('all three distinct price regions and original comparators execute',()=>{
  const core=frame(row(1,50,.8,500000),900000,1000);
  for (const name of ['Core',...strategies.slice(3)]) {
    const a=decide(name,engines,[core],funds);
    assert.equal(a.side,'YES');
    assert.equal(a.px,500000);
  }
  const momentum=[row(1,-30,.15,140000),row(2,-28,.17,150000),row(3,-5,.41,200000)].map(
    x=>frame(x,900000,1000));
  assert.equal(decide('Momentum',engines,momentum,funds).side,'YES');
  assert.equal(decide('Reversal',engines,momentum,funds),null);
  assert.equal(decide('Core',engines,frames,funds),null);
});
test('stake remains dynamic and all-in across depths, stakes and prices',()=>{
  for(const cash of [0,10,1000000,15000000,45000000,500000000])
    for(const px of [1000,18000,61000,350000,610000,720000,960000])
      for(const depth of [1,99,100,15250,1000000]) {
        const qty=budget(api,px,cash,depth);
        assert.ok(qty*100<=depth);
        if(!qty)continue;
        const reserve=Number(api.cashReservation(costs.fees,'IOC',px,qty*100).allInMicros);
        assert.ok(reserve<=cash);
        assert.ok(Number(charge(api,'BUY',px,qty).cashMicros)<=reserve);
      }
});
test('two losses can exceed ten winners and financial capacity can be exhausted',()=>{
  const ledger=Array.from({length:12},(_,i)=>({pnl:i<10?ONE:-6*ONE,cost:ONE,fees:200,turnover:1,day:i}));
  const s=score(ledger,15*ONE,15*ONE);
  assert.equal(s.net,-2);
  assert.equal(s.count12,1);
  assert.equal(s.fail12,1);
  assert.equal(s.drawdown,12);
  assert.equal(s.stopped,12);
  assert.equal(s.balance,13);
  assert.ok(s.tenVsTwo<1);
  assert.equal(qualifies(s),false);
  assert.equal(select({validation:{Core:s,Momentum:s,Reversal:s}}).selected,null);
});
test('missing evidence or a single windfall does not pass',()=>{
  const e=score([],1000000,1000000);
  assert.equal(e.low95,null);
  assert.equal(qualifies(e),false);
  const windfall=score(Array.from({length:100},(_,i)=>({
    pnl:i? -10000:50*ONE,turnover:1,day:i,fees:100,cost:10000
  })),100*ONE,ONE);
  assert.ok(windfall.net>0);
  assert.ok(windfall.noBestDay<0);
  assert.equal(qualifies(windfall),false);
});

test('payout arithmetic includes fees and absent 10-2 windows are inconclusive',()=>{
  assert.equal(payoutPass(714285),true);
  assert.equal(payoutPass(714286),false);
  assert.equal(payoutPass(Number(charge(api,'BUY',700000,1).cashMicros)),false);
  assert.equal(payoutPass(Number(charge(api,'BUY',650000,1).cashMicros)),true);
  const example={stopped:null,n:110,days:40,loss:10,win:100,tenVsTwo:4,net:10,
    stress:5,noBestDay:1,low95:.01,fail12:0,count12:0};
  assert.equal(qualifies(example),false);
  assert.equal(qualifies({...example,count12:1}),true);
});
