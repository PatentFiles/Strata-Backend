import type { Pool, PoolClient } from "@workspace/db";
import { type FeeEvidence } from "../../warren-value/v3/fees";
import { cashReservation } from "./cashReservation";
import { approvedStrikeStakeMicros } from "./stakeBudget";
import { ProductionLedger, type Account } from "../../v13-production/ledger";
import { canonical, digest, money, requireProof, type Exchange, type Identity, type Request, type Snapshot } from "../../v13-production/types";
import { economicExitFinalityEnabled, readEconomicExitDischarges, unresolvedEconomicExposureSQL } from "../../strata/economicExitDischargeScope";
import { readEconomicRuntimeEvidence } from "../../strata/economicExitRuntimeEvidence";
import type { LifecycleScope, OrderIntent } from "./lifecycle";
import { PARAMETER_HASH, STRIKE } from "./spec";
import { productionRequest } from "./wire";
import { reconcileStrikeAccount } from "./fillHistoryRecovery";

/** Internal signed evidence carry. Every use rechecks the canonical receipts,
 * owner, account and original observation time under the account lock. */
export type StrikeEconomicEvidence = Readonly<{ ownerId: string; snapshot: Snapshot }>;
type EconomicProof = Awaited<ReturnType<typeof readEconomicRuntimeEvidence>>;

/** Durable STRIKE custody on the existing production account, intent, position
 * and ledger tables. It does not use Champion crossing, ceilings or executor. */
export class PostgresStrikeCustody {
  readonly ledger: ProductionLedger;
  holder: string | null = null;
  fence = 0;
  constructor(readonly pool: Pool, readonly accountId: string, readonly policyHash: string) {
    this.ledger = new ProductionLedger(pool, accountId);
  }

  // The account row is locked by the enclosing ledger transaction. Lock its
  // current policy through reservation and again through the final wire check.
  // A larger fee allowance cannot turn the saved stake into a gross-only limit.
  private async assertEntryStake(tx: PoolClient, account: Account, hash: string, reserve: bigint) {
    const policy = (await tx.query(`SELECT policy_hash, max_entry_stake_cents, max_entry_all_in_cents
      FROM v13_live_money_policy WHERE id=$1 AND state='APPROVED' FOR SHARE`, [account.policy_id])).rows[0];
    requireProof(policy && policy.policy_hash === hash && hash === this.policyHash, "strike_entry_policy_changed");
    const ceiling = BigInt(approvedStrikeStakeMicros(policy.max_entry_stake_cents, policy.max_entry_all_in_cents));
    requireProof(reserve > 0n && reserve <= ceiling, "strike_entry_reserve_exceeds_stake");
  }

  async claimFence(holder: string) {
    const row = await this.pool.query(`INSERT INTO private.strata_strike_worker_fence(execution_account_id, holder_id, fencing_token, updated_at)
      VALUES($1,$2,1,now())
      ON CONFLICT (execution_account_id) DO UPDATE
        SET holder_id=EXCLUDED.holder_id,
            fencing_token=private.strata_strike_worker_fence.fencing_token+1,
            updated_at=now()
      RETURNING fencing_token`, [this.accountId, holder]);
    this.holder = holder;
    this.fence = Number(row.rows[0].fencing_token);
    return this.fence;
  }

  async assertFence(tx: { query: Pool["query"] }, holder: string, fence: number) {
    const row = (await tx.query("SELECT holder_id, fencing_token FROM private.strata_strike_worker_fence WHERE execution_account_id=$1 FOR UPDATE", [this.accountId])).rows[0];
    if (!row || row.holder_id !== holder || Number(row.fencing_token) !== fence) throw new Error("strike_worker_fence_mismatch");
  }

