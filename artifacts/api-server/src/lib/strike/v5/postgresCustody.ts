import { randomUUID } from "node:crypto";
import type { Pool, PoolClient } from "@workspace/db";
import { cashReservation, verifyFees } from "../../warren-value/v3/fees";
import { digest } from "../../warren-value/v3/spec";
import { ProductionLedger, type Account } from "../../v13-production/ledger";
import type { Request, Snapshot as AccountSnapshot } from "../../v13-production/types";
import { approvedStrikeStakeMicros } from "../v4/stakeBudget";
import { buildV5WireCandidate } from "./requestBridge";
import { planV5, type V5Input } from "./opportunity";
import { WARREN_V5_BOT_ID, WARREN_V5_PARAMETER_HASH, WARREN_V5_VERSION } from "./spec";
import type { CalibrationArtifact } from "./probability";
import type { V5QualificationResult } from "./qualification";

/** Account-scoped, at-most-once V5 order custody on the EXISTING authoritative
 * V13 cash, intent, position and event ledger. All network writes require
 * separate qualification and one-use dispatch. No parallel balance ledger. */
const HASH = /^[a-f0-9]{64}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SHA = /^[0-9a-f]{40}$/;
export type V5PrepareResult = Readonly<{
  id:string; clientOrderId:string; request:Request; reservedMicros:string;
  sourceId:string; v5DecisionDigest:string; stage:"PREPARED";
}>;

