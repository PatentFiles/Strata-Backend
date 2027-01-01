import { strikeRangeJoin } from "./entryRange";
import { pool } from "@workspace/db";
import { feeTermsDigest, type FeeEvidence } from "../../warren-value/v3/fees";
import type { Exchange, Identity } from "../../v13-production/types";
import { digest, STRIKE } from "./spec";
import { PostgresStrikeCustody, type StrikeEconomicEvidence } from "./postgresCustody";
import {
  buildMarketInput, executableBookPrices, fetchPublicMarket, recentBrtiGapsIncomplete, type BrtiTick,
} from "./marketFeed";
import { strikeImplementationHash } from "./implementationIdentity";
import { openStrikeOwnedExchange, strikeHistoryFailureFacts } from "./ownedExchange";
import type {StrikeMarketJsonReader} from "./authenticatedMarketRead";
import { strikeEntriesBlocked, strikeScheduledAccounts, finalizeStoppedStrikeSession } from "./ownerSession";
import { approvedStrikeStakeMicros } from "./stakeBudget";
import { STRIKE_FILL_HISTORY_HOLD } from "./fillHistoryRecovery";
import type { Snapshot } from "./engine";
import type { StrikeWorkerAccount, StrikeWorkerHost, StrikeWorkerObservation } from "./worker";
import {
  noteStrikeMarketContext, REQUIRED_BRTI_SAMPLES, strikeBrtiBufferQuality, strikeLiveBrtiTicks,
  strikeObservationFactsFromBuffer,
} from "./liveBrtiBuffer";

let sequence = 0;
const scenario = { fillPpm: 900_000, queueHaircutPpm: 0, adverseMicros: 1000, latencyMicros: 1000, cancellationRiskMicros: 0 };
const friction = { IOC: scenario, POST_ONLY_GTC: { ...scenario, queueHaircutPpm: 500_000 } };

function feeEvidence(input: {
  market: string; accountBinding: string; scheduleDigest: string; marketMetadataDigest: string; nowMs: number;
}): FeeEvidence {
  const body = {
    version: "WV3_FEE_EVIDENCE" as const, market: input.market, accountBinding: input.accountBinding,
    verifiedAtMs: input.nowMs, validUntilMs: input.nowMs + 4_000, scheduleDigest: input.scheduleDigest,
    marketMetadataDigest: input.marketMetadataDigest, precision: "DIRECT_0_0001" as const,
    makerRatePpm: STRIKE.makerRatePpm, takerRatePpm: STRIKE.takerRatePpm, settlementFeeMicrosPerHundredth: "0",
  };
  return { ...body, termsDigest: feeTermsDigest(body) };
}

function refusal(reason: string, market: {
  ok: true; ticker: string; closeMs: number; targetUsd: string; book: unknown;
} | { ok: false } | null, nowMs: number, stage: string): Extract<StrikeWorkerObservation, { ok: false }> {
  const quotes = market && market.ok ? executableBookPrices(market.book) : null;
  const facts = strikeObservationFactsFromBuffer({
    nowMs,
    market: market && market.ok ? market.ticker : null,
    targetUsd: market && market.ok ? market.targetUsd : null,
    remainingMs: market && market.ok ? market.closeMs - nowMs : null,
    executableYesPriceMicros: quotes?.yesAskMicros ?? null,
    executableNoPriceMicros: quotes?.noAskMicros ?? null,
    refusalStage: stage,
    refusalReason: reason,
  });
  if (reason === "BOOK_LIQUIDITY_UNAVAILABLE" && quotes?.missingAsk)
    Object.assign(facts, { missingAsk: quotes.missingAsk });
  noteStrikeMarketContext({
    market: facts.marketTicker, rejection: reason, evaluating: false, workerCycleAtMs: nowMs,
  });
  return { ok: false, reason, market: market && market.ok ? market.ticker : null, facts };
}

