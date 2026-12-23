import { createHash } from 'node:crypto';
import type { Pool } from 'pg';
import { authenticatedArmSession } from '../../lib/strata/supabaseAuth';
import type { bindPrivatePairProbe } from './privatePairProbe';
import { observationAllowed } from './reviewedObservation';

type Resolve = Parameters<typeof bindPrivatePairProbe>[3];
type Pins = Readonly<{
  pool: Pool;
  releaseSha: string;
  issuerBinding: string;
  issuerReviewDigest: string;
  subaccount: number;
}>;
type Locator = Readonly<{ reference: string; ticker: string; revision: string; until: number }>;
const hex = /^[a-f0-9]{64}$/;

// Private-process rendezvous only. Never retain a request, owner token, account
// number, key, or authorization. A restart deliberately forgets the locator.
export function reconciledPairScope(pins: Pins) {
  const { pool, releaseSha, issuerBinding, issuerReviewDigest, subaccount } = pins;
  const pending = new Map<string, Locator>();
  let stopped = false;
  function remember(session: string, reference: string, ticker: string, revision: string, until: number) {
    const now = Date.now();
    if (stopped || ![session, reference, revision].every(v => hex.test(v)) ||
        !Number.isSafeInteger(until) || until <= now) return;
    for (const [key, item] of pending) if (item.until <= now) pending.delete(key);
    const old = pending.get(session);
    if (old) {
      // Two choices for one session are ambiguous. Neither may be selected.
      pending.set(session, { reference: '', ticker: '', revision: '', until: Math.max(old.until, until) });
    } else if (pending.size < 64) {
      pending.set(session, { reference, ticker, revision, until });
    }
  }
  const resolve: Resolve = async (owner, signal) => {
    const { ownerId, sessionDigest } = owner;
    const entry = pending.get(sessionDigest);
    if (stopped || signal.aborted || owner.releaseSha !== releaseSha || !entry?.reference ||
        entry.until <= Date.now()) return null;
    const session = authenticatedArmSession(ownerId);
    if (session.digest !== sessionDigest) return null;

    // No table access, enumeration, grant consumption or network access to the venue.
    // The Unix listener independently revalidates and consumes the one-use grant.
    const result = await pool.query(
      `SELECT e.account_id,e.expires_at,e.subaccount,e.exchange_index,e.signal_class,e.parameter_hash,
              e.open_ms,e.close_ms,e.strike,e.side,e.limit_ticks,e.contracts,e.target_digest
       FROM private.read_reader_reconciliation_guard_v1(
         $1::text,$2::uuid,$3::text,$4::text,$5::text,$6::text,$7::timestamptz) r
       CROSS JOIN LATERAL private.read_reader_host_evidence_v1(
         $1,$2,$3,$4,$5,$6,$7,'probe',r.public_fingerprint) e
       JOIN private.read_reader_host_issuer_v1($6,$4) i
         ON i.issuer_review_digest=$8::text AND i.valid_until>clock_timestamp()
       WHERE r.revision=$9::text AND
         (r.account_id,r.subaccount,r.exchange_index,r.order_fingerprint,r.public_fingerprint) =
         (e.account_id,e.subaccount,e.exchange_index,e.order_fingerprint,e.public_fingerprint)
       LIMIT 2`,
      [entry.reference, ownerId, sessionDigest, releaseSha, entry.ticker, issuerBinding,
        new Date(session.expires), issuerReviewDigest, entry.revision],
    );
    const current = authenticatedArmSession(ownerId);
    const row = result.rows[0];
    if (stopped || signal.aborted || pending.get(sessionDigest) !== entry ||
        current.digest !== session.digest || current.expires !== session.expires ||
        result.rows.length !== 1 || !row || row.subaccount !== subaccount ||
        !observationAllowed(row, Date.now()) || !hex.test(row.target_digest) ||
        !(row.expires_at instanceof Date) ||
        createHash('sha256').update(JSON.stringify([ownerId, row.account_id])).digest('hex') !== entry.reference)
      return null;
    const expiresMs = Math.min(entry.until, current.expires, row.expires_at.getTime());
    if (!Number.isSafeInteger(expiresMs) || expiresMs <= Date.now()) return null;
    pending.delete(sessionDigest); // No retry, even after an ambiguous socket result.
    return Object.freeze({
      ownerId, sessionDigest, releaseSha, issuerBinding, subaccount, accountId: row.account_id,
      ticker: entry.ticker, exchangeIndex: 2 as const, expiresMs,
      purpose: 'KALSHI_MARKET_READER_PROBE' as const, ordersDisabled: true as const,
    });
  };
  return { remember, resolve, close() { stopped = true; pending.clear(); } };
}
