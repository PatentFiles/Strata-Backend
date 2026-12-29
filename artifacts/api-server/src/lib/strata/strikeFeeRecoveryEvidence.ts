import { cashReservation as legacyReservation, fillCash, verifyFees, type FeeEvidence } from '../warren-value/v3/fees';
import { digest, requireProof, type Snapshot, type Request } from '../v13-production/types';

type Row=Record<string,unknown>;
const row=(v:unknown):Row=>{requireProof(v!==null&&typeof v==='object'&&!Array.isArray(v),'owner_arm_fee_recovery_evidence_invalid');return v as Row;};
const integer=(v:unknown)=>typeof v==='string'&&/^(0|[1-9]\d*)$/.test(v);
const demand=(ok:unknown)=>requireProof(ok,'owner_arm_fee_recovery_defect_not_proven');

/** Explain every historic fee-reserve overrun using the sealed, owner-bound
 * STRIKE 4.1.0 source and the actual signed SELL fills. A matching reason string
 * or a zero balance is insufficient. Other strategies and new unexplained
 * overruns cannot acquire this recovery route. This function performs no writes. */
export function proveStrikeFeeReserveDefect(owner:string,account:string,intents:Row[],sources:Row[],snapshot:Snapshot){
 const parents=new Map<string,{parent:Row;exits:Row[];fills:Snapshot['fills']}>();
 for(const fill of snapshot.fills.filter(f=>f.action==='SELL')){
  const exit=intents.find(i=>i.client_order_id===fill.clientOrderId);
  demand(exit?.kind==='EXIT'&&exit.account_id===account&&typeof exit.parent_id==='string');
  const parent=intents.find(i=>i.id===exit!.parent_id);
  demand(parent?.kind==='ENTRY'&&parent.account_id===account&&integer(parent.exit_fee_micros));
  const group=parents.get(String(parent!.id))??{parent:parent!,exits:[],fills:[]};
  if(!group.exits.some(i=>i.id===exit!.id))group.exits.push(exit!);
  group.fills.push(fill);parents.set(String(parent!.id),group);
 }
 const defects=[];
 for(const {parent,exits,fills} of parents.values()){
  const actual=fills.reduce((total,f)=>total+BigInt(f.feeMicros),0n);
  const reserved=BigInt(String(parent.exit_fee_micros));
  if(actual<=reserved)continue;
  const matches=sources.filter(s=>s.id===parent.strike_source_id);
  demand(matches.length===1);
  const source=matches[0]!,original=row(source.original_evidence);
  const scope=row(original.scope),intent=row(original.intent),decision=row(parent.decision);
  const fees=original.fees as FeeEvidence;
  demand(source.execution_account_id===account&&source.owner_user_id===owner&&source.market_ticker===parent.market&&
   source.evidence_digest===digest(original)&&source.decision_digest===intent.decisionDigest&&
   original.strategyId==='strike-quantitative-v4'&&original.version==='4.1.0'&&
   decision.strategyId===original.strategyId&&decision.version===original.version&&
   decision.parameterHash===original.parameterHash&&digest(decision.scope)===digest(scope)&&
   digest(decision.intent)===digest(intent)&&scope.policyHash===parent.policy_hash&&
   intent.action==='BUY'&&intent.market===parent.market&&intent.side===parent.side&&
   parent.terminal===true&&String(parent.reserved_micros)==='0');
  verifyFees(fees,String(parent.market),String(scope.accountBinding),Number(intent.decisionAtMs));
  demand(fees.precision==='DIRECT_0_0001'&&fees.takerRatePpm===70000&&fees.makerRatePpm===0&&
   fees.settlementFeeMicrosPerHundredth==='0'&&fees.termsDigest===parent.fee_fingerprint);
  const old=legacyReservation(fees,'IOC',Number(intent.priceMicros),Number(intent.centicontracts));
  demand(reserved===BigInt(old.exitCashMicros));
  for(const item of [parent,...exits]){
   const request=row(item.request) as Request;
   const d=row(item.decision);
   demand(item.account_id===account&&item.terminal===true&&String(item.reserved_micros)==='0'&&
    d.strategyId===original.strategyId&&d.version===original.version&&d.parameterHash===original.parameterHash&&
    item.capability_digest===digest({id:item.id,request,decision:d,policyHash:item.policy_hash,fee:item.fee_fingerprint}));
  }
  // Use the historical verified schedule as an upper bound, never reconstruct
  // a cheaper fee or rewrite a booked amount. Rounding rebates may reduce it.
  const allFills=snapshot.fills.filter(f=>f.clientOrderId===parent.client_order_id||fills.includes(f));
  for(const f of allFills){
   demand(integer(f.feeMicros)&&integer(f.quantityHundredths));
   const upper=fillCash(fees,'IOC',f.action,f.priceMicros,Number(f.quantityHundredths));
   demand(BigInt(f.feeMicros)<=BigInt(upper.netFeeMicros));
  }
  defects.push({entryId:String(parent.id),exitIds:exits.map(i=>String(i.id)).sort(),
   reservedExitFeeMicros:String(reserved),actualExitFeeMicros:String(actual),
   sourceEvidenceDigest:String(source.evidence_digest)});
 }
 demand(defects.length>0);
 return defects.sort((a,b)=>a.entryId.localeCompare(b.entryId));
}
