import type {Pool, PoolClient} from "@workspace/db";
import {randomUUID} from "node:crypto";
import {ProductionLedger,type Account} from "./ledger";
import {digest,requireProof as check,type Request,type Snapshot} from "../v13-production/types";
import {deployedGitSha} from "../strata/deployedGitSha";
import {unresolvedEconomicExposureSQL} from "../strata/economicExitDischargeScope";
import {readStopExposure} from "../strata/stopExposure";
import {isNoHistoricalLossLimitPresetId} from "../strata/sharedPresets";
import {approvedStrikeStakeMicros} from "../strike/v4/stakeBudget";
import {encodeV5Order, type V5OrderRequest} from "../strike/v5/venueOrders";
import {GTB_ID,GTB_HASH,GTB_CONSENT,splitSizing} from "./identity";
import {automatic,legacyAutomatic,halfStake,minBig,quoteLifeMs} from "./automatic";
import {risk, type Inventory} from "./engine";
import type {DecisionTrace} from "./decisions";
import type {Observation} from "./feed";

export type Owner={accountId:string;ownerId:string;sha:string;policy:string;selection:string;
  fingerprint:string;holder:string;fence:string;feeDigest:string;stake:bigint};
export type Terms={at:number;market:string;feeType:"quadratic";multiplier:1;priceGrid:string};
export type Receipt={kind:"ACK";id:string}|{kind:"REJECTED"}|{kind:"UNKNOWN"};
export type Port={
  fingerprint:string;
  snapshot():Promise<Snapshot>;
  post(order:V5OrderRequest,expiry:number):Promise<Receipt>;
  cancel(market:string,id:string):Promise<void>;
};
type Claim={id:string;wire:V5OrderRequest;expiry:number;capability:string};
// Only the final, fenced transaction can issue a permit. A signer returned
// by the account vault cannot submit a fabricated, altered or replayed order.
const sendPermits=new WeakMap<V5OrderRequest,{port:Port;expiry:number}>();
export function consumeGtbPermit(port:Port,wire:V5OrderRequest,expiry:number){
  const permit=sendPermits.get(wire);
  sendPermits.delete(wire);
  check(permit?.port===port&&permit.expiry===expiry,"gtb_missing_dispatch_permit");
}

const str=(data:unknown)=>JSON.stringify(data,(_,v)=>typeof v==="bigint"?v.toString():v);
const money=(x:unknown)=>{
  check(typeof x==="number"&&Number.isSafeInteger(x)&&x>=0,"gtb_policy_units");
  return BigInt(x)*10000n;
};