export class PostgresV5Custody {
  readonly ledger: ProductionLedger;
  constructor(private readonly pool:Pool,readonly ownerId:string,
    readonly accountId:string,readonly policyHash:string,readonly releaseSha:string,
    private readonly now:()=>number=Date.now) {
    if(!UUID.test(ownerId)||!HASH.test(policyHash)||!SHA.test(releaseSha)||
      !/^[A-Za-z0-9:_-]{1,128}$/.test(accountId))throw Error("v5_custody_scope_invalid");
    this.ledger=new ProductionLedger(pool,accountId);
  }
  private async fencedOwner(tx:PoolClient,a:Account,opts:{mustArm:boolean;modelDigest?:string}) {
    if(a.id!==this.accountId||a.owner_user_id!==this.ownerId||
      String(a.subaccount)!=="1"||String(a.exchange_index)!=="2"||
      !a.commissioned||!a.cash_precision_verified||a.blocked_reason!==null)
      throw Error("v5_account_authority_unverified");
    if(opts.mustArm&&(a.kill_switch||!a.execution_enabled))
      throw Error("v5_account_stopped");
    const s=(await tx.query("SELECT bot_id,bot_fingerprint,policy_hash,release_sha FROM private.strata_owner_bot_selection WHERE execution_account_id=$1 AND owner_user_id=$2::uuid FOR SHARE",
      [this.accountId,this.ownerId])).rows;
    if(s.length!==1||s[0].bot_id!==WARREN_V5_BOT_ID||
      s[0].bot_fingerprint!==WARREN_V5_PARAMETER_HASH||
      s[0].policy_hash!==this.policyHash||s[0].release_sha!==this.releaseSha)
      throw Error("v5_owner_selection_changed");
    const p=(await tx.query("SELECT state,policy_hash,max_entry_stake_cents,max_entry_all_in_cents FROM v13_live_money_policy WHERE id=$1 AND execution_account_id=$2 AND created_by=$3 AND approved_by=$3 FOR SHARE",
      [a.policy_id,this.accountId,this.ownerId])).rows;
    if(p.length!==1||p[0].state!=="APPROVED"||p[0].policy_hash!==this.policyHash)
      throw Error("v5_approved_stake_policy_unverified");
    const w=(await tx.query("SELECT state,arm_requested,account_kill,fencing_token,heartbeat_at FROM private.kalshi_account_worker_lease WHERE execution_account_id=$1 AND owner_user_id=$2::uuid FOR SHARE",
      [this.accountId,this.ownerId])).rows;
    if(opts.mustArm&&(w.length!==1||w[0].state!=="owned"||
      w[0].arm_requested!==true||w[0].account_kill!==false||
      !Number.isSafeInteger(Number(w[0].fencing_token))||
      this.now()-new Date(w[0].heartbeat_at).getTime()>15_000))
      throw Error("v5_owner_lease_unverified");
    // A model release can only be written by an independent privileged
    // reviewer, NEVER by the ordinary restricted API runtime role.
    const release=(await tx.query("SELECT calibration_artifact,calibration_input_digest,qualification_report,qualification_digest,admitted,bot_parameter_hash,model_evidence_observed_at,expires_at FROM private.strata_warren_v5_model_release WHERE execution_account_id=$1 AND owner_user_id=$2::uuid AND release_sha=$3 FOR SHARE",
      [this.accountId,this.ownerId,this.releaseSha])).rows;
    if(release.length!==1||release[0].admitted!==true||
      release[0].bot_parameter_hash!==WARREN_V5_PARAMETER_HASH||
      !HASH.test(String(release[0].qualification_digest))||
      new Date(release[0].expires_at).getTime()<=this.now())
      throw Error("v5_model_release_missing_or_expired");
    const model=release[0].calibration_artifact as CalibrationArtifact;
    const report=release[0].qualification_report as V5QualificationResult;
    if(!model||model.version!=="WARREN_V5_CALIBRATION_1"||
      model.admittedForOpportunityScreening!==true||
      model.inputDigest!==release[0].calibration_input_digest||
      !report||report.version!=="WARREN_V5_RELEASE_QUALIFICATION_1"||
      report.admitted!==true||report.reconciledCompletedMarkets<100||
      report.independentMarketCount<400||
      !/^[1-9]\d*$/.test(String(report.realizedNetMicros))||
      typeof report.lower95WinRate!=="number"||report.lower95WinRate<=0.5||
      report.evidenceDigest!==release[0].qualification_digest||
      new Date(release[0].model_evidence_observed_at).getTime()>this.now())
      throw Error("v5_model_and_realized_evidence_not_qualified");
    if(opts.modelDigest&&model.inputDigest!==opts.modelDigest)
      throw Error("v5_calibration_digest_mismatch");
    return {stake:approvedStrikeStakeMicros(p[0].max_entry_stake_cents,p[0].max_entry_all_in_cents),
      model,workerFence:Number(w[0]?.fencing_token??0)};
  }
  /** STOP/KILL cancels must remain possible even if the original model or
   * execution lease expires. An account BLOCK does not authorize new buys,
   * but does not strand an existing resting order that needs cancellation. */
  private verifyCancelOwner(a:Account) {
    if(a.id!==this.accountId||a.owner_user_id!==this.ownerId||
      String(a.subaccount)!=="1"||String(a.exchange_index)!=="2"||
      !/^[a-f0-9]{64}$/.test(a.key_fingerprint))
      throw Error("v5_cancel_account_scope_invalid");
  }
  async prepare(snapshot:V5Input):Promise<V5PrepareResult> {
    const decision=planV5(snapshot);
    if(decision.action!=="BUY_IOC"&&decision.action!=="QUOTE_MAKER")
      throw Error("v5_entry_not_economically_qualified");
    const candidate=buildV5WireCandidate(snapshot,decision);
    const now=this.now();
    if(Math.abs(now-snapshot.nowMs)>3_000||snapshot.stop||snapshot.kill||
      snapshot.unresolvedOrder||snapshot.held||
      snapshot.accountBinding!==digest({accountId:this.accountId,ownerId:this.ownerId}))
      throw Error("v5_stale_or_unowned_entry");
    verifyFees(snapshot.fees,snapshot.market,snapshot.accountBinding,now);
    const mode=candidate.request.mode,price=candidate.request.priceMicros;
    const qty=candidate.request.quantityHundredths;
    const required=cashReservation(snapshot.fees,mode,price,qty);
    const reserved=BigInt(required.allInMicros);
    if(reserved<=0n||reserved>=1_000_000_000_000_000_000n)
      throw Error("v5_entry_reserve_invalid");
    const id=candidate.request.clientOrderId.slice(5);
    if(!UUID.test(id))throw Error("v5_original_wire_id_invalid");
    return this.ledger.transaction(async(tx,a)=>{
      const {stake,model,workerFence}=await this.fencedOwner(tx,a,
        {mustArm:true,modelDigest:snapshot.calibration.inputDigest});
      if(digest(snapshot.calibration)!==digest(model)||workerFence<1)
        throw Error("v5_calibration_not_original");
      if(a.fee_artifact_digest!==snapshot.fees.scheduleDigest)
        throw Error("v5_fee_source_not_pinned");
      if(reserved>BigInt(stake)||reserved>BigInt(snapshot.stakeLimitMicros)||
        reserved>BigInt(snapshot.allocationRemainingMicros)||
        reserved>BigInt(a.cash_micros)-BigInt(a.reserved_micros))
        throw Error("v5_stake_or_cash_insufficient");
      const prior=(await tx.query("SELECT id FROM v13_production_intent WHERE account_id=$1 AND (terminal IS NOT TRUE OR reserved_micros<>0) LIMIT 1",
        [this.accountId])).rows;
      const held=(await tx.query("SELECT id FROM v13_production_position WHERE account_id=$1 AND quantity_hundredths>0 LIMIT 1",
        [this.accountId])).rows;
      if(prior.length||held.length)throw Error("v5_prior_order_or_position_unreconciled");
      if((await tx.query("SELECT id FROM v13_production_intent WHERE client_order_id=$1 LIMIT 1",
        [candidate.request.clientOrderId])).rows.length)throw Error("v5_duplicate_order_id");
      const sourceId=randomUUID();
      const horizon=Math.round((snapshot.closeMs-snapshot.nowMs)/1000);
      if(horizon<5||horizon>850)throw Error("v5_source_horizon_invalid");
      const original={strategy:WARREN_V5_BOT_ID,version:WARREN_V5_VERSION,
        market:snapshot.market,observedAtMs:snapshot.nowMs,closeMs:snapshot.closeMs,
        yes:snapshot.yes,no:snapshot.no,modelProbability:snapshot.rawYesProbability,
        uncertainty:snapshot.modelUncertainty,bookObservedAtMs:snapshot.bookObservedAtMs,
        modelInputDigest:snapshot.calibration.inputDigest,
        feeTermsDigest:snapshot.fees.termsDigest,
        candidateDigest:candidate.implementationDigest};
      const sourceDigest=digest(original);
      await tx.query("INSERT INTO private.strata_warren_v5_live_source (id,execution_account_id,owner_user_id,market_ticker,observed_at,market_close_at,score_horizon_seconds,raw_yes_probability_ppm,model_uncertainty_ppm,yes_ask_micros,no_ask_micros,evidence_digest,original_evidence) VALUES($1,$2,$3::uuid,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)",
        [sourceId,this.accountId,this.ownerId,snapshot.market,
          new Date(snapshot.nowMs),new Date(snapshot.closeMs),horizon,
          Math.round(snapshot.rawYesProbability*1_000_000),
          Math.round(snapshot.modelUncertainty*1_000_000),
          snapshot.yes.askMicros,snapshot.no.askMicros,
          sourceDigest,JSON.stringify(original)]);
      const request:Request={
        market:snapshot.market,side:candidate.request.side,action:"BUY",
        limitMicros:price,timeInForce:mode==="IOC"?"IOC":"GTC",
        ...(mode==="POST_ONLY_GTC"?{postOnly:true as const,expirationTimeMs:snapshot.closeMs-10_000}:{}),
        reduceOnly:false,clientOrderId:candidate.request.clientOrderId,
        contracts:qty/100,
      };
      const evidence={strategyId:WARREN_V5_BOT_ID,version:WARREN_V5_VERSION,
        parameterHash:WARREN_V5_PARAMETER_HASH,workerFence,
        implementationDigest:candidate.implementationDigest,
        sourceId,sourceDigest,modelInputDigest:snapshot.calibration.inputDigest,
        feeTermsDigest:snapshot.fees.termsDigest,
        risk:{allInMicros:required.allInMicros,exitFeeMicros:required.exitCashMicros,
          quantityHundredths:String(qty),priceMicros:price,
          mode,expectedNetMicros:decision.expectedNetMicros,savedStakeMicros:stake},
        source:{evaluated_at:new Date(snapshot.nowMs).toISOString(),bot_strategy_id:WARREN_V5_BOT_ID},
        policy:{maxQuoteAgeMs:3000}};
      const crossing=snapshot.market+":v5:"+candidate.implementationDigest.slice(0,24);
      const capability=digest({id,request,decision:evidence,policyHash:this.policyHash,
        fee:snapshot.fees.termsDigest});
      await tx.query("INSERT INTO v13_production_intent (id,account_id,evaluation_id,direct_source_id,v5_source_id,crossing_key,kind,market,side,request,decision,policy_hash,fee_fingerprint,capability_digest,client_order_id,reserved_micros,exit_fee_micros) VALUES($1,$2,NULL,NULL,$3,$4,'ENTRY',$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)",
        [id,this.accountId,sourceId,crossing,request.market,request.side,
         JSON.stringify(request),JSON.stringify(evidence),
         this.policyHash,snapshot.fees.termsDigest,capability,
         request.clientOrderId,required.allInMicros,required.exitCashMicros]);
      await tx.query("INSERT INTO v13_production_position (id,account_id,market,side) VALUES($1,$2,$3,$4)",
        [id,this.accountId,snapshot.market,request.side]);
      a.reserved_micros=String(BigInt(a.reserved_micros)+reserved);
      await this.ledger.observe(tx,"V5_PREPARED",
        {id,sourceId,clientOrderId:request.clientOrderId,
         modelInputDigest:snapshot.calibration.inputDigest,
         reservedMicros:required.allInMicros,notAFill:true});
      await this.ledger.persist(tx,a);
      await this.ledger.assertConservation(tx,a);
      return {id,clientOrderId:request.clientOrderId,request,
        reservedMicros:required.allInMicros,sourceId,
        v5DecisionDigest:candidate.implementationDigest,stage:"PREPARED" as const};
    });
  }

