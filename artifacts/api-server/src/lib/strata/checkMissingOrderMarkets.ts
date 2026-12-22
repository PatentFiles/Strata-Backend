import {canonical, type Request, type Snapshot} from "../v13-production/types";
import type {orderHistoryDiagnostic} from "./orderHistoryDiagnostic";
import {personalAccountSnapshot, type OwnedKalshiRead} from "./personalExchangeRead";

type Row = Record<string, unknown>;
type Comparison = ReturnType<ReturnType<typeof orderHistoryDiagnostic>["compare"]>;
type Get = (path: "/trade-api/v2/historical/orders", query: string, signal: AbortSignal) => Promise<unknown>;
const row = (v:unknown):v is Row => !!v && typeof v === "object" && !Array.isArray(v);
// A modern order can still carry older parallel fields. Require every explicit
// amount to agree exactly, even when the primary mapper prefers its newer alias.
function units(v:unknown, places:number) {
  if(typeof v!=="string" && typeof v!=="number")return null;
  const n=String(v);
  if(!/^\d{1,12}(?:\.\d+)?$/.test(n) || n.length>19)return null;
  const [whole,fraction=""]=n.split(".");
  if(!whole||fraction.length>places)return null;
  return BigInt(whole+fraction.padEnd(places,"0"));
}
function consistent(o:Row,r:Request){
  const size=r.quantityVersion==="EXIT_HUNDREDTHS_V1"?BigInt(r.quantityHundredths):BigInt(r.contracts)*100n;
  const yes=BigInt(r.side==="YES"?r.limitMicros:1000000-r.limitMicros);
  const fields:[string,number,bigint][]=[
   ["initial_count",2,size],["initial_count_fp",2,size],["remaining_count",2,0n],["fill_count",2,0n],
   ["yes_price_dollars",6,yes],["no_price_dollars",6,1000000n-yes],["price_dollars",6,yes],
   ["price",6,yes],["yes_price",4,yes],["no_price",4,1000000n-yes]
  ];
  return fields.every(([key,precision,value])=>!(key in o)||units(o[key],precision)===value) &&
    (!("time_in_force" in o)||o.time_in_force==="immediate_or_cancel") &&
    (!("action" in o)||o.action===r.action.toLowerCase()) &&
    (!("side" in o)||o.side==="bid"||o.side==="ask"||o.side===r.side.toLowerCase());
}
const report = (status:"UNVERIFIED"|"CONFLICT"|"NOT_RETURNED"|"PARTIAL"|"RETURNED", missing=0, matched=0) =>
  ({status, missing, matched, readOnly:true as const, tradingAuthorized:false as const});