// The saved policy is the financial ceiling. Only the specific owner GTB
// addendum authorizes the passive order type. No grant is inherited from IOC.
export async function grant(tx:PoolClient,a:Account,owner:string,sha:string) {
  check(a.owner_user_id===owner&&Number(a.subaccount)===1&&Number(a.exchange_index)===2&&
    a.commissioned&&a.cash_precision_verified&&a.execution_enabled&&!a.kill_switch&&
    a.blocked_reason===null&&a.fee_artifact_digest&&/^[a-f0-9]{64}$/.test(a.fee_artifact_digest)&&
    sha===deployedGitSha()&&/^[a-f0-9]{40}$/.test(sha),"gtb_account_or_release_changed");
  const gate=await tx.query("SELECT live_execution_enabled,manual_kill_switch FROM public.live_execution_config FOR SHARE");
  check(gate.rows.length===1&&gate.rows[0].live_execution_enabled===true&&gate.rows[0].manual_kill_switch===false,
    "gtb_global_stop");
  const r=await tx.query(`SELECT p.*,s.request_id AS selection,st.risk_preset_id,st.configured_stake_cents,
      st.risk_capital_cents FROM public.v13_live_money_policy p
    JOIN private.strata_owner_bot_selection s ON s.execution_account_id=p.execution_account_id
    JOIN private.strata_gtb_selection g ON g.request_id=s.request_id AND g.owner_id=s.owner_user_id
      AND g.account_id=s.execution_account_id AND g.selection_revision=s.revision AND g.policy_hash=s.policy_hash
      AND g.parameter_hash=s.bot_fingerprint AND g.release_sha=s.release_sha
    JOIN public.strata_configured_stake st ON st.execution_account_id=p.execution_account_id
    WHERE p.id=$1 AND p.execution_account_id=$2 AND s.owner_user_id=$3::uuid
      AND p.created_by=$3::uuid::text AND p.approved_by=$3::uuid::text AND p.state='APPROVED'
      AND s.bot_id=$4 AND s.bot_fingerprint=$5 AND s.release_sha=$6 AND s.policy_hash=p.policy_hash
      AND g.consent=$7 AND p.max_open_positions>=1
      AND NOT EXISTS(SELECT 1 FROM private.kalshi_owner_topups u WHERE u.execution_account_id=$2 AND u.state='active')
      FOR SHARE OF p,s,st`,[a.policy_id,a.id,owner,GTB_ID,GTB_HASH,sha,GTB_CONSENT]);
  const p=r.rows[0];
  check(r.rows.length===1 && p.fee_formula_version==="standard-quadratic-0.07-v1" &&
    Number(p.configured_stake_cents)===p.max_entry_stake_cents &&
    Number(p.risk_capital_cents)===p.capital_limit_cents,"gtb_owner_selection_or_budget_changed");
  const stake=BigInt(approvedStrikeStakeMicros(p.max_entry_stake_cents,p.max_entry_all_in_cents));
  check(stake>0n&&stake<=money(p.capital_limit_cents),"gtb_stake_exceeds_capital");
  return {p,stake};
}

import {heldPolicyHash,OwnerHeldPolicyScopeChanged} from "../strata/ownerHoldToSettlement";
class GtbLedger extends ProductionLedger {
  constructor(pool:Pool,private readonly scope:Owner){super(pool,scope.accountId);}
  override async verifyOwnerHeldPolicy(a:Account,tx?:PoolClient){
    if(!tx||a.id!==this.accountId||a.owner_user_id!==this.scope.ownerId)throw new OwnerHeldPolicyScopeChanged();
    const expected=heldPolicyHash(a,this.scope.ownerId,this.scope.ownerId);
    const {lockOwnedAccountPolicy}=await import("../strata/accountProductionSession");
    const policy=await lockOwnedAccountPolicy(tx,a,this.scope.ownerId);
    if(policy.policyHash!==expected)throw new OwnerHeldPolicyScopeChanged();
  }
}
// A known GTB residual position is allowed only to buy its missing side.
// Reuse the owner's canonical EXIT discharge proof. An ENTRY, a live order,
// reserved cash or an exit with no verified receipt always remains blocking.
export function unresolvedGtbOrdersSql(){
  return `SELECT 1 FROM public.v13_production_intent i WHERE i.account_id=$1 AND
    (i.reserved_micros<>0 OR (i.exchange_order_id IS NOT NULL AND NOT i.terminal)
    OR ((NOT i.terminal OR i.state IN ('PREPARED','DISPATCHED','UNKNOWN'))
      ${unresolvedEconomicExposureSQL('i.account_id','i.client_order_id','i.kind')}))
    UNION ALL SELECT 1 FROM private.strata_emergency_exit_reservations x
    WHERE x.execution_account_id=$1 AND x.state IN ('PREPARED','DISPATCHED','UNKNOWN')
      ${unresolvedEconomicExposureSQL('x.execution_account_id','x.client_order_id')} LIMIT 1`;
}

