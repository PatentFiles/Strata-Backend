import { randomUUID } from "node:crypto";

/** Local observation only. The shared transport already discarded its cause.
 * Never inspect exception objects, query strings, URLs, bodies or credentials. */
const operation = new Map([
  ["/trade-api/v2/portfolio/balance", "balance"],
  ["/trade-api/v2/portfolio/orders", "orders"],
  ["/trade-api/v2/historical/orders", "historical_orders"],
  ["/trade-api/v2/portfolio/fills", "fills"],
  ["/trade-api/v2/historical/fills", "historical_fills"],
  ["/trade-api/v2/portfolio/positions", "positions"],
  ["/trade-api/v2/portfolio/settlements", "settlements"],
]);

export function noteOwnedNetworkFailure(reason:string, path:string, signal?:AbortSignal):void {
  try {
    if (reason !== "kalshi_read_network_unavailable") return;
    const group=operation.get(path);
    if (!group) return;
    console.warn(JSON.stringify({event:"strata_owned_read_observation",version:1,
      component:"personal_exchange_read",operation:group,category:"network_error",
      cancellation:signal === undefined ? "unknown" : signal.aborted ? "observed" : "not_observed",
      cause:"unknown"}));
  } catch { /* A missing observation never changes the read. */ }
}

// Only a mapper-created refusal and the very same in-process read, identity and
// request array may be linked. Nothing is attached to the financial evidence.
const misses = new WeakMap<object,boolean>();
type Link={ref:string;identities:WeakSet<object>;requests:WeakSet<object>};
const links = new WeakMap<object,Link|null>();
export function markFillOrderMiss(failure:object,present:boolean):void {
  try { misses.set(failure,present); } catch { /* best effort */ }
}
export function fillOrderFields(failure:object,read:object,identity:object,requests:object) {
  try {
    const present=misses.get(failure);
    misses.delete(failure);
    const repeated=links.has(read);
    links.set(read,null);
    if (present===undefined) return {};
    if (!present) return {mappingDetail:"missing_order_reference"};
    if (repeated) return {mappingDetail:"no_matching_order_row"};
    const ref=randomUUID();
    links.set(read,{ref,identities:new WeakSet([identity]),requests:new WeakSet([requests])});
    return {mappingDetail:"no_matching_order_row",mappingRef:ref};
  } catch { return {}; }
}

/** A successful revalidated snapshot says nothing about the supervisor's
 * subsequent fence, ledger commit, position, settlement or provider cause. */
export function takeFillOrderObservation(read:object,identity:object,requests:object) {
  try {
    const link=links.get(read);
    if (!link) return undefined;
    links.set(read,null);
    if (!link.identities.has(identity)||!link.requests.has(requests)) return undefined;
    const mappingRef=link.ref;
    let emitted=false;
    return () => {
      if (emitted) return;
      emitted=true;
      try {
        console.info(JSON.stringify({event:"strata_owned_read_observation",version:1,
          component:"champion_history_retry",operation:"fill_order",category:"snapshot_revalidated",mappingRef}));
      } catch { /* No retry of diagnostic output. */ }
    };
  } catch { return undefined; }
}
