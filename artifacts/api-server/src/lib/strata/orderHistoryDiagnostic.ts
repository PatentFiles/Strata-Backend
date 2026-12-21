import { canonical, type Request, type Snapshot } from "../v13-production/types";

type Row = Record<string, unknown>;
type Lane = "current" | "historical";
type Zero = { kind: "ENTRY" | "EXIT"; orderTail: string;
  result: "ABSENT" | "CURRENT_ZERO" | "HISTORICAL_ZERO" | "BOTH_ZERO" };
const withheld = { status: "UNVERIFIED" } as const;
const object = (v:unknown):v is Row => !!v && typeof v==="object" && !Array.isArray(v);
function lane() {return {cursor:"", pages:0, complete:false, seen:new Set<string>(), ids:new Set<string>()};}

// One owner-initiated request. No signer, database, fetch, logger or write capability.
// Record provenance before the normal mapper merges duplicate order IDs. Never
// turn an absence into proof of cancellation, an archive, or trading authority.
export function orderHistoryDiagnostic() {
  const pages = {current:lane(), historical:lane()};
  const records = new Map<string, Row>();
  let failed = false;
  function observe(path:string,query:string,body:unknown) {
    const key: Lane | null = path==="/trade-api/v2/portfolio/orders" ? "current"
      : path==="/trade-api/v2/historical/orders" ? "historical" : null;
    if (!key || failed) return;
    const p=pages[key];
    const expected="?limit=200&subaccount=1&exchange_index=2"+
      (p.cursor ? "&cursor="+encodeURIComponent(p.cursor) : "");
    if (query!==expected || p.complete || ++p.pages>20 || !object(body) ||
        !Array.isArray(body.orders) || body.orders.length>200 || typeof body.cursor!=="string" ||
        body.cursor.trim()!==body.cursor || body.cursor.length>2048 ||
        (body.cursor && p.seen.has(body.cursor))) {failed=true;return;}
    for(const r of body.orders) {
      // Omitted scope is not positive evidence for this extra comparison.
      if(!object(r) || (r.subaccount_number??r.subaccount)!==1 ||
         (r.subaccount!==undefined && r.subaccount!==1) || r.exchange_index!==2 ||
         typeof r.order_id!=="string" || !r.order_id || typeof r.client_order_id!=="string" || !r.client_order_id) {
        failed=true;return;
      }
      const old=records.get(r.order_id);
      if(old && canonical(old)!==canonical(r)) {failed=true;return;}
      records.set(r.order_id,r);
      p.ids.add(r.order_id);
    }
    p.cursor=body.cursor;
    if (p.cursor) p.seen.add(p.cursor); else p.complete=true;
  }

  function compare(accountId:string, rows:Row[], expected:Request[], snapshot:Snapshot) {
    if(failed || !pages.current.complete || !pages.historical.complete ||
       !snapshot.authenticated || !snapshot.complete || !snapshot.cashExact ||
       snapshot.unexplainedCashActivity || snapshot.identity.subaccount!==1 ||
       snapshot.identity.exchangeIndex!==2 || rows.length>1000 ||
       records.size!==snapshot.orders.length) return withheld;
    const byClient=new Map(rows.map(r=>[r.client_order_id,r]));
    const pending=new Map(expected.map(r=>[r.clientOrderId,r]));
    const clients=new Set<string>(), venues=new Set<string>(), localIds=new Set<string>();
    if(!accountId || rows.some(r=>r.account_id!==accountId) ||
       rows.length!==byClient.size || pending.size!==expected.length) return withheld;
    for(const o of snapshot.orders) {
      const cid=o.request.clientOrderId, id=o.orderId, raw=records.get(id);
      if(!raw || raw.client_order_id!==cid || !pending.has(cid) ||
          byClient.get(cid)?.exchange_order_id!==id || clients.has(cid) || venues.has(id) ||
          canonical(o.request)!==canonical(pending.get(cid))) return withheld;
      clients.add(cid); venues.add(id);
    }
    const zeros:Zero[]=[], tails=new Set<string>();
    let absentOther=0;
    for(const [cid,request] of pending) {
      const r=byClient.get(cid), id=r?.exchange_order_id;
      if(!r || !cid || typeof id!=="string" || !id || localIds.has(id) ||
          !object(r.request) || canonical(request)!==canonical(r.request)) return withheld;
      localIds.add(id);
      const raw=records.get(id);
      if(r.filled_hundredths==null || String(r.filled_hundredths)!=="0") {
        if(!raw) absentOther++;
        continue;
      }
      if(r.terminal!==true || r.state!=="TERMINAL" || r.cancel_attempted!==false ||
         String(r.reserved_micros)!=="0" || (r.kind!=="ENTRY" && r.kind!=="EXIT") ||
         request.timeInForce!=="IOC" || request.market!==r.market || request.side!==r.side ||
         (r.kind==="ENTRY" ? request.action!=="BUY" || request.reduceOnly!==false :
             request.action!=="SELL" || request.reduceOnly!==true) ||
         snapshot.fills.some(f=>f.orderId===id || f.clientOrderId===cid)) return withheld;
      // The native mapper already verified side, limit, ticker and quantity.
      if(raw && (raw.client_order_id!==cid || raw.ticker!==request.market ||
          raw.status!=="canceled" || raw.fill_count_fp!=="0.00" ||
          raw.remaining_count_fp!=="0.00" || !snapshot.orders.some(o=>
            o.orderId===id && o.terminal && o.filledHundredths==="0"))) return withheld;
      const tail=id.slice(-8);
      if(!/^[0-9a-f]{8}$/i.test(tail) || tails.has(tail) || zeros.length>=64) return withheld;
      tails.add(tail);
      zeros.push({kind:r.kind,orderTail:tail,result:!raw?"ABSENT":pages.current.ids.has(id)
        ? pages.historical.ids.has(id)?"BOTH_ZERO":"CURRENT_ZERO":"HISTORICAL_ZERO"});
    }
    return {status:"COMPARED" as const,expected:pending.size, observed:records.size,
      current:pages.current.ids.size,historical:pages.historical.ids.size,
      overlap:pages.current.ids.size+pages.historical.ids.size-records.size,
      absentOther, zeros, readOnly:true as const, tradingAuthorized:false as const};
  }
  // Diagnostics must never change the standard proof decision.
  return {
    observe(...args: Parameters<typeof observe>) {
      try { observe(...args); } catch { failed=true; }
    },
    compare(...args: Parameters<typeof compare>) {
      try { return compare(...args); } catch { return withheld; }
    }
  };
}