export class GtbCustody {
  readonly ledger:ProductionLedger;
  constructor(readonly db:Pool, readonly owner:Owner,private readonly stopped:()=>boolean){
    this.ledger=new GtbLedger(db,owner);
  }
  private async authorize(tx:PoolClient,a:Account,fees:Terms){
    const s=this.owner;
    const {p,stake}=await grant(tx,a,s.ownerId,s.sha);
    const w=await tx.query(`SELECT 1 FROM private.kalshi_account_worker_lease
      WHERE execution_account_id=$1 AND owner_user_id=$2::uuid AND holder_id=$3
      AND fencing_token=$4 AND state='owned' AND arm_requested AND NOT account_kill
      AND credential_fingerprint=$5 AND heartbeat_at>clock_timestamp()-interval '25 seconds' FOR UPDATE`,
      [a.id,s.ownerId,s.holder,s.fence,s.fingerprint]);
    const now=Date.now(),age=now-Number(a.reconciled_at?.getTime());
    check(w.rows.length===1&&s.policy===p.policy_hash&&s.stake===stake&&s.selection===p.selection&&
      s.fingerprint===a.key_fingerprint&&s.feeDigest===a.fee_artifact_digest&&age>=0&&age<=15000&&
      fees.feeType==="quadratic"&&fees.multiplier===1&&now>=fees.at&&now-fees.at<=Math.min(15000,p.max_fee_evidence_age_ms)
      &&!this.stopped(),"gtb_fence_changed");
    return p;
  }

  async reconcile(v:Snapshot){
    const a=await this.ledger.readAccount(),s=this.owner;
    check(a.owner_user_id===s.ownerId&&a.key_fingerprint===s.fingerprint&&v.identity.keyFingerprint===s.fingerprint&&
      v.identity.subaccount===1&&v.identity.exchangeIndex===2&&v.complete&&v.authenticated&&v.cashExact,
      "gtb_snapshot_not_verified");
    return this.ledger.reconcile(v,a.revision,Date.now());
  }

