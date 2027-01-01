import {gtbPort} from "../../gtb/venue";
import { constants, createPrivateKey, createSign } from "node:crypto";
import type { Pool } from "@workspace/db";
import { dedicatedSignerFingerprint } from "../../strata/commissioning";
import { StrikeHistoryReadError } from "./historyReadError";
export { StrikeHistoryReadError, strikeHistoryFailureFacts } from "./historyReadError";
import {historyMappingDiagnostic} from "../../strata/personalHistoryMappingDiagnostic";
import { personalAccountSnapshot, readOwnedKalshiFeeds } from "../../strata/personalExchangeRead";
import { encodeProductionOrder } from "../../v13-production/transport";
import { readKalshiV2OrderAcknowledgment } from "../../v13-production/postAcknowledgment";
import type { Exchange, Identity, MarketEvidence, Request, Snapshot } from "../../v13-production/types";
import { strikeExecutionAuthorized } from "./activation";
import {createStrikeMarketJsonReader,type StrikeMarketJsonReader} from "./authenticatedMarketRead";

const ORDER_PATH = "/trade-api/v2/portfolio/events/orders";
const HOST = "https://external-api.kalshi.com";

type Credentials = { keyId: string; privateKey: string };
function parseSecret(secret: unknown): Credentials | null {
  if (typeof secret !== "string" || !secret) return null;
  try {
    const parsed = JSON.parse(secret) as Record<string, unknown>;
    if (typeof parsed.api_key_id !== "string" || typeof parsed.private_key !== "string") return null;
    if (!parsed.api_key_id || !parsed.private_key) return null;
    return { keyId: parsed.api_key_id, privateKey: parsed.private_key };
  } catch {
    return null;
  }
}

async function loadOwnerCredentials(pool: Pool, accountId: string, ownerId: string) {
  const row = (await pool.query(`
    SELECT a.key_fingerprint, a.subaccount, a.exchange_index, s.decrypted_secret
    FROM v13_production_account a
    JOIN private.kalshi_connection_credentials c
      ON c.owner_user_id = a.owner_user_id
     AND c.financial_account_id = a.kalshi_connection_id
     AND c.key_fingerprint = a.key_fingerprint
    JOIN vault.decrypted_secrets s ON s.id = c.vault_secret_id
    WHERE a.id = $1 AND a.owner_user_id = $2::uuid
      AND a.subaccount = 1 AND a.exchange_index = 2
      AND c.role = 'restricted_execution' AND c.revoked_at IS NULL
      AND c.verified_at IS NOT NULL AND c.verification_reason = 'credential_verified'
    LIMIT 2`, [accountId, ownerId])).rows;
  if (row.length !== 1) return null;
  const creds = parseSecret(row[0].decrypted_secret);
  if (!creds) return null;
  const fingerprint = dedicatedSignerFingerprint(creds.keyId, creds.privateKey);
  if (!fingerprint || fingerprint !== row[0].key_fingerprint) return null;
  return {
    creds,
    identity: { subaccount: 1, exchangeIndex: 2, keyFingerprint: fingerprint } satisfies Identity,
  };
}

/** Owner-scoped STRIKE exchange. Uses vault credentials and the production
 * order encoder. It does not reuse the C52 ProductionExecutor fence, and it
 * never submits while STRIKE execution is unauthorized. */
export class StrikeOwnedExchange implements Exchange {
  readonly mode = "LIVE" as const;
  readonly readMarketJson: StrikeMarketJsonReader;
  constructor(
    private readonly pool: Pool,
    private readonly accountId: string,
    private readonly ownerId: string,
    private readonly credentials: Credentials,
    readonly identity: Identity,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {
    this.readMarketJson=createStrikeMarketJsonReader({
      ownerId,credentials,fingerprint:identity.keyFingerprint,fetchImpl,query:pool.query.bind(pool),
    });
  }

  async market(): Promise<MarketEvidence> {
    throw new Error("strike_market_evidence_is_public");
  }

  async snapshot(identity: Identity, historyFromMs: number): Promise<Snapshot> {
    if (identity.keyFingerprint !== this.identity.keyFingerprint) throw new Error("strike_exchange_identity_mismatch");
    const read = await readOwnedKalshiFeeds(this.credentials, Date.now());
    if (!("orders" in read)) throw new Error(read.reason);
    const requests = (await this.pool.query(
      "SELECT request FROM v13_production_intent WHERE account_id=$1 ORDER BY created_at",
      [this.accountId],
    )).rows.map(row => row.request as Request);
    const mapped = personalAccountSnapshot(identity, read, requests);
    if (!("orders" in mapped)) throw new StrikeHistoryReadError(mapped.reason,historyMappingDiagnostic(mapped));
    if (mapped.historyFromMs > historyFromMs && historyFromMs > 0) throw new Error("strike_history_gap");
    return mapped;
  }

  async submit(request: Request, finalCheck: () => Promise<void>) {
    if (!strikeExecutionAuthorized()) throw new Error("STRIKE_LIVE_DISABLED");
    await finalCheck();
    const body = encodeProductionOrder(request);
    const timestamp = String(Date.now());
    const signer = createSign("sha256");
    signer.update(`${timestamp}POST${ORDER_PATH}`);
    signer.end();
    const signature = signer.sign({
      key: createPrivateKey(this.credentials.privateKey),
      padding: constants.RSA_PKCS1_PSS_PADDING,
      saltLength: 32,
    }).toString("base64");
    const response = await this.fetchImpl(`${HOST}${ORDER_PATH}`, {
      method: "POST",
      redirect: "error",
      headers: {
        "Content-Type": "application/json",
        "KALSHI-ACCESS-KEY": this.credentials.keyId,
        "KALSHI-ACCESS-TIMESTAMP": timestamp,
        "KALSHI-ACCESS-SIGNATURE": signature,
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(10_000),
    });
    const ack = await readKalshiV2OrderAcknowledgment(response, request.clientOrderId);
    return ack?.orderId ? { orderId: ack.orderId, venueAckTimestampMs: ack.venueAckTimestampMs } : {};
  }

  async cancel(): Promise<void> {
    throw new Error("strike_ioc_cancel_not_used");
  }
}

export async function openStrikeOwnedExchange(pool: Pool, accountId: string, ownerId: string, fetchImpl: typeof fetch = fetch) {
  const loaded = await loadOwnerCredentials(pool, accountId, ownerId);
  if (!loaded) return null;
  return new StrikeOwnedExchange(pool, accountId, ownerId, loaded.creds, loaded.identity, fetchImpl);
}
/** Same owner/vault verification as the independent account reader. Only the
 * GTB worker imports this factory. No signer or secret leaves the backend. */
export async function openGtbVenue(pool:Pool,accountId:string,ownerId:string){
  const loaded=await loadOwnerCredentials(pool,accountId,ownerId);
  if(!loaded)throw Error("gtb_owner_credential_unverified");
  const reader=new StrikeOwnedExchange(pool,accountId,ownerId,loaded.creds,loaded.identity);
  return gtbPort(loaded.creds,loaded.identity.keyFingerprint,()=>reader.snapshot(reader.identity,0));
}
