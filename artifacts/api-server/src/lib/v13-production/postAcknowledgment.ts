/**
 * A create-order acknowledgment is advisory: never a signed GET, fill, proof
 * of no-send, or retry permission. Bound server-supplied data and time while
 * the account transaction is held. Persist no raw response or balance data.
 */
const MAX_ACK_BYTES = 4096;
const ACK_BODY_TIMEOUT_MS = 250;

export type KalshiV2OrderAcknowledgment = { orderId: string; venueAckTimestampMs?: number };

export async function readKalshiV2OrderAcknowledgment(
  response: Response, expectedClientOrderId: string,
): Promise<KalshiV2OrderAcknowledgment | undefined> {
  if (response.status !== 201 || !response.body) return undefined;
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    reader = response.body.getReader();
    const body = reader;
    const read = async (): Promise<KalshiV2OrderAcknowledgment | undefined> => {
      const decoder = new TextDecoder("utf-8", { fatal: true });
      let bytes = 0;
      let json = "";
      while (true) {
        const part = await body.read();
        if (part.done) break;
        bytes += part.value.byteLength;
        if (bytes > MAX_ACK_BYTES) return undefined;
        json += decoder.decode(part.value, { stream: true });
      }
      json += decoder.decode();
      const raw: unknown = JSON.parse(json);
      if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return undefined;
      const { order_id, client_order_id, ts_ms } = raw as Record<string, unknown>;
      if (client_order_id !== expectedClientOrderId ||
        typeof order_id !== "string" || !/^[A-Za-z0-9._:-]{1,128}$/.test(order_id)) return undefined;
      // Optional exchange processing timestamp, not a local latency, a fill,
      // or proof of the matching book. Its absence never discards a valid ID.
      return {
        orderId: order_id,
        ...(typeof ts_ms === "number" && Number.isSafeInteger(ts_ms) &&
          ts_ms >= 1_000_000_000_000 && ts_ms <= 9_999_999_999_999
          ? { venueAckTimestampMs: ts_ms } : {}),
      };
    };
    const deadline = new Promise<undefined>(resolve => {
      timer = setTimeout(() => resolve(undefined), ACK_BODY_TIMEOUT_MS);
    });
    return await Promise.race([read(), deadline]);
  } catch {
    return undefined;
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    // A misbehaving stream cancellation must not prolong the transaction.
    try { void reader?.cancel().catch(() => {}); } catch { /* advisory only */ }
  }
}
