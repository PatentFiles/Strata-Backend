import { authenticatedArmSession } from '../lib/strata/supabaseAuth';
import { reviewSavedStake } from './savedStakeOwnerReview';

type VerifiedScope = Parameters<typeof reviewSavedStake>[3];
type Control = 'BEGIN ISOLATION LEVEL SERIALIZABLE' | 'ROLLBACK' | 'COMMIT' |
  "SET LOCAL lock_timeout='800ms'" | "SET LOCAL statement_timeout='2000ms'" |
  'SET LOCAL search_path=pg_catalog' | 'SET LOCAL row_security=on';

// Only an independently scoped issuer may implement this port. No app pool,
// arbitrary queries, account mutation, worker, or trading methods are accepted.
export type SavedStakeReviewPort = Readonly<{
  checkout(): Promise<Readonly<{
    control(statement: Control): Promise<string>;
    // Verify the restricted login, function and binding on this same connection.
    verifiedFor(scope: VerifiedScope): Promise<boolean>;
    lockedFacts(values: readonly unknown[]): Promise<readonly unknown[]>;
    release(discard: boolean): void;
  }>>;
}>;

const denied = () => { throw Error('saved_stake_review_refused'); };

// Unmounted by default. The caller supplies service scope, and the owner comes
// from the existing AAL2 middleware. Only the prior, committed SAVE is eligible.
// Confirmation consumes one immutable preview under database uniqueness and
// row locks. The outcome never gives permission to start a worker.
export async function inspectSavedStakeTransaction(
  issuer: SavedStakeReviewPort,
  scope: VerifiedScope,
  owner: string,
  action: 'preview' | 'confirm',
  body: unknown,
) {
  const request = authenticatedArmSession(owner);
  const originalScope = JSON.stringify(scope);
  const current = (until = request.expires) => {
    const live = authenticatedArmSession(owner);
    if (request.digest !== live.digest || request.expires !== live.expires ||
        Date.now() >= Math.min(until, request.expires) ||
        JSON.stringify(scope) !== originalScope) denied();
  };
  let c: Awaited<ReturnType<SavedStakeReviewPort['checkout']>> | undefined;
  let inTx = false, discard = true, committing = false;
  try {
    c = await issuer.checkout();
    const tx = c;
    current();
    if (await tx.control('BEGIN ISOLATION LEVEL SERIALIZABLE') !== 'BEGIN') denied();
    inTx = true;
    if (await tx.control('SET LOCAL search_path=pg_catalog') !== 'SET' ||
        await tx.control('SET LOCAL row_security=on') !== 'SET' ||
        await tx.control("SET LOCAL lock_timeout='800ms'") !== 'SET' ||
        await tx.control("SET LOCAL statement_timeout='2000ms'") !== 'SET' ||
        await tx.verifiedFor(scope) !== true) denied();
    current();
    discard = false;
    let checked = false;
    const result = await reviewSavedStake(owner, action, body, scope, async values => {
      if (checked) denied();
      checked = true;
      current();
      const rows = await tx.lockedFacts(values);
      if (!Array.isArray(rows) || rows.length !== 1) denied();
      return rows[0];
    });
    if (!checked || result.reviewRecorded !== (action === 'confirm') ||
        result.executionAuthority !== 'NONE' || result.releaseAuthorized !== false ||
        result.tradingAuthorized !== false || await tx.verifiedFor(scope) !== true) denied();
    current(result.validBeforeMs);
    if (action === 'confirm') {
      committing = true;
      if (await tx.control('COMMIT') !== 'COMMIT') denied();
    } else {
      if (await tx.control('ROLLBACK') !== 'ROLLBACK') denied();
    }
    inTx = false;
    current(result.validBeforeMs);
    return result;
  } catch {
    if (committing) {
      // ACK loss or a closed request after the commit boundary is indeterminate.
      // Never retry or put the connection back in the pool.
      discard = true;
      throw Error('review_outcome_unknown_no_retry');
    }
    if (c && inTx) {
      try { if (await c.control('ROLLBACK') !== 'ROLLBACK') discard = true; }
      catch { discard = true; }
    }
    throw Error('saved_stake_review_refused');
  } finally {
    try { c?.release(discard); } catch { /* Never replace a known or indeterminate outcome. */ }
  }
}
