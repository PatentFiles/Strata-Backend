import {GTB,USD,plan,risk,type Inventory,type Tape,type Bid,type Budget} from './engine';

export const minBig=(x:bigint,y:bigint)=>x<y?x:y;
export const LIVE_FEE=GTB.costAllowanceMicros;
export const quoteLifeMs=8000;
export type MarketBudget=Budget & {spent:bigint;yesPaid:bigint;noPaid:bigint};

// Leave an odd cent unused. Each side has its own cumulative, fee-inclusive
// dollar cap. Prior matched collateral never replenishes either cap.
export const halfStake=(stake:bigint)=>stake/20000n*10000n;
export function automatic(t:Tape,inv:Inventory,b:MarketBudget,now:number,trace?:{reason?:string}):Bid[] {
  const pass=(reason:string):Bid[]=>{if(trace)trace.reason=reason;return [];};
  if(inv.pending.length||inv.netCost!==b.spent)return pass("gtb_pending");
  if(typeof b.yesPaid!=="bigint"||typeof b.noPaid!=="bigint"||
     b.yesPaid<0n||b.noPaid<0n||b.yesPaid+b.noPaid!==b.spent||
     (inv.yes100===0)!==(b.yesPaid===0n)||(inv.no100===0)!==(b.noPaid===0n))
    return pass("gtb_position");
  if(b.spent>=b.stake)return pass("gtb_budget_used");
  const free=minBig(b.cash,b.stake-b.spent),half=halfStake(b.stake);
  if(free<=0n)return pass("gtb_risk");
  const cap={stake:b.stake,cash:free,portfolioRoom:b.portfolioRoom};
  const base=plan(t,inv,cap,now,LIVE_FEE);
  if(base.action!=="QUOTE")return pass("gtb_"+base.reason.toLowerCase());
  const gap=inv.yes100-inv.no100;
  if(gap && (base.bids.length!==1||base.bids[0]!.side!==(gap>0?"NO":"YES")))
    return pass("gtb_position");
  // The common planner verifies quote eligibility, prices and depth. Use
  // its prices, then size each side independently against its own cash.
  // A partial inventory gap is never rounded up or crossed into a new bet.
  const targets:Bid[]=[];
  for(const q of base.bids){
    const yes=q.side==="YES",unit=q.price+q.feeEach;
    const room=half-(yes?b.yesPaid:b.noPaid);
    if(room<=0n)return pass("gtb_budget_used");
    if(unit>=USD)return pass("gtb_risk");
    const depth=yes?t.yesDepth:t.noDepth;
    const limit=Math.min(GTB.maxPerSide,depth,gap?Math.floor(Math.abs(gap)/100):GTB.maxPerSide);
    const count=Number(minBig(BigInt(limit),room/BigInt(unit)));
    if(count<1)return pass("gtb_size_below_one");
    targets.push({...q,count});
  }
  // Under tighter portfolio/cash limits, shrink both desired quantities
  // together. Never borrow the opposite budget or open a lone initial leg.
  const scale=Math.max(...targets.map(q=>q.count));
  const scaled=(n:number)=>targets.map(q=>({...q,count:Math.max(1,Math.floor(q.count*n/scale))}));
  let low=0,high=scale;
  while(low<high){
    const mid=Math.ceil((low+high)/2);
    const bound=risk({...inv,pending:scaled(mid)},cap);
    if(bound.within&&bound.reserve<=free)low=mid;
    else high=mid-1;
  }
  if(!low)return pass("gtb_risk");
  return scaled(low);
}