  // Reserve both legs in one account transaction. A PREPARED row cannot
  // reach the wire. The production reconciler expires abandoned preparations.
  private async reserve(observation:Observation,fees:Terms,trace:DecisionTrace){
    trace.observation=observation;
    const wait=(reason:string):Claim[]=>{trace.reason=reason;return [];};
    const t=observation.tape,s=this.owner;
    return this.ledger.transaction(async(tx,a):Promise<Claim[]>=>{
      const p=await this.authorize(tx,a,fees);
      if(a.owner_held_policy!=null)await this.ledger.verifyOwnerHeldPolicy(a,tx);
      check(t.market===fees.market&&Date.now()-t.bookMs<=p.max_quote_age_ms,"gtb_book_mismatch");
      if(BigInt(a.reserved_micros)!==0n)return wait("gtb_pending");
      const active=await readStopExposure(tx,a.id);
      const positions=(await tx.query(`SELECT q.market,q.side,q.quantity_hundredths,i.gtb_source_id
        FROM public.v13_production_position q JOIN public.v13_production_intent i ON i.id=q.id AND i.account_id=q.account_id
        WHERE q.account_id=$1 AND q.quantity_hundredths>0`,[a.id])).rows;
      if(positions.length>1||positions.some(v=>v.market!==t.market||!v.gtb_source_id))return wait("gtb_position");
      if(active&&(!positions.length||(await tx.query(unresolvedGtbOrdersSql(),[a.id])).rows.length))return wait("gtb_pending");
      // Rebuild both gross budgets from confirmed account/market fills under
      // the same account lock that creates reservations. Never subtract a
      // matched payout. A restart or a new quote must not refill a side.
      const stats=(await tx.query(`SELECT
        coalesce(sum(i.filled_hundredths) FILTER (WHERE i.side='YES'),0) y,
        coalesce(sum(i.filled_hundredths) FILTER (WHERE i.side='NO'),0) n,
        coalesce(sum(f.paid) FILTER (WHERE i.side='YES'),0) yes_paid,
        coalesce(sum(f.paid) FILTER (WHERE i.side='NO'),0) no_paid,
        bool_or(i.gtb_source_id IS NULL OR i.side NOT IN ('YES','NO') OR
          i.filled_hundredths<>coalesce(f.qty,0) OR f.invalid) mixed
        FROM public.v13_production_intent i
        CROSS JOIN LATERAL (
          SELECT sum((e.payload->>'grossMicros')::bigint+(e.payload->>'feeMicros')::bigint) paid,
            sum((e.payload->>'quantityHundredths')::bigint) qty,
            bool_or(((e.payload->>'grossMicros')::bigint>0 AND (e.payload->>'feeMicros')::bigint>=0
              AND (e.payload->>'quantityHundredths')::bigint>0 AND e.payload->>'side'=i.side) IS NOT TRUE) invalid
          FROM public.v13_production_event e
          WHERE e.account_id=i.account_id AND e.intent_id=i.id AND e.kind='FILL'
        ) f WHERE i.account_id=$1 AND i.market=$2 AND i.kind='ENTRY'`,[a.id,t.market])).rows[0];
      const yesPaid=BigInt(stats.yes_paid),noPaid=BigInt(stats.no_paid);
      const inv:Inventory={market:t.market,yes100:Number(stats.y),no100:Number(stats.n),netCost:yesPaid+noPaid,pending:[]};
      const held=positions[0];
      if(stats.mixed||inv.yes100-inv.no100!==(held?Number(held.quantity_hundredths)*(held.side==="YES"?1:-1):0))return wait("gtb_position");
      let room=s.stake;
      if(!isNoHistoricalLossLimitPresetId(p.risk_preset_id)){
        const loss=(await tx.query(`SELECT coalesce(sum(least(pnl_micros,0)),0) total,
          coalesce(sum(least(pnl_micros,0)) FILTER (WHERE occurred_at>=date_trunc('day',now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC'),0) daily
          FROM public.v13_production_event WHERE account_id=$1`,[a.id])).rows[0];
        room=minBig(room,minBig(money(p.max_total_loss_cents)+BigInt(loss.total),money(p.max_daily_loss_cents)+BigInt(loss.daily)));
      }
      const cash=BigInt(a.cash_micros);
      trace.committedMicros=String(inv.netCost);
      if(room<=0n||cash<=0n)return wait("gtb_risk");
      const budget={stake:s.stake,cash,portfolioRoom:room,spent:inv.netCost,yesPaid,noPaid};
      const now=Date.now();
      trace.pricedAtMs=now;
      const orders=(splitSizing?automatic:legacyAutomatic)(t,inv,budget,now,trace);
      if(!orders.length)return [];
      const bound=risk({...inv,pending:orders},budget);
      check(bound.within&&bound.reserve+inv.netCost<=s.stake,"gtb_risk_changed");
      const batch=randomUUID(),expiresMs=Math.floor(Math.min(now+quoteLifeMs,t.closeMs-20000)/1000)*1000;
      if(expiresMs-now<2000)return wait("gtb_closing");
      trace.proposedMicros=String(bound.reserve);
      if(splitSizing)trace.sideCapMicros=String(halfStake(s.stake));
      trace.yesPaidMicros=String(yesPaid);
      trace.noPaidMicros=String(noPaid);
      for(const q of orders){
        const paid=q.side==="YES"?yesPaid:noPaid;
        if(splitSizing)check(paid+BigInt(q.count)*BigInt(q.price+q.feeEach)<=halfStake(s.stake),"gtb_risk_changed");
        if(q.side==="YES")trace.yesContracts=q.count;
        else trace.noContracts=q.count;
      }
      const data={observation,budget,orders,expiresMs,fees,inventory:inv,fence:s.fence};
      const claims:Claim[]=[];
      for(const q of orders){
        const id=randomUUID(),sourceId=randomUUID(),clientOrderId="gtb-"+id;
        const wire:V5OrderRequest={clientOrderId,market:t.market,side:q.side,action:"BUY",mode:"POST_ONLY_GTC",
          quantityHundredths:q.count*100,priceMicros:q.price,bestYesBidMicros:t.yesBid,bestYesAskMicros:1000000-t.noBid,
          bookObservedAtMs:t.bookMs,decisionAtMs:now,closeMs:t.closeMs};
        encodeV5Order(wire,Date.now());
        const request:Request={clientOrderId,market:t.market,side:q.side,action:"BUY",timeInForce:"GTC",
          postOnly:true,reduceOnly:false,contracts:q.count,limitMicros:q.price,expirationTimeMs:expiresMs};
        const decision={strategyId:GTB_ID,parameterHash:GTB_HASH,sourceId,sourceDigest:digest(JSON.parse(str(data))),
          source:{bot_strategy_id:GTB_ID,evaluated_at:new Date(t.bookMs).toISOString()},
          policy:{maxQuoteAgeMs:Math.min(1000,p.max_quote_age_ms)},batch,workerFence:s.fence};
        const capability=digest({id,request,decision,policyHash:s.policy,fee:s.feeDigest});
        await tx.query(`INSERT INTO private.strata_gtb_source
          (id,request_id,account_id,owner_id,policy_hash,batch_id,market,side,client_id,evidence)
          VALUES($1,$2,$3,$4::uuid,$5,$6,$7,$8,$9,$10)`,
          [sourceId,s.selection,a.id,s.ownerId,s.policy,batch,t.market,q.side,clientOrderId,str(data)]);
        await tx.query(`INSERT INTO public.v13_production_intent(id,account_id,gtb_source_id,crossing_key,kind,market,side,
          request,decision,policy_hash,fee_fingerprint,capability_digest,client_order_id,reserved_micros,exit_fee_micros)
          VALUES($1,$2,$3,$4,'ENTRY',$5,$6,$7,$8,$9,$10,$11,$12,$13,0)`,
          [id,a.id,sourceId,"gtb:"+batch+":"+q.side,t.market,q.side,str(request),str(decision),s.policy,s.feeDigest,capability,
            clientOrderId,String(BigInt(q.count)*BigInt(q.price+q.feeEach))]);
        await tx.query("INSERT INTO public.v13_production_position(id,account_id,market,side) VALUES($1,$2,$3,$4)",[id,a.id,t.market,q.side]);
        claims.push({id,wire,expiry:expiresMs,capability});
      }
      a.reserved_micros=String(bound.reserve);
      await this.ledger.persist(tx,a);
      await this.ledger.assertConservation(tx,a);
      return claims;
    },{lockTimeoutMs:600});
  }

