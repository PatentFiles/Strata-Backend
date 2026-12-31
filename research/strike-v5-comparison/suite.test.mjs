import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadVersions } from './versions.mjs';
import { ONE, payoutPass, frame, decide, charge, costs, budget, strategies } from './rules.mjs';
import { score, select, qualifies } from './study.mjs';
import { replay } from './replay.mjs';
import { EXTREME_REVERSAL, reversalEdge } from '../../artifacts/api-server/src/lib/strike/v5/extremeReversal.ts';


import { REBOUND, confirmedRebound, inspectRebound } from '../../artifacts/api-server/src/lib/strike/v5/confirmedRebound.ts';
import { frame as candleFrame, observe, quote as parseBook, units } from './reboundMarket.mjs';
import { prints as fetchPrints } from './reboundTape.mjs';
import { capacity, study } from './reboundStudy.mjs';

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

const close = Date.UTC(2026,6,1,12,15), boundary = close-60000;
const ticker = 'KXBTC15M-26JUL010815-15';
const market = {
  ticker, status:'active', open_time:new Date(close-900000).toISOString(),
  close_time:new Date(close).toISOString(), strike_type:'greater_or_equal', rules_primary:'BRTI',
  price_level_structure:'tapered_deci_cent',
  price_ranges:[['0','0.1','0.001'],['0.1','0.9','0.01'],['0.9','1','0.001']]
    .map(([start,end,step])=>({start,end,step})),
};
const history = [
  {end_period_ts:boundary/1000-60,yes_ask:{close:'0.0230'}},
  {end_period_ts:boundary/1000,yes_ask:{close_dollars:'0.0600',low_dollars:'0.0160'},
    price:{low_dollars:'0.0150'},volume_fp:'100.00'},
];
const sample = candleFrame(market,history);
const bookData = {orderbook_fp:{yes_dollars:[['0.0540','30.00']],
  no_dollars:[['0.9380','50.10'],['0.9200','52.00']]}};
const snapshot = parseBook(ticker,bookData,boundary+3000,boundary+3050);

test('rebound consumes two completed minutes, recognizes historical decimals and respects tick bounds',()=>{
  assert.equal(confirmedRebound(sample).limitMicros,65000);
  assert.equal(REBOUND.executionAuthority,'NONE');
  assert.deepEqual(candleFrame(market,[...history,{end_period_ts:close/1000,price:{low:'0.001'}}]),sample);
  assert.equal(candleFrame({...market,price_level_structure:'linear_cent'},history),null);
  assert.equal(candleFrame(market,[history[0]]),null);
  assert.equal(candleFrame(market,[...history,history[1]]),null);
  assert.ok(Number.isNaN(units('0.0520009',6)));
  for (const patch of [{lowTrade:16000},{closeAsk:50000},{closeAsk:110000},
    {closeAsk:51001},{lowAsk:17000},{volumeHundredths:0},{endMs:close}]) {
    assert.equal(confirmedRebound({...sample,recovery:{...sample.recovery,...patch}}),null);
  }
  for (const ask of [96000,100000]) {
    assert.equal(confirmedRebound({...sample,recovery:{...sample.recovery,closeAsk:ask}}).limitMicros,100000);
  }
});

test('public ask derives from NO bids and never verifies a stale, crossed or mismatched quote',()=>{
  const inspect = (patch={},now=boundary+3060) => inspectRebound(sample,{...snapshot,...patch},now);
  assert.equal(inspect().status,'ASK_OBSERVED');
  assert.equal(inspect().askMicros,62000);
  assert.equal(inspect().displayedHundredths,5010);
  assert.equal(inspect({yesAskMicros:66000}).status,'ABOVE_LIMIT');
  for (const patch of [{requestedMs:boundary+2999},{ticker:'other'},{receivedMs:boundary+3999},
    {yesBidMicros:63000},{yesAskDepthHundredths:0}]) assert.equal(inspect(patch).status,'UNVERIFIED_QUOTE');
  assert.equal(inspect({},boundary+4000).status,'UNVERIFIED_QUOTE');
  assert.equal(parseBook(ticker,{orderbook_fp:{...bookData.orderbook_fp,no_dollars:[]}},1,2),null);
});