  /** A committed claim consumes the one and only live submission attempt.
   * An unknown response after that claim retains full cash reservation. */
  async claimSubmit(intentId:string) {
    if(!UUID.test(intentId))throw Error("v5_intent_id_invalid");
    return this.ledger.transaction(async(tx,a)=>{
      const {workerFence}=await this.fencedOwner(tx,a,{mustArm:true});
      const rows=(await tx.query("SELECT * FROM v13_production_intent WHERE id=$1 AND account_id=$2 FOR UPDATE",
        [intentId,this.accountId])).rows;
      const i=rows[0];
      if(rows.length!==1||i.state!=="PREPARED"||i.terminal||
        i.cancel_attempted||i.exchange_order_id!==null||
        i.decision?.strategyId!==WARREN_V5_BOT_ID||
        i.decision?.parameterHash!==WARREN_V5_PARAMETER_HASH||
        i.decision?.workerFence!==workerFence||!i.v5_source_id||
        i.capability_digest!==digest({id:i.id,request:i.request,decision:i.decision,
          policyHash:i.policy_hash,fee:i.fee_fingerprint})||
        i.client_order_id!=="v13p-"+i.id||
        !UUID.test(i.id))
        throw Error("v5_submit_already_claimed_or_unowned");
      await tx.query("UPDATE v13_production_intent SET state='DISPATCHED',dispatch_at=clock_timestamp() WHERE id=$1 AND account_id=$2 AND state='PREPARED'",
        [intentId,this.accountId]);
      await this.ledger.observe(tx,"V5_SUBMISSION_CLAIMED",{
        intentId,clientOrderId:i.client_order_id,retryAuthorized:false});
      await this.ledger.persist(tx,a);
      return {intentId,clientOrderId:String(i.client_order_id),
        request:i.request as Request,claimed:true as const};
    });
  }