  async submit(observation:Observation,fees:Terms,port:Port,trace:DecisionTrace={}){
    check(port.fingerprint===this.owner.fingerprint,"gtb_signer_changed");
    const claims=await this.reserve(observation,fees,trace);
    if(!claims.length)return 0;
    // Commit one irreversible claim for the exact batch before calling fetch.
    await this.ledger.transaction(async(tx,a)=>{
      await this.authorize(tx,a,fees);
      for(const c of claims){
        encodeV5Order(c.wire,Date.now());
        const r=await tx.query(`UPDATE public.v13_production_intent SET state='DISPATCHED',dispatch_at=clock_timestamp()
          WHERE id=$1 AND account_id=$2 AND capability_digest=$3 AND state='PREPARED' AND NOT terminal AND gtb_source_id IS NOT NULL`,
          [c.id,a.id,c.capability]);
        check(r.rowCount===1,"gtb_dispatch_raced");
      }
    },{lockTimeoutMs:500});
    // Serialize STOP against the final send. A crash after claim always leaves
    // durable uncertainty. Only signed history may resolve a possible send.
    let started=false;
    try{
      await this.ledger.transaction(async(tx,a)=>{
        const p=await this.authorize(tx,a,fees);
        const pending=(await tx.query(`SELECT id,request,decision,capability_digest,reserved_micros FROM public.v13_production_intent
          WHERE account_id=$1 AND state='DISPATCHED' AND NOT terminal AND gtb_source_id IS NOT NULL FOR UPDATE`,[a.id])).rows;
        check(pending.length===claims.length&&pending.every(r=>claims.some(c=>r.id===c.id&&r.capability_digest===c.capability&&
          digest({id:r.id,request:r.request,decision:r.decision,policyHash:this.owner.policy,fee:this.owner.feeDigest})===c.capability)),
          "gtb_wire_claim_changed");
        const reserved=pending.reduce((v,r)=>v+BigInt(r.reserved_micros),0n);
        check(reserved===BigInt(a.reserved_micros)&&reserved<=this.owner.stake&&reserved<=BigInt(a.cash_micros),"gtb_cash_changed");
        const now=Date.now();
        for(const c of claims){
          encodeV5Order(c.wire,now);
          check(now-c.wire.bookObservedAtMs<=p.max_quote_age_ms&&now-observation.tape.sourceMs<=3000&&
            now+500<c.expiry&&!this.stopped(),"gtb_quote_expired");
        }
        started=true;
        const results=await Promise.allSettled(claims.map(async c=>{
          Object.freeze(c.wire);
          sendPermits.set(c.wire,{port,expiry:c.expiry});
          try{return await port.post(c.wire,c.expiry);}
          finally{sendPermits.delete(c.wire);}
        }));
        trace.replies=[];
        for(const [i,result] of results.entries()){
          const c=claims[i]!;
          const r=result.status==="fulfilled"?result.value:{kind:"UNKNOWN" as const};
          trace.replies.push(r.kind);
          if(r.kind==="REJECTED")await this.releaseUnsent(tx,a,c,"VENUE_REJECTED");
          else await tx.query(`UPDATE public.v13_production_intent SET state='UNKNOWN',exchange_order_id=$3
            WHERE id=$1 AND account_id=$2`,[c.id,a.id,r.kind==="ACK"?r.id:null]);
        }
        await this.ledger.persist(tx,a);
        await this.ledger.assertConservation(tx,a);
      },{lockTimeoutMs:500});
    }catch(e){
      if(!started)await this.ledger.transaction(async(tx,a)=>{
        for(const c of claims)await this.releaseUnsent(tx,a,c,"NEVER_SENT");
        await this.ledger.persist(tx,a);
        await this.ledger.assertConservation(tx,a);
      });
      throw e;
    }
    return claims.length;
  }
  private async releaseUnsent(tx:PoolClient,a:Account,c:Claim,reason:string){
    const i=(await tx.query(`SELECT reserved_micros FROM public.v13_production_intent WHERE id=$1 AND account_id=$2
      AND state='DISPATCHED' AND capability_digest=$3 AND NOT terminal AND filled_hundredths=0 AND exchange_order_id IS NULL FOR UPDATE`,
      [c.id,a.id,c.capability])).rows;
    check(i.length===1,"gtb_unsent_not_proven");
    await tx.query("UPDATE public.v13_production_intent SET state='BLOCKED',terminal=true,reserved_micros=0 WHERE id=$1",[c.id]);
    a.reserved_micros=String(BigInt(a.reserved_micros)-BigInt(i[0].reserved_micros));
    await this.ledger.observe(tx,"GTB_NO_ORDER",{id:c.id,reason});
  }

  async cancel(port:Port){
    const s=this.owner;
    const orders=await this.ledger.transaction(async(tx,a)=>{
      check(a.owner_user_id===s.ownerId&&a.key_fingerprint===port.fingerprint&&s.fingerprint===port.fingerprint,
        "gtb_cancel_not_owned");
      return (await tx.query(`UPDATE public.v13_production_intent SET cancel_attempted=true
        WHERE account_id=$1 AND gtb_source_id IS NOT NULL AND decision->>'strategyId'=$2 AND NOT terminal
        AND exchange_order_id IS NOT NULL AND NOT cancel_attempted AND state IN ('DISPATCHED','UNKNOWN')
        RETURNING market,exchange_order_id`,[a.id,GTB_ID])).rows;
    });
    await Promise.allSettled(orders.map(r=>port.cancel(r.market,r.exchange_order_id)));
  }
}
