import { pool } from "@workspace/db";
import type { Exchange, Identity } from "../../v13-production/types";
import { PostgresStrikeCustody } from "./postgresCustody";
import { appendBrtiTick, buildMarketInput, fetchPublicMarket, type BrtiTick } from "./marketFeed";
import { acceptWorkerBrti } from "./marketFeed";
import type { StrikeWorkerAccount, StrikeWorkerHost, StrikeWorkerObservation } from "./worker";

const ticks = new Map<string, BrtiTick[]>();
let sequence = 0;

async function readBrti(env: NodeJS.ProcessEnv, nowMs: number, previous: BrtiTick | null) {
  const origin = env.STRIKE_BRTI_ORIGIN;
  const token = env.STRIKE_BRTI_EXPORT_TOKEN;
  if (!origin || !token || token.length < 32) return { ok: false as const, reason: "BRTI_UNCONFIGURED" };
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

/** Production host ingests genuine BRTI and public Kalshi books. It never
 * substitutes Coinbase, never uses INDEX2 credentials, and never submits while
 * fee evidence or an owner exchange is absent. */
export function createProductionStrikeHost(env: NodeJS.ProcessEnv = process.env, exchangeFor?: (account: StrikeWorkerAccount) => Promise<{ exchange: Exchange; identity: Identity } | null>): StrikeWorkerHost {
  return {
    now: () => Date.now(),
    async accounts() {
      try {
        const rows = (await pool.query(`SELECT s.execution_account_id, s.owner_user_id::text, a.policy_id, p.policy_hash
          FROM private.strata_owner_strike_selection s
          JOIN v13_production_account a ON a.id=s.execution_account_id AND a.owner_user_id=s.owner_user_id
          JOIN v13_live_money_policy p ON p.id=a.policy_id
          WHERE s.strategy_id='strike-quantitative-v4'`)).rows;
        return rows.map(row => ({ accountId: String(row.execution_account_id), ownerId: String(row.owner_user_id), policyHash: String(row.policy_hash) }));
      } catch {
        return [];
      }
    },
    custody(account) {
      return new PostgresStrikeCustody(pool, account.accountId, account.policyHash);
    },
    async observe(account, nowMs): Promise<StrikeWorkerObservation> {
      const previous = ticks.get(account.accountId)?.at(-1) ?? null;
      const brti = await readBrti(env, nowMs, previous);
      if (!brti.ok) return { ok: false, reason: brti.reason, market: null };
      if (!brti.duplicate) ticks.set(account.accountId, appendBrtiTick(ticks.get(account.accountId) ?? [], brti.tick));
      const market = await fetchPublicMarket();
      if (!market.ok) return { ok: false, reason: market.reason, market: null };
      const built = buildMarketInput({
        ticker: market.ticker, openMs: market.openMs, closeMs: market.closeMs, targetUsd: market.targetUsd,
        nowMs, ticks: ticks.get(account.accountId) ?? [], book: market.book, bookReceivedMs: market.bookReceivedMs, seq: ++sequence,
      });
      if (!built.ok) return { ok: false, reason: built.reason, market: market.ticker };
      const bound = exchangeFor ? await exchangeFor(account) : null;
      if (!bound) return { ok: false, reason: "OWNER_EXCHANGE_UNAVAILABLE", market: market.ticker };
      // Verified fee evidence is required before evaluation. Missing fees abstain.
      return { ok: false, reason: "FEE_EVIDENCE_UNAVAILABLE", market: market.ticker };
    },
    async settle(_account, custody, observation) {
      const snapshot = await observation.exchange.snapshot(observation.identity, 0);
      if (!snapshot.complete || !snapshot.authenticated) return "SETTLEMENT_EVIDENCE_UNAVAILABLE";
      await custody.reconcile(snapshot, Date.now());
      return "SETTLED";
    },
  };
}
