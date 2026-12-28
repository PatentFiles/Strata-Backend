import { pool } from "@workspace/db";
import { feeTermsDigest, type FeeEvidence } from "../../warren-value/v3/fees";
import type { Exchange, Identity } from "../../v13-production/types";
import { digest, STRIKE } from "./spec";
import { PostgresStrikeCustody, type StrikeEconomicEvidence } from "./postgresCustody";
import {
  buildMarketInput, executableBookPrices, fetchPublicMarket, recentBrtiGapsIncomplete, type BrtiTick,
} from "./marketFeed";
import { strikeImplementationHash } from "./implementationIdentity";
import { openStrikeOwnedExchange } from "./ownedExchange";
import { strikeEntriesBlocked, strikeScheduledAccounts } from "./ownerSession";
import { approvedStrikeStakeMicros } from "./stakeBudget";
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
  noteStrikeMarketContext({
    market: facts.marketTicker, rejection: reason, evaluating: false, workerCycleAtMs: nowMs,
  });
  return { ok: false, reason, market: market && market.ok ? market.ticker : null, facts };
}

/** Production host evaluates the same STRIKE core as the recorder. BRTI samples
 * come from the independent rolling buffer. Missing fees, books, or BRTI abstain.
 * No Coinbase substitution. ARM/START/STOP never clear genuine market history. */
export function createProductionStrikeHost(_env: NodeJS.ProcessEnv = process.env, exchangeFor?: (account: StrikeWorkerAccount) => Promise<{ exchange: Exchange; identity: Identity } | null>): StrikeWorkerHost {
  let nextLookupWarningMs = 0;
  return {
    now: () => Date.now(),
    async accounts() {
      const scheduled = strikeScheduledAccounts();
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
        // Stay idle and retry at the normal cadence. Never log query details or
        // heartbeat an account whose current selection could not be verified.
        const now = Date.now();
        if (now >= nextLookupWarningMs) {
          nextLookupWarningMs = now + 60_000;
          try { console.warn("STRIKE_ACCOUNT_LOOKUP_FAILED"); } catch { /* advisory only */ }
        }
        return null;
      }
    },
    custody(account) {
      return new PostgresStrikeCustody(pool, account.accountId, account.policyHash);
    },
    async observe(account, nowMs): Promise<StrikeWorkerObservation> {
      const implementationHash = strikeImplementationHash();
      if (!implementationHash) return { ok: false, reason: "IMPLEMENTATION_HASH_UNAVAILABLE", market: null };
      const bound = exchangeFor
        ? await exchangeFor(account)
        : await openStrikeOwnedExchange(pool, account.accountId, account.ownerId).then(exchange => exchange ? { exchange, identity: exchange.identity } : null);
      if (!bound) return { ok: false, reason: "OWNER_EXCHANGE_UNAVAILABLE", market: null };
      const custody = new PostgresStrikeCustody(pool, account.accountId, account.policyHash);
      const held = await custody.held();
      // Acquire signed history before the public quote. This carry grants no
      // order authority; PREPARE and the final wire fence recheck it under lock.
      // In particular, acquisition must not reject a new legitimate settlement
      // before the market-rollover branch can reach the normal reconciler.
      let economicEvidence: StrikeEconomicEvidence | undefined;
      try {
        economicEvidence = await custody.captureEconomicEvidence(bound.exchange, bound.identity, account.ownerId, () => Date.now());
      } catch (error) {
        const code = error instanceof Error && /^[a-zA-Z][a-zA-Z0-9_]{0,127}$/.test(error.message)
          ? error.message : "signed_account_lookup_failed";
        return { ok: false, reason: "SIGNED_ACCOUNT_EVIDENCE_UNAVAILABLE", market: held?.market ?? null,
          facts: { refusalStage: "ACCOUNT_HISTORY", refusalReason: code } };
      }
      const market = await fetchPublicMarket();
      const observedAt = Date.now();
      if (held && (!market.ok || market.ticker !== held.market)) {
        return {
          ok: true, marketFinal: true, implementationHash, exchange: bound.exchange, identity: bound.identity,
          settlementTarget: { market: held.market, side: held.side },
          fees: feeEvidence({ market: held.market, accountBinding: digest({ accountId: account.accountId }), scheduleDigest: "0".repeat(64), marketMetadataDigest: "0".repeat(64), nowMs: observedAt }),
          snapshot: null,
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
      if (!built.ok) return refusal(built.reason, market, observedAt, "SNAPSHOT");
      const accountRow = (await pool.query(`SELECT a.cash_micros::text, a.reserved_micros::text, a.execution_enabled, a.kill_switch,
          a.fee_artifact_digest, p.max_entry_stake_cents, p.max_entry_all_in_cents, p.policy_hash
        FROM v13_production_account a JOIN v13_live_money_policy p ON p.id=a.policy_id
        WHERE a.id=$1 AND a.owner_user_id=$2::uuid`, [account.accountId, account.ownerId])).rows[0];
      if (!accountRow || !/^[a-f0-9]{64}$/.test(String(accountRow.fee_artifact_digest))) {
        return refusal("FEE_EVIDENCE_UNAVAILABLE", market, observedAt, "FEES");
      }
      const cash = BigInt(String(accountRow.cash_micros));
      const reserved = BigInt(String(accountRow.reserved_micros));
      const available = cash > reserved ? cash - reserved : 0n;
      const stakeMicros = BigInt(approvedStrikeStakeMicros(accountRow.max_entry_stake_cents,accountRow.max_entry_all_in_cents));
      const allocation = available < stakeMicros ? available : stakeMicros;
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
      await custody.reconcile(snapshot, Date.now());
      // A public feed outage also routes here. Reconciliation may legitimately
      // succeed with the position still open. The ledger checks settlement size
      // after late fills and matches the signed position projection under lock.
      const target = observation.settlementTarget;
      if (!target || !snapshot.settlements.some(s => s.market === target.market && s.side === target.side &&
          BigInt(s.quantityHundredths) > 0n) ||
          snapshot.positions.some(p => p.market === target.market && BigInt(p.quantityHundredths) !== 0n)) {
        return "SETTLEMENT_EVIDENCE_UNAVAILABLE";
      }
      return "SETTLED";
    },
  };
}
