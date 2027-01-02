import {canonical,digest,requireProof as check,type Snapshot} from "../v13-production/types";
import {GTB_ID,GTB_SPLIT_HASH,GTB_SPLIT_CONSENT,GTB_LEGACY_HASH,GTB_LEGACY_CONSENT} from "./identity";

type Row=Record<string,unknown>;
type Query={query(sql:string,args?:unknown[]):Promise<{rows:Row[]}>};
const fail="owner_renewal_reconciled_history_unverified";
const record=(v:unknown):v is Row=>v!==null&&typeof v==="object"&&!Array.isArray(v);
const uuid=(v:unknown):v is string=>typeof v==="string"&&/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(v);

// The GTB quote is an immutable record of the original owner grant. A new
// release or stake must not substitute its terms for historical orders.
// Validate the exact stored request, including expiry and client identity.
export function proveGtbEntry(i:Row,s:Row,account:string,owner:string){
  const r=i.request,d=i.decision,e=s.evidence;
  check(record(r)&&record(d)&&record(e)&&record(e.observation)&&record(e.observation.tape)&&
    Array.isArray(e.orders)&&e.orders.every(record),fail);
  const t=e.observation.tape,legs=e.orders.filter(q=>q.side===i.side);
  check(uuid(i.id)&&i.account_id===account&&i.kind==="ENTRY"&&i.parent_id===null&&
    i.terminal===true&&String(i.reserved_micros)==="0"&&
    typeof i.market==="string"&&/^KXBTC15M-[A-Za-z0-9-]+$/.test(i.market)&&
    (i.side==="YES"||i.side==="NO")&&i.client_order_id==="gtb-"+i.id&&
    uuid(s.id)&&s.id===i.gtb_source_id&&s.id===d.sourceId&&s.account_id===account&&s.owner_id===owner&&
    s.policy_hash===i.policy_hash&&s.client_id===i.client_order_id&&s.market===i.market&&s.side===i.side&&
    uuid(s.request_id)&&((s.parameter_hash===GTB_SPLIT_HASH&&s.consent===GTB_SPLIT_CONSENT)||
      (s.parameter_hash===GTB_LEGACY_HASH&&s.consent===GTB_LEGACY_CONSENT))&&
    uuid(s.batch_id)&&s.batch_id===d.batch&&i.crossing_key==="gtb:"+d.batch+":"+i.side&&
    d.strategyId===GTB_ID&&d.parameterHash===s.parameter_hash&&record(d.source)&&d.source.bot_strategy_id===GTB_ID&&
    d.sourceDigest===digest(e)&&typeof e.fence==="string"&&e.fence===d.workerFence&&
    t.market===i.market&&Number.isSafeInteger(t.bookMs)&&Number.isSafeInteger(t.closeMs)&&
    Number.isSafeInteger(e.expiresMs)&&Number(e.expiresMs)%1000===0&&
    Number(e.expiresMs)>Number(t.bookMs)&&Number(e.expiresMs)<=Number(t.closeMs)-20000&&
    e.orders.length<=2&&legs.length===1,fail);
  const q=legs[0]!;
  check(Number.isSafeInteger(q.count)&&Number(q.count)>0&&Number(q.count)<=999999999&&
    Number.isSafeInteger(q.price)&&Number(q.price)>=100&&Number(q.price)<=999900&&Number(q.price)%100===0&&
    canonical(r)===canonical({clientOrderId:i.client_order_id,market:i.market,side:i.side,action:"BUY",
      timeInForce:"GTC",postOnly:true,reduceOnly:false,contracts:q.count,limitMicros:q.price,expirationTimeMs:e.expiresMs})&&
    i.capability_digest===digest({id:i.id,request:r,decision:d,policyHash:i.policy_hash,fee:i.fee_fingerprint}),fail);
}

// One bounded, account-scoped read. These append-only tables have SELECT
// privileges only. The owner account and intent rows are fenced by the caller.
export async function readGtbRenewalProofs(db:Query,rows:Row[],account:string,owner:string){
  const entries=rows.filter(i=>i.gtb_source_id!=null);
  if(!entries.length)return null;
  const sources=(await db.query(`SELECT s.id,s.account_id,s.owner_id,s.request_id,s.client_id,s.policy_hash,
    s.batch_id,s.market,s.side,s.evidence,g.parameter_hash,g.consent,g.release_sha,g.selection_revision
    FROM private.strata_gtb_source s JOIN private.strata_gtb_selection g
      ON g.request_id=s.request_id AND g.account_id=s.account_id AND g.owner_id=s.owner_id AND g.policy_hash=s.policy_hash
    WHERE s.account_id=$1 AND s.owner_id=$2::uuid AND s.id=ANY($3::uuid[]) ORDER BY s.id LIMIT 1001`,
    [account,owner,entries.map(i=>i.gtb_source_id)])).rows;
  const byId=new Map(sources.map(s=>[s.id,s]));
  check(entries.length===sources.length&&byId.size===entries.length,fail);
  for(const i of entries){
    const s=byId.get(i.gtb_source_id);
    check(s,fail);
    proveGtbEntry(i,s,account,owner);
    byId.delete(s.id);
  }
  return digest(sources);
}

export function verifyGtbOrders(rows:Row[],snapshot:Snapshot){
  const entries=rows.filter(i=>i.gtb_source_id!=null);
  if(!entries.length)return;
  const orders=new Map(snapshot.orders.map(o=>[o.request.clientOrderId,o]));
  for(const i of entries){
    const o=orders.get(String(i.client_order_id));
    if(i.state==="BLOCKED"){
      check(!o&&!snapshot.fills.some(f=>f.clientOrderId===i.client_order_id),fail);
      continue;
    }
    check(i.state==="TERMINAL"&&o?.terminal&&o.orderId===i.exchange_order_id&&
      o.filledHundredths===String(i.filled_hundredths)&&canonical(o.request)===canonical(i.request),fail);
  }
}

// Replay the same signed net inventory rules as netGtbFill. Only a matched
// opposite GTB holding releases cash. Profit belongs to the older holding.
export function replayGtbOffset(rows:Row[],added:Row,remaining:Map<string,bigint>,
  basis:Map<string,bigint>,realized:Map<string,bigint>){
  const id=String(added.id);
  const others=rows.filter(i=>i.id!==id&&i.market===added.market&&(remaining.get(String(i.id))??0n)>0n);
  if(!others.length)return {payout:0n,profit:0n};
  const other=others[0]!,prior=String(other.id);
  check(others.length===1&&other.gtb_source_id&&other.side!==added.side,fail);
  const a=remaining.get(id)!,b=remaining.get(prior)!,qty=a<b?a:b;
  const remove=(key:string,total:bigint)=>{
    const cost=basis.get(key)!;
    const used=cost*qty/total;
    basis.set(key,cost-used);remaining.set(key,total-qty);
    return used;
  };
  const payout=qty*10000n,profit=payout-remove(id,a)-remove(prior,b);
  realized.set(prior,(realized.get(prior)??0n)+profit);
  return {payout,profit};
}