  async unresolved() {
    const row = (await this.pool.query(`SELECT i.id, i.state, i.client_order_id, i.request, i.decision, i.market, i.kind, i.created_at,
        i.reserved_micros::text AS reserved_micros, i.parent_id, i.filled_hundredths::text AS filled_hundredths, i.exchange_order_id
      FROM v13_production_intent i WHERE i.account_id=$1 AND i.terminal IS NOT TRUE
      ${unresolvedEconomicExposureSQL("i.account_id", "i.client_order_id", "i.kind")}
      ORDER BY i.created_at, i.id LIMIT 1`, [this.accountId])).rows[0];
    return row as {
      id: string; state: string; client_order_id: string; request: Request; decision: { strategyId?: string } | null;
      market: string; kind: "ENTRY" | "EXIT"; created_at: Date | string; reserved_micros: string; parent_id: string | null;
      filled_hundredths: string; exchange_order_id: string | null;
    } | undefined;
  }

  async held() {
    const row = (await this.pool.query(`SELECT id, market, side, quantity_hundredths::text AS quantity_hundredths, basis_micros::text AS basis_micros
      FROM v13_production_position WHERE account_id=$1 AND quantity_hundredths>0 ORDER BY market LIMIT 1`, [this.accountId])).rows[0];
    return row as { id: string; market: string; side: "YES" | "NO"; quantity_hundredths: string; basis_micros: string } | undefined;
  }

  private assertEconomicProofFresh(proof: EconomicProof, nowMs: number) {
    if (!proof) return;
    requireProof(Number.isSafeInteger(nowMs) && nowMs >= proof.observedAtMs &&
      nowMs - proof.observedAtMs <= 5_000, "economic_discharge_final_wire_evidence_expired");
  }

  private async economicProof(tx: PoolClient, account: Account, evidence: StrikeEconomicEvidence | undefined,
    currentIntentId: string | null, now: () => number): Promise<EconomicProof> {
    if (!economicExitFinalityEnabled()) return null;
    if (!evidence) {
      const receipts = await readEconomicExitDischarges(tx, account.id, true, "bounded-prepare");
      requireProof(receipts.length === 0, "strike_economic_signed_evidence_required");
      return null;
    }
    const proof = await readEconomicRuntimeEvidence(tx, {
      account, ownerId: evidence.ownerId, snapshot: evidence.snapshot, nowMs: now(), currentIntentId,
    }, undefined, true);
    if (proof) {
      await this.ledger.finalAccountProof(tx, account, evidence.snapshot, now(), "bounded-prepare");
      // The signed timestamp is never advanced after network or database work.
      this.assertEconomicProofFresh(proof, now());
    }
    return proof;
  }

  private async assertUnresolvedCovered(tx: PoolClient, accountId: string, currentIntentId: string | null,
    proof: EconomicProof) {
    const rows = (await tx.query(`SELECT id, kind FROM v13_production_intent
      WHERE account_id=$1 AND terminal IS NOT TRUE AND ($2::text IS NULL OR id<>$2)
      ORDER BY created_at, id LIMIT 1001`, [accountId, currentIntentId])).rows;
    requireProof(rows.length <= 1000 && rows.every(row =>
      row.kind === "EXIT" && proof?.exitIds.includes(row.id)), "strike_unresolved_intent");
  }

  /** Read signed account history before obtaining the new public quote. Genuine
   * unresolved orders keep their normal recovery path; only canonical financial
   * discharges need this additional fresh proof before an eligible order. */
  async captureEconomicEvidence(exchange: Exchange, identity: Identity, ownerId: string,
    now: () => number = Date.now): Promise<StrikeEconomicEvidence | undefined> {
    if (!economicExitFinalityEnabled()) return undefined;
    const candidate = (await this.pool.query(`SELECT EXISTS(
      SELECT 1 FROM private.strata_economic_exit_discharge WHERE execution_account_id=$1
    ) AS present`, [this.accountId])).rows[0];
    if (candidate?.present !== true || await this.unresolved()) return undefined;
    const snapshot = await exchange.snapshot(identity, 0);
    // Acquisition is not admission. Deferring locked proof until PREPARE lets
    // the host recognize market rollover and reconcile new settlements first.
    requireProof(Number.isSafeInteger(now()), "strike_clock_invalid");
    return Object.freeze({ ownerId, snapshot: structuredClone(snapshot) });
  }

