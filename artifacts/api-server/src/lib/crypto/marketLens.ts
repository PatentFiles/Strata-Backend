import {discover,security,type PoolObservation} from './catalog';
import {type Mandate,type Method,networks,check,usdc,display,micros} from './mandate';
import {quoteExact} from './quotes';
import {currentIntelligence} from './intelligence';

type Point={at:number;price:number};
const ticks=new Map<string,Point[]>();
export function observePool(row:PoolObservation,at:number){
  const key=[row.network,row.address,row.pair].join(':');
  const points=ticks.get(key)??[];
  if(points.length&&at-points.at(-1)!.at>120000)points.length=0;
  if(!points.length||at-points.at(-1)!.at>=30000)points.push({price:Number(row.price),at});
  if(points.length>120)points.shift();
  if(ticks.size>=500&&!ticks.has(key))ticks.delete(ticks.keys().next().value!);
  ticks.set(key,points);
  return points.map(p=>p.price);
}

// Observations never become fill prices. Exit candidates are descriptive and cannot
// trigger short sales. A new sample is required after a gap or pool change.
export function inspectSeries(series:number[],method:Method){
  if(series.length<16||series.some(x=>!Number.isFinite(x)||x<=0))return 'warming up';
  const recent=series.slice(-16),last=recent[15]!,prior=recent[14]!;
  const average=recent.slice(0,-1).reduce((a,b)=>a+b,0)/15;
  const fast=recent.slice(-5).reduce((a,b)=>a+b,0)/5;
  const high=Math.max(...recent.slice(0,-1)),low=Math.min(...recent.slice(0,-1));
  if(method==='swing'){
    if(last<average*0.99&&prior<=low&&last>prior)return 'rebound below average';
    if(last>average*1.01&&prior>=high&&last<prior)return 'pullback above average';
  }
  if(method==='trend'){
    if(last>high&&fast>average*1.003)return 'upward breakout';
    if(last<low&&fast<average*0.997)return 'downward breakout';
  }
  if(method==='grid'&&high/low<1.08&&high/low>1.01){
    if(last<=low+(high-low)*0.2)return 'lower range';
    if(last>=high-(high-low)*0.2)return 'upper range';
  }
  if(method==='momentum'&&last>prior*1.01)return 'price acceleration';
  return 'no pattern';
}
export async function lens(chainId:number,plan:Mandate){
  const network=Object.keys(networks).find(n=>networks[n]===chainId);
  check(network,'chain_required');
  const targets=plan.selection==='manual'?plan.tokens.slice(0,5):[''];
  const sources=await Promise.allSettled(targets.map(t=>discover(network,t,t?'all':plan.sector)));
  const rows=sources.flatMap(s=>s.status==='fulfilled'?s.value.rows:[]).filter(r=>!plan.excluded.includes(r.address)&&r.address!==usdc[chainId]);
  const snap=currentIntelligence();
  const seen=new Set<string>();
  const whales=snap.whales.filter(w=>{
    if(w.chainId!==chainId||!w.txHash||(!plan.watched.includes(w.from)&&!plan.watched.includes(w.to)))return false;
    const k=[w.txHash,w.from,w.to,w.token,w.amount].join(':');
    if(seen.has(k))return false;seen.add(k);return true;
  }).map(w=>({from:w.from,to:w.to,token:w.token,hash:w.txHash,amount:w.amount.toString(),block:w.blockNumber}));
  return {
    partial:sources.some(s=>s.status==='rejected'||s.value.issues.length>0)||plan.selection==='manual'&&plan.tokens.length>5,
    whales,whaleFeedAvailable:[1,8453].includes(chainId)&&Date.now()-snap.observedAt<=30000&&!snap.missing.some(v=>v.startsWith('whales:'+chainId)),
    observations:rows.slice(0,12).map(row=>{
      const series=observePool(row,Date.now());
      return {symbol:row.symbol,address:row.address,samples:series.length,
        patterns:plan.rules.filter(r=>r.enabled).map(r=>({id:r.id,result:r.id==='whales'?'transfers only':r.id==='arbitrage'?'requires two executable legs':inspectSeries(series,r.id)}))};
    }),executionEnabled:false,
  };
}

export async function roundTrip(network:string,token:string,amount:string){
  const chain=networks[network];check(chain===1||chain===8453,'quotes_unsupported');
  const size=micros(amount);
  check(size>0n&&size<=1000000000000n&&token!==usdc[chain],'invalid_size');
  const [screen,market]=await Promise.all([security(network,token),discover(network,token,'all')]);
  const row=market.rows.find(r=>r.address===token);
  check(row,'no_verified_pool');
  const flags=[...screen.flags,...row.flags.filter(flag=>flag!=='volume revival')];
  if(flags.length)return {flags,executionEnabled:false};
  const start=Date.now(),base=usdc[chain]!;
  const buy=await quoteExact(chain,base,token,size,start);
  check(buy?.amountOut&&buy.executable&&!buy.stale,'no_buy_quote');
  const sell=await quoteExact(chain,token,base,BigInt(buy.amountOut));
  check(sell?.amountOut&&sell.executable&&!sell.stale&&Date.now()-start<=8000,'no_fresh_sell_quote');
  return {flags,amount:display(size),back:display(BigInt(sell.amountOut)),quotedAt:start,
    atomic:false,executionEnabled:false,excludesGas:true};
}