  /** The exchange ACK is advisory only. A lost response does not authorize
   * another POST, cash release, position update, or a new market entry. */
  async recordSubmitOutcome(intentId:string,
    outcome:{acknowledgedOrderId:string|null;reason:"ACK"|"UNKNOWN"}) {
    if(!UUID.test(intentId)||(outcome.acknowledgedOrderId!==null&&
      !/^[A-Za-z0-9_.:-]{1,128}$/.test(outcome.acknowledgedOrderId)))
      throw Error("v5_post_result_invalid");
    return this.ledger.transaction(async(tx,a)=>{
      this.verifyCancelOwner(a);
      const rows=(await tx.query("SELECT id,state,decision,exchange_order_id FROM v13_production_intent WHERE id=$1 AND account_id=$2 FOR UPDATE",
        [intentId,this.accountId])).rows;
      const i=rows[0];
      if(rows.length!==1||i.decision?.strategyId!==WARREN_V5_BOT_ID||
        !["DISPATCHED","UNKNOWN"].includes(i.state)||
        (i.exchange_order_id&&i.exchange_order_id!==outcome.acknowledgedOrderId))
        throw Error("v5_post_outcome_not_owned");
      await tx.query("UPDATE v13_production_intent SET state='UNKNOWN',exchange_order_id=COALESCE(exchange_order_id,$3) WHERE id=$1 AND account_id=$2 AND state IN ('DISPATCHED','UNKNOWN')",
        [intentId,this.accountId,outcome.acknowledgedOrderId]);
      await this.ledger.observe(tx,"V5_POST_UNRECONCILED",{
        intentId,reason:outcome.reason,retryAuthorized:false,
        ...(outcome.acknowledgedOrderId?{orderId:outcome.acknowledgedOrderId}:{})});
      await this.ledger.persist(tx,a);
      return {state:"UNKNOWN" as const,reservationReleased:false};
    });
  }