  async prepare(scope: LifecycleScope, intent: OrderIntent, fees: FeeEvidence, parentId: string | null, nowMs: number,
    economicEvidence?: StrikeEconomicEvidence, now: () => number = Date.now,
    marketEvidence?: { snapshot: unknown; implementationHash: string },
    economics?: ReturnType<typeof import("./engine").evaluate>["decisionEconomics"]) {
    const request = productionRequest(scope, intent);
    return this.ledger.transaction(async (tx, account) => {
      if (account.kill_switch) throw new Error("strike_kill_switch");
      if (!account.execution_enabled && intent.action === "BUY") throw new Error("strike_stop");
      if (account.blocked_reason) throw new Error("strike_account_blocked");
      if (this.holder && this.fence) await this.assertFence(tx, this.holder, this.fence);
      const economicProof = await this.economicProof(tx, account, economicEvidence, null, now);
      await this.assertUnresolvedCovered(tx, account.id, null, economicProof);
      this.assertEconomicProofFresh(economicProof, now());
      // Recheck exposure under the same account lock used for reservation.
      // A flat market read may already be stale by the time PREPARE runs.
      const position = await tx.query(
        "SELECT id,market,side,quantity_hundredths,basis_micros FROM v13_production_position WHERE account_id=$1 AND quantity_hundredths>0 LIMIT 2 FOR UPDATE",
        [account.id]);
      if (intent.action === "BUY") {
        requireProof(position.rows.length === 0, "strike_open_exposure");
      } else {
        const [held] = position.rows;
        const basis = economics?.exit?.positionBasisMicros;
        if (basis != null) {
          // A partial fill between observation and reservation changes
          // both the quantity and the basis used for the sale decision.
          requireProof(held && String(held.basis_micros) === basis &&
            BigInt(held.quantity_hundredths) === BigInt(intent.centicontracts), "strike_exit_position_changed");
        }
        requireProof(position.rows.length === 1 && held.id === parentId && held.market === intent.market &&
          held.side === intent.side && BigInt(held.quantity_hundredths) >= BigInt(intent.centicontracts),
          "strike_exit_position_changed");
      }
      const existing = await tx.query("SELECT id FROM v13_production_intent WHERE client_order_id=$1", [request.clientOrderId]);
      if (existing.rows.length) throw new Error("strike_duplicate_client_order");
      const reserve = intent.action === "BUY"
        ? BigInt(cashReservation(fees, "IOC", intent.priceMicros, intent.centicontracts).allInMicros) : 0n;
      const exitFee = intent.action === "BUY"
        ? BigInt(cashReservation(fees, "IOC", intent.priceMicros, intent.centicontracts).exitCashMicros) : 0n;
      if (intent.action === "BUY" && BigInt(account.cash_micros) - BigInt(account.reserved_micros) < reserve) {
        throw new Error("strike_insufficient_cash");
      }
      if (intent.action === "BUY") {
        await this.assertEntryStake(tx, account, scope.policyHash, reserve);
        if (economics) {
          const entry = economics.entry;
          const loss = reserve - exitFee;
          requireProof(entry && entry.reserveMicros === String(reserve) &&
            entry.maximumLossMicros === String(loss) && loss <= money(entry.riskBudgetMicros),
            "strike_entry_loss_budget_mismatch");
        }
      }
      // Keep the existing deterministic wire identity and bind the new local ID
      // to it, as required by the production proven-not-posted history contract.
      const id = request.clientOrderId.slice("v13p-".length);
      requireProof(/^v13p-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(request.clientOrderId), "strike_client_order_identity_invalid");
      const sourceId = intent.action === "BUY" ? id : null;
      const crossingKey = intent.action === "BUY" ? `${intent.market}:strike:${digest({ scope, intent }).slice(0, 24)}` : null;
      // Persist the actual comparison atomically with the intent. A worker
      // restart or a failed best-effort telemetry insert cannot erase it.
      // The existing capability digest also covers these fields on dispatch.
      if (economics) {
        requireProof(economics.evaluatedAtMs === intent.decisionAtMs &&
          (intent.action === "SELL" ? economics.exit?.reason === "EXIT" &&
            economics.exit.priceMicros === intent.priceMicros :
            economics.entry?.side === intent.side && economics.entry.quantity * 100 === intent.centicontracts &&
            economics.entry.priceMicros === intent.priceMicros), "strike_economics_mismatch");
      }
      const decision = {
        ...(economics ? { economics } : {}),
        strategyId: STRIKE.id,
        version: STRIKE.version,
        parameterHash: PARAMETER_HASH,
        source: {
          evaluated_at: new Date(intent.decisionAtMs).toISOString(),
          strike_source_id: sourceId,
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
        requireProof(typeof account.owner_user_id === "string", "strike_live_source_owner_required");
        const original = { strategyId: STRIKE.id, version: STRIKE.version, parameterHash: PARAMETER_HASH,
          scope, intent, fees, ...(marketEvidence ?? {}) };
        if (marketEvidence) requireProof(digest({ strategyId: STRIKE.id, version: STRIKE.version,
          parameterHash: PARAMETER_HASH, implementationHash: marketEvidence.implementationHash,
          snapshot: marketEvidence.snapshot }) === intent.decisionDigest, "strike_live_source_snapshot_mismatch");
        // This is the real sealed STRIKE decision, bound to its owner and market.
        // Never create an invented legacy evaluation to satisfy a foreign key.
        await tx.query(`INSERT INTO private.strata_strike_v4_live_source
          (id,execution_account_id,owner_user_id,market_ticker,observed_at,decision_digest,evidence_digest,original_evidence)
          VALUES($1,$2,$3::uuid,$4,$5,$6,$7,$8)`,
          [sourceId,account.id,account.owner_user_id,intent.market,new Date(intent.decisionAtMs),
            intent.decisionDigest,digest(original),JSON.stringify(original)]);
        await tx.query(`INSERT INTO v13_production_intent(id,account_id,strike_source_id,crossing_key,kind,market,side,
          request,decision,policy_hash,fee_fingerprint,capability_digest,client_order_id,reserved_micros,exit_fee_micros)
          VALUES($1,$2,$3,$4,'ENTRY',$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`,
        [id, account.id, sourceId, crossingKey, request.market, request.side, JSON.stringify(request),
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
      if (this.holder && this.fence) await this.assertFence(tx, this.holder, this.fence);
      const row = (await tx.query("SELECT state FROM v13_production_intent WHERE id=$1 AND account_id=$2 FOR UPDATE", [id, account.id])).rows[0];
      if (!row || row.state !== "PREPARED") return false;
      await tx.query("UPDATE v13_production_intent SET state='DISPATCHED', dispatch_at=$2 WHERE id=$1", [id, new Date(nowMs)]);
      await this.ledger.persist(tx, account);
      return true;
    });
  }

  /** Use the production dispatch protocol: the final callback must succeed
   * before a trusted adapter reaches HTTP. Hold account, intent and worker
   * fences through that boundary. Only an observed callback refusal proves
   * no send; an exception after admission always retains uncertain custody. */
  async dispatchPrepared(input: {
    id: string; exchange: Exchange; economicEvidence?: StrikeEconomicEvidence;
    now?: () => number; revalidate?: () => void;
  }): Promise<{ submitted: boolean; orderId?: string; reason?: string }> {
    const now = input.now ?? Date.now;
    let admitted = false;
    let callbackRefused = false;
    let callbackUsed = false;
    try {
      return await this.ledger.transaction(async (tx, account) => {
        const row = (await tx.query(`SELECT * FROM v13_production_intent
          WHERE id=$1 AND account_id=$2 FOR UPDATE`, [input.id, account.id])).rows[0];
        requireProof(row && row.state === "DISPATCHED" && row.terminal !== true &&
          row.exchange_order_id === null && money(row.filled_hundredths) === 0n &&
          row.decision?.strategyId === STRIKE.id && row.decision?.version === STRIKE.version &&
          row.decision?.parameterHash === PARAMETER_HASH &&
          row.client_order_id === `v13p-${row.id}` &&
          row.capability_digest === digest({ id: row.id, request: row.request, decision: row.decision,
            policyHash: row.policy_hash, fee: row.fee_fingerprint }), "strike_dispatch_identity_unverified");
        const finalCheck = async () => {
          try {
            requireProof(!callbackUsed, "strike_final_check_already_used");
            callbackUsed = true;
            if (account.kill_switch) throw new Error("strike_kill_switch");
            if (!account.execution_enabled && row.request.action === "BUY") throw new Error("strike_stop");
            if (account.blocked_reason) throw new Error("strike_account_blocked");
            if (row.request.action === "BUY") {
              await this.assertEntryStake(tx, account, row.policy_hash, money(row.reserved_micros));
              requireProof(money(account.reserved_micros) >= money(row.reserved_micros) &&
                row.decision.economics?.entry?.reserveMicros === String(row.reserved_micros),
                "strike_entry_reservation_changed");
            }
            // Match STOP's account-then-lease lock order at the final send boundary.
            const lease = (await tx.query(`SELECT state, arm_requested, account_kill
              FROM private.kalshi_account_worker_lease
              WHERE execution_account_id=$1 AND owner_user_id=$2::uuid FOR UPDATE`,
              [account.id, account.owner_user_id])).rows[0];
            requireProof(lease?.state === "owned" && lease.account_kill === false &&
              (row.request.action !== "BUY" || lease.arm_requested === true), "strike_owner_stop_before_send");
            requireProof(this.holder && this.fence, "strike_worker_fence_missing");
            await this.assertFence(tx, this.holder, this.fence);
            const proof = await this.economicProof(tx, account, input.economicEvidence, row.id, now);
            await this.assertUnresolvedCovered(tx, account.id, row.id, proof);
            input.revalidate?.();
            // This is after every awaited proof and the final market evaluation.
            this.assertEconomicProofFresh(proof, now());
            admitted = true;
          } catch (error) {
            callbackRefused = true;
            throw error;
          }
        };
        const ack = await input.exchange.submit(row.request as Request, finalCheck);
        requireProof(admitted, "strike_final_check_not_invoked");
        if (ack.orderId) {
          await tx.query(`UPDATE v13_production_intent SET exchange_order_id=$3
            WHERE id=$1 AND account_id=$2 AND exchange_order_id IS NULL`, [row.id, account.id, ack.orderId]);
        }
        await tx.query("UPDATE v13_production_intent SET state='UNKNOWN' WHERE id=$1 AND account_id=$2 AND state='DISPATCHED'",
          [row.id, account.id]);
        await this.ledger.observe(tx, "POST_ATTEMPT", {
          id: row.id, clientOrderId: row.client_order_id, outcome: "GET_RECONCILIATION_REQUIRED",
          ...(ack.orderId ? { acknowledgedOrderId: ack.orderId } : {}),
        });
        await this.ledger.persist(tx, account);
        return { submitted: true, ...(ack.orderId ? { orderId: ack.orderId } : {}) };
      });
    } catch (error) {
      const reason = error instanceof Error && /^[a-zA-Z0-9_]{1,160}$/.test(error.message)
        ? error.message : "strike_dispatch_unverified";
      if (callbackRefused && !admitted) {
        await this.ledger.transaction(async (tx, account) => {
          const row = (await tx.query(`SELECT * FROM v13_production_intent
            WHERE id=$1 AND account_id=$2 FOR UPDATE`, [input.id, account.id])).rows[0];
          requireProof(row && row.state === "DISPATCHED" && row.terminal !== true &&
            row.exchange_order_id === null && row.cancel_attempted === false &&
            money(row.filled_hundredths) === 0n && row.decision?.strategyId === STRIKE.id &&
            row.decision?.version === STRIKE.version && row.decision?.parameterHash === PARAMETER_HASH &&
            row.client_order_id === `v13p-${row.id}` &&
            canonical(productionRequest(row.decision.scope, row.decision.intent)) === canonical(row.request) &&
            row.capability_digest === digest({ id: row.id, request: row.request, decision: row.decision,
              policyHash: row.policy_hash, fee: row.fee_fingerprint }), "strike_local_abort_identity_changed");
          const conflict = (await tx.query(`SELECT EXISTS(
            SELECT 1 FROM v13_production_event WHERE account_id=$1 AND intent_id=$2
            UNION ALL
            SELECT 1 FROM v13_production_observation WHERE account_id=$1
              AND payload->>'id'=$2 AND kind IN ('POST_ATTEMPT','POST_UNCERTAIN','CANCEL_ATTEMPT','PROVEN_NOT_POSTED')
          ) AS present`, [account.id, row.id])).rows[0];
          requireProof(conflict?.present === false, "strike_local_abort_history_conflict");
          requireProof(money(row.reserved_micros) >= 0n && money(account.reserved_micros) >= money(row.reserved_micros),
            "strike_local_abort_reserve_changed");
          account.reserved_micros = String(money(account.reserved_micros) - money(row.reserved_micros));
          await tx.query(`UPDATE v13_production_intent SET state='BLOCKED', terminal=true, reserved_micros=0
            WHERE id=$1 AND account_id=$2`, [row.id, account.id]);
          await this.ledger.observe(tx, "PROVEN_NOT_POSTED", {
            id: row.id, reason, protocol: "STRIKE_FINAL_CHECK_V1", strategyId: STRIKE.id,
            version: STRIKE.version, parameterHash: PARAMETER_HASH,
            ownerId: account.owner_user_id, accountId: account.id, clientOrderId: row.client_order_id,
            requestDigest: digest(row.request), capabilityDigest: row.capability_digest,
          });
          await this.ledger.persist(tx, account);
          await this.ledger.assertConservation(tx, account);
        });
        return { submitted: false, reason };
      }
      // Neither a POST failure nor an unobserved adapter failure proves absence.
      // Preserve the reservation and original client identity for signed recovery.
      await this.ledger.transaction(async (tx, account) => {
        await tx.query("UPDATE v13_production_intent SET state='UNKNOWN' WHERE id=$1 AND account_id=$2 AND state='DISPATCHED'",
          [input.id, account.id]);
        await this.ledger.observe(tx, "POST_UNCERTAIN", { id: input.id, reason });
        await this.ledger.persist(tx, account);
      });
      return { submitted: true, reason: "ACK_UNKNOWN" };
    }
  }

  async markUnknown(id: string) {
    await this.pool.query("UPDATE v13_production_intent SET state='UNKNOWN' WHERE id=$1 AND account_id=$2 AND state='DISPATCHED'", [id, this.accountId]);
  }

  async recordAck(id: string, orderId: string) {
    await this.pool.query(`UPDATE v13_production_intent SET exchange_order_id=$3
      WHERE id=$1 AND account_id=$2 AND (exchange_order_id IS NULL OR exchange_order_id=$3)`, [id, this.accountId, orderId]);
  }

  async reconcile(snapshot: Snapshot, nowMs: number) {
    return reconcileStrikeAccount(this.ledger, snapshot, nowMs);
  }

  async intent(id: string) {
    const row = (await this.pool.query("SELECT * FROM v13_production_intent WHERE id=$1 AND account_id=$2", [id, this.accountId])).rows[0];
    return row as { id: string; state: string; terminal: boolean; client_order_id: string; exchange_order_id: string | null; filled_hundredths: string; reserved_micros: string; request: Request } | undefined;
  }
}
