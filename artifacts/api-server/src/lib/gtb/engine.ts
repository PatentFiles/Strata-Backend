/** GTB has its own identity and risk arithmetic. A quote is not an order or a fill. */
export const GTB = Object.freeze({
  id: "gtb-get-the-bag-v1", name: "GTB · Get the Bag", version: "1.0.0", series: "KXBTC15M",
  maxBookAgeMs: 1000, maxSourceAgeMs: 3000, withdrawBeforeCloseMs: 20000,
  // Price cushions are explicit engineering hypotheses, not inferred private wallet settings.
  minimumEdgeMicros: 2500, shockBps: 6, maxPerSide: 10000,
  // Stress assumption for inspection only. A funded request needs actual owner-bound terms.
  costAllowanceMicros: 10000,
});
export const USD = 1_000_000;
export type Side = "YES" | "NO";
export type Tape = Readonly<{
  market: string; closeMs: number; bookMs: number; sourceMs: number;
  yesBid: number; noBid: number; yesDepth: number; noDepth: number;
  fairYes: number; uncertainty: number; adverseYes: number; moveBps: number;
}>;
export type Bid = Readonly<{ side: Side; price: number; count: number; feeEach: number }>;
export type Inventory = Readonly<{
  // Confirmed residual shares in hundredths. netCost includes fees less cash already returned.
  market: string; yes100: number; no100: number; netCost: bigint; pending: readonly Bid[];
}>;
export type Budget = Readonly<{
  stake: bigint; cash: bigint; portfolioRoom: bigint;
  // cash excludes other obligations, but includes the reserves for these pending bids.
}>;
export const ticker = /^KXBTC15M-\d{2}(?:JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|OCT|NOV|DEC)\d{6}(?:-(?:00|15|30|45))?$/;
const int = (x: number, min = 0, max = Number.MAX_SAFE_INTEGER) =>
  Number.isSafeInteger(x) && x >= min && x <= max;
const max = (a: bigint, b: bigint) => a > b ? a : b;
const min = (a: bigint, b: bigint) => a < b ? a : b;
export function risk(p: Inventory, b: Budget) {
  if (!ticker.test(p.market) || !int(p.yes100) || !int(p.no100) ||
      typeof p.netCost !== "bigint" || [b.stake,b.cash,b.portfolioRoom].some(x=>typeof x!=="bigint"||x<0n))
    throw Error("gtb_inventory_invalid");
  let yes = 0n, no = 0n, fees = 0n;
  for (const q of p.pending) {
    if ((q.side !== "YES" && q.side !== "NO") || !int(q.price,1,USD-1) ||
        !int(q.count,1,GTB.maxPerSide) || !int(q.feeEach,0,USD)) throw Error("gtb_bid_invalid");
    const gross = BigInt(q.count)*BigInt(q.price);
    if (q.side === "YES") yes += gross; else no += gross;
    fees += BigInt(q.count)*BigInt(q.feeEach);
  }
  // Bound every partial fill path. Count all losing bids, zero winning bids and all fees.
  const ifYes = BigInt(p.yes100)*10000n-p.netCost-no-fees;
  const ifNo = BigInt(p.no100)*10000n-p.netCost-yes-fees;
  const worst = max(0n,max(-ifYes,-ifNo));
  const reserve = yes+no+fees;
  return {ifYes,ifNo,worst,reserve,within:reserve<=b.cash && worst<=min(b.stake,b.portfolioRoom)};
}
export function flat(market: string): Inventory {
  return {market,yes100:0,no100:0,netCost:0n,pending:[]};
}
export type Intent = { action: "WAIT" | "CANCEL" | "QUOTE" | "KEEP"; reason: string; bids: Bid[] };
function wait(p: Inventory, reason: string): Intent {
  return {action:p.pending.length?"CANCEL":"WAIT",reason,bids:[]};
}
/** Price in USD millionths. Whole-cent quotes fit both cent and tapered-deci-cent books. */
export function plan(t: Tape, p: Inventory, b: Budget, now: number, feeEach: number): Intent {
  if (!int(now,1) || !int(t.closeMs,1) || t.closeMs%900000 || p.market!==t.market ||
      !int(t.bookMs,1,now) || !int(t.sourceMs,1,now) || now-t.bookMs>GTB.maxBookAgeMs ||
      now-t.sourceMs>GTB.maxSourceAgeMs || now<t.closeMs-900000 || t.bookMs<t.closeMs-900000)
    return wait(p,"STALE");
  if (t.closeMs-now<=GTB.withdrawBeforeCloseMs) return wait(p,"CLOSING");
  if (![t.yesBid,t.noBid].every(v=>int(v,100,USD-100)&&v%100===0) || t.yesBid+t.noBid>=USD ||
      ![t.fairYes,t.uncertainty,feeEach].every(v=>int(v,0,USD)) || !int(t.adverseYes,-USD,USD) ||
      !int(t.yesDepth) || !int(t.noDepth) || !Number.isFinite(t.moveBps)) return wait(p,"INVALID_BOOK");
  if (Math.abs(t.moveBps)>=GTB.shockBps) return wait(p,"FAST_MOVE");
  const initial=risk(p,b);
  if (!initial.within) return wait(p,"RISK");
  const gap=p.yes100-p.no100;
  const smaller: Side | null=gap>0?"NO":gap<0?"YES":null;
  const ordered: Side[]=smaller?[smaller]:["YES","NO"];
  // Match share counts, not dollars. At widely different prices an equal
  // cash split can create a large directional bet even if both legs fill.
  const legs: Bid[]=[];
  for (const side of ordered) {
    const yes=side==="YES";
    const fair=yes?t.fairYes:USD-t.fairYes;
    const adverse=Math.max(0,yes?-t.adverseYes:t.adverseYes);
    const top=yes?t.yesBid:t.noBid;
    const depth=yes?t.yesDepth:t.noDepth;
    const cap=fair-t.uncertainty-adverse-GTB.minimumEdgeMicros-feeEach;
    const price=Math.floor(Math.min(cap,top)/10000)*10000;
    if (price<=0 || price+(yes?t.noBid:t.yesBid)>=USD || depth<1) continue;
    legs.push({side,price,count:depth,feeEach});
  }
  // An initial pair requires two valid levels. A confirmed inventory gap
  // permits only the missing leg and never rounds a partial share up.
  if (legs.length!==ordered.length) return wait(p,"NO_SIZE");
  const bidsFor=(count:number)=>legs.map(leg=>({...leg,count}));
  let low=0,high=Math.min(GTB.maxPerSide,...legs.map(leg=>leg.count),
    smaller?Math.floor(Math.abs(gap)/100):GTB.maxPerSide);
  while (low<high) {
    const mid=Math.ceil((low+high)/2);
    const test=risk({...p,pending:bidsFor(mid)},b);
    if (test.within && test.reserve<=b.stake) low=mid;
    else high=mid-1;
  }
  const proposed=low?bidsFor(low):[];
  if (!proposed.length) return wait(p,"NO_SIZE");
  if (p.pending.length) {
    const unchanged=p.pending.length===proposed.length && proposed.every(q=>p.pending.some(r=>
      q.side===r.side&&q.count===r.count&&q.feeEach===r.feeEach&&q.price===r.price));
    return unchanged?{action:"KEEP",reason:"UNCHANGED",bids:[]}:wait(p,"REPRICE");
  }
  if (!risk({...p,pending:proposed},b).within) return wait(p,"RISK");
  return {action:"QUOTE",reason:smaller?"BALANCE":"PASSIVE",bids:proposed};
}
