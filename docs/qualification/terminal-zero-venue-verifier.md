# Exact passing venue boundary verifier

This is a fixture only. Test results: reviewed / terminal_zero_recross; native Mac PostgreSQL; valid actual signed-read adapter output from fake venue, persisted digest and full snapshot matched; 10 negative cases rejected, existing recross guard blocked, zero venue orders. This is not a live authorization, proof of a real Kalshi account, nor lease integration. Helper relative target is artifacts/api-server/src/lib/v13-production/terminalZeroVenueBoundary.fixture.ts.

```ts
import {canonical,digest,type Snapshot} from './types';
import {reconciliationObservation} from './reconciliationObservation';
type Row=Record<string,unknown>;
const millis=(x:unknown)=>x instanceof Date?x.getTime():Date.parse(String(x));
const natural=(x:unknown)=>typeof x==='string'&&/^(0|[1-9]\d*)$/.test(x);
const age=(now:number,then:number)=>Number.isSafeInteger(then)&&then<=now&&now-then<=5000;
export function inspectFreshCommittedTerminalZero(input:{
  accountId:string; ownerId:string; intentId:string; account:Row; intent:Row; observation:Row;
  snapshot:Snapshot; nowMs:number; localNonterminalCount:number; localPositionCount:number;
}) {
 const {accountId,ownerId,intentId,account,intent,observation,snapshot,nowMs}=input;
 const fail=(reason:string)=>({ok:false as const,reason});
 if(!accountId||!ownerId||!intentId||account.id!==accountId||account.owner_user_id!==ownerId||
    intent.account_id!==accountId||intent.id!==intentId||observation.account_id!==accountId)
   return fail('scope_mismatch');
 if(!Number.isSafeInteger(nowMs)||!age(nowMs,snapshot.observedAtMs)||
    snapshot.authenticated!==true||snapshot.complete!==true||snapshot.cashExact!==true||
    snapshot.unexplainedCashActivity!==false||!natural(snapshot.cashMicros)||
    String(snapshot.identity.subaccount)!==String(account.subaccount)||String(snapshot.identity.exchangeIndex)!==String(account.exchange_index)||
    snapshot.identity.keyFingerprint!==account.key_fingerprint)
   return fail('fresh_authenticated_snapshot_missing');
 const summary=reconciliationObservation(snapshot), snapshotDigest=summary.fullSnapshotDigest;
 if(observation.kind!=='RECONCILIATION'||typeof observation.id!=='string'||!observation.id||
    account.evidence_digest!==snapshotDigest||millis(account.reconciled_at)!==snapshot.observedAtMs||
    observation.digest!==digest(summary)||canonical(observation.payload)!==canonical(summary)||
    millis(observation.observed_at)<snapshot.observedAtMs||millis(observation.observed_at)>nowMs)
   return fail('current_durable_commit_mismatch');
 if(String(account.cash_micros)!==snapshot.cashMicros||String(account.reserved_micros)!=='0'||
    account.blocked_reason!==null||input.localNonterminalCount!==0||input.localPositionCount!==0||
    snapshot.positions.some(p=>p.quantityHundredths!=='0')||snapshot.orders.some(o=>o.terminal!==true))
   return fail('flat_account_not_proven');
 if(intent.kind!=='ENTRY'||intent.terminal!==true||intent.state!=='TERMINAL'||
    String(intent.filled_hundredths)!=='0'||String(intent.reserved_micros)!=='0'||intent.cancel_attempted!==false||
    typeof intent.exchange_order_id!=='string'||!intent.exchange_order_id||typeof intent.client_order_id!=='string'||
    !(snapshot.historyFromMs<=millis(intent.created_at)&&millis(intent.created_at)<=millis(intent.dispatch_at)&&
      millis(intent.dispatch_at)<=snapshot.observedAtMs))
   return fail('terminal_zero_not_proven');
 const order=snapshot.orders.filter(o=>o.orderId===intent.exchange_order_id||o.request.clientOrderId===intent.client_order_id);
 if(order.length!==1||order[0]!.orderId!==intent.exchange_order_id||
    order[0]!.request.clientOrderId!==intent.client_order_id||order[0]!.request.market!==intent.market||
    order[0]!.request.side!==intent.side||order[0]!.request.action!=='BUY'||order[0]!.request.timeInForce!=='IOC'||
    order[0]!.request.reduceOnly!==false||canonical(order[0]!.request)!==canonical(intent.request)||
    order[0]!.filledHundredths!=='0'||snapshot.fills.some(f=>f.orderId===intent.exchange_order_id||f.clientOrderId===intent.client_order_id))
   return fail('order_binding_or_fill_conflict');
 return {ok:true as const,accountId,intentId,observationId:observation.id,snapshotDigest,
   sourceObservedAtMs:snapshot.observedAtMs,executionAuthority:'NONE' as const};
}

```
