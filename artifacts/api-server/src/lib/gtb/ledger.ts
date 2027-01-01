// GTB-private reconciliation fork of 853106a8. Only this ledger may consume opposite passive fills.
import {possibleEarlyCredit, SETTLEMENT_CASH_VISIBILITY_WINDOW_MS} from "../v13-production/settlementCashVisibility";
import { decodePolicy } from "../v13MoneyPolicyCodec";
import {observePrepareRead,type PrepareReadCapture} from '../v13-production/prepareReadTiming';
import {fundedCapitalBasis} from '../strata/cashTransferPolicy';
import {BOUNDED_ECONOMIC_CTE,ECONOMIC_RECEIPTS_JSON,economicExitFinalityEnabled,verifiedReceiptArray,readEconomicExitDischarges,assertNoEconomicExitContradiction,assertEconomicDischargeSettlements} from '../strata/economicExitDischargeScope';
import {GTB_ID} from "../gtb/identity";
import {netGtbFill} from "../gtb/netting";
import {ReconciliationEventDigests} from "../v13-production/reconciliationEventDigests";
import {transactionConnectionFence} from "../v13-production/transactionConnectionFence";
import {reconciledIntentState,reconciliationIntentChanged} from "../v13-production/reconciliationIntentPersistence";
import {reconciliationObservation} from "../v13-production/reconciliationObservation";
import {entryCashProof,entryFillFeeUpperMicros,validEntryCashRisk,type V13EntryCashProof} from "../v13EntryCashRisk";
import {requestQuantityHundredths} from "../v13-production/requestQuantity";
import type { Pool, PoolClient } from "@workspace/db";
import { randomUUID } from "node:crypto";
import { AsyncLocalStorage } from "node:async_hooks";
import { OwnerHeldPolicyScopeChanged } from "../strata/ownerHoldToSettlement";
import { computeV13LiveMoneyPolicyHash, type V13ApprovedLiveMoneyPolicy } from "../v13LiveMoneyRisk";
import { canonical, digest, money, requireProof, type Identity, type Snapshot, type Request } from "../v13-production/types";

export const TERMINAL_POSITION_BATCH_SQL = "SELECT position.id,position.quantity_hundredths FROM (SELECT DISTINCT unnest($1::text[]) AS id) AS requested CROSS JOIN LATERAL (SELECT id,quantity_hundredths FROM v13_production_position WHERE id=requested.id LIMIT 1) AS position";

// Reconciliation's account and history floor share one statement snapshot. The
// scalar history subquery is correlated to the matching account, so no history
// is read for a missing account. This is not authority: reconciliation still
// checks the captured revision under the existing final account lock.
export const RECONCILE_ACCOUNT_HISTORY_SQL = `SELECT a.*,
  (SELECT min(i.created_at) FROM v13_production_intent i WHERE i.account_id=a.id) AS reconciliation_history_floor
  FROM v13_production_account a WHERE a.id=$1`;

export type Account = {
  id: string; policy_id: string; subaccount: string; exchange_index: string; owner_user_id?: string | null;
  owner_held_policy?: unknown;
  kalshi_connection_id?: string | null;
  key_fingerprint: string; commissioning_digest: string | null;
  kill_switch: boolean; execution_enabled: boolean; commissioned: boolean;
  minimum_exit_micros: number | null;
  fee_artifact_digest: string | null; cash_precision_verified: boolean;
  cash_micros: string; reserved_micros: string; initial_cash_micros: string; net_funding_micros?:string;
  blocked_reason: string | null; reconciled_at: Date | null; evidence_digest?: string | null; revision: string;
};
export type Intent = {
  id: string; account_id: string; evaluation_id: string | null; direct_source_id?: string|null; parent_id: string | null;
  kind: "ENTRY" | "EXIT"; market: string; side: "YES" | "NO"; state: string;
  request: Request; decision: Record<string, unknown>; policy_hash: string; fee_fingerprint: string;
  capability_digest: string; client_order_id: string; exchange_order_id: string | null;
  reserved_micros: string; exit_fee_micros: string; filled_hundredths: string;
  terminal: boolean; cancel_attempted: boolean; created_at: Date; dispatch_at: Date | null;
};
/** Reconciliation alone may omit the unused decision of a terminal BLOCKED row.
 * Hooks must keep this nullable contract; PREPARED and attributed-fill branches
 * retain their original full decision, including malformed stored JSON.
 */
export type ReconciliationIntent = Omit<Intent, "decision"> & { decision: Intent["decision"] | null };
export const identity = (a: Account): Identity => ({
  subaccount: Number(a.subaccount), exchangeIndex: Number(a.exchange_index), keyFingerprint: a.key_fingerprint,
});

export { decodePolicy };

/** Server-owned callbacks only, never request JSON. The lock hook must pin the
 * exact held lease, policy, credential and independent financial writers using
 * this client. beforeCommit revalidates that authority without renewing it.
 * This opt-in primitive provides accounting evidence, never execution authority. */
export type HeldReconciliationGuard = {
  lock(tx: PoolClient, account: Account): Promise<void>;
  beforeCommit(tx: PoolClient, account: Account): Promise<void>;
  now(): number;
  deadlineMs: number;
};
export type ReconciliationReceipt = {
  accountId: string;
  observationId: string;
  holdOwnedPositionToSettlement?: true;
};
export type HeldReconciliationReceipt = ReconciliationReceipt & {
  receiptId: string;
  revision: string; financialDigest: string;
};
export class HeldReconciliationCommitUncertain extends Error {
  constructor() { super("production_held_reconciliation_commit_uncertain");
    this.name = "HeldReconciliationCommitUncertain"; }
}


export const FINAL_ACCOUNT_PROJECTION_SQL = `SELECT
  COALESCE((SELECT json_agg(i) FROM (
    SELECT created_at,client_order_id,request,exchange_order_id,terminal,filled_hundredths::text AS filled_hundredths
    FROM v13_production_intent WHERE account_id=$1
  ) i),'[]'::json) AS known,
  COALESCE((SELECT json_agg(e) FROM (
    SELECT event_id,digest FROM v13_production_event WHERE account_id=$1 AND event_id=ANY($2::text[])
  ) e),'[]'::json) AS events,
  COALESCE((SELECT json_agg(p ORDER BY p.market,p.side) FROM (
    SELECT market,side,quantity_hundredths::text AS quantity_hundredths FROM v13_production_position
    WHERE account_id=$1 AND quantity_hundredths>0
  ) p),'[]'::json) AS positions`;

// A complete signed settlement can become visible before its payout reaches
// the separate balance endpoint. Only the normal poll may retry and the
// settlement timestamp, not the number of polls, bounds the grace period.
class SettlementCashVisibilityPending extends Error {
  constructor() { super("production_settlement_cash_visibility_pending"); }
}

type InitialIntentRead = {
  id:string;
  crossing?:string;
  receive(rows:Intent[]):void;
};
// This is the existing BEGIN + account lock simple-query optimization plus
// one independent lookup. Separate statements preserve READ COMMITTED after
// waiting for the account. Never interpolate free text or a request object.
function initialIntentSql(account:string,read:InitialIntentRead):string{
  const {id,crossing}=read;
  requireProof(typeof account==='string'&&typeof id==='string'&&/^[a-zA-Z0-9:_-]{1,128}$/.test(account)&&
    /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(id),"production_initial_intent_invalid");
  const select=`SELECT * FROM v13_production_intent WHERE account_id='${account}' AND `;
  if(crossing===undefined)return select+`id='${id}' FOR UPDATE`;
  requireProof(typeof crossing==='string'&&/^KXBTC15M-[A-Z0-9-]{5,90}:first$/.test(crossing),"production_initial_crossing_invalid");
  return select+`(direct_source_id='${id}' OR crossing_key='${crossing}')`;
}

