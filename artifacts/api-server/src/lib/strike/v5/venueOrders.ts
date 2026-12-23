import { constants, createPrivateKey, createSign } from "node:crypto";
import { collectKalshiV5Fills, type KalshiFillPage } from "./venueFillHistory";
import type { V5OrderRecord } from "./orderLifecycle";

const PREFIX = "/trade-api/v2";
const BASE = "https://external-api.kalshi.com";
const TICKER = /^KXBTC15M-\d{2}(JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|OCT|NOV|DEC)\d{6}(?:-(00|15|30|45))?$/;
const ORDER_ID = /^[A-Za-z0-9_.:-]{1,128}$/;
const CLIENT_ID = /^[A-Za-z0-9_:/+=.-]{1,64}$/;

type Side = "YES" | "NO";
type Action = "BUY" | "SELL";
type OrderMode = "IOC" | "POST_ONLY_GTC";
export type V5OrderRequest = {
  market: string; side: Side; action: Action; mode: OrderMode;
  priceMicros: number; quantityHundredths: number; clientOrderId: string;
  bestYesBidMicros: number; bestYesAskMicros: number;
  decisionAtMs: number; bookObservedAtMs: number; closeMs: number;
};
export type V5SignedCredentials = {
  keyId: string; privateKeyPem: string; subaccount: 1; exchangeIndex: 2;
};
const integer = (v: number) => Number.isSafeInteger(v);
const validPrice = (p: number) => integer(p) && p >= 100 && p <= 999_900 && p % 100 === 0;
function cents(p: number) {
  if (!validPrice(p)) throw new Error("v5_price_invalid");
  return (p / 1_000_000).toFixed(4);
}
function hundredths(q: number) {
  if (!integer(q) || q <= 0 || q > 1_000_000 || q % 100 !== 0)
    throw new Error("v5_whole_contract_count_invalid");
  return (q / 100).toFixed(2);
}
export function encodeV5Order(x: V5OrderRequest, nowMs = x.decisionAtMs) {
  if (!TICKER.test(x.market) || !CLIENT_ID.test(x.clientOrderId) ||
    !["YES","NO"].includes(x.side) || !["BUY","SELL"].includes(x.action) ||
    !["IOC","POST_ONLY_GTC"].includes(x.mode) ||
    !validPrice(x.priceMicros) || !validPrice(x.bestYesBidMicros) ||
    !validPrice(x.bestYesAskMicros) ||
    x.bestYesAskMicros <= x.bestYesBidMicros ||
    (x.mode === "POST_ONLY_GTC" && x.action !== "BUY") ||
    !integer(nowMs) || !integer(x.decisionAtMs) || !integer(x.bookObservedAtMs) ||
    !integer(x.closeMs) || x.decisionAtMs > nowMs || x.bookObservedAtMs > nowMs ||
    nowMs - x.decisionAtMs > 3_000 || nowMs - x.bookObservedAtMs > 1_000 ||
    x.closeMs - nowMs < 20_000 || x.closeMs - x.decisionAtMs > 900_000) {
    throw new Error("v5_order_evidence_or_mode_invalid");
  }
  const priceYes = x.side === "YES" ? x.priceMicros : 1_000_000 - x.priceMicros;
  const onBid = (x.action === "BUY") === (x.side === "YES");
  const taker = x.mode === "IOC";
  if (!taker && (onBid ? priceYes >= x.bestYesAskMicros : priceYes <= x.bestYesBidMicros))
    throw new Error("v5_passive_quote_would_cross_book");
  return {
    ticker: x.market, client_order_id: x.clientOrderId,
    side: onBid ? "bid" as const : "ask" as const,
    count: hundredths(x.quantityHundredths), price: cents(priceYes),
    time_in_force: taker ? "immediate_or_cancel" as const : "good_till_canceled" as const,
    post_only: !taker, reduce_only: x.action === "SELL",
    self_trade_prevention_type: "taker_at_cross" as const,
    cancel_order_on_pause: true,
    ...(taker ? {} : { expiration_time: Math.floor((x.closeMs - 10_000) / 1000) }),
    subaccount: 1 as const, exchange_index: 2 as const,
  };
}
export function cancelV5OrderPath(x: {
  market: string; orderId: string; subaccount: 1; exchangeIndex: 2;
}) {
  if (!TICKER.test(x.market) || !ORDER_ID.test(x.orderId) ||
    x.subaccount !== 1 || x.exchangeIndex !== 2) throw new Error("v5_cancel_scope_invalid");
  // Kalshi recommends auto-routing cancellation by market ticker. A pinned
  // exchange_index on the wrong shard can return 404 while the order rests.
  // The account binding remains fixed to the owner-validated subaccount 1.
  return PREFIX + "/portfolio/events/orders/" + encodeURIComponent(x.orderId) +
    "?market_ticker=" + encodeURIComponent(x.market) + "&subaccount=1";
}