  /** An owner STOP or KILL must not make cancellation impossible. Account
   * ownership and original intent remain mandatory, even after STOP. */
  async claimCancel(intentId:string) {
    if(!UUID.test(intentId))throw Error("v5_intent_id_invalid");
    return this.ledger.transaction(async(tx,a)=>{
      this.verifyCancelOwner(a);
      const rows=(await tx.query("SELECT id,request,decision,exchange_order_id,terminal,cancel_attempted,state,policy_hash,fee_fingerprint,capability_digest,v5_source_id,client_order_id FROM v13_production_intent WHERE id=$1 AND account_id=$2 FOR UPDATE",
        [intentId,this.accountId])).rows;
      const i=rows[0];
      if(rows.length!==1||i.decision?.strategyId!==WARREN_V5_BOT_ID||
        i.decision?.parameterHash!==WARREN_V5_PARAMETER_HASH||
        i.policy_hash!==this.policyHash||!i.v5_source_id||
        i.request?.timeInForce!=="GTC"||i.request?.reduceOnly!==false||
        i.request?.action!=="BUY"||i.client_order_id!=="v13p-"+i.id||
        i.capability_digest!==digest({id:i.id,request:i.request,decision:i.decision,
          policyHash:i.policy_hash,fee:i.fee_fingerprint})||
        i.terminal||i.cancel_attempted||
        !i.exchange_order_id||!["UNKNOWN","DISPATCHED"].includes(i.state))
        throw Error("v5_cancel_not_claimable");
      await tx.query("UPDATE v13_production_intent SET cancel_attempted=true,state='UNKNOWN' WHERE id=$1 AND account_id=$2 AND cancel_attempted=false",
        [intentId,this.accountId]);
      await this.ledger.observe(tx,"V5_CANCEL_CLAIMED",{
        intentId,orderId:i.exchange_order_id,retryAuthorized:false,reservationReleased:false});
      await this.ledger.persist(tx,a);
      return {orderId:String(i.exchange_order_id),market:String(i.request.market),
        intentId,claimed:true as const};
    });
  }

  /** Every flow, including restart recovery, must reconcile the whole
   * authenticated account history through the V13 shared event+cash ledger. */
  async reconcile(snapshot:AccountSnapshot) {
    const a=await this.ledger.readAccount();
    if(a.owner_user_id!==this.ownerId||a.id!==this.accountId||
      snapshot.identity.subaccount!==1||snapshot.identity.exchangeIndex!==2||
      snapshot.identity.keyFingerprint!==a.key_fingerprint||
      !snapshot.authenticated||!snapshot.complete||!snapshot.cashExact)
      throw Error("v5_reconciliation_owner_or_history_unverified");
    return this.ledger.reconcile(snapshot,a.revision,this.now());
  }
}