// Diagnostic only. No balances, timestamps, market, owner or order identifiers.
// This is set only after the existing transient settlement exception was denied.
type CashMismatchStage = "not_owner_hold" | "existing_freeze" | "open_position" |
  "new_fill" | "no_new_settlement" | "multiple_settlements" | "invalid_time" |
  "future_settlement" | "settlement_window_elapsed" | "not_a_credit" |
  "cash_above_open" | "cash_below_open" | "intent_finality_missing";

export class ProductionLedger {
  private readonly context = new AsyncLocalStorage<PoolClient>();
  private readonly finalSnapshotIntent = new AsyncLocalStorage<{ active: boolean; entryIntentId: string | null }>();
  private readonly wireContext = new AsyncLocalStorage<{active:boolean;check:(()=>void)|null;connection:ReturnType<typeof transactionConnectionFence>;
    independentEntry:null|{body:string;sourceId:string;environment:"LIVE_OBSERVATION"|"SIMULATION";spent:boolean;ownerId:string|null;accountId:string;releaseSha:string|null;keyFingerprint:string;policyHash:string}}>();
  constructor(readonly pool: Pool, readonly accountId: string) {}
  // Read providers invoked inside a final fence MUST use its existing client,
  // not open another transaction/connection behind the held account lock.
  query: Pool["query"] = ((...args: unknown[]) => {
    const client = this.context.getStore() ?? this.pool;
    return Reflect.apply(client.query, client, args);
  }) as Pool["query"];
  /** Trusted transport may borrow the current final fence, never commit it. */
  currentTransaction(): PoolClient|null {return this.context.getStore()??null;}
  private readonly wireTokens=new WeakMap<object,Readonly<object>>();
  /** Opaque identity unique to one active transaction, never the reusable pooled client. */
  currentWireScopeToken():Readonly<object>|null {
    const scope=this.wireContext.getStore();
    if(!this.currentTransaction()||!scope?.active)return null;
    let token=this.wireTokens.get(scope);if(!token){token=Object.freeze({});this.wireTokens.set(scope,token);}return token;
  }
  /** Synchronous freshness check for the LAST HTTP boundary, after fee reads.
   * Evidence is pinned by this transaction, not reusable authority or a lease.
   */
  setFinalWireClock(check:()=>void):void {
    const scope=this.wireContext.getStore();
    requireProof(this.currentTransaction()&&scope?.active,"production_wire_transaction_required");
    scope.check=check;
  }
  #precisionWire:((token:Readonly<object>)=>void)|null=null;
  bindDirectPrecisionWire(check:(token:Readonly<object>)=>void):void {
    requireProof(!this.#precisionWire&&typeof check==="function","direct_precision_duplicate_binding");
    this.#precisionWire=check;
  }
  assertFinalWireClock():void {
    const scope=this.wireContext.getStore();
    requireProof(this.currentTransaction()&&scope?.active&&scope.check,"production_final_wire_clock_missing");
    scope.connection.assertLive();
    if(this.#precisionWire){
      const token=this.currentWireScopeToken();
      requireProof(token&&scope.independentEntry,"direct_rounding_wire_authority_unverified");
      this.#precisionWire(token);
    }
    // Original source clock remains the final check before raw transport.
    scope.check();
  }
  /** Only the locked executor may pin an independent entry. Its complete
   * canonical order is bound to this one-use transaction-local permit. */
  pinIndependentEntryWire(account:Account,intent:Intent,source:import("../v13-production/directEntrySource").DirectEvaluation,encoded:unknown):void{
    const scope=this.wireContext.getStore();
    requireProof(this.currentTransaction()&&scope?.active&&scope.check&&!scope.independentEntry&&
      account.id===this.accountId&&intent.account_id===account.id&&intent.kind==="ENTRY"&&intent.state==="DISPATCHED"&&
      intent.evaluation_id===null&&intent.direct_source_id===source.id&&source.account_id===account.id&&
      source.owner_user_id===(account.owner_user_id??null)&&intent.request.reduceOnly===false&&
      intent.client_order_id===intent.request.clientOrderId&&canonical(intent.decision.source)===canonical(source),
      "direct_entry_wire_pin_invalid");
    scope.independentEntry={body:canonical(encoded),sourceId:source.id,environment:source.execution_environment,spent:false,
      ownerId:source.owner_user_id,accountId:account.id,releaseSha:source.worker_pin?.releaseSha??null,
      keyFingerprint:account.key_fingerprint,policyHash:intent.policy_hash};
  }
  consumeIndependentEntryWire(encoded:unknown,environment:"LIVE_OBSERVATION"|"SIMULATION",expected?:{ownerId:string;accountId:string;releaseSha:string;keyFingerprint?:string;policyHash?:string}):void{
    const scope=this.wireContext.getStore(),permit=scope?.independentEntry;
    requireProof(this.currentTransaction()&&scope?.active&&permit&&!permit.spent&&
      permit.environment===environment&&canonical(encoded)===permit.body,"direct_entry_wire_authority_missing_or_spent");
    if(expected)requireProof(permit.ownerId===expected.ownerId&&permit.accountId===expected.accountId&&
      permit.releaseSha===expected.releaseSha&&(!expected.keyFingerprint||permit.keyFingerprint===expected.keyFingerprint)&&
      (!expected.policyHash||permit.policyHash===expected.policyHash),"direct_entry_wire_scope_changed");
    this.assertFinalWireClock();
    permit.spent=true; // Burn before HTTP, even when the response is ambiguous.
  }
  /** Only the currently locked ENTRY may be discounted from its own final
   * snapshot uncertainty check. This context never survives the callback and
   * never applies to ordinary reconciliation or restarted workers. */
  async withFinalAccountSnapshot<T>(entryIntentId: string | null, read: () => Promise<T>): Promise<T> {
    requireProof(this.currentTransaction() && this.wireContext.getStore()?.active,
      "production_final_snapshot_transaction_required");
    const scope = { active: true, entryIntentId };
    try { return await this.finalSnapshotIntent.run(scope, read); }
    finally { scope.active = false; }
  }
  currentFinalSnapshotEntry(): string | null {
    const scope = this.finalSnapshotIntent.getStore();
    return this.currentTransaction() && this.wireContext.getStore()?.active && scope?.active
      ? scope.entryIntentId : null;
  }
  /** Only an owned ledger can interpret a scoped hold receipt. */
  async verifyOwnerHeldPolicy(_account: Account, _tx?: PoolClient): Promise<void> {
    throw new OwnerHeldPolicyScopeChanged();
  }
  async readAccount(): Promise<Account> {
    const { rows } = await this.query<Account>("SELECT * FROM v13_production_account WHERE id=$1", [this.accountId]);
    requireProof(rows.length === 1, "production_account_missing");
    return rows[0]!;
  }
  async readReconcileAccount(): Promise<{ account: Account; earliest: Date | null }> {
    const { rows } = await this.query<Account & { reconciliation_history_floor: Date | null }>(
      RECONCILE_ACCOUNT_HISTORY_SQL, [this.accountId]);
    requireProof(rows.length === 1, "production_account_missing");
    // Do not leak the synthetic projection into account serialization/digests.
    const { reconciliation_history_floor: earliest, ...account } = rows[0]!;
    return { account, earliest };
  }
  async transaction<T>(body: (tx: PoolClient, account: Account) => Promise<T>,
    options: { lockTimeoutMs?: number; prepareReads?:PrepareReadCapture; initialIntent?:InitialIntentRead } = {}): Promise<T> {
    const tx = await observePrepareRead(options.prepareReads,'pool_checkout',()=>this.pool.connect());
    const connection=transactionConnectionFence(tx);
    const wireScope={active:true,check:null as (()=>void)|null,connection,independentEntry:null};
    let discard=false,failed=false;
    const close=()=>{wireScope.active=false;wireScope.check=null;wireScope.independentEntry=null;connection.close();};
    try {
      let rows: Account[];
      // No application decision occurs between BEGIN and the first lock. Send
      // the same ordered statements as one simple-query message for validated
      // identifier text only; all other inputs retain parameterized SQL.
      if(options.lockTimeoutMs===undefined&&typeof this.accountId==='string'&&/^[a-zA-Z0-9:_-]{1,128}$/.test(this.accountId)){
        const read=options.initialIntent;
        const lockedAccount=this.accountId;
        const tail=read?"; "+initialIntentSql(lockedAccount,read):"";
        const results=await tx.query(`BEGIN; SELECT * FROM v13_production_account WHERE id='${lockedAccount}' FOR UPDATE${tail}`);
        requireProof(Array.isArray(results)&&results.length===(read?3:2)&&results[0].command==='BEGIN'&&results[1].command==='SELECT'&&Array.isArray(results[1].rows),
          "production_transaction_start_result_invalid");
        rows=results[1].rows;
        if(read){
          requireProof(rows.length===1&&rows[0].id===this.accountId&&results[2]?.command==="SELECT"&&Array.isArray(results[2].rows),
            "production_transaction_initial_intent_invalid");
          read.receive(results[2].rows);
        }
      }else{
        await tx.query("BEGIN");
        if (options.lockTimeoutMs !== undefined) {
          requireProof(Number.isSafeInteger(options.lockTimeoutMs) && options.lockTimeoutMs > 0 &&
            options.lockTimeoutMs <= 5000, "production_lock_timeout_invalid");
          // Recovery must bound the FIRST account lock, not just later queries.
          await tx.query("SELECT set_config('lock_timeout',$1,true)", [`${options.lockTimeoutMs}ms`]);
        }
        rows=(await tx.query<Account>("SELECT * FROM v13_production_account WHERE id=$1 FOR UPDATE", [this.accountId])).rows;
      }
      requireProof(rows.length === 1, "production_account_missing");
      const result = await this.context.run(tx, () => this.wireContext.run(wireScope,()=>body(tx, rows[0]!)));
      close();
      if(connection.broken())throw new Error("production_transaction_connection_lost");
      try { await tx.query("COMMIT"); } catch(error) { discard=true;throw error; }
      return result;
    } catch (error) {
      failed=true;close();
      try { await tx.query("ROLLBACK"); } catch { discard=true; }
      throw error;
    } finally {
      close();discard=discard||connection.broken();
      try { tx.release(discard?new Error("production_transaction_connection_discarded"):undefined); }
      catch(error) { discard=true;if(!failed)throw error; }
      finally { connection.cleanup(discard); }
    }
  }
  async policy(tx: PoolClient, a: Account): Promise<V13ApprovedLiveMoneyPolicy> {
    // Lock the immutable approval row through the final network fence. Never
    // trust the copy included in an earlier decision or capability.
    const { rows } = await tx.query("SELECT * FROM v13_live_money_policy WHERE id=$1 FOR SHARE", [a.policy_id]);
    requireProof(rows.length === 1, "production_policy_missing");
    const p = decodePolicy(rows[0]!);
    const approvals = await tx.query("SELECT id FROM v13_live_money_policy WHERE state='APPROVED'");
    requireProof(approvals.rows.length === 1 && p.state === "APPROVED" &&
      p.policyHash === computeV13LiveMoneyPolicyHash(p), "production_policy_revoked_changed_or_ambiguous");
    return p;
  }
  /** One PREPARE policy boundary. Only the owned subclass knows how to
   * validate a held receipt against its own freshly locked policy. */
  async firstEntryPolicy(tx: PoolClient, a: Account): Promise<{p:V13ApprovedLiveMoneyPolicy;selection:Record<string,unknown>[]|null}> {
    const p=await this.policy(tx,a);
    if(a.owner_held_policy!=null)await this.verifyOwnerHeldPolicy(a,tx);
    return {p,selection:null};
  }
  /** For a first, class-bound IOC only. As in initialIntentSql, send separate
   * PostgreSQL statements in one Simple Query message. In particular a data
   * modifying CTE would change the AFTER-trigger and statement snapshot
   * boundaries. The transaction wrapper still owns COMMIT, rollback and the
   * connection fence. Never accept caller-supplied SQL or generic literals. */
  async persistFirstClassEntry(tx:PoolClient, a:Account, claim?:{id:string; at:Date}):Promise<void>{
    const uuid=(v:unknown):v is string=>typeof v==="string"&&
      /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(v);
    const micros=(v:unknown):v is string=>typeof v==="string"&&/^[0-9]{1,19}$/.test(v);
    requireProof(this.currentTransaction()===tx&&a.id===this.accountId&&
      typeof a.id==="string"&&/^[a-zA-Z0-9:_-]{1,128}$/.test(a.id)&&
      uuid(a.owner_user_id)&&a.blocked_reason===null&&micros(a.cash_micros)&&micros(a.reserved_micros),
      "production_class_persist_scope_invalid");
    const update=`UPDATE v13_production_account SET cash_micros='${a.cash_micros}',
      reserved_micros='${a.reserved_micros}', blocked_reason=NULL, revision=revision+1 WHERE id='${a.id}'`;
    if(claim){
      const at=claim.at.toISOString();
      requireProof(uuid(claim.id)&&typeof at==="string"&&/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(at),
        "production_class_claim_invalid");
      const result=await tx.query(`UPDATE v13_production_intent SET state='DISPATCHED',dispatch_at='${at}'
        WHERE id='${claim.id}' AND account_id='${a.id}' AND state='PREPARED'; ${update}`);
      requireProof(Array.isArray(result)&&result.length===2&&
        result.every(r=>r.command==="UPDATE"&&r.rowCount===1),"production_class_claim_incomplete");
      return;
    }
    // Reuse the exact conservation projection, including owned funding.
    // Only the locked account and owner IDs above can enter its placeholders.
    const [sql,args]=this.conservationRead(a);
    requireProof(args[0]===a.id&&(args.length===1||(args.length===2&&args[1]===a.owner_user_id)),
      "production_class_conservation_scope_invalid");
    const read=sql.replace(/\$1\b/g,`'${a.id}'`).replace(/\$2\b/g,`'${a.owner_user_id}'`);
    const result=await tx.query(update+"; "+read);
    requireProof(Array.isArray(result)&&result.length===2&&result[0].command==="UPDATE"&&
      result[0].rowCount===1&&result[1].command==="SELECT"&&result[1].rows.length===1,
      "production_class_conservation_incomplete");
    this.verifyConservation(a,result[1].rows[0]);
  }

  async persist(tx: PoolClient, a: Account): Promise<void> {
    await tx.query(`UPDATE v13_production_account SET cash_micros=$2,reserved_micros=$3,
      blocked_reason=$4,revision=revision+1 WHERE id=$1`,
    [a.id, a.cash_micros, a.reserved_micros, a.blocked_reason]);
  }
  async observe(tx: PoolClient, kind: string, value: unknown): Promise<string> {
    const observationId = randomUUID();
    await tx.query(`INSERT INTO v13_production_observation(id,account_id,kind,payload,digest)
      VALUES($1,$2,$3,$4,$5)`, [observationId, this.accountId, kind, JSON.stringify(value), digest(value)]);
    return observationId;
  }
  async freeze(reason: string, cashMismatchStage?: CashMismatchStage): Promise<void> {
    await this.transaction(async (tx, a) => {
      a.blocked_reason = reason;
      await this.observe(tx, "BLOCK", reason === "production_external_cash_mismatch" && cashMismatchStage
        ? { reason, cashMismatchStage } : { reason });
      await this.persist(tx, a);
    });
  }
  conservationRead(a: Account): [string, (string|null)[]] {
    // Three independent, one-row aggregates in one statement. Do not join raw
    // history rows: that would multiply amounts. Account lock and every
    // conservation equation remain unchanged; no history is omitted/cached.
    const hasFunding=a.net_funding_micros!==undefined;
    const fundingJoin=hasFunding?` CROSS JOIN (SELECT coalesce(sum(delta_micros),0)::text net,
      bool_and(owner_user_id=$2::uuid) AS owned FROM private.strata_owner_cash_flow_receipt WHERE execution_account_id=$1) f`:'';
    return [`SELECT e.cash,e.pnl,p.basis,p.position_pnl,r.amount${hasFunding?',f.net,f.owned':''}
      FROM (SELECT coalesce(sum(cash_delta_micros),0)::text cash,
        coalesce(sum(pnl_micros),0)::text pnl FROM v13_production_event WHERE account_id=$1) e
      CROSS JOIN (SELECT coalesce(sum(basis_micros),0)::text basis,
        coalesce(sum(realized_pnl_micros),0)::text position_pnl FROM v13_production_position WHERE account_id=$1) p
      CROSS JOIN (SELECT coalesce(sum(reserved_micros),0)::text amount
        FROM v13_production_intent WHERE account_id=$1) r${fundingJoin}`,hasFunding?[a.id,a.owner_user_id??null]:[a.id]];
  }

  verifyConservation(a: Account, totals: Record<string, unknown>): void {
    requireProof(!!totals, "production_money_conservation_failed");
    if(a.net_funding_micros!==undefined)requireProof(money(String(totals.net))===money(a.net_funding_micros!)&&totals.owned!==false,"production_funding_receipts_inconsistent");
    requireProof(money(a.cash_micros) === fundedCapitalBasis(a) + money(String(totals.cash)) &&
      money(a.cash_micros) + money(String(totals.basis)) === fundedCapitalBasis(a) + money(String(totals.pnl)) &&
      money(String(totals.position_pnl)) === money(String(totals.pnl)) &&
      money(a.reserved_micros) === money(String(totals.amount)), "production_money_conservation_failed");
  }

  async assertConservation(tx: PoolClient, a: Account): Promise<void> {
    const { rows: [totals] } = await tx.query(...this.conservationRead(a));
    this.verifyConservation(a, totals);
  }

  async finalAccountProof(tx: PoolClient, a: Account, snapshot: Snapshot, nowMs: number,
    projectDischargeProof:boolean|"bounded-prepare"=false, onVerifiedBasis?:(basis:bigint)=>void): Promise<void> {
    const scope=onVerifiedBasis?this.currentWireScopeToken():null;
    if(onVerifiedBasis)requireProof(scope && tx===this.currentTransaction() && a.id===this.accountId &&
      projectDischargeProof==="bounded-prepare" && economicExitFinalityEnabled(),
      "production_final_position_basis_unverified");
    requireProof(canonical(snapshot.identity) === canonical(identity(a)) && snapshot.authenticated &&
      snapshot.complete && snapshot.cashExact && !snapshot.unexplainedCashActivity &&
      snapshot.observedAtMs <= nowMs && nowMs - snapshot.observedAtMs <= 15_000 &&
      money(snapshot.cashMicros) === money(a.cash_micros), "production_final_account_changed_or_unproven");
    // One statement snapshot under the caller's existing account lock. Independent
    // aggregates avoid a history cross-product and project no decision payload.
    // Cast bigint values to text to preserve node-postgres int8 precision.
    const eventIds = [...snapshot.fills.map(f => `fill:${f.id}`),
      ...snapshot.settlements.map(s => `settlement:${s.id}`)];
    type Projection={
      position_basis?:unknown;
      known: Array<Pick<Intent,"client_order_id"|"request"|"exchange_order_id"|"terminal"|"filled_hundredths"> & {created_at:string}>;
      events: Array<{event_id:string;digest:string}>;
      positions: Array<{market:string;side:string;quantity_hundredths:string}>;
    };
    let projection:Projection|undefined,discharges:Record<string,unknown>[];
    if(projectDischargeProof==="bounded-prepare"&&economicExitFinalityEnabled()){
      // One statement after the signed response. Do not reuse a pre-read
      // proof. The subsequent full economic recheck remains independent.
      // The same account FOR UPDATE serializes reservations, fills and
      // settlements through the wire clock. Include ALL position rows, even
      // zero quantities. This is independent of the nonzero venue projection.
      const basis=onVerifiedBasis?`,(SELECT coalesce(sum(basis_micros),0)::text
        FROM public.v13_production_position WHERE account_id=$1) AS position_basis`:"";
      const {rows}=await tx.query<Projection&{receipts:unknown}>(`${BOUNDED_ECONOMIC_CTE}
        SELECT facts.*,${ECONOMIC_RECEIPTS_JSON} AS receipts${basis} FROM (${FINAL_ACCOUNT_PROJECTION_SQL}) facts`,[a.id,eventIds]);
      requireProof(rows.length===1,"production_final_account_changed_or_unproven");
      projection=rows[0]!;
      discharges=verifiedReceiptArray(a.id,rows[0].receipts);
    }else{
      discharges=await readEconomicExitDischarges(tx,a.id,true,projectDischargeProof);
    }
    assertNoEconomicExitContradiction(discharges,snapshot);
    if(discharges.length){
      requireProof(nowMs-snapshot.observedAtMs<=5000,"economic_discharge_final_snapshot_expired");
      assertEconomicDischargeSettlements(discharges,snapshot);
    }
    if(!projection)projection=(await tx.query<Projection>(FINAL_ACCOUNT_PROJECTION_SQL,[a.id,eventIds])).rows[0];
    const known=projection.known.map(row=>({...row,
      created_at:typeof row.created_at==="string"?new Date(row.created_at):row.created_at}));
    requireProof(snapshot.historyFromMs <= Math.min(...known.map(i => i.created_at.getTime()), nowMs),
      "production_final_history_gap");
    for (const o of snapshot.orders) {
      const i = known.find(i => i.client_order_id === o.request.clientOrderId);
      requireProof(i && canonical(i.request) === canonical(o.request) &&
        i.exchange_order_id === o.orderId && i.terminal === o.terminal &&
        money(i.filled_hundredths) === money(o.filledHundredths), "production_final_order_changed");
    }
    const eventRows = projection.events;
    const events = new Map(eventRows.map(r => [r.event_id, r.digest]));
    requireProof(events.size === eventRows.length, "production_final_event_history_ambiguous");
    for (const f of snapshot.fills) {
      requireProof(events.get(`fill:${f.id}`) === digest(f), "production_final_unreconciled_fill");
    }
    for (const s of snapshot.settlements) {
      requireProof(events.get(`settlement:${s.id}`) === digest(s), "production_final_unreconciled_settlement");
    }
    const pos = projection.positions;
    const actual = snapshot.positions.filter(p => money(p.quantityHundredths) !== 0n)
      .map(p => ({ market: p.market, side: p.side, quantity_hundredths: String(money(p.quantityHundredths)) }))
      .sort((x, y) => x.market.localeCompare(y.market) || x.side.localeCompare(y.side));
    requireProof(canonical(pos) === canonical(actual), "production_final_position_changed");
    if(onVerifiedBasis){
      const basis=projection.position_basis;
      requireProof(this.currentWireScopeToken()===scope && tx===this.currentTransaction() &&
        typeof basis==="string" && /^(0|[1-9][0-9]*)$/.test(basis),
        "production_final_position_basis_unverified");
      onVerifiedBasis(money(basis));
    }
  }

  /** Owned-account subclasses may recover coupled never-sent EXIT markers.
   * Legacy ledgers have no private reservation authority. */
  protected async recoverPreparedExits(_tx: PoolClient, _account: Account,
    _intents: ReconciliationIntent[], _snapshot: Snapshot): Promise<void> {}

  async reconcile(snapshot: Snapshot, expectedRevision: string, nowMs: number): Promise<ReconciliationReceipt> {
    return this.reconcileInternal(snapshot, expectedRevision, nowMs);
  }

  /** Same financial validation as reconcile, with no out-of-transaction freeze
   * on failure. Caller must abandon a refused/uncertain held session, retain its
   * entry hold and inspect durable state; it must never automatically replay. */
  async reconcileHeld(snapshot: Snapshot, expectedRevision: string,
    guard: HeldReconciliationGuard): Promise<HeldReconciliationReceipt> {
    // Pin references and authenticated evidence before the first await.
    const held = { lock: guard.lock.bind(guard), beforeCommit: guard.beforeCommit.bind(guard),
      now: guard.now.bind(guard), deadlineMs: guard.deadlineMs };
    const evidence = structuredClone(snapshot);
    const started = held.now();
    requireProof(Number.isSafeInteger(started) && Number.isSafeInteger(held.deadlineMs) &&
      held.deadlineMs > started && held.deadlineMs - started <= 15_000,
      "production_held_reconciliation_deadline_invalid");
    let last = started;
    const check = () => {
      const now = held.now();
      requireProof(Number.isSafeInteger(now) && now >= last && now < held.deadlineMs &&
        evidence.observedAtMs <= now && now - evidence.observedAtMs <= 15_000,
        "production_held_reconciliation_expired_or_clock_invalid");
      last = now;
      return now;
    };
    return this.reconcileInternal(evidence, expectedRevision, started,
      { ...held, check }) as Promise<HeldReconciliationReceipt>;
  }

  private async heldReconciliationTransaction(
    body: (tx: PoolClient, account: Account) => Promise<ReconciliationReceipt>,
    held: HeldReconciliationGuard & {check():number}, evidenceDigest: string,
  ): Promise<HeldReconciliationReceipt> {
    requireProof(!this.currentTransaction(), "production_held_reconciliation_nested_transaction");
    held.check();
    const tx = await this.pool.connect();
    const connection = transactionConnectionFence(tx);
    let discard = false, commitAttempted = false;
    try {
      const now = held.check();
      connection.assertLive();
      await tx.query("BEGIN");
      await tx.query("SELECT set_config('lock_timeout',$1,true),set_config('statement_timeout',$2,true)",
        ["750ms", `${held.deadlineMs - now}ms`]);
      const {rows} = await tx.query<Account>("SELECT * FROM v13_production_account WHERE id=$1 FOR UPDATE", [this.accountId]);
      requireProof(rows.length === 1, "production_account_missing");
      const a = rows[0]!;
      return await this.context.run(tx, async () => {
        held.check(); connection.assertLive();
        await held.lock(tx, a);
        held.check(); connection.assertLive();
        const result = await body(tx, a);
        const revision = String(BigInt(a.revision) + 1n);
        const financialDigest = digest({accountId: a.id, revision, cashMicros: a.cash_micros,
          reservedMicros: a.reserved_micros, blockedReason: a.blocked_reason, evidenceDigest});
        const receiptId = await this.observe(tx, "HELD_RECONCILIATION_RECEIPT",
          {...result, revision, financialDigest, evidenceDigest});
        held.check(); connection.assertLive();
        await held.beforeCommit(tx, a);
        // No asynchronous work between the final clock/liveness checks and the
        // COMMIT send. All receipt and financial writes are still uncommitted.
        held.check(); connection.assertLive();
        commitAttempted = true;
        await tx.query("COMMIT");
        return {...result, receiptId, revision, financialDigest};
      });
    } catch (error) {
      if (commitAttempted) {
        // A rejection cannot prove the server did not commit. Never retry or
        // issue another freeze/rollback transaction against changed ownership.
        discard = true;
        throw new HeldReconciliationCommitUncertain();
      }
      try { await tx.query("ROLLBACK"); } catch { discard = true; }
      throw error;
    } finally {
      connection.close();
      discard = discard || connection.broken();
      // Cleanup failure after acknowledged COMMIT does not erase its receipt.
      try { tx.release(discard ? new Error("production_held_connection_discarded") : undefined); }
      catch { discard = true; }
      finally { connection.cleanup(discard); }
    }
  }

  private async reconcileInternal(snapshot: Snapshot, expectedRevision: string, nowMs: number,
    held?: HeldReconciliationGuard & {check():number}): Promise<ReconciliationReceipt> {
    let cashMismatchStage: CashMismatchStage | undefined;
    try {
      // transaction() returns only after COMMIT succeeds; a rejected/uncertain
      // commit never exposes a durable reconciliation pointer.
      const transact = held
        ? (body: (tx: PoolClient, a: Account) => Promise<ReconciliationReceipt>) =>
          this.heldReconciliationTransaction(body, held, digest(snapshot))
        : (body: (tx: PoolClient, a: Account) => Promise<ReconciliationReceipt>) => this.transaction(body);
      return await transact(async (tx, a) => {
        if (a.owner_held_policy != null) await this.verifyOwnerHeldPolicy(a, tx);
        const economicDischarges=await readEconomicExitDischarges(tx,a.id,true);
        assertNoEconomicExitContradiction(economicDischarges,snapshot);
        // A held retry may discount a prior exit only with the original signed settlement still present.
        if (held) assertEconomicDischargeSettlements(economicDischarges,snapshot);
        const financiallyDischarged=new Set(economicDischarges.map(d=>String(d.exit_intent_id)));
        const originalFreeze = a.blocked_reason;
        const openingCash = money(a.cash_micros), openingReserve = a.reserved_micros;
        let newFillCount = 0;
        const newSettlements: Snapshot["settlements"] = [];
        const block = (reason: string, overwrite = true) => {
          // Held recovery cannot certify a successful financial receipt after
          // detecting ANY new risk, even when an old freeze would mask ??=.
          // Roll back all accounting writes and retain the persisted freeze.
          if (held) throw new Error(reason);
          if (overwrite) a.blocked_reason = reason;
          else a.blocked_reason ??= reason;
        };
        if (held) nowMs = held.check();
        requireProof(a.revision === expectedRevision, "production_observation_raced");
        requireProof(canonical(snapshot.identity) === canonical(identity(a)), "production_account_mismatch");
        requireProof(snapshot.authenticated && snapshot.complete && snapshot.cashExact &&
          !snapshot.unexplainedCashActivity && snapshot.observedAtMs <= nowMs &&
          nowMs - snapshot.observedAtMs <= 15_000, "production_history_incomplete_stale_or_cash_unproven");
        // Every intent remains locked and reconciled, including never-posted
        // history. A terminal BLOCKED row is rejected by the order-attribution
        // pass before fill/capability reads and cannot enter PREPARED recovery.
        // Keep full decisions for all other states, especially late-filled
        // TERMINAL entries. Only unused BLOCKED decision payload is omitted.
        const intents = (await tx.query<ReconciliationIntent>(`SELECT id,account_id,evaluation_id,direct_source_id,crossing_key,parent_id,
          kind,market,side,state,request,
          CASE WHEN state='BLOCKED' AND terminal IS TRUE THEN NULL ELSE decision END AS decision,
          policy_hash,fee_fingerprint,capability_digest,client_order_id,exchange_order_id,
          reserved_micros,exit_fee_micros,filled_hundredths,terminal,cancel_attempted,dispatch_at,created_at
          FROM v13_production_intent WHERE account_id=$1 ORDER BY created_at,id FOR UPDATE`, [a.id])).rows;
        // Snapshot the persisted fields under the existing account/intent locks.
        const priorIntentStates = new Map(intents.map(i => [i.id, reconciledIntentState(i)]));
        const earliest = Math.min(...intents.map(i => i.created_at.getTime()), nowMs);
        requireProof(snapshot.historyFromMs <= earliest, "production_history_coverage_gap");
        const byClient = new Map(intents.map(i => [i.client_order_id, i]));
        const byOrder = new Map(snapshot.orders.map(o => [o.orderId, o]));
        requireProof(byOrder.size === snapshot.orders.length, "production_duplicate_order_evidence");
        for (const o of snapshot.orders) {
          const i = byClient.get(o.request.clientOrderId);
          requireProof(i && canonical(i.request) === canonical(o.request) &&
            (!i.exchange_order_id || i.exchange_order_id === o.orderId) &&
            i.state !== "PREPARED" && i.state !== "BLOCKED", "production_unattributed_order");
          if (i.exchange_order_id === null) i.exchange_order_id = o.orderId;
        }
        const entrySpent=new Map<string,bigint>();
        const fills = snapshot.fills.slice().sort((x, y) => x.occurredAtMs - y.occurredAtMs || x.id.localeCompare(y.id));
        requireProof(new Set(fills.map(f => f.id)).size === fills.length, "production_duplicate_fill_in_scan");
        const eventDigests=new ReconciliationEventDigests((sql,args)=>tx.query(sql,args),a.id,
          ()=>[...fills.map(f=>`fill:${f.id}`),...snapshot.settlements.map(s=>`settlement:${s.id}`)]);
        for (const f of fills) {
          const i = byClient.get(f.clientOrderId);
          const o = byOrder.get(f.orderId);
          requireProof(i && o && o.request.clientOrderId === f.clientOrderId &&
            f.market === i.market && f.side === i.side &&
            f.action === i.request.action, "production_unattributed_fill");
          const prior = await eventDigests.read(`fill:${f.id}`);
          if (prior.present) {
            requireProof(prior.digest === digest(f), "production_changed_fill_evidence");
            continue;
          }
          requireProof(Number.isSafeInteger(f.priceMicros) && f.priceMicros > 0 && f.priceMicros < 1_000_000 &&
            Number.isSafeInteger(f.occurredAtMs) && f.occurredAtMs <= snapshot.observedAtMs, "production_fill_precision_or_time_invalid");
          newFillCount++;
          const qty = money(f.quantityHundredths), gross = money(f.grossMicros), fee = money(f.feeMicros);
          requireProof(qty > 0n && fee >= 0n && gross === qty * BigInt(f.priceMicros) / 100n &&
            qty * BigInt(f.priceMicros) % 100n === 0n &&
            (f.action === "BUY" ? f.priceMicros <= i.request.limitMicros : f.priceMicros >= i.request.limitMicros),
          "production_fill_limit_or_amount_invalid");
          const filled = money(i.filled_hundredths) + qty;
          requireProof(filled <= requestQuantityHundredths(i.request), "production_overfill");
          let pnl = 0n, delta: bigint;
          if (i.kind === "ENTRY") {
            // The complete order-attribution pass already rejects BLOCKED rows.
            // This type-only assertion preserves malformed-data error precedence.
            // Validate the stored capability even for historical entries, so
            // accidental removal of both version fields cannot hide corruption.
            requireProof(i.capability_digest===digest({id:i.id,request:i.request,decision:i.decision,
              policyHash:i.policy_hash,fee:i.fee_fingerprint}),"production_entry_capability_corrupt");
            if (i.terminal) block("late_fill_after_terminal"); // still account for owned money/contracts
            const pos = (await tx.query("SELECT * FROM v13_production_position WHERE id=$1 FOR UPDATE", [i.id])).rows[0];
            requireProof(pos, "production_entry_position_missing");
            const cashProof=(i.decision!.preflight as {cashRisk?:V13EntryCashProof}|undefined)?.cashRisk;
            const cashBasis=(i.decision!.book as import("../v13-production/types").MarketEvidence)?.fee?.cashRisk;
            // Only history with neither versioned field is legacy. Partial
            // stripping may not downgrade an authenticated fill's checks.
            requireProof(Boolean(cashBasis)===Boolean(cashProof),"production_entry_cash_bound_corrupt");
            if(cashProof){
              const pinned=(i.decision!.book as import("../v13-production/types").MarketEvidence).fee;
              if(cashProof.holdPolicyHash!==undefined){
                // Revalidate the pinned policy identity, never reinterpret
                // older reservations using the account's new exit mode.
                // The account's current HOLD receipt was verified under
                // this transaction at the reconciliation boundary.
                requireProof(cashProof.holdPolicyHash===i.policy_hash&&
                  a.owner_held_policy!=null&&
                  (a.owner_held_policy as {policyHash?:unknown}).policyHash===cashProof.holdPolicyHash&&
                  money(i.exit_fee_micros)===0n,"production_entry_hold_policy_unverified");
              }
              requireProof(i.request.action==="BUY"&&typeof i.request.contracts==="number"&&validEntryCashRisk(pinned)&&
                canonical(entryCashProof(pinned,i.request.contracts,cashProof.budgetCents,cashProof.holdPolicyHash))===canonical(cashProof)&&
                cashProof.limitMicros===i.request.limitMicros&&cashProof.feeFingerprint===i.fee_fingerprint,
                "production_entry_cash_bound_corrupt");
              const oneFillCap=entryFillFeeUpperMicros(pinned,qty,f.priceMicros);
              if(oneFillCap===null||fee>oneFillCap)block("entry_fill_fee_bound_exceeded", false);
              if(!entrySpent.has(i.id)){
                const spent=(await tx.query("SELECT coalesce(sum(-cash_delta_micros),0)::text AS amount FROM v13_production_event WHERE account_id=$1 AND intent_id=$2 AND kind='FILL'",[a.id,i.id])).rows[0];
                entrySpent.set(i.id,money(spent.amount));
              }
              const spent=entrySpent.get(i.id)!+gross+fee;entrySpent.set(i.id,spent);
              const joint=BigInt(pinned.cashRisk.entryCashDebitPerContractMicros)*filled/100n;
              if(spent>joint)block("entry_cash_bound_exceeded", false);
            }
            delta = -(gross + fee);
            let release = gross + fee;
            if (release > money(i.reserved_micros)) {
              block("entry_cost_exceeded_remaining_reservation", false);
              release = money(i.reserved_micros);
            }
            i.reserved_micros = String(money(i.reserved_micros) - release);
            a.reserved_micros = String(money(a.reserved_micros) - release);
            await tx.query("UPDATE v13_production_position SET quantity_hundredths=quantity_hundredths+$2,basis_micros=basis_micros+$3 WHERE id=$1",
              [i.id, String(qty), String(gross + fee)]);
            if(i.decision?.strategyId===GTB_ID){
              const paired=await netGtbFill(tx,a.id,i.market,i.id,i.side);
              delta+=paired.payout;
              pnl=paired.profit;
            }
          } else {
            const parent = intents.find(p => p.id === i.parent_id);
            requireProof(parent, "production_exit_parent_missing");
            const pos = (await tx.query("SELECT * FROM v13_production_position WHERE id=$1 FOR UPDATE", [parent.id])).rows[0];
            requireProof(pos && qty <= money(pos.quantity_hundredths), "production_exit_not_owned");
            const basis = money(pos.basis_micros) * qty / money(pos.quantity_hundredths);
            delta = gross - fee; pnl = delta - basis;
            const release = fee < money(parent.reserved_micros) ? fee : money(parent.reserved_micros);
            if (fee > release) block("exit_fee_exceeded_reservation");
            parent.reserved_micros = String(money(parent.reserved_micros) - release);
            a.reserved_micros = String(money(a.reserved_micros) - release);
            await tx.query(`UPDATE v13_production_position SET quantity_hundredths=quantity_hundredths-$2,
              basis_micros=basis_micros-$3,realized_pnl_micros=realized_pnl_micros+$4 WHERE id=$1`,
            [parent.id, String(qty), String(basis), String(pnl)]);
          }
          a.cash_micros = String(money(a.cash_micros) + delta);
          i.filled_hundredths = String(filled);
          const insertedEventId=`fill:${f.id}`,insertedDigest=digest(f);
          await tx.query(`INSERT INTO v13_production_event(account_id,event_id,intent_id,kind,digest,payload,cash_delta_micros,pnl_micros,occurred_at)
            VALUES($1,$2,$3,'FILL',$4,$5,$6,$7,$8)`,
          [a.id, insertedEventId, i.id, insertedDigest, JSON.stringify(f), String(delta), String(pnl), new Date(f.occurredAtMs)]);
          eventDigests.inserted(insertedEventId,insertedDigest);
        }
        // Under the original account + intent locks, retain one preimage per
        // reconciliation containing a first observed, terminal zero-fill order.
        // Neither a local timeout nor a later poll can trigger this capture.
        const firstZeroIds: string[] = [];
        for (const o of snapshot.orders) {
          const i = byClient.get(o.request.clientOrderId)!;
          // Terminal status without complete exact fill totals cannot release funds.
          requireProof(money(o.filledHundredths) === money(i.filled_hundredths), "production_order_fill_total_incomplete");
          if (i.terminal && !o.terminal) block("terminal_order_reopened");
          if (o.terminal === true && !i.terminal && o.filledHundredths === "0" && a.owner_user_id)
            firstZeroIds.push(i.id);
          if (o.terminal) { i.terminal = true; i.state = "TERMINAL"; }
        }
        for (const s of snapshot.settlements) {
          const old = await eventDigests.read(`settlement:${s.id}`);
          if (old.present) { requireProof(old.digest === digest(s), "production_changed_settlement"); continue; }
          const pos = (await tx.query(`SELECT * FROM v13_production_position WHERE account_id=$1 AND market=$2
            AND side=$3 AND quantity_hundredths>0 FOR UPDATE`, [a.id, s.market, s.side])).rows[0];
          requireProof(pos && money(s.quantityHundredths) === money(pos.quantity_hundredths), "production_settlement_ownership_mismatch");
          const parent = intents.find(i => i.id === pos.id)!;
          requireProof(parent && parent.terminal && !intents.some(i => i.parent_id === parent.id && !i.terminal && i.state !== "BLOCKED"),
            "production_settlement_has_uncertain_order");
          const payout = money(s.payoutMicros), fee = money(s.feeMicros);
          requireProof(fee >= 0n && payout === (s.side === s.result ? money(s.quantityHundredths) * 10_000n : 0n),
            "production_settlement_payout_invalid");
          const delta = payout - fee, pnl = delta - money(pos.basis_micros);
          newSettlements.push(s);
          a.cash_micros = String(money(a.cash_micros) + delta);
          await tx.query("UPDATE v13_production_position SET quantity_hundredths=0,basis_micros=0,realized_pnl_micros=realized_pnl_micros+$2 WHERE id=$1",
            [parent.id, String(pnl)]);
          const insertedEventId=`settlement:${s.id}`,insertedDigest=digest(s);
          await tx.query(`INSERT INTO v13_production_event(account_id,event_id,intent_id,kind,digest,payload,cash_delta_micros,pnl_micros,occurred_at)
            VALUES($1,$2,$3,'SETTLEMENT',$4,$5,$6,$7,$8)`,
          [a.id, insertedEventId, parent.id, insertedDigest, JSON.stringify(s), String(delta), String(pnl), new Date(s.occurredAtMs)]);
          eventDigests.inserted(insertedEventId,insertedDigest);
        }
        // These intent IDs were read under FOR UPDATE and the account lock is
        // retained. The retention loop mutates only local reservation values,
        // so read its exact position quantities once in bounded primary-key batches.
        // Do not use the later positive-position projection: zero/missing rows
        // have distinct recovery meanings and must not disappear from this proof.
        // Correlated LIMIT 1 keeps each lookup a point probe instead of allowing
        // ANY(array) to become a whole-history scan on PostgreSQL 16. DISTINCT
        // retains ANY semantics for duplicate keys; absent/null keys return no row.
        const terminalEntries = intents.filter(i => i.kind === "ENTRY" && i.terminal);
        const terminalPositions = new Map<string, {id:string;quantity_hundredths:string}>();
        for (let offset=0;offset<terminalEntries.length;offset+=100) {
          const ids=terminalEntries.slice(offset,offset+100).map(i=>i.id);
          const rows=(await tx.query<{id:string;quantity_hundredths:string}>(
            TERMINAL_POSITION_BATCH_SQL,[ids])).rows;
          for(const row of rows)terminalPositions.set(row.id,row);
        }
        for (const i of terminalEntries) {
          const pos = terminalPositions.get(i.id)!;
          // Economic settlement can zero a position while an old EXIT transport
          // remains UNKNOWN. Financial posting is not authority to release that
          // exit's retained risk reserve. Only a separate resolved-history path
          // may discharge it; ordinary reconciliation must keep the hold.
          const uncertainExit = intents.some(child => child.parent_id === i.id && !child.terminal && child.state !== "BLOCKED" && !financiallyDischarged.has(child.id));
          const retain = money(pos.quantity_hundredths) > 0n ? money(i.exit_fee_micros)
            : uncertainExit ? money(i.reserved_micros) : 0n;
          if (money(i.reserved_micros) < retain) {
            const add = retain - money(i.reserved_micros);
            requireProof(money(a.cash_micros) - money(a.reserved_micros) >= add, "production_exit_reservation_insufficient");
            a.reserved_micros = String(money(a.reserved_micros) + add);
          } else a.reserved_micros = String(money(a.reserved_micros) - (money(i.reserved_micros) - retain));
          i.reserved_micros = String(retain);
        }
        const positions = (await tx.query(`SELECT market,side,quantity_hundredths FROM v13_production_position
          WHERE account_id=$1 AND quantity_hundredths>0 ORDER BY market,side`, [a.id])).rows;
        if (positions.length > 1) block("overlap_ownership_after_late_fill");
        const actualPositions = snapshot.positions.filter(p => money(p.quantityHundredths) !== 0n)
          .map(p => ({ market: p.market, side: p.side, quantity_hundredths: String(money(p.quantityHundredths)) }))
          .sort((x, y) => x.market.localeCompare(y.market) || x.side.localeCompare(y.side));
        requireProof(canonical(positions) === canonical(actualPositions), "production_external_position_mismatch");
        if (money(snapshot.cashMicros) !== money(a.cash_micros)) {
          const settlement = newSettlements.length === 1 ? newSettlements[0] : undefined;
          // Roll back every provisional write; no receipt, freshness or entry
          // authority comes from mixed evidence. Existing holds, unknown
          // orders, missing positions, unrelated cash changes and older
          // discrepancies still follow the ordinary hard-freeze path.
          // Endpoint visibility lag does not depend on the exit strategy. This
          // bounded rollback grants no entry authority and never clears a hold.
          if (!held && originalFreeze === null &&
              a.blocked_reason === null && positions.length === 0 && newFillCount === 0 &&
              intents.every(i =>
                (i.terminal && priorIntentStates.get(i.id)?.terminal === true) ||
                (i.kind === "EXIT" && financiallyDischarged.has(i.id) && money(i.reserved_micros) === 0n)) &&
              settlement && Number.isSafeInteger(settlement.occurredAtMs) &&
              settlement.occurredAtMs <= nowMs &&
              nowMs - settlement.occurredAtMs < SETTLEMENT_CASH_VISIBILITY_WINDOW_MS &&
              money(snapshot.cashMicros) === openingCash &&
              money(a.cash_micros) > openingCash) {
            throw new SettlementCashVisibilityPending();
          }
          // The reverse ordering has no settlement timestamp yet. Only the
          // already committed, still-open full position's sealed close can
          // anchor it. A discrepancy never causes another GET on this tick.
          if (!held && a.owner_held_policy != null && originalFreeze === null &&
              a.blocked_reason === null && positions.length === 1 && newFillCount === 0 &&
              newSettlements.length === 0 && money(openingReserve) === 0n && intents.every(i =>
                !reconciliationIntentChanged(priorIntentStates.get(i.id)!, i) &&
                (i.terminal || (i.kind === "EXIT" && financiallyDischarged.has(i.id) && money(i.reserved_micros) === 0n)))) {
            const owned = terminalEntries.filter(i => {
              const pos = terminalPositions.get(i.id);
              return pos && money(pos.quantity_hundredths) > 0n;
            });
            if (owned.length === 1 && possibleEarlyCredit(a, snapshot, nowMs, openingCash, owned[0]!, positions[0]!))
              throw new SettlementCashVisibilityPending();
          }
          // Never retry or clear a mismatch. Capture one coarse category for
          // the existing BLOCK receipt after rollback, with no extra SQL.
          // If the other pending conditions hold, intent finality failed.
          if (!held) cashMismatchStage =
            a.owner_held_policy == null ? "not_owner_hold" :
            originalFreeze !== null || a.blocked_reason !== null ? "existing_freeze" :
            positions.length !== 0 ? "open_position" :
            newFillCount !== 0 ? "new_fill" :
            newSettlements.length === 0 ? "no_new_settlement" :
            !settlement ? "multiple_settlements" :
            !Number.isSafeInteger(settlement.occurredAtMs) ? "invalid_time" :
            settlement.occurredAtMs > nowMs ? "future_settlement" :
            nowMs - settlement.occurredAtMs >= SETTLEMENT_CASH_VISIBILITY_WINDOW_MS ? "settlement_window_elapsed" :
            money(a.cash_micros) <= openingCash ? "not_a_credit" :
            money(snapshot.cashMicros) > openingCash ? "cash_above_open" :
            money(snapshot.cashMicros) < openingCash ? "cash_below_open" : "intent_finality_missing";
          throw new Error("production_external_cash_mismatch");
        }
        // A crash (or failed audit receipt) between reservation and dispatch
        // can leave a PREPARED entry outside the worker's fresh-signal window.
        // Only complete signed recovery evidence plus the original immutable
        // expired source can prove this never-dispatched reservation releasable.
        // The intent and crossing remain consumed; nothing is replayed.
        for (const i of intents.filter(i => i.kind === "ENTRY" && i.state === "PREPARED")) {
          // PREPARED is never projected to null; do not add a new runtime guard.
          const source = i.decision!.source as { evaluated_at?: unknown } | undefined;
          const policy = i.decision!.policy as { maxQuoteAgeMs?: unknown } | undefined;
          const sourceAt = typeof source?.evaluated_at === "string" ? Date.parse(source.evaluated_at) : NaN;
          const lifetime = policy?.maxQuoteAgeMs;
          requireProof(Number.isSafeInteger(sourceAt) && typeof lifetime === "number" &&
            Number.isSafeInteger(lifetime) && lifetime >= 1 && lifetime <= 15_000 &&
            i.capability_digest === digest({ id: i.id, request: i.request, decision: i.decision,
              policyHash: i.policy_hash, fee: i.fee_fingerprint }), "production_prepared_expiry_evidence_invalid");
          if (snapshot.observedAtMs <= sourceAt + lifetime) continue;
          const pos = (await tx.query("SELECT quantity_hundredths,basis_micros FROM v13_production_position WHERE id=$1 FOR UPDATE", [i.id])).rows[0];
          requireProof(i.dispatch_at === null && i.exchange_order_id === null && !i.terminal &&
            money(i.filled_hundredths) === 0n && pos && money(pos.quantity_hundredths) === 0n &&
            money(pos.basis_micros) === 0n, "production_prepared_expiry_not_proven_unsent");
          a.reserved_micros = String(money(a.reserved_micros) - money(i.reserved_micros));
          i.reserved_micros = "0"; i.state = "BLOCKED"; i.terminal = true;
          await this.observe(tx, "PROVEN_NOT_POSTED", { id: i.id, reason: "production_prepared_entry_expired",
            sourceAtMs: sourceAt, maxQuoteAgeMs: lifetime, evidenceObservedAtMs: snapshot.observedAtMs });
        }
        await this.recoverPreparedExits(tx, a, intents, snapshot);
        // Historical rows with identical reconciled values need no UPDATE. All
        // reads, locks, transitions, conservation and audit writes still run.
        for (const i of intents) {
          if (!reconciliationIntentChanged(priorIntentStates.get(i.id)!, i)) continue;
          await tx.query(`UPDATE v13_production_intent SET state=$2,exchange_order_id=$3,
          filled_hundredths=$4,reserved_micros=$5,terminal=$6 WHERE id=$1`,
        [i.id, i.state, i.exchange_order_id, i.filled_hundredths, i.reserved_micros, i.terminal]);
        }
        // Subclass recovery hooks must not silently change or clear a freeze.
        if (held) requireProof(a.blocked_reason === originalFreeze,
          "production_held_reconciliation_freeze_changed");
        await this.assertConservation(tx, a);
        const summary = reconciliationObservation(snapshot);
        const observationId = await this.observe(tx, "RECONCILIATION", summary);
        if (firstZeroIds.length) {
          // Evidence only, never an operator archive, a signed current read
          // or a no-send receipt. Keep the original order of all arrays.
          // This append and the terminal transition must commit together.
          await this.observe(tx, "TERMINAL_ZERO_FILL_SOURCE_V1", {
            version: 1, authority: "NONE", tradingAuthorized: false,
            accountId: a.id, ownerId: a.owner_user_id, intentIds: firstZeroIds,
            sourceObservationId: observationId, sourceObservationDigest: digest(summary),
            sourceSnapshotDigest: summary.fullSnapshotDigest, snapshot,
          });
        }
        // The same account row remains locked. Persist reconciliation state and
        // its evidence together: no check/read separated these adjacent writes.
        // Keep the single revision increment and observation-before-write order.
        await tx.query(`UPDATE v13_production_account SET cash_micros=$2,reserved_micros=$3,
          blocked_reason=$4,revision=revision+1,reconciled_at=$5,evidence_digest=$6 WHERE id=$1`,
          [a.id, a.cash_micros, a.reserved_micros, a.blocked_reason,
            new Date(snapshot.observedAtMs), digest(snapshot)]);
        // Only this transaction has checked the current binding, signed exposure and local position together.
        return {accountId:this.accountId,observationId,
          ...(a.owner_held_policy != null && positions.length > 0 ? {holdOwnedPositionToSettlement:true as const} : {})};
      });
    } catch (error) {
      if (!held && !(error instanceof OwnerHeldPolicyScopeChanged) && !(error instanceof SettlementCashVisibilityPending) && (error as Error).message !== "production_observation_raced") await this.freeze((error as Error).message, cashMismatchStage);
      throw error;
    }
  }
}
