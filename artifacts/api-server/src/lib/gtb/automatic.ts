import {GTB,USD,plan,risk,type Inventory,type Tape,type Bid,type Budget} from './engine';

export const minBig=(x:bigint,y:bigint)=>x<y?x:y;
export const LIVE_FEE=GTB.costAllowanceMicros;
export const quoteLifeMs=8000;
export type MarketBudget=Budget & {spent:bigint};
/**
 * The original plan bounds price and full loss. An indicative fair value
 * is not a win rate. Use the smaller one-leg quarter-Kelly quantity and
 * round DOWN. Never spend the stake again when a matched pair returns cash.
 */
export function automatic(t:Tape,inv:Inventory,b:MarketBudget,now:number,trace?:{reason?:string}):Bid[] {
  const pass=(reason:string):Bid[]=>{if(trace)trace.reason=reason;return [];};
  if(inv.pending.length||b.spent<0n||inv.netCost!==b.spent)return pass("gtb_pending");
  if(b.spent>=b.stake)return pass("gtb_budget_used");
  const free=minBig(b.cash,b.stake-b.spent);
  if(free<=0n)return pass("gtb_risk");
  const cap={stake:b.stake,cash:free,portfolioRoom:b.portfolioRoom};
  const base=plan(t,inv,cap,now,LIVE_FEE);
  if(base.action!=="QUOTE")return pass("gtb_"+base.reason.toLowerCase());
  const bids=base.bids;
  let n=bids[0]!.count;
  const gap=inv.yes100-inv.no100;
  if(!gap){
    // A single unpaired fill is a directional position. Model the two
    // possibilities separately, without assuming a hedge will be available.
    for(const q of bids){
      const direction=q.side==="YES"?1:-1;
      const fair=(direction===1?t.fairYes:USD-t.fairYes)-Math.max(0,-direction*t.adverseYes);
      const cost=q.price+q.feeEach;
      if(cost>=USD||fair<=cost)return [];
      const shares=minBig(free,b.portfolioRoom)*BigInt(fair-cost)/(4n*BigInt(USD-cost)*BigInt(cost));
      n=Math.min(n,Number(shares));
    }
  }else{
    // Only replace the missing leg if it improves the settlement floor.
    if(bids.length!==1||bids[0]!.side!==(gap>0?"NO":"YES"))return [];
    n=Math.min(n,Math.floor(Math.abs(gap)/100));
  }
  if(n<1)return pass("gtb_size_below_one");
  const proposed=bids.map(q=>({...q,count:n}));
  const end=risk({...inv,pending:proposed},cap);
  if(!end.within||end.reserve>free)return pass("gtb_risk");
  if(gap && end.reserve>=BigInt(n)*BigInt(USD))return [];
  return proposed;
}
