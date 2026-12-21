/** Read-only Kalshi history diagnostic for unresolved DISPATCHED intents.
 * Uses vault-backed owner credentials inside this process. It never prints
 * secrets, never submits orders, and never writes financial records. */
import { KalshiApiError, getScopedKalshiJson } from "../../kalshiAccountClient";
import { dedicatedSignerFingerprint } from "../../strata/commissioning";
import { PERSONAL_KALSHI_HOST } from "../../strata/personalExchangeRead";
import { matchDispatchHistory, proposeFromHistory, type HistoryFill, type HistoryOrder } from "./dispatchHistory";
import type { LocalIntent } from "./recovery";

const INTENTS = [
  "60c26aba-437d-4695-9248-ac238e9efabc",
  "b34b4059-27ce-4894-a160-989815657ec9",
  "1b44385a-3ace-4af9-86ae-2100064cf6f9",
  "f42359de-b343-4b74-9836-55535a3af442",
  "94e68738-d3b5-4b07-8dfc-bb10478ef59a",
  "abd3f619-fe8c-4a47-bb02-b4d7d60873c2",
  "7852627c-36b5-499d-8435-a634f6d93677",
];

const SIGNER_SQL = `
  SELECT a.id, a.owner_user_id, a.subaccount, a.exchange_index, a.key_fingerprint,
         a.kalshi_connection_id, c.role, s.decrypted_secret
  FROM v13_production_account a
  JOIN private.kalshi_connection_credentials c
    ON c.owner_user_id = a.owner_user_id
   AND c.financial_account_id = a.kalshi_connection_id
   AND c.key_fingerprint = a.key_fingerprint
  JOIN vault.decrypted_secrets s ON s.id = c.vault_secret_id
  WHERE a.id = $1
    AND a.owner_user_id = $2
    AND a.subaccount = 1
    AND a.exchange_index = 2
    AND c.role = 'restricted_execution'
    AND c.revoked_at IS NULL
    AND c.verified_at IS NOT NULL
    AND c.verification_reason = 'credential_verified'
`;

function report(value: unknown) { console.log(JSON.stringify(value)); }

function parseSecret(secret: unknown): { keyId: string; privateKey: string } | null {
  if (typeof secret !== "string" || !secret) return null;
  try {
    const parsed = JSON.parse(secret) as Record<string, unknown>;
    const keyId = parsed.api_key_id;
    const privateKey = parsed.private_key;
    if (typeof keyId !== "string" || typeof privateKey !== "string" || !keyId || !privateKey) return null;
    return { keyId, privateKey };
  } catch { return null; }
}

function text(value: unknown): string | null {
  return typeof value === "string" && value ? value : null;
}

function filledHundredths(row: Record<string, unknown>): string | null {
  const fp = text(row.fill_count_fp) ?? text(row.filled_count_fp);
  if (fp && /^\d+(\.\d+)?$/.test(fp)) return String(Math.round(Number(fp) * 100));
  const raw = row.fill_count ?? row.filled_count;
  if (typeof raw === "number" && Number.isFinite(raw)) return String(Math.round(raw * 100));
  return null;
}

async function pages(creds: { keyId: string; privateKey: string }, path: string, query: string, key: string) {
  const rows: Record<string, unknown>[] = [];
  let cursor: string | null = null;
  for (let page = 0; page < 20; page++) {
    const suffix = `${query}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`;
    let body: unknown;
    try {
      body = await getScopedKalshiJson(creds, path, suffix, fetch, PERSONAL_KALSHI_HOST);
    } catch (error) {
      const status = error instanceof KalshiApiError ? error.status ?? null : null;
      const type = error instanceof KalshiApiError ? error.type : error instanceof Error ? error.name : "NETWORK_ERROR";
      const detail = error instanceof Error && !(error instanceof KalshiApiError) ? error.message.slice(0, 80) : null;
      return { ok: false as const, status, type, detail, rows };
    }
    const record = body && typeof body === "object" ? body as Record<string, unknown> : {};
    const list = record[key];
    if (!Array.isArray(list)) return { ok: false as const, status: null, type: "INVALID_RESPONSE", rows };
    for (const item of list) if (item && typeof item === "object") rows.push(item as Record<string, unknown>);
    const next = text(record.cursor);
    if (!next) return { ok: true as const, rows };
    cursor = next;
  }
  return { ok: false as const, status: null, type: "PAGE_CAP", rows };
}

function ordersOf(rows: Record<string, unknown>[]): HistoryOrder[] {
  return rows.map(row => ({
    clientOrderId: text(row.client_order_id),
    orderId: text(row.order_id),
    status: text(row.status),
    filledHundredths: filledHundredths(row),
    ticker: text(row.ticker) ?? text(row.market_ticker),
  }));
}

function fillsOf(rows: Record<string, unknown>[]): HistoryFill[] {
  return rows.map(row => ({
    clientOrderId: text(row.client_order_id),
    orderId: text(row.order_id),
    ticker: text(row.ticker) ?? text(row.market_ticker),
  }));
}

