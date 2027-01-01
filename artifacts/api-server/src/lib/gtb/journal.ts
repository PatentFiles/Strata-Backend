import {createHash} from "node:crypto";
import type {Pool,PoolClient} from "pg";
import {encodeV5Order, type V5OrderRequest} from "../strike/v5/venueOrders";
import {
  claimV5Cancel, digestV5OrderState, reconcileV5Order, validRecord,
  type V5OrderRecord, type V5AuthenticatedSnapshot,
} from "../strike/v5/orderLifecycle";
import {GTB, plan, USD, type Inventory, type Budget, type Tape} from "./engine";

/** Internal custody adapter. Only a trusted account transaction can supply these
 * inputs. There is no browser endpoint to submit an intent, proof, or snapshot. */
export type Scope = {ownerId:string;accountId:string;accountBinding:string;policyHash:string};
export type Decision = Scope & {
  tape:Tape; inventory:Inventory; budget:Budget; feeCeiling:number;
  sequence:number; side:"YES"|"NO";
};
type Proof=Scope & {
  availableCashMicros:string; reservedMicros:string; openExposureHundredths:string;
  fillHistoryDigest:string; observedAtMs:number; ledgerRevision:number; complete:true;
  signedNetHundredths:string; orderReservationRemainingMicros:string;
};
type Reconciled=ReturnType<typeof reconcileV5Order>;
type Bill={clientId:string;reservationMicros:string;request:V5OrderRequest};
export interface Custody {
  // Lock the authoritative ledger, lease and policy. Recompute inventory, actual
  // fees, free cash and sequence in this transaction. Any mismatch must throw.
  reserve(tx:PoolClient, decision:Decision, bill:Bill):Promise<void>;
  // Apply only verified new fills and check cash/holdings. Return a proof only
  // after terminal reconciliation, in the same transaction as the journal update.
  account(tx:PoolClient, evidence:V5AuthenticatedSnapshot, change:Reconciled):Promise<Proof|null>;
}
function validate(s:Scope) {
  if (![s.ownerId,s.accountId].every(v=>/^[a-zA-Z0-9._:-]{1,128}$/.test(v)) ||
      ![s.accountBinding,s.policyHash].every(v=>/^[a-f0-9]{64}$/.test(v)))
    throw Error("gtb_scope_invalid");
}
function make(d:Decision,now:number) {
  validate(d);
  if (!Number.isSafeInteger(d.sequence)||d.sequence<1) throw Error("gtb_revision_invalid");
  const result=plan(d.tape,d.inventory,d.budget,now,d.feeCeiling);
  const q=result.bids.find(q=>q.side===d.side);
  if (result.action!=="QUOTE"||!q) throw Error("gtb_quote_unavailable");
  const id=createHash("sha256").update(JSON.stringify([GTB.id,d.ownerId,d.accountId,
    d.accountBinding,d.policyHash,d.tape.market,d.sequence,q.side])).digest("hex").slice(0,48);
  const clientId="gtb-"+id;
  const request:V5OrderRequest={market:d.tape.market,clientOrderId:clientId,side:q.side,
    action:"BUY",mode:"POST_ONLY_GTC",priceMicros:q.price,quantityHundredths:q.count*100,
    closeMs:d.tape.closeMs,decisionAtMs:now,bookObservedAtMs:d.tape.bookMs,
    bestYesBidMicros:d.tape.yesBid,bestYesAskMicros:USD-d.tape.noBid};
  encodeV5Order(request,now);
  const reservationMicros=String(BigInt(q.price+q.feeEach)*BigInt(q.count));
  const row:V5OrderRecord=validRecord({
    version:"V5_ORDER_1",ownerId:d.ownerId,accountId:d.accountId,accountBinding:d.accountBinding,
    policyHash:d.policyHash,intentId:id,clientOrderId:clientId,exchangeOrderId:null,
    market:request.market,side:q.side,action:"BUY",mode:"POST_ONLY_GTC",
    priceMicros:q.price,requestedHundredths:request.quantityHundredths,filledHundredths:0,
    observedFillIds:[],observedFillDigests:{},reservationMicros,phase:"SUBMISSION_UNKNOWN",
    revision:1,cancelAttemptCount:0,closeMs:request.closeMs,createdMs:now,lastObservedMs:now,
  });
  return {bill:{clientId,reservationMicros,request},row};
}

/** Commit the one-use claim before external I/O. Retain uncertainty on timeout,
 * crash, duplicate submission or missing exchange history. */