// Only in the explicit owner diagnostic after a complete current + historical comparison.
// Tickers are selected server-side. Never change the primary read, its rejection, or a receipt.
// The added GETs are bounded by both a four-page limit and the original diagnostic deadline.
export async function checkMissingOrderMarkets(input:{
  account:string; rows:Row[]; expected:Request[]; baseline:Snapshot; read:OwnedKalshiRead;
  comparison:Comparison; now:()=>number; get:Get;
}) {
  const {account,rows,expected,baseline,read,comparison,now,get}=input;
  try {
    if(comparison.status!=="COMPARED" || comparison.absentOther!==0 ||
       comparison.observed!==baseline.orders.length || comparison.expected!==expected.length ||
       read.historicalCoverageComplete!==true || !read.ok || !account ||
       !baseline.complete || !baseline.authenticated || !baseline.cashExact || baseline.unexplainedCashActivity ||
       baseline.identity.subaccount!==1 || baseline.identity.exchangeIndex!==2 ||
       read.observedAtMs!==baseline.observedAtMs || !Number.isSafeInteger(read.observedAtMs) ||
       read.observedAtMs<=0 || baseline.positions.length || baseline.orders.some(x=>!x.terminal))
      return report("UNVERIFIED");
    const seenClients=new Set(baseline.orders.map(x=>x.request.clientOrderId));
    const requests=new Map(expected.map(r=>[r.clientOrderId,r]));
    const local=new Map(rows.map(r=>[r.client_order_id,r]));
    const unseen=expected.filter(r=>!seenClients.has(r.clientOrderId));
    const markets=new Set(unseen.map(x=>x.market));
    const missing=new Set<string>();
    if(!unseen.length || unseen.length>64 || markets.size>2 ||
       rows.some(r=>r.account_id!==account) || local.size!==rows.length || requests.size!==expected.length ||
       seenClients.size!==baseline.orders.length || unseen.length!==comparison.zeros.filter(z=>z.result==="ABSENT").length ||
       unseen.length!==expected.length-baseline.orders.length) return report("UNVERIFIED");
    for(const r of unseen){
      const i=local.get(r.clientOrderId),id=i?.exchange_order_id;
      if(!i || !/^KXBTC15M-[A-Z0-9-]{4,48}$/.test(r.market) || typeof id!=="string" || !id ||
         i.market!==r.market || !i.request || canonical(i.request)!==canonical(r) ||
         i.state!=="TERMINAL" || i.terminal!==true || i.cancel_attempted!==false ||
         String(i.filled_hundredths)!=="0" || String(i.reserved_micros)!=="0" ||
         r.timeInForce!=="IOC" || i.side!==r.side ||
         (i.kind==="ENTRY" ? r.action!=="BUY" || r.reduceOnly!==false :
          i.kind!=="EXIT" || r.action!=="SELL" || r.reduceOnly!==true) ||
         missing.has(id) || baseline.orders.some(o=>o.orderId===id) ||
         baseline.fills.some(f=>f.orderId===id || f.clientOrderId===r.clientOrderId))
        return report("UNVERIFIED");
      missing.add(id);
    }
    const existing=new Map<string,Row>();
    for(const r of read.orders) {
      if(!row(r)||typeof r.order_id!=="string"||existing.has(r.order_id))return report("UNVERIFIED");
      existing.set(r.order_id,r);
    }
    const evidence:Row[]=[], observed=new Set<string>();
    // Allow a full four seconds for the optional comparison only when at least
    // five more remain for the original hold, history and final freshness checks.
    const start=now(),end=start+4000;
    if(!Number.isSafeInteger(start)||start<read.observedAtMs||end>read.observedAtMs+40000)return report("UNVERIFIED");
    const signal=AbortSignal.timeout(end-start);
    let last=start,pages=0;
    const late=()=>{
      const t=now();
      if(signal.aborted||!Number.isSafeInteger(t)||t<last||t>=end)return true;
      last=t;return false;
    };
    for(const ticker of markets){
      const cursors=new Set<string>();
      let cursor="";
      do {
        if(++pages>4 || late())return report("UNVERIFIED");
        const query="?limit=200&subaccount=1&exchange_index=2&ticker="+encodeURIComponent(ticker)+
          (cursor?"&cursor="+encodeURIComponent(cursor):"");
        const page=await get("/trade-api/v2/historical/orders",query,signal);
        if(late() || !row(page) || !Array.isArray(page.orders) || page.orders.length>200 ||
           typeof page.cursor!=="string" || page.cursor.trim()!==page.cursor || page.cursor.length>2048 ||
           (page.cursor && cursors.has(page.cursor)))return report("UNVERIFIED");
        cursor=page.cursor;
        if(cursor)cursors.add(cursor);
        for(const o of page.orders){
          if(!row(o)||o.ticker!==ticker||o.exchange_index!==2||(o.subaccount_number??o.subaccount)!==1||
            (o.subaccount!==undefined&&o.subaccount!==1)||typeof o.order_id!=="string"||!o.order_id||
            typeof o.client_order_id!=="string"||!o.client_order_id||observed.has(o.order_id))
            return report("CONFLICT");
          observed.add(o.order_id);
          const known=existing.get(o.order_id);
          if(known){
            if(canonical(known)!==canonical(o))return report("CONFLICT");
            continue;
          }
          const request=requests.get(o.client_order_id);
          if(!missing.has(o.order_id)||!request||request.market!==ticker||
            local.get(o.client_order_id)?.exchange_order_id!==o.order_id||!consistent(o,request)||
            o.status!=="canceled"||o.fill_count_fp!=="0.00"||o.remaining_count_fp!=="0.00"||
            (o.reduce_only!==undefined && o.reduce_only!==request.reduceOnly))return report("CONFLICT");
          evidence.push(o);
        }
      }while(cursor);
    }
    // Map a private copy using the original side, quantity, price, fee and fill validators.
    // This comparison is deliberately outside authorization and cannot supply another snapshot.
    const trial=personalAccountSnapshot(baseline.identity,{...read,orders:[...read.orders,...evidence]},expected);
    if(!("identity" in trial)||trial.orders.length!==baseline.orders.length+evidence.length||
       evidence.some(r=>!trial.orders.some(o=>o.orderId===r.order_id && o.terminal &&
         o.filledHundredths==="0" && o.request.clientOrderId===r.client_order_id)))return report("CONFLICT");
    if(late())return report("UNVERIFIED");
    return report(!evidence.length?"NOT_RETURNED":evidence.length===missing.size?"RETURNED":"PARTIAL",
      missing.size,evidence.length);
  } catch {return report("UNVERIFIED");}
}
