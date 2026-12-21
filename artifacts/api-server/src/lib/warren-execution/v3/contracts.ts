import type {PoolClient} from '@workspace/db';
import type {Account} from '../../v13-production/ledger';
import type {FeeEvidence} from '../../warren-value/v3/fees';
import type {EvidenceFill, LifecycleState, OrderPlan} from '../../warren-value/v3/lifecycle';
import {digest} from '../../warren-value/v3/spec';

/** Trusted SERVER adapters, never JSON accepted from a route.
 * A statistical report, browser flag and lifecycle effect are not authority.
 * No production composition root instantiates this binding yet. */
export const NATIVE_BINDING_VERSION = '1.0.0' as const;
export type NativeScope = Readonly<{
 accountId:string; ownerId:string; policyHash:string; keyFingerprint:string;
 holderId:string; fence:string;
}>;
export const accountBinding = (scope:NativeScope) => digest({
 accountId:scope.accountId,ownerId:scope.ownerId,keyFingerprint:scope.keyFingerprint,
 subaccount:1,exchangeIndex:2,
});
export type AuthorityPurpose = 'PREPARE'|'SUBMIT'|'CANCEL'|'RECONCILE'|'CONTROL';
export type LockedAuthority = Readonly<{lastCheck():void}>;
export interface NativeAdmission {
 /** Lock current owner policy, lease, credentials, selected strategy,
  * STOP/KILL, fee/source evidence and risk capacity using this SAME client.
  * Recovery remains available without entry/model qualification. */
 lock(tx:PoolClient, account:Account, purpose:AuthorityPurpose,
      plan:OrderPlan|null, nowMs:number):Promise<LockedAuthority>;
 /** Independently verified fee terms, not browser-supplied fee estimates. */
 fees(tx:PoolClient, account:Account, plan:OrderPlan, nowMs:number):Promise<FeeEvidence>;
}
export type NativeOrderObservation = {
 orderId:string; clientOrderId:string; planDigest:string; terminal:boolean;
 filledHundredths:number; fills:EvidenceFill[];
};
export type NativeSettlementObservation = {
 id:string; market:string; side:'YES'|'NO'; quantityHundredths:number;
 payoutMicros:string; feeMicros:string; occurredAtMs:number;
};
export type NativeSnapshot = {
 accountBinding:string; keyFingerprint:string; subaccount:1; exchangeIndex:2;
 complete:true; authenticated:true; unexplainedActivity:false;
 observedAtMs:number; historyFromMs:number; sourceDigest:string;
 /** TOTAL settled cash, not spendable cash net of resting exchange reserves.
  * The reader must prove this partition from authenticated venue records. */
 cashMicros:string; spendableCashMicros:string; restingReserveMicros:string;
 orders:NativeOrderObservation[];
 positions:{market:string;side:'YES'|'NO';quantityHundredths:number}[];
 settlements:NativeSettlementObservation[];
};
export interface NativeEvidenceReader {
 /** Complete authenticated account history, including earlier native intents.
  * Absence cannot be inferred from timeout, 404, partial pagination, wrong
  * shard, cancel ACK, stale read or a market-filtered positions response. */
 read(scope:NativeScope, historyFromMs:number):Promise<NativeSnapshot>;
}
export type WireRequest = Readonly<{
 operation:'SUBMIT'|'CANCEL'; intentId:string; market:string;
 orderId:string|null; body:Readonly<Record<string,unknown>>;
}>;
/** The coordinator invokes send once, synchronously after checking the original
 * locked transaction and all wire clocks. A failed probe never calls send. */
export type NativeWireGate = <T>(send:()=>Promise<T>)=>Promise<T>;
export interface NativeTransport {
 /** Server-authenticated, owner-bound, no-retry transport only.
  * Pass raw I/O to the one-use gate after preparing the request. A response is
  * acknowledgment only: no returned amount changes accounting. */
 execute(request:WireRequest, lastCheck:NativeWireGate):Promise<{orderId?:string}>;
}
export type NativeRuntime = {
 state:LifecycleState; activeIntentId:string|null; positionIntentId:string|null;
};
export type NativeResult = {
 state:LifecycleState; duplicate:boolean; command:object|null;
};