test('one-shot observer reads public endpoints only, and rejects late candles',async()=>{
  let clock=boundary+20, delay=100;
  const seen=[];
  const get = async path=>{
    seen.push(path);
    if(path==='/markets') return {markets:[market]};
    if(path.endsWith('/candlesticks')) {clock+=delay;return {candlesticks:history};}
    assert.equal(path,'/markets/'+ticker+'/orderbook');
    assert.equal(clock,boundary+3000);
    clock+=80;
    return bookData;
  };
  const read = ()=>observe({get,now:()=>clock,wait:async ms=>{clock+=ms;}});
  assert.equal((await read()).status,'ASK_OBSERVED');
  assert.equal(seen.length,3);
  clock=boundary+1;delay=3100;
  assert.equal((await read()).status,'BAR_UNAVAILABLE');
  assert.equal(seen.length,5);
  assert.equal((await read()).status,'OUTSIDE_WINDOW');
});

test('archive trade cursor, identity, deduplication and subsecond boundaries are checked',async()=>{
  const trade={ticker,trade_id:'a',created_time:'2026-07-01T12:14:02.999999Z',
    count_fp:'50.00',yes_price_dollars:'0.0610',taker_outcome_side:'yes'};
  const api=async()=>({trades:[trade,trade,{...trade,trade_id:'b',created_time:'2026-07-01T12:14:03Z'}]});
  const tape=await fetchPrints(api,sample,close/1000);
  assert.equal(tape.length,2);
  assert.equal(capacity(tape,3000,65000,'volume'),5000);
  for (const data of [{trades:[trade],cursor:'again'},{trades:[{...trade,ticker:'wrong'}]},
    {trades:[trade,{...trade,count_fp:'10.00'}]}]) {
    await assert.rejects(fetchPrints(async()=>data,sample,close/1000));
  }
});

test('later favorable prints cannot erase an expensive first match in strict mode',()=>{
  const trades=[[3000000,66000,500,'yes'],[3000000,64000,5000,'yes'],
    [3020000,60000,3000,'no'],[4000000,61000,500,'yes']];
  assert.equal(capacity(trades,3000,65000,'volume'),5000);
  assert.equal(capacity(trades,3000,65000,'initial'),0);
  assert.throws(()=>capacity([...trades].reverse(),3000,65000,'volume'));
});

test('rebound uses actual allocation, reserves, fees and depleted cash, without reloading',()=>{
  const options={cash:49*ONE,stake:15*ONE,allocationBps:10000,lagMs:3000,quantity:50,mode:'initial'};
  const row={input:sample,result:'no',prints:[[3001000,63000,5000,'yes']]};
  const tape={first:close/1000-900,last:close/1000+900,counts:{signals:1},rows:[row]};
  const run = (opts={},source=tape)=>study(api,source,{...options,...opts});
  const required=Number(api.cashReservation(costs.fees,'IOC',65000,5000).allInMicros);
  assert.equal(run({stake:required-1}).trades,0);
  assert.equal(run({stake:required}).trades,1);
  assert.equal(run({stake:required,allocationBps:9999}).trades,0);
  assert.equal(run({cash:required-1}).trades,0);
  assert.equal(run().balance,options.cash-3250000-run().fees);
  const later={...sample,ticker:ticker+'B',closeMs:close+900000,
    previous:{...sample.previous,endMs:sample.previous.endMs+900000},
    recovery:{...sample.recovery,endMs:sample.recovery.endMs+900000}};
  const next={...row,input:later,result:'yes'};
  const two={...tape,counts:{signals:2},rows:[row,next]};
  assert.equal(run({cash:required},two).skippedCash,1);
  assert.equal(run({},two).wins,1);
  assert.equal(run({},two).excludingBest,run().net);
  assert.throws(()=>run({},{...two,rows:[row,row]}));
  assert.throws(()=>run({allocationBps:10001}));
  assert.throws(()=>run({quantity:0}));
});