/** Production host evaluates the same STRIKE core as the recorder. BRTI samples
 * come from the independent rolling buffer. Missing fees, books, or BRTI abstain.
 * No Coinbase substitution. ARM/START/STOP never clear genuine market history. */
export function createProductionStrikeHost(_env: NodeJS.ProcessEnv = process.env, exchangeFor?: (account: StrikeWorkerAccount) => Promise<{ exchange: Exchange; identity: Identity; readJson?: StrikeMarketJsonReader } | null>, clock: () => number = Date.now): StrikeWorkerHost {
  const recoveryReads = new Map<string, { nextAtMs: number; failures: number; pending: boolean; reason: string;
    session: ReturnType<typeof strikeScheduledAccounts>[number] | undefined; facts?: Record<string, number|string|boolean|null> }>();
  const evidenceRetries = new Map<string, { nextAtMs: number; failures: number; reason: string; facts: Record<string, number|string|boolean|null>; session: ReturnType<typeof strikeScheduledAccounts>[number] | undefined }>();
  const boundExchange = async (account: StrikeWorkerAccount) => exchangeFor
    ? exchangeFor(account)
    : openStrikeOwnedExchange(pool, account.accountId, account.ownerId)
      .then(exchange => exchange ? { exchange, identity: exchange.identity, readJson: exchange.readMarketJson } : null);
  return {
    now: () => clock(),
    recoverySource: boundExchange,
    async accounts() {
      const scheduled = strikeScheduledAccounts();
      const activeKeys=new Set(scheduled.map(s=>s.ownerId+":"+s.accountId));
      for(const key of recoveryReads.keys())if(!activeKeys.has(key))recoveryReads.delete(key);
      for(const key of evidenceRetries.keys())if(!activeKeys.has(key))evidenceRetries.delete(key);
      if (!scheduled.length) return [];
      try {
        const rows = (await pool.query(`SELECT s.execution_account_id, s.owner_user_id::text, p.policy_hash
          FROM private.strata_owner_bot_selection s
          JOIN v13_production_account a ON a.id=s.execution_account_id AND a.owner_user_id=s.owner_user_id
          JOIN v13_live_money_policy p ON p.id=a.policy_id
          WHERE s.bot_id='strike-quantitative-v4'
            AND s.execution_account_id = ANY($1::text[])`, [scheduled.map(row => row.accountId)])).rows;
        return rows.map(row => ({ accountId: String(row.execution_account_id), ownerId: String(row.owner_user_id), policyHash: String(row.policy_hash) }));
      } catch {
        return [];
      }
    },
    custody(account) {
      return new PostgresStrikeCustody(pool, account.accountId, account.policyHash);
    },
    async recoverAccount(account, custody) {
      const current = await custody.ledger.readAccount();
      const session = strikeScheduledAccounts().find(s => s.accountId === account.accountId && s.ownerId === account.ownerId);
      const stopping = session?.stoppingEntries === true;
      if (!stopping && !current.blocked_reason) {
        recoveryReads.delete(account.ownerId + ":" + account.accountId);
        return null;
      }
      if (current.kill_switch) return { reason: "KILL" };
      if (current.blocked_reason && current.blocked_reason !== STRIKE_FILL_HISTORY_HOLD)
        return { reason: "ACCOUNT_HOLD", facts: { refusalReason: current.blocked_reason } };
      const key = account.ownerId + ":" + account.accountId;
      const previous = recoveryReads.get(key);
      const at = clock();
      if (previous && previous.session === session && at < previous.nextAtMs && (!current.blocked_reason || previous.pending)) {
        return previous.pending
          ? { reason: "ACCOUNT_RECONCILIATION_PENDING", facts: { ...previous.facts, refusalReason: previous.reason, nextRetryAtMs: previous.nextAtMs } }
          : null;
      }
      try {
        const bound = await boundExchange(account);
        if (!bound) throw new Error("owner_exchange_unavailable");
        const snapshot = await bound.exchange.snapshot(bound.identity, 0);
        await custody.reconcile(snapshot, clock());
        recoveryReads.set(key, { nextAtMs: clock() + 5_000, failures: 0, pending: false, reason: "reconciled", session });
        return null;
      } catch (error) {
        const failures = Math.min(5, (previous?.failures ?? 0) + 1);
        const reason = error instanceof Error && /^[a-z][a-z0-9_]{0,127}$/.test(error.message)
          ? error.message : "signed_account_reconciliation_unavailable";
        recoveryReads.set(key, { nextAtMs: clock() + Math.min(30_000, 1_000 * 2 ** failures),
          failures, pending: true, reason, session, facts: strikeHistoryFailureFacts(error) });
        return { reason: "ACCOUNT_RECONCILIATION_PENDING", facts: { ...strikeHistoryFailureFacts(error), refusalReason: reason, nextRetryAtMs: recoveryReads.get(key)!.nextAtMs } };
      }
    },
    async completeStop(account, custody) {
      // An in-memory successful read is never restored after a restart. The
      // first recovery cycle must obtain fresh signed history again.
      const key = account.ownerId + ":" + account.accountId;
      const proof = recoveryReads.get(key);
      const session = strikeScheduledAccounts().find(s => s.accountId === account.accountId && s.ownerId === account.ownerId);
      // Every newer STOP, restart or expired read needs its own fresh proof.
      if (!proof || proof.pending || proof.session !== session || clock() >= proof.nextAtMs) return false;
      const completed = await finalizeStoppedStrikeSession(custody.pool, account.ownerId, account.accountId);
      if (completed) recoveryReads.delete(key);
      return completed;
    },
    async observe(account, nowMs): Promise<StrikeWorkerObservation> {
      const implementationHash = strikeImplementationHash();
      if (!implementationHash) return { ok: false, reason: "IMPLEMENTATION_HASH_UNAVAILABLE", market: null };
      const retryKey = account.ownerId + ":" + account.accountId;
      const session = strikeScheduledAccounts().find(s => s.accountId === account.accountId && s.ownerId === account.ownerId);
      const previous = evidenceRetries.get(retryKey);
      // Back off failed signed-history reads, never reuse a snapshot as order
      // authority. Every successful retry starts with fresh exchange evidence.
      if (previous && previous.session === session && clock() < previous.nextAtMs)
        return { ok: false, reason: "SIGNED_ACCOUNT_EVIDENCE_UNAVAILABLE", market: null,
          facts: { ...previous.facts, refusalStage: "ACCOUNT_HISTORY", refusalReason: previous.reason, nextRetryAtMs: previous.nextAtMs } };
      const bound = await boundExchange(account);
      if (!bound) return { ok: false, reason: "OWNER_EXCHANGE_UNAVAILABLE", market: null };
      const custody = new PostgresStrikeCustody(pool, account.accountId, account.policyHash);
      const held = await custody.held();
      // Acquire signed history before the public quote. This carry grants no
      // order authority; PREPARE and the final wire fence recheck it under lock.
      // In particular, acquisition must not reject a new legitimate settlement
      // before the market-rollover branch can reach the normal reconciler.
      let economicEvidence: StrikeEconomicEvidence | undefined;
      try {
        economicEvidence = await custody.captureEconomicEvidence(bound.exchange, bound.identity, account.ownerId, () => clock());
        evidenceRetries.delete(retryKey);
      } catch (error) {
        const code = error instanceof Error && /^[a-zA-Z][a-zA-Z0-9_]{0,127}$/.test(error.message)
          ? error.message : "signed_account_lookup_failed";
        const failures = Math.min(5, (previous && previous.session === session ? previous.failures : 0) + 1);
        const facts = strikeHistoryFailureFacts(error);
        const nextAtMs = clock() + Math.min(30_000, 1_000 * 2 ** failures);
        evidenceRetries.set(retryKey, { nextAtMs, failures, reason: code, facts, session });
        return { ok: false, reason: "SIGNED_ACCOUNT_EVIDENCE_UNAVAILABLE", market: held?.market ?? null,
          facts: { ...facts, refusalStage: "ACCOUNT_HISTORY", refusalReason: code, nextRetryAtMs: nextAtMs } };
      }
      const market = await fetchPublicMarket(globalThis.fetch,{readJson:bound.readJson,clock});
      const observedAt = clock();
      if (held && (!market.ok || market.ticker !== held.market)) {
        return {
          ok: true, marketFinal: true, implementationHash, exchange: bound.exchange, identity: bound.identity,
          fees: feeEvidence({ market: held.market, accountBinding: digest({ accountId: account.accountId }), scheduleDigest: "0".repeat(64), marketMetadataDigest: "0".repeat(64), nowMs: observedAt }),
          snapshot: null, settlementTarget: { market: held.market, intentId: held.id },
        };
      }
      const ticks: BrtiTick[] = strikeLiveBrtiTicks();
      const quality = strikeBrtiBufferQuality(observedAt);
      if (!quality.last) return refusal(quality.stale ? "BRTI_UNAVAILABLE" : "BRTI_UNAVAILABLE", market, observedAt, "BRTI");
      if (quality.stale) return refusal("BRTI_STALE", market, observedAt, "BRTI");
      if (ticks.length < REQUIRED_BRTI_SAMPLES) return refusal("WARMING_UP", market, observedAt, "WARMUP");
      if (recentBrtiGapsIncomplete(ticks)) return refusal("HISTORY_INCOMPLETE", market, observedAt, "VOLATILITY_HISTORY");
      if (!market.ok) return refusal(market.reason, market, observedAt, "MARKET");
      const built = buildMarketInput({
        ticker: market.ticker, openMs: market.openMs, closeMs: market.closeMs, targetUsd: market.targetUsd,
        nowMs: observedAt, ticks, book: market.book, bookReceivedMs: market.bookReceivedMs, seq: ++sequence,
      });
      if (!built.ok) {
        const missing = refusal(built.reason, market, observedAt, "SNAPSHOT");
        // An absent offer suspends execution. The existing holding is still
        // real, even when the pricing engine cannot build a two-sided frame.
        if (held && held.market === market.ticker && built.reason === "BOOK_LIQUIDITY_UNAVAILABLE") {
          missing.facts = { ...missing.facts, heldSide: held.side,
            heldHundredths: held.quantity_hundredths, positionOpenAtCheck: true };
        }
        return missing;
      }
      const accountRow = (await pool.query(`SELECT a.cash_micros::text, a.reserved_micros::text, a.execution_enabled, a.kill_switch,
          sr.payload->>'range' AS entry_range, a.fee_artifact_digest, p.max_entry_stake_cents, p.max_entry_all_in_cents, p.policy_hash,
          (SELECT jsonb_build_object('market', i.market, 'side', i.side,
                    'filledAtMs', floor(extract(epoch FROM e.occurred_at)*1000)::bigint)
            FROM v13_production_intent i JOIN v13_production_event e
              ON e.account_id=i.account_id AND e.intent_id=i.id AND e.kind='FILL'
            WHERE i.account_id=a.id AND i.market=$3 AND i.kind='EXIT' AND i.terminal
              AND i.filled_hundredths>0 AND i.decision->>'strategyId'=$4
            ORDER BY e.occurred_at DESC, e.event_id DESC LIMIT 1) AS last_sale
        FROM v13_production_account a JOIN v13_live_money_policy p ON p.id=a.policy_id
        ${strikeRangeJoin}
        WHERE a.id=$1 AND a.owner_user_id=$2::uuid`, [account.accountId, account.ownerId, market.ticker, STRIKE.id])).rows[0];
      if (!accountRow || !/^[a-f0-9]{64}$/.test(String(accountRow.fee_artifact_digest))) {
        return refusal("FEE_EVIDENCE_UNAVAILABLE", market, observedAt, "FEES");
      }
      const cash = BigInt(String(accountRow.cash_micros));
      const reserved = BigInt(String(accountRow.reserved_micros));
      const available = cash > reserved ? cash - reserved : 0n;
      const stakeMicros = BigInt(approvedStrikeStakeMicros(accountRow.max_entry_stake_cents,accountRow.max_entry_all_in_cents));
      const allocation = available < stakeMicros ? available : stakeMicros;
      // Allocation is already applied in the approved policy. A client value
      // can confirm that ceiling but can never increase it or apply it twice.
      const optIn=!held&&!session?.stoppingEntries?session?.strikeAllocation:undefined;
      if(optIn&&(optIn.policyHash!==accountRow.policy_hash||BigInt(optIn.ceilingCents)*10000n!==stakeMicros))
        return {ok:false,reason:"STRIKE_ALLOCATION_CHANGED",market:market.ticker};
      const scope = { accountBinding: digest({ accountId: account.accountId, ownerId: account.ownerId }), policyHash: String(accountRow.policy_hash) };
      const fees = feeEvidence({
        market: market.ticker, accountBinding: scope.accountBinding, scheduleDigest: String(accountRow.fee_artifact_digest),
        marketMetadataDigest: built.market.settlement.officialTermsDigest, nowMs: observedAt,
      });
      const snapshot: Snapshot = {
        scope,
        market: built.market,
        costs: { receivedMs: observedAt, fees, friction: { YES: friction, NO: friction }, feeClass: "quadratic", multiplier: 1, override: false },
        risk: {
          ...scope, observedMs: observedAt, receivedMs: observedAt, cash: String(cash), equity: String(cash), reserved: String(reserved),
          previousSale: held ? null : accountRow.last_sale ?? null,
          ...(optIn?{sizing:"SAVED_ALLOCATION" as const}:{}),
          ...(accountRow.entry_range != null ? {entryRange:accountRow.entry_range} : {}),
          stakeLimit: String(stakeMicros), allocationRemaining: String(allocation), marketRisk: "0", correlatedRisk: "0",
          // Exchange transport validates the actual venue order limits. Here we bound
          // the local strategy by owner-approved cash and a finite contract cap,
          // not an unexplained 100-contract ceiling.
          exchangeRemaining: Math.min(STRIKE.maxContractsPerOrder,Number(stakeMicros/10_000n)),
          stop: accountRow.execution_enabled !== true || strikeEntriesBlocked(account.accountId), kill: accountRow.kill_switch === true,
          unresolved: 0, reconciled: true, held: null,
        },
        assumptions: { observedMs: observedAt, receivedMs: observedAt, sha256: digest({ YES: friction, NO: friction }) },
      };
      noteStrikeMarketContext({ market: market.ticker, evaluating: true, rejection: null, workerCycleAtMs: observedAt });
      return { ok: true, snapshot, implementationHash, fees, exchange: bound.exchange, identity: bound.identity, marketFinal: false, economicEvidence };
    },
    async settle(_account, custody, observation) {
      const snapshot = await observation.exchange.snapshot(observation.identity, 0);
      if (!snapshot.complete || !snapshot.authenticated) return "SETTLEMENT_EVIDENCE_UNAVAILABLE";
      await custody.reconcile(snapshot, clock());
      // A complete history read can precede the venue publishing its payout.
      // Reconciliation success alone does not mean the held trade is complete.
      const held = await custody.held();
      const unresolved = await custody.unresolved();
      const account = await custody.ledger.readAccount();
      return !held && !unresolved && String(account.reserved_micros) === "0" ? "SETTLED" : "SETTLEMENT_PENDING";
    },
  };
}
