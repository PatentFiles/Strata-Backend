import { pool } from "@workspace/db";
import { readStrikeBrtiExport } from "../../strikeBrtiExport";
import { feeTermsDigest, type FeeEvidence } from "../../warren-value/v3/fees";
import type { Exchange, Identity } from "../../v13-production/types";
import { digest, STRIKE } from "./spec";
import { PostgresStrikeCustody } from "./postgresCustody";
import { appendBrtiTick, buildMarketInput, fetchPublicMarket, type BrtiTick } from "./marketFeed";
import { acceptWorkerBrti } from "./marketFeed";
import { strikeImplementationHash } from "./implementationIdentity";
import { openStrikeOwnedExchange } from "./ownedExchange";
import { strikeEntriesBlocked, strikeScheduledAccounts } from "./ownerSession";
import type { Snapshot } from "./engine";
import type { StrikeWorkerAccount, StrikeWorkerHost, StrikeWorkerObservation } from "./worker";

const ticks = new Map<string, BrtiTick[]>();
let sequence = 0;
const scenario = { fillPpm: 900_000, queueHaircutPpm: 0, adverseMicros: 1000, latencyMicros: 1000, cancellationRiskMicros: 0 };
const friction = { IOC: scenario, POST_ONLY_GTC: { ...scenario, queueHaircutPpm: 500_000 } };

async function readBrti(env: NodeJS.ProcessEnv, nowMs: number, previous: BrtiTick | null) {
  const origin = env.STRIKE_BRTI_ORIGIN;
  const token = env.STRIKE_BRTI_EXPORT_TOKEN;
  // The Warren owner process already holds the existing BRTI publisher feed.
  // Use that local observation when the export URL is not configured. Never
  // substitute Coinbase, and never open a second BRTI subscription.
  if (!origin || !token || token.length < 32) {
    const local = readStrikeBrtiExport(nowMs);
    if (!local.ok) return { ok: false as const, reason: local.reason };
    return acceptWorkerBrti(local.observation, nowMs, previous);
  }
  try {
    const response = await fetch(new URL("/internal/strike-brti", origin), {
      method: "GET", redirect: "error", credentials: "omit", signal: AbortSignal.timeout(2_500),
      headers: { accept: "application/json", authorization: `Bearer ${token}` },
    });
    if (!response.ok) return { ok: false as const, reason: "BRTI_UNAVAILABLE" };
    return acceptWorkerBrti(await response.json(), nowMs, previous);
  } catch {
    return { ok: false as const, reason: "BRTI_UNAVAILABLE" };
  }
}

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

/** Production host evaluates the same STRIKE core as the recorder. It uses
 * account cash and stake limits, genuine BRTI, and the owner's vault exchange.
 * Missing fees, books, or BRTI abstain. No Coinbase substitution. */
export function createProductionStrikeHost(env: NodeJS.ProcessEnv = process.env, exchangeFor?: (account: StrikeWorkerAccount) => Promise<{ exchange: Exchange; identity: Identity } | null>): StrikeWorkerHost {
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
        return [];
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
      const market = await fetchPublicMarket();
      if (held && (!market.ok || market.ticker !== held.market)) {
        return {
          ok: true, marketFinal: true, implementationHash, exchange: bound.exchange, identity: bound.identity,
          fees: feeEvidence({ market: held.market, accountBinding: digest({ accountId: account.accountId }), scheduleDigest: "0".repeat(64), marketMetadataDigest: "0".repeat(64), nowMs }),
          snapshot: null,
        };
      }
      const previous = ticks.get(account.accountId)?.at(-1) ?? null;
      const brti = await readBrti(env, nowMs, previous);
      if (!brti.ok) return { ok: false, reason: brti.reason, market: market.ok ? market.ticker : null };
      if (!brti.duplicate) ticks.set(account.accountId, appendBrtiTick(ticks.get(account.accountId) ?? [], brti.tick));
      if (market.ok && ticks.get(account.accountId)?.[0] && market.openMs < (ticks.get(account.accountId)![0]!.sourceAtMs - 120_000)) {
        ticks.set(account.accountId, (ticks.get(account.accountId) ?? []).filter(tick => tick.sourceAtMs >= market.openMs - 120_000));
      }
      if (!market.ok) return { ok: false, reason: market.reason, market: null };
      const built = buildMarketInput({
        ticker: market.ticker, openMs: market.openMs, closeMs: market.closeMs, targetUsd: market.targetUsd,
        nowMs, ticks: ticks.get(account.accountId) ?? [], book: market.book, bookReceivedMs: market.bookReceivedMs, seq: ++sequence,
      });
      if (!built.ok) return { ok: false, reason: built.reason, market: market.ticker };
      const accountRow = (await pool.query(`SELECT a.cash_micros::text, a.reserved_micros::text, a.execution_enabled, a.kill_switch,
          a.fee_artifact_digest, p.max_entry_stake_cents, p.max_entry_all_in_cents, p.policy_hash
        FROM v13_production_account a JOIN v13_live_money_policy p ON p.id=a.policy_id
        WHERE a.id=$1 AND a.owner_user_id=$2::uuid`, [account.accountId, account.ownerId])).rows[0];
      if (!accountRow || !/^[a-f0-9]{64}$/.test(String(accountRow.fee_artifact_digest))) {
        return { ok: false, reason: "FEE_EVIDENCE_UNAVAILABLE", market: market.ticker };
      }
      const cash = BigInt(String(accountRow.cash_micros));
      const reserved = BigInt(String(accountRow.reserved_micros));
      const available = cash > reserved ? cash - reserved : 0n;
      const stakeMicros = BigInt(Math.min(Number(accountRow.max_entry_stake_cents), Number(accountRow.max_entry_all_in_cents))) * 10_000n;
      const allocation = available < stakeMicros ? available : stakeMicros;
      const scope = { accountBinding: digest({ accountId: account.accountId, ownerId: account.ownerId }), policyHash: String(accountRow.policy_hash) };
      const fees = feeEvidence({
        market: market.ticker, accountBinding: scope.accountBinding, scheduleDigest: String(accountRow.fee_artifact_digest),
        marketMetadataDigest: built.market.settlement.officialTermsDigest, nowMs,
      });
      const snapshot: Snapshot = {
        scope,
        market: built.market,
        costs: { receivedMs: nowMs, fees, friction: { YES: friction, NO: friction }, feeClass: "quadratic", multiplier: 1, override: false },
        risk: {
          ...scope, observedMs: nowMs, receivedMs: nowMs, cash: String(cash), equity: String(cash), reserved: String(reserved),
          stakeLimit: String(stakeMicros), allocationRemaining: String(allocation), marketRisk: "0", correlatedRisk: "0",
          exchangeRemaining: 100, stop: accountRow.execution_enabled !== true || strikeEntriesBlocked(account.accountId), kill: accountRow.kill_switch === true,
          unresolved: 0, reconciled: true, held: null,
        },
        assumptions: { observedMs: nowMs, receivedMs: nowMs, sha256: digest({ YES: friction, NO: friction }) },
      };
      return { ok: true, snapshot, implementationHash, fees, exchange: bound.exchange, identity: bound.identity, marketFinal: false };
    },
    async settle(_account, custody, observation) {
      const snapshot = await observation.exchange.snapshot(observation.identity, 0);
      if (!snapshot.complete || !snapshot.authenticated) return "SETTLEMENT_EVIDENCE_UNAVAILABLE";
      await custody.reconcile(snapshot, Date.now());
      return "SETTLED";
    },
  };
}
