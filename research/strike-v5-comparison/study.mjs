import { createReadStream, writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { pathToFileURL } from 'node:url';
import { loadVersions } from './versions.mjs';
import { ONE, strategies } from './rules.mjs';
import { replay } from './replay.mjs';

export function score(trades, cash, stake) {
  let stopped = null, balance=cash, minimum=cash;
  let index = 0;
  let win=0,loss=0,flat=0,gain=0,pain=0,fees=0,cost=0,dd=0,peak=0,total=0,stress=0;
  let run=0, worstRun=0, bigWin=0, count12=0, fail12=0;
  const daily = new Map(), block=[];
  for (const {pnl,fees:f,cost:c,turnover,day} of trades) {
    if (stopped===null) {
      if (balance<stake) stopped=index;
      else {
        balance+=pnl;
        minimum=Math.min(minimum,balance);
        if(balance<stake) stopped=index+1;
      }
    }
    index++;
    if (pnl>0) { win++; gain+=pnl; run=0; }
    else if (pnl<0) { loss++; pain-=pnl; worstRun=Math.max(worstRun,++run); }
    else {flat++; run=0;}
    fees+=f; cost+=c; total+=pnl;
    stress+=pnl-4500*turnover;
    peak=Math.max(peak,total);
    dd=Math.max(dd,peak-total);
    bigWin=Math.max(bigWin,pnl);
    daily.set(day,(daily.get(day)??0)+pnl);
    block.push(pnl);
    if (block.length>12) block.shift();
    if (block.length===12 && block.filter(x=>x>0).length===10 && block.filter(x=>x<0).length===2) {
      count12++;
      if (block.reduce((s,x)=>s+Math.max(0,x),0)<2*block.reduce((s,x)=>s-Math.min(x,0),0)) fail12++;
    }
  }
  const days = [...daily.values()];
  const n=trades.length;
  const ratio=win && loss ? (5*gain*loss)/(pain*win) : null;
  const cluster = new Map();
  for (const t of trades) cluster.set(t.day,(cluster.get(t.day)??0)+t.pnl-total/n);
  const se=days.length>1 ? Math.sqrt([...cluster.values()].reduce((s,x)=>s+x*x,0)*days.length/(days.length-1))/n : null;
  return {n, stopped, balance:balance/ONE, minimum:minimum/ONE, win,loss,flat, net:total/ONE, fees:fees/ONE, gross:(total+fees)/ONE, cost:cost/ONE,
    winners:gain/ONE, losers:pain/ONE, averageWin:win?gain/ONE/win:null, averageLoss:loss?pain/ONE/loss:null,
    pf:pain ? gain/pain : null, tenVsTwo:ratio, count12, fail12, worstRun, drawdown:dd/ONE,
    stress:stress/ONE, noBestWin:(total-bigWin)/ONE, days:days.length,
    noBestDay:(total-Math.max(0,...days))/ONE,
    low95:se===null?null:(total/n-1.96*se)/ONE, high95:se===null?null:(total/n+1.96*se)/ONE};
}

// Validation selects a single candidate. Holdout can veto, never re-rank.
export function qualifies(r) {
  return r.stopped===null && r.n>=80 && r.days>=20 && r.loss>0 && r.win>0 && r.tenVsTwo>=2 &&
    r.net>0 && r.stress>0 && r.noBestDay>0 && r.low95>0 && r.count12>0 && r.fail12===0;
}
export function select(metrics) {
  const options=strategies.slice(0,3);
  const rank = options.filter(name=>qualifies(metrics.validation[name]))
    .sort((a,b)=>metrics.validation[b].net-metrics.validation[a].net);
  const selected=rank[0] ?? null;
  const better = group=>strategies.slice(3).every(b=>group[selected].net > group[b].net);
  const passed=!!selected && better(metrics.validation) && better(metrics.holdout) &&
    qualifies(metrics.holdout[selected]) && metrics.lag[selected].net>0 &&
    metrics.unit[selected].net>0 && metrics.observed[selected].net>0;
  return {selected, passed, liveAuthorization:false};
}

const fresh=()=>Object.fromEntries(strategies.map(k=>[k,{trades:[],attempts:0,rejected:0}]));
export async function study(path, stake, cash) {
  if (![stake,cash].every(v=>Number.isSafeInteger(v)&&v>0&&v<=1e12)) throw Error('positive microdollars required');
  const engines=await loadVersions();
  const groups = Object.fromEntries(['all','development','validation','holdout','verified','touch','lag','unit',
    'settlement','observed','observedTouch'].map(k=>[k,fresh()]));
  const config={stake,cash,capacity:10000,cadence:'minute',mode:'confirm',hold:false};
  let previous = -1, first, total=0, native=0;
  for await(const line of createInterface({input:createReadStream(path),crlfDelay:Infinity})) {
    const [ticker,start,yes,verified,rows,observed]=JSON.parse(line);
    if (start <= previous || ![0,1].includes(yes) || !ticker.startsWith('KXBTC15M-')) throw Error('bad tape');
    first??=start;
    previous=start;
    const day=new Date(start*1000).toISOString().slice(0,10);
    const split=day<'2026-08-01'?'development':day<'2026-11-01'?'validation':'holdout';
    function run(names,source,opts={}) {
      const result=replay(engines,source,(start+900)*1000,yes,{...config,...opts});
      for(const [k,r] of Object.entries(result)) for(const name of names) {
        const m=groups[name][k];
        if(r.attempted)m.attempts++;
        if(r.attempted && !r.position)m.rejected++;
        if(r.position)m.trades.push({...r.position,day,ticker});
      }
    }
    if (rows.length) {
      total++;
      run(['all',split,...(verified?['verified']:[])],rows);
      if(split==='holdout'){
        run(['touch'],rows,{mode:'touch'});
        run(['lag'],rows,{mode:'delayed'});
        run(['unit'],rows,{capacity:1});
        run(['settlement'],rows,{hold:true});
      }
    }
    if (observed.length) {
      native++;
      run(['observed'],observed,{cadence:'observed'});
      run(['observedTouch'],observed,{cadence:'observed', mode:'touch'});
    }
  }
  const metrics={};
  for(const [group,all] of Object.entries(groups)){
    metrics[group]={};
    for(const [k,r] of Object.entries(all)){
      metrics[group][k]={attempts:r.attempts,noConfirmation:r.rejected,...score(r.trades,cash,stake)};
    }
  }
  return {first,previous,total,native,config,metrics,selection:select(metrics),reversals:groups.all.Reversal.trades};
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [input,out,stake,cash]=process.argv.slice(2);
  const report=await study(input,Number(stake),Number(cash));
  writeFileSync(out,JSON.stringify(report,null,2)+'\n',{flag:'wx'});
  console.log(report.total,report.native,report.selection);
}