export class GtbJournal {
  constructor(private readonly db:Pool,private readonly custody:Custody,
              private readonly clock=Date.now){}
  private async transaction<T>(s:Scope,fn:(c:PoolClient)=>Promise<T>):Promise<T>{
    validate(s);
    const tx=await this.db.connect();
    let bad=false;
    try {
      await tx.query("BEGIN");
      await tx.query("SET LOCAL lock_timeout='2s'");
      await tx.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))",["gtb:"+s.accountId]);
      const result=await fn(tx);
      await tx.query("COMMIT");
      return result;
    }catch(e){try{await tx.query("ROLLBACK");}catch{bad=true;}throw e;}
    finally{tx.release(bad);}
  }
  private async load(tx:PoolClient,s:Scope,id:string){
    const r=await tx.query("SELECT detail FROM private.gtb_order_journal WHERE owner_ref=$1 AND account_ref=$2 AND client_id=$3 FOR UPDATE",
      [s.ownerId,s.accountId,id]);
    const v=r.rows[0]?.detail as V5OrderRecord|undefined;
    if(!v||v.clientOrderId!==id||v.policyHash!==s.policyHash||v.accountBinding!==s.accountBinding||
       v.ownerId!==s.ownerId||v.accountId!==s.accountId||v.mode!=="POST_ONLY_GTC"||v.action!=="BUY")
      throw Error("gtb_order_unavailable");
    return validRecord(v);
  }
  private async save(tx:PoolClient,v:V5OrderRecord){
    const r=await tx.query("UPDATE private.gtb_order_journal SET detail=$4 WHERE owner_ref=$1 AND account_ref=$2 AND client_id=$3",
      [v.ownerId,v.accountId,v.clientOrderId,JSON.stringify(validRecord(v))]);
    if(r.rowCount!==1) throw Error("gtb_order_changed");
  }
  // Contract inventory survives terminal orders. Both legs count even when
  // the venue immediately nets a pair and returns its collateral.
  private async inventory(tx:PoolClient,s:Scope,market:string) {
    const r=await tx.query(`SELECT
      coalesce(sum((detail->>'quantityHundredths')::bigint) FILTER (WHERE detail->>'side'='YES'),0) AS yes,
      coalesce(sum((detail->>'quantityHundredths')::bigint) FILTER (WHERE detail->>'side'='NO'),0) AS no,
      coalesce(sum((detail->>'grossMicros')::numeric+(detail->>'feeMicros')::numeric),0) AS paid
      FROM private.gtb_fill_journal WHERE owner_ref=$1 AND account_ref=$2 AND detail->>'market'=$3`,
      [s.ownerId,s.accountId,market]);
    return {yes100:Number(r.rows[0].yes),no100:Number(r.rows[0].no),netCost:BigInt(r.rows[0].paid)};
  }
  private async terminal(tx:PoolClient,row:V5OrderRecord,proof:Proof,e:V5AuthenticatedSnapshot) {
    const inv=await this.inventory(tx,row,row.market);
    const net=BigInt(inv.yes100)-BigInt(inv.no100);
    if(row.phase!=="TERMINAL_UNRECONCILED"||!proof.complete||
      row.ownerId!==proof.ownerId||row.accountId!==proof.accountId||
      row.accountBinding!==proof.accountBinding||row.policyHash!==proof.policyHash||
      proof.availableCashMicros!==e.cashMicros||!/^(0|[1-9][0-9]{0,19})$/.test(proof.reservedMicros)||
      proof.orderReservationRemainingMicros!=="0"||proof.signedNetHundredths!==String(net)||
      proof.openExposureHundredths!==String(net<0n?-net:net)||
      proof.fillHistoryDigest!==digestV5OrderState(row)||!Number.isSafeInteger(proof.ledgerRevision)||
      proof.ledgerRevision<1||!Number.isSafeInteger(proof.observedAtMs)||
      proof.observedAtMs<row.lastObservedMs||proof.observedAtMs>this.clock())
      throw Error("gtb_financial_evidence_mismatch");
    // Only this order's reservation is final. Never reset the market's risk.
    return {...row,phase:"TERMINAL_RECONCILED" as const,lastObservedMs:proof.observedAtMs,revision:row.revision+1};
  }
  claim(d:Decision) {
    return this.transaction(d,async tx=>{
      const inv=await this.inventory(tx,d,d.tape.market);
      if(d.inventory.yes100!==inv.yes100||d.inventory.no100!==inv.no100||d.inventory.netCost!==inv.netCost)
        throw Error("gtb_inventory_mismatch");
      const {bill,row}=make(d,this.clock());
      // At most one potentially live order per account and side. The other
      // leg is admissible only in the same batch with all reservations included.
      const prior=await tx.query("SELECT seq,detail FROM private.gtb_order_journal WHERE account_ref=$1 AND detail->>'phase'<>'TERMINAL_RECONCILED' FOR UPDATE",[d.accountId]);
      const latest=await tx.query("SELECT max(seq) AS seq FROM private.gtb_order_journal WHERE account_ref=$1",[d.accountId]);
      if(latest.rows[0].seq!==null && (Number(latest.rows[0].seq)>d.sequence ||
        (!prior.rowCount&&Number(latest.rows[0].seq)===d.sequence))) throw Error("gtb_stale_sequence");
      for(const p of prior.rows){
        const other=validRecord(p.detail);
        if(other.ownerId!==d.ownerId||other.policyHash!==d.policyHash||other.accountBinding!==d.accountBinding||
           other.market!==d.tape.market||other.side===d.side||other.phase!=="RESTING"||other.filledHundredths||
           other.priceMicros+row.priceMicros>=USD||Number(p.seq)!==d.sequence)
          throw Error("gtb_reconcile_first");
        if(d.budget.cash<BigInt(other.reservationMicros)+BigInt(bill.reservationMicros))
          throw Error("gtb_shared_cash");
        const otherFee=BigInt(other.reservationMicros)-BigInt(other.priceMicros)*BigInt(other.requestedHundredths/100);
        const currentFee=BigInt(bill.reservationMicros)-BigInt(row.priceMicros)*BigInt(row.requestedHundredths/100);
        const worst=[BigInt(other.reservationMicros)+currentFee,BigInt(bill.reservationMicros)+otherFee];
        if(d.inventory.yes100||d.inventory.no100||d.inventory.netCost!==0n||
           worst.some(x=>x>d.budget.stake||x>d.budget.portfolioRoom))throw Error("gtb_combined_risk");
      }
      await tx.query("INSERT INTO private.gtb_order_journal(owner_ref,account_ref,client_id,seq,detail) VALUES($1,$2,$3,$4,$5)",
        [d.ownerId,d.accountId,bill.clientId,d.sequence,JSON.stringify(row)]);
      await this.custody.reserve(tx,d,bill);
      // A delayed lock or reserve must not turn a fresh decision into a stale submission.
      encodeV5Order(bill.request,this.clock());
      return bill.request;
    });
  }
  cancel(s:Scope,id:string) {
    return this.transaction(s,async tx=>{
      const v=claimV5Cancel(await this.load(tx,s,id),this.clock());
      if(!v.claim||!v.state.exchangeOrderId)throw Error("gtb_cancel_unavailable");
      await this.save(tx,v.state);
      return {market:v.state.market,orderId:v.state.exchangeOrderId,subaccount:1 as const,exchangeIndex:2 as const};
    });
  }
  reconcile(s:Scope,id:string,snapshot:V5AuthenticatedSnapshot) {
    return this.transaction(s,async tx=>{
      const prior=await this.load(tx,s,id);
      if(snapshot.observedAtMs>this.clock())throw Error("gtb_future_observation");
      const change=reconcileV5Order(prior,snapshot);
      if(change.decision==="MISSING_ORDER_UNKNOWN")return change.decision;
      if(prior.phase==="TERMINAL_RECONCILED")return change.decision;
      if(prior.phase==="TERMINAL_UNRECONCILED"&&change.decision==="ACTIVE")
        throw Error("gtb_terminal_reopened");
      for(const f of change.newFills){
        if(BigInt(f.priceMicros)*BigInt(f.quantityHundredths)!==BigInt(f.grossMicros)*100n)
          throw Error("gtb_fill_cost_mismatch");
        await tx.query("INSERT INTO private.gtb_fill_journal(owner_ref,account_ref,client_id,fill_id,detail) VALUES($1,$2,$3,$4,$5)",
          [s.ownerId,s.accountId,id,f.id,JSON.stringify(f)]);
      }
      const proof=await this.custody.account(tx,snapshot,change);
      const row=proof?await this.terminal(tx,change.state,proof,snapshot):change.state;
      await this.save(tx,row);
      return change.decision;
    });
  }
}
