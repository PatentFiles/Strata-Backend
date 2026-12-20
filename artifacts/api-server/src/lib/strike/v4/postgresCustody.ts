import { randomUUID } from "node:crypto";
import type { Pool } from "@workspace/db";
import { cashReservation, type FeeEvidence } from "../../warren-value/v3/fees";
import { ProductionLedger } from "../../v13-production/ledger";
import { digest, type Request, type Snapshot } from "../../v13-production/types";
import type { LifecycleScope, OrderIntent } from "./lifecycle";
import { PARAMETER_HASH, STRIKE } from "./spec";
import { productionRequest } from "./wire";

/** Durable STRIKE custody on the existing production account, intent, position
 * and ledger tables. It does not use Champion crossing, ceilings or executor. */
export class PostgresStrikeCustody {
  readonly ledger: ProductionLedger;
  constructor(readonly pool: Pool, readonly accountId: string, readonly policyHash: string) {
    this.ledger = new ProductionLedger(pool, accountId);
  }

  async prepare(scope: LifecycleScope, intent: OrderIntent, fees: FeeEvidence, parentId: string | null, nowMs: number) {
    const request = productionRequest(scope, intent);
    return this.ledger.transaction(async (tx, account) => {
      if (account.kill_switch) throw new Error("strike_kill_switch");
      if (account.blocked_reason) throw new Error("strike_account_blocked");
      const open = await tx.query("SELECT id FROM v13_production_intent WHERE account_id=$1 AND terminal IS NOT TRUE LIMIT 1", [account.id]);
      if (open.rows.length) throw new Error("strike_unresolved_intent");
      const existing = await tx.query("SELECT id FROM v13_production_intent WHERE client_order_id=$1", [request.clientOrderId]);
      if (existing.rows.length) throw new Error("strike_duplicate_client_order");
      const reserve = intent.action === "BUY"
        ? BigInt(cashReservation(fees, "IOC", intent.priceMicros, intent.centicontracts).allInMicros) : 0n;
      const exitFee = intent.action === "BUY"
        ? BigInt(cashReservation(fees, "IOC", intent.priceMicros, intent.centicontracts).exitCashMicros) : 0n;
      if (intent.action === "BUY" && BigInt(account.cash_micros) - BigInt(account.reserved_micros) < reserve) {
        throw new Error("strike_insufficient_cash");
      }
      const id = randomUUID();
      const evaluationId = intent.action === "BUY" ? randomUUID() : null;
      const crossingKey = intent.action === "BUY" ? `${intent.market}:strike:${digest({ scope, intent }).slice(0, 24)}` : null;
      const decision = {
        strategyId: STRIKE.id,
        version: STRIKE.version,
        parameterHash: PARAMETER_HASH,
        source: {
          evaluated_at: new Date(nowMs).toISOString(),
          bot_strategy_id: STRIKE.id,
          strategyId: STRIKE.id,
          parameterHash: PARAMETER_HASH,
        },
        policy: { maxQuoteAgeMs: 3000 },
        intent,
        scope,
      };
      const feeFingerprint = fees.termsDigest;
      const capability = digest({ id, request, decision, policyHash: this.policyHash, fee: feeFingerprint });
      if (intent.action === "BUY") {
        await tx.query(`INSERT INTO forward_test_evaluations(id,evaluated_at,market_ticker,btc_price,target,
          signed_buffer,absolute_buffer,velocity,feed_freshness,fresh_cross,crossing_consumed,crossing_key,signal,
          direction,qualifying_trigger,reason,entry_offer,position_was_open,previous_side,up_offer,down_offer,
          btc_provider_age_ms,btc_receive_age_ms,market_age_ms)
          VALUES($1,$2,$3,0,0,0,0,0,'current',false,false,$4,'PASS','NONE',false,'strike_v4',0,false,
            'NONE',0,0,0,0,0)`,
        [evaluationId, new Date(nowMs), intent.market, crossingKey]);
        await tx.query(`INSERT INTO v13_production_intent(id,account_id,evaluation_id,crossing_key,kind,market,side,
          request,decision,policy_hash,fee_fingerprint,capability_digest,client_order_id,reserved_micros,exit_fee_micros)
          VALUES($1,$2,$3,$4,'ENTRY',$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`,
        [id, account.id, evaluationId, crossingKey, request.market, request.side, JSON.stringify(request),
          JSON.stringify(decision), this.policyHash, feeFingerprint, capability, request.clientOrderId,
          String(reserve), String(exitFee)]);
        await tx.query("INSERT INTO v13_production_position(id,account_id,market,side) VALUES($1,$2,$3,$4)",
          [id, account.id, request.market, request.side]);
        account.reserved_micros = String(BigInt(account.reserved_micros) + reserve);
      } else {
        if (!parentId) throw new Error("strike_exit_parent_required");
        await tx.query(`INSERT INTO v13_production_intent(id,account_id,parent_id,kind,market,side,request,decision,
          policy_hash,fee_fingerprint,capability_digest,client_order_id,reserved_micros,exit_fee_micros)
          VALUES($1,$2,$3,'EXIT',$4,$5,$6,$7,$8,$9,$10,$11,0,0)`,
        [id, account.id, parentId, request.market, request.side, JSON.stringify(request), JSON.stringify(decision),
          this.policyHash, feeFingerprint, capability, request.clientOrderId]);
      }
      await this.ledger.persist(tx, account);
      await this.ledger.assertConservation(tx, account);
      return { id, request, reservedMicros: String(reserve) };
    });
  }

  async markDispatched(id: string, nowMs: number) {
    return this.ledger.transaction(async (tx, account) => {
      const row = (await tx.query("SELECT state FROM v13_production_intent WHERE id=$1 AND account_id=$2 FOR UPDATE", [id, account.id])).rows[0];
      if (!row || row.state !== "PREPARED") return false;
      await tx.query("UPDATE v13_production_intent SET state='DISPATCHED', dispatch_at=$2 WHERE id=$1", [id, new Date(nowMs)]);
      await this.ledger.persist(tx, account);
      return true;
    });
  }

  async markUnknown(id: string) {
    await this.pool.query("UPDATE v13_production_intent SET state='UNKNOWN' WHERE id=$1 AND account_id=$2 AND state='DISPATCHED'", [id, this.accountId]);
  }

  async recordAck(id: string, orderId: string) {
    await this.pool.query(`UPDATE v13_production_intent SET exchange_order_id=$3
      WHERE id=$1 AND account_id=$2 AND (exchange_order_id IS NULL OR exchange_order_id=$3)`, [id, this.accountId, orderId]);
  }

  async reconcile(snapshot: Snapshot, nowMs: number) {
    const account = await this.ledger.readAccount();
    return this.ledger.reconcile(snapshot, account.revision, nowMs);
  }

  async intent(id: string) {
    const row = (await this.pool.query("SELECT * FROM v13_production_intent WHERE id=$1 AND account_id=$2", [id, this.accountId])).rows[0];
    return row as { id: string; state: string; terminal: boolean; client_order_id: string; exchange_order_id: string | null; filled_hundredths: string; reserved_micros: string; request: Request } | undefined;
  }
}