/** Credentials stay exclusively on the server. Caller must atomically claim
 * cancellation and verify owner/account/policy authority before any HTTP write.
 */
export class WarrenV5Venue {
  // Guards accidental callback reuse in this process; cross-process/restart
  // at-most-once execution still REQUIRES durable database admission.
  readonly #spentChecks = new WeakSet<() => Promise<void>>();
  constructor(
    private readonly credentials: V5SignedCredentials,
    private readonly fetchImpl: typeof fetch = fetch,
    private readonly now: () => number = Date.now,
    private readonly host = BASE,
  ) {
    if (!credentials?.keyId || !/^[A-Za-z0-9_-]{1,128}$/.test(credentials.keyId) ||
      !credentials.privateKeyPem ||
      credentials.subaccount !== 1 || credentials.exchangeIndex !== 2 ||
      (host !== BASE && !/^https:\/\/127\.0\.0\.1(?::\d+)?$/.test(host))) {
      throw new Error("v5_credentials_or_host_invalid");
    }
  }
  private sign(method: "POST"|"DELETE"|"GET", path: string) {
    const timestamp = String(this.now());
    if (!/^\d{13}$/.test(timestamp) || !path.startsWith(PREFIX + "/") ||
      /[\r\n]/.test(path)) throw new Error("v5_request_invalid");
    const signer = createSign("sha256");
    // Kalshi signs the full URL pathname WITHOUT query parameters.
    // The query remains on the HTTP request for exchange shard routing.
    signer.update(timestamp + method + path.split("?")[0]);
    signer.end();
    const signature = signer.sign({
      key: createPrivateKey(this.credentials.privateKeyPem),
      padding: constants.RSA_PKCS1_PSS_PADDING, saltLength: 32,
    }).toString("base64");
    return {
      "KALSHI-ACCESS-KEY": this.credentials.keyId,
      "KALSHI-ACCESS-TIMESTAMP": timestamp,
      "KALSHI-ACCESS-SIGNATURE": signature,
    };
  }
  private async request(method: "POST"|"DELETE"|"GET", path: string,
    finalCheck: () => Promise<void>, body?: Record<string, unknown> | (() => Record<string, unknown>)) {
    // V5 has NO certified live execution authority. Never allow POST/DELETE
    // from any production process or through the real HTTP transport merely
    // because a caller supplied a callback. Sign/send writes only in an
    // isolated node:test process using an injected, non-network fixture.
    if (method !== "GET" && (process.env.NODE_TEST_CONTEXT !== "child-v8" ||
      process.env.NODE_ENV === "production" || this.fetchImpl === fetch))
      throw new Error("v5_live_execution_not_qualified");
    if (typeof finalCheck !== "function" || this.#spentChecks.has(finalCheck))
      throw new Error("v5_final_fence_missing_or_already_used");
    // Mark BEFORE awaiting the remote authority. Even a throw cannot reuse it.
    this.#spentChecks.add(finalCheck);
    await finalCheck();
    const resolvedBody = typeof body === "function" ? body() : body;
    const headers = this.sign(method,path);
    return await this.fetchImpl(this.host + path, {
      method, headers: { ...headers, "Content-Type": "application/json" },
      redirect: "error", ...(resolvedBody ? { body: JSON.stringify(resolvedBody) } : {}),
      signal: AbortSignal.timeout(8_000),
    });
  }
  async submit(x: V5OrderRequest, finalCheck: () => Promise<void>) {
    const response = await this.request("POST", PREFIX + "/portfolio/events/orders",
      finalCheck, () => encodeV5Order(x,this.now()));
    if (response.status !== 201) throw new Error("v5_submit_outcome_unknown");
    // V2 returns a FLAT acknowledgment. It is not proof of a resting order
    // or a fill. Do not reuse the removed V1 nested response format.
    const payload = await response.json() as { order_id?: unknown; client_order_id?: unknown };
    if (payload?.client_order_id !== x.clientOrderId ||
      typeof payload.order_id !== "string" || !ORDER_ID.test(payload.order_id))
      throw new Error("v5_submit_ack_unverifiable");
    return { acknowledgedOrderId: payload.order_id, finality: "UNVERIFIED_GET_REQUIRED" as const };
  }
  async cancel(x: { market: string; orderId: string; subaccount: 1; exchangeIndex: 2 },
    finalCheck: () => Promise<void>) {
    const path = cancelV5OrderPath(x);
    const response = await this.request("DELETE",path,finalCheck);
    if (!response.ok) throw new Error("v5_cancel_outcome_unknown");
    return { attempted: true, finality: "UNVERIFIED_GET_REQUIRED" as const };
  }
  /** Exhaustive signed per-order fill scan. This does NOT certify the account
   * balance, holdings or financial ledger; never release funds from this read. */
  async getFills(order: V5OrderRecord, finalCheck: () => Promise<void>) {
    if (!order.exchangeOrderId) throw new Error("v5_fill_order_not_acknowledged");
    cancelV5OrderPath({market:order.market,orderId:order.exchangeOrderId,
      subaccount:1,exchangeIndex:2});
    // A complete cursor from the live fills endpoint is incomplete if older
    // fills were archived. Kalshi exposes a distinct trades_created cutoff.
    // Fail closed near or before that boundary until a historical-fill scan
    // has been added and reconciled with this live cursor history.
    const cutoffResponse = await this.request("GET", PREFIX + "/historical/cutoff",
      async()=>{await finalCheck();});
    if (!cutoffResponse.ok) throw new Error("v5_fill_cutoff_unavailable");
    const cutoff = await cutoffResponse.json() as { trades_created_ts?: unknown };
    const cutoffMs = typeof cutoff?.trades_created_ts === "string" ?
      Date.parse(cutoff.trades_created_ts) : Number.NaN;
    if (!Number.isSafeInteger(cutoffMs) || cutoffMs < 1_000_000_000_000 ||
      order.createdMs <= cutoffMs + 3_600_000)
      throw new Error("v5_fill_archive_boundary_unverified");
    return collectKalshiV5Fills(order,async cursor => {
      const path = PREFIX + "/portfolio/fills?" +
        "order_id=" + encodeURIComponent(order.exchangeOrderId!) +
        "&ticker=" + encodeURIComponent(order.market) + "&subaccount=1&limit=1000" +
        (cursor ? "&cursor=" + encodeURIComponent(cursor) : "");
      // Fresh single-use wrapper for every signed page, with caller fence
      // rechecked before each network request (not only before page one).
      const response = await this.request("GET",path,async()=>{await finalCheck();});
      if (!response.ok) throw new Error("v5_fill_history_get_unverified");
      const result = await response.json() as KalshiFillPage;
      return result;
    });
  }
  async getOrder(x: { market: string; orderId: string; subaccount: 1; exchangeIndex: 2 },
    finalCheck: () => Promise<void>) {
    cancelV5OrderPath(x); // Check the exact account/shard/market scope first.
    const path = PREFIX + "/portfolio/orders/" + encodeURIComponent(x.orderId);
    const response = await this.request("GET",path,finalCheck);
    if (!response.ok) throw new Error("v5_order_read_unverified");
    const body = await response.json() as { order?: Record<string, unknown> };
    const o = body?.order;
    if (!o || o.order_id !== x.orderId || o.ticker !== x.market ||
      o.subaccount_number !== 1 || o.exchange_index !== 2 ||
      !["resting","pending","executed","canceled","cancelled","expired"].includes(String(o.status))) {
      throw new Error("v5_order_get_identity_unverified");
    }
    return o;
  }
}
