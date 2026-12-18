import {digest,requireProof,type Snapshot} from '../v13-production/types';
export const KNOWN_SETTLEMENT_CONFIRM='RECONCILE_MY_VERIFIED_WARREN_SETTLEMENT_AND_RELEASE_STOPPED_LEASE_NO_START';
export type KnownSettlementTarget={id:string;market:string;side:'YES'|'NO';quantityHundredths:string;basisMicros:string;reservedMicros:string};
const uint=(v:unknown):v is string=>typeof v==='string'&&/^(0|[1-9][0-9]{0,18})$/.test(v);
/** Only a known terminal filled entry with one independently verified final
 * settlement qualifies. This never treats missing evidence as a zero fill,
 * fabricates order finality, or derives a payout from the current BTC price. */
export function proveKnownSettlement(snapshot:Snapshot,target:KnownSettlementTarget,
 recordedIds:string[],cashBefore:string,now:number){
 requireProof(uint(cashBefore)&&[target.quantityHundredths,target.basisMicros,target.reservedMicros].every(uint)&&
  BigInt(target.quantityHundredths)>0n&&BigInt(target.reservedMicros)>0n,'warren_settlement_local_target_invalid');
 requireProof(snapshot.authenticated&&snapshot.complete&&snapshot.cashExact&&!snapshot.unexplainedCashActivity&&
  Number.isSafeInteger(now)&&snapshot.observedAtMs<=now&&now-snapshot.observedAtMs<=15000,'warren_settlement_signed_evidence_unverified');
 requireProof(snapshot.positions.every(p=>uint(p.quantityHundredths)&&BigInt(p.quantityHundredths)===0n)&&snapshot.orders.every(o=>o.terminal),
  'warren_settlement_exchange_exposure_remaining');
 const recorded=new Set(recordedIds);requireProof(recorded.size===recordedIds.length,'warren_settlement_event_history_ambiguous');
 requireProof(snapshot.fills.every(f=>recorded.has('fill:'+f.id)),'warren_settlement_unrecorded_fill_requires_review');
 const pending=snapshot.settlements.filter(s=>!recorded.has('settlement:'+s.id));
 requireProof(pending.length===1,'warren_settlement_exact_new_settlement_required');const s=pending[0]!;
 requireProof(s.market===target.market&&s.side===target.side&&s.quantityHundredths===target.quantityHundredths&&
  uint(s.payoutMicros)&&uint(s.feeMicros)&&s.occurredAtMs<=snapshot.observedAtMs,
  'warren_settlement_position_evidence_mismatch');
 const delta=BigInt(s.payoutMicros)-BigInt(s.feeMicros),after=BigInt(cashBefore)+delta;
 requireProof(after>=0n&&String(after)===snapshot.cashMicros,'warren_settlement_cash_does_not_balance');
 const originalIds=[...snapshot.fills.map(f=>'fill:'+f.id),...snapshot.settlements.map(x=>'settlement:'+x.id)];
 requireProof(recordedIds.every(id=>originalIds.includes(id)),'warren_settlement_retained_event_missing');
 return {market:target.market,side:target.side,quantityHundredths:target.quantityHundredths,
  settlementId:s.id,settlementDigest:digest(s),cashBeforeMicros:cashBefore,cashAfterMicros:String(after),
  cashDeltaMicros:String(delta),pnlMicros:String(delta-BigInt(target.basisMicros)),reservedBeforeMicros:target.reservedMicros};
}