async function main() {
  const url = process.env.STRATA_PRODUCTION_DATABASE_URL || process.env.DATABASE_URL || "";
  if (!url || url.includes("never_connect")) {
    report({ ok: false, reason: "production_database_url_unavailable", writes: 0, ordersSubmitted: 0 });
    process.exitCode = 2;
    return;
  }
  process.env.DATABASE_URL = url;
  const { pool } = await import("@workspace/db");
  const results = [];
  try {
    for (const intentId of INTENTS) {
      const local = (await pool.query(`SELECT i.id, i.account_id, i.kind, i.market, i.side, i.state, i.terminal,
        i.client_order_id, i.exchange_order_id, i.filled_hundredths::text AS filled_hundredths,
        i.reserved_micros::text AS intent_reserved, i.parent_id, i.created_at, i.request,
        a.owner_user_id, a.subaccount, a.exchange_index, a.cash_micros::text, a.reserved_micros::text AS account_reserved,
        COALESCE((SELECT sum(quantity_hundredths) FROM v13_production_position p WHERE p.account_id=a.id),0)::text AS open_qty,
        COALESCE((SELECT quantity_hundredths FROM v13_production_position p WHERE p.account_id=a.id AND p.market=i.market),0)::text AS market_qty,
        (SELECT realized_pnl_micros::text FROM v13_production_position p WHERE p.account_id=a.id AND p.market=i.market) AS realized_pnl_micros,
        parent.client_order_id AS parent_client_order_id, parent.exchange_order_id AS parent_exchange_order_id,
        parent.filled_hundredths::text AS parent_filled, parent.state AS parent_state, parent.terminal AS parent_terminal
        FROM v13_production_intent i
        JOIN v13_production_account a ON a.id = i.account_id
        LEFT JOIN v13_production_intent parent ON parent.id = i.parent_id
        WHERE i.id = $1`, [intentId])).rows[0];
      if (!local) {
        results.push({ intentId, ok: false, reason: "intent_missing" });
        continue;
      }
      const found = await pool.query(SIGNER_SQL, [local.account_id, local.owner_user_id]);
      if (found.rows.length !== 1) {
        results.push({ intentId, accountId: local.account_id, ownerUserId: local.owner_user_id, ok: false, reason: "owner_signer_unavailable", signerRows: found.rows.length });
        continue;
      }
      const signer = found.rows[0] as { key_fingerprint?: unknown; decrypted_secret?: unknown; subaccount?: unknown; exchange_index?: unknown };
      let creds = parseSecret(signer.decrypted_secret);
      found.rows[0] = {};
      const fingerprintMatch = Boolean(creds && dedicatedSignerFingerprint(creds.keyId, creds.privateKey) === signer.key_fingerprint);
      if (!creds || !fingerprintMatch) {
        creds = null;
        results.push({ intentId, accountId: local.account_id, ok: false, reason: "credential_fingerprint_mismatch", fingerprintMatch });
        continue;
      }
      const query = `?ticker=${encodeURIComponent(local.market)}&limit=200&subaccount=1&exchange_index=2`;
      const currentOrders = await pages(creds, "/trade-api/v2/portfolio/orders", query, "orders");
      const historicalOrders = await pages(creds, "/trade-api/v2/historical/orders", query, "orders");
      const currentFills = await pages(creds, "/trade-api/v2/portfolio/fills", query, "fills");
      const historicalFills = await pages(creds, "/trade-api/v2/historical/fills", query, "fills");
      const market = await getScopedKalshiJson(creds, `/trade-api/v2/markets/${local.market}`, "", fetch, PERSONAL_KALSHI_HOST).then(
        body => ({ ok: true as const, body }),
        (error: unknown) => ({ ok: false as const, status: error instanceof KalshiApiError ? error.status ?? null : null, type: error instanceof KalshiApiError ? error.type : error instanceof Error ? error.name : "NETWORK_ERROR" }),
      );
      const positions = await pages(creds, "/trade-api/v2/portfolio/positions", "?limit=200&subaccount=1&exchange_index=2", "market_positions");
      const balance = await getScopedKalshiJson(creds, "/trade-api/v2/portfolio/balance", "?subaccount=1&exchange_index=2", fetch, PERSONAL_KALSHI_HOST).then(
        body => ({ ok: true as const, body }),
        (error: unknown) => ({ ok: false as const, status: error instanceof KalshiApiError ? error.status ?? null : null, type: error instanceof KalshiApiError ? error.type : error instanceof Error ? error.name : "NETWORK_ERROR" }),
      );
      creds = null;
      const historicalFillsOk = historicalFills.ok || historicalFills.status === 404;
      const pagesComplete = currentOrders.ok && historicalOrders.ok && currentFills.ok && historicalFillsOk && positions.ok;
      const match = matchDispatchHistory({
        clientOrderId: local.client_order_id,
        market: local.market,
        orders: ordersOf([...currentOrders.rows, ...historicalOrders.rows]),
        fills: fillsOf([...currentFills.rows, ...(historicalFills.ok ? historicalFills.rows : [])]),
        pagesComplete,
      });
      const marketBody = market.ok && market.body && typeof market.body === "object" ? (market.body as { market?: Record<string, unknown> }).market : null;
      const marketFinalized = marketBody?.status === "finalized" || marketBody?.status === "settled";
      const positionFlat = local.open_qty === "0" && local.market_qty === "0";
      const request = local.request && typeof local.request === "object" ? local.request as Record<string, unknown> : {};
      const restingMatch = [...currentOrders.rows, ...historicalOrders.rows].some(row =>
        text(row.client_order_id) === local.client_order_id && ["resting", "pending"].includes(String(row.status ?? "").toLowerCase()));
      const exchangePositionRows = positions.ok ? positions.rows.filter(row => text(row.ticker) === local.market || text(row.market_ticker) === local.market) : [];
      const balanceBody = balance.ok && balance.body && typeof balance.body === "object" ? balance.body as Record<string, unknown> : null;
      const intent: LocalIntent = {
        id: local.id, clientOrderId: local.client_order_id, state: local.state, terminal: local.terminal,
        exchangeOrderId: local.exchange_order_id, filledHundredths: String(local.filled_hundredths), kind: local.kind,
      };
      const proposal = proposeFromHistory(intent, match, Boolean(marketFinalized), positionFlat);
      results.push({
        intentId: local.id,
        accountId: local.account_id,
        ownerUserId: local.owner_user_id,
        subaccount: 1,
        exchangeIndex: 2,
        market: local.market,
        side: local.side,
        kind: local.kind,
        action: typeof request.action === "string" ? request.action : null,
        reduceOnly: request.reduceOnly === true,
        createdAt: local.created_at,
        parentId: local.parent_id,
        parentClientOrderId: local.parent_client_order_id,
        parentExchangeOrderId: local.parent_exchange_order_id,
        parentFilledHundredths: local.parent_filled,
        parentState: local.parent_state,
        parentTerminal: local.parent_terminal,
        clientOrderId: local.client_order_id,
        localState: local.state,
        localTerminal: local.terminal,
        localExchangeOrderId: local.exchange_order_id,
        localFilledHundredths: String(local.filled_hundredths),
        fingerprintMatch: true,
        pagesComplete,
        currentOrders: currentOrders.ok ? true : { status: currentOrders.status, type: currentOrders.type, detail: currentOrders.detail ?? null },
        historicalOrders: historicalOrders.ok ? true : { status: historicalOrders.status, type: historicalOrders.type, detail: historicalOrders.detail ?? null },
        currentFills: currentFills.ok ? true : { status: currentFills.status, type: currentFills.type, detail: currentFills.detail ?? null },
        historicalFills: historicalFills.ok ? true : historicalFills.status === 404 ? "unavailable" : { status: historicalFills.status, type: historicalFills.type, detail: historicalFills.detail ?? null },
        positionsRead: positions.ok ? true : { status: positions.status, type: positions.type, detail: positions.detail ?? null },
        balanceRead: balance.ok ? true : { status: balance.status, type: "type" in balance ? balance.type : null },
        marketRead: market.ok ? true : { status: market.status, type: "type" in market ? market.type : null },
        currentOrderRows: currentOrders.rows.length,
        historicalOrderRows: historicalOrders.rows.length,
        currentFillRows: currentFills.rows.length,
        historicalFillRows: historicalFills.ok ? historicalFills.rows.length : null,
        observedOrderClientIds: ordersOf([...currentOrders.rows, ...historicalOrders.rows]).map(row => row.clientOrderId),
        observedFillOrderIds: fillsOf([...currentFills.rows, ...(historicalFills.ok ? historicalFills.rows : [])]).map(row => row.orderId),
        exchangeOrderFound: Boolean(match.hit),
        exchangeOrderId: match.hit?.orderId ?? null,
        exchangeStatus: match.hit?.status ?? null,
        exchangeFilledHundredths: match.hit?.filledHundredths ?? null,
        exchangeFillCount: match.fillCount,
        restingOrder: restingMatch,
        marketStatus: marketBody?.status ?? null,
        marketResult: marketBody?.result ?? null,
        marketFinalized,
        positionFlat,
        localOpenQty: local.open_qty,
        localMarketQty: local.market_qty,
        realizedPnlMicros: local.realized_pnl_micros,
        cashMicros: local.cash_micros,
        reservedMicros: local.account_reserved,
        intentReservedMicros: local.intent_reserved,
        exchangeMarketPositions: exchangePositionRows.map(row => ({
          ticker: text(row.ticker) ?? text(row.market_ticker),
          position: row.position ?? row.position_fp ?? null,
        })),
        exchangeBalance: balanceBody ? {
          balance: balanceBody.balance ?? null,
          portfolioValue: balanceBody.portfolio_value ?? null,
        } : null,
        proposal,
        ordersSubmitted: 0,
        writes: 0,
      });
    }
  } finally {
    await pool.end().catch(() => undefined);
  }
  report({ ok: results.every(row => row.ok !== false), writes: 0, ordersSubmitted: 0, results });
}

await main();
