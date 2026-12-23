import { recoveryClaim, gapLocators, recordGap } from './readerGapRecovery';
import { observationAllowed } from './reviewedObservation';
import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash } from 'node:crypto';
import type { Pool } from 'pg';
import { readerDb, withProbeClient } from './probeConnection';
import type { RequestHandler } from 'express';
import { authenticatedArmSession } from '../../lib/strata/supabaseAuth';
import type { bindReaderOwnerAuthorization } from './ownerGrantBinding';

const digest = /^[a-f0-9]{64}$/;
const ticker = /^KXBTC15M-[A-Z0-9]{5,90}-[0-9]{2}$/;
const ref = (owner: string, account: string) =>
  createHash('sha256')
    .update(JSON.stringify([owner, account]))
    .digest('hex');
const fields = [
  'ownerId',
  'accountId',
  'sessionDigest',
  'releaseSha',
  'subaccount',
  'exchangeIndex',
  'orderFingerprint',
  'ticker',
  'issuerBinding',
] as const;
type Scope = {
  ownerId: string;
  accountId: string;
  sessionDigest: string;
  releaseSha: string;
  subaccount: number;
  exchangeIndex: number;
  orderFingerprint: string;
  ticker: string;
  issuerBinding: string;
};
type Request = { ownerId: string; reference: string; ticker: string };
type Row = {
  signal_class: string | null;
  parameter_hash: string | null;
  account_id: string;
  subaccount: number;
  exchange_index: number;
  order_fingerprint: string;
  public_fingerprint: string | null;
  expires_at: Date;
  intent_digest: string | null;
  venue_key_ref: string | null;
  review_digest: string | null;
  open_ms: string | null;
  close_ms: string | null;
  strike: number | null;
  side: 'YES' | 'NO' | null;
  limit_ticks: number | null;
  contracts: number | null;
  target_digest: string | null;
};
type Phase = 'stage' | 'enroll' | 'post' | 'reconcile' | 'probe' | 'probe_current';
type Pins = {
  pool: Pool;
  releaseSha: string;
  issuerBinding: string;
  subaccount: number;
  issuerReviewDigest: string;
  gapRecovery?: () => boolean;
};
type Bound = ReturnType<typeof bindReaderOwnerAuthorization>;
type Read = {
  request: Request;
  scope: Scope;
  row: Row;
  until: number;
  sessionUntil: number;
  phase: Phase;
  signal: AbortSignal;
};
type Local = { owner: string; snapshot?: Read; intent?: object };
const same = (s: Scope, other: unknown) =>
  !!other && typeof other === 'object' && fields.every((k) => s[k] === (other as Scope)[k]);
const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object';
const valid = (v: unknown): v is string => typeof v === 'string' && digest.test(v);
const deadline = (d: Date) => (d instanceof Date && Number.isSafeInteger(d.getTime()) ? d.getTime() : 0);
const now = () => Date.now();
const requestOf = (v: Record<string, unknown>): Request | null =>
  typeof v.ownerId === 'string' && valid(v.reference) && typeof v.ticker === 'string' && ticker.test(v.ticker)
    ? Object.freeze({ ownerId: v.ownerId, reference: v.reference, ticker: v.ticker })
    : null;

// This scope belongs to one verified request. Never index authority by ticker or
// account alone. Non-HTTP tasks and expired request contexts cannot use it.
export function hostAuthority(
  pins: Pins,
  remember?: ReturnType<typeof import('./reconciledPairScope').reconciledPairScope>['remember'],
) {
  const { pool, releaseSha, issuerBinding, subaccount, issuerReviewDigest } = pins;
  if (
    !/^[a-f0-9]{40}$/.test(releaseSha) ||
    !valid(issuerBinding) ||
    !valid(issuerReviewDigest) ||
    !Number.isInteger(subaccount) ||
    subaccount < 1 ||
    subaccount > 63
  )
    throw Error('reader_host_scope');
  const requests = new AsyncLocalStorage<Local>();
  const gaps = gapLocators();

  const live = (s: Read) => {
    try {
      const a = authenticatedArmSession(s.scope.ownerId);
      return (
        requests.getStore()?.owner === s.scope.ownerId &&
        s.until > now() &&
        !s.signal.aborted &&
        a.digest === s.scope.sessionDigest &&
        a.expires === s.sessionUntil
      );
    } catch {
      return false;
    }
  };
  async function read(
    request: Request,
    phase: Phase,
    fingerprint: string | null,
    signal: AbortSignal,
  ): Promise<Read | null> {
    if (!requestOf(request) || signal.aborted || requests.getStore()?.owner !== request.ownerId) return null;
    const session = authenticatedArmSession(request.ownerId);
    const result = await readerDb(pool).query<Row>(
      `SELECT e.* FROM private.read_reader_host_evidence_v1(
     $1::text,$2::uuid,$3::text,$4::text,$5::text,$6::text,$7::timestamptz,$8::text,$9::text) e
     JOIN private.read_reader_host_issuer_v1($6::text,$4::text) i
       ON i.issuer_review_digest=$10::text AND i.valid_until>clock_timestamp()`,
      [
        request.reference,
        request.ownerId,
        session.digest,
        releaseSha,
        request.ticker,
        issuerBinding,
        new Date(session.expires),
        phase,
        fingerprint,
        issuerReviewDigest,
      ],
    );
    const r = result.rows[0];
    if (
      result.rows.length !== 1 ||
      !r ||
      r.subaccount !== subaccount ||
      !Number.isSafeInteger(r.exchange_index) ||
      r.exchange_index !== 2 ||
      (phase !== 'stage' && phase !== 'reconcile' && !observationAllowed(r, now())) ||
      !r.account_id ||
      ref(request.ownerId, r.account_id) !== request.reference ||
      !valid(r.order_fingerprint) ||
      (phase !== 'stage' &&
        (!valid(r.intent_digest) ||
          !valid(r.public_fingerprint) ||
          r.public_fingerprint === r.order_fingerprint)) ||
      (fingerprint !== null && r.public_fingerprint !== fingerprint)
    )
      return null;
    const scope = Object.freeze({
      ownerId: request.ownerId,
      accountId: r.account_id,
      sessionDigest: session.digest,
      releaseSha,
      subaccount,
      exchangeIndex: r.exchange_index,
      orderFingerprint: r.order_fingerprint,
      ticker: request.ticker,
      issuerBinding,
    });
    const bound = {
      request,
      scope,
      row: r,
      phase,
      until: Math.min(deadline(r.expires_at), session.expires),
      sessionUntil: session.expires,
      signal,
    };
    return live(bound) ? bound : null;
  }
  async function unchanged(prior: Read, phase: Phase, signal = prior.signal) {
    if (!live(prior)) return false;
    const fresh = await read(prior.request, phase, prior.row.public_fingerprint, signal);
    if (
      !fresh ||
      !same(prior.scope, fresh.scope) ||
      !live(prior) ||
      fresh.sessionUntil !== prior.sessionUntil
    )
      return false;
    // A later expiry or different target must never revive an earlier receipt.
    const a = prior.row,
      b = fresh.row;
    return (
      a.public_fingerprint === b.public_fingerprint &&
      a.intent_digest === b.intent_digest &&
      a.review_digest === b.review_digest &&
      a.venue_key_ref === b.venue_key_ref &&
      a.target_digest === b.target_digest &&
      a.signal_class === b.signal_class &&
      a.parameter_hash === b.parameter_hash &&
      a.open_ms === b.open_ms &&
      a.close_ms === b.close_ms &&
      a.strike === b.strike &&
      a.side === b.side &&
      a.limit_ticks === b.limit_ticks &&
      a.contracts === b.contracts &&
      fresh.until >= prior.until
    );
  }
  function bind(owner: Bound) {
    const authMiddleware: RequestHandler = (req, res, next) =>
      owner.authMiddleware(req, res, (err?: unknown) => {
        if (err) return next(err);
        const subject = res.locals.strata?.subject;
        if (typeof subject !== 'string') {
          res.status(403).end();
          return;
        }
        requests.run({ owner: subject }, () => next());
      });
    // A fresh explicit owner action can recover a witnessed gap in the same
    // process, registration, target and login only. No retry on a spent claim.
    const recoverGap = async (subject: unknown, signal: AbortSignal) => {
      if (!pins.gapRecovery?.() || signal.aborted || typeof subject !== 'string') return null;
      const session = authenticatedArmSession(subject);
      const gap = gaps.get(session.digest);
      if (!gap || gap.sessionUntil !== session.expires || gap.until <= now()) return null;
      const review = await owner.resolveReconciliation(subject, gap.id, gap.ticker, signal);
      if (!review || review.publicFingerprint !== gap.fingerprint || review.revision !== gap.revision)
        return null;
      const snap = await read({ownerId:subject, reference:gap.id, ticker:gap.ticker},
        'probe_current', gap.fingerprint, signal);
      if (!snap || !same(snap.scope, review.scope) || snap.row.target_digest !== gap.target ||
          snap.scope.sessionDigest !== session.digest || snap.sessionUntil !== session.expires ||
          !live(snap) || gaps.get(session.digest) !== gap) return null;
      snap.until = Math.min(gap.until, snap.until);
      requests.getStore()!.snapshot = snap;
      const claim = recoveryClaim(pool,gap,subject,session.digest,releaseSha,issuerBinding,signal);
      return Object.freeze({
        ...review,
        withConnection:<T>(work:()=>Promise<T>)=>withProbeClient(pool,signal,work),
        admit: async () => {
          if (!pins.gapRecovery?.() || !live(snap) || !(await review.current()) || gaps.get(session.digest) !== gap ||
              !observationAllowed(snap.row,now()) || !live(snap)) return false;
          if (!(await claim.consume())) return false;
          if (!gaps.take(session.digest, gap)) return false;
          snap.until = Math.min(snap.until,claim.deadline());
          return live(snap);
        },
        current: async () => pins.gapRecovery?.() === true && live(snap) && await review.current() &&
          await unchanged(snap,'probe_current') && await claim.current() && live(snap),
      });
    };
    const verified: Bound & { recoverGap?: typeof recoverGap } = {
      ...owner,
      ...(pins.gapRecovery ? {recoverGap} : {}),
      authMiddleware,
      async consumeEnrollmentOwnerGrant(o, id, t, signal) {
        const snap = requests.getStore()?.snapshot;
        if (!snap || snap.phase !== 'enroll' || snap.request.ownerId !== o ||
            snap.request.reference !== id || snap.request.ticker !== t ||
            !live(snap) || !observationAllowed(snap.row, now())) return null;
        return owner.consumeEnrollmentOwnerGrant(o, id, t, signal);
      },
      async resolveReconciliation(o, id, t, signal) {
        const grant = await owner.resolveReconciliation(o, id, t, signal);
        if (!grant || typeof o !== 'string') return null;
        const snap = await read(
          { ownerId: o, reference: id, ticker: t },
          'reconcile',
          grant.publicFingerprint,
          signal,
        );
        if (!snap || !same(snap.scope, grant.scope) || !valid(snap.row.review_digest)) return null;
        requests.getStore()!.snapshot = snap;
        return Object.freeze({
          ...grant,
          current: async () => (await grant.current()) && (await unchanged(snap, 'reconcile')),
          rememberForPair: () => {
            if (live(snap))
              remember?.(snap.scope.sessionDigest, id, t, grant.revision, snap.until);
          },
        });
      },
      async resolveCurrentOwnerGrant(o, id, t, signal) {
        const grant = await owner.resolveCurrentOwnerGrant(o, id, t, signal);
        if (!grant || typeof o !== 'string') return null;
        const snap = await read(
          { ownerId: o, reference: id, ticker: t },
          'probe',
          grant.publicFingerprint,
          signal,
        );
        if (
          !snap ||
          !same(snap.scope, grant.scope) ||
          !valid(snap.row.target_digest) ||
          !valid(snap.row.review_digest)
        )
          return null;
        requests.getStore()!.snapshot = snap;
        let admitted = false;
        return Object.freeze({
          ...grant,
          noteBookGap: async () => {
            if (!pins.gapRecovery?.() || !admitted || !live(snap) || !valid(snap.row.target_digest) ||
                !(await grant.current()) || !(await unchanged(snap, 'probe_current')) || !live(snap)) return;
            const event = await recordGap(pool,{
              id, ticker:t, until:snap.until, sessionUntil:snap.sessionUntil,
              target:snap.row.target_digest, revision:grant.revision, fingerprint:grant.publicFingerprint,
            },o,snap.scope.sessionDigest,releaseSha,issuerBinding,signal);
            if (event && live(snap)) gaps.remember(snap.scope.sessionDigest,event);
          },
          admit: async () => {
            if (admitted || !live(snap) || !observationAllowed(snap.row, now()) || !(await grant.admit())) return false;
            admitted = true;
            return true;
          },
          current: async () =>
            admitted && (await grant.current()) && (await unchanged(snap, 'probe_current')),
        });
      },
    };
    return verified;
  }
  async function stageApprovedOwner(v: Readonly<Record<string, unknown>>, signal: AbortSignal) {
    const p = requestOf(v);
    if (!p) return null;
    const snap = await read(p, 'stage', null, signal);
    if (!snap) return null;
    requests.getStore()!.snapshot = snap;
    return { scope: snap.scope, current: () => unchanged(snap, 'stage') };
  }
  async function authorizeProviderOwnerIntent(v: Readonly<Record<string, unknown>>, signal: AbortSignal) {
    const p = requestOf(v);
    if (!p) return null;
    const snap = await read(p, 'enroll', null, signal);
    if (!snap) return null;
    const approval = Object.freeze({
      ...snap.scope,
      approved: true,
      requestReference: p.reference,
      expiresMs: snap.until,
      scopes: Object.freeze(['read']),
    });
    const ctx = requests.getStore()!;
    ctx.snapshot = snap;
    ctx.intent = approval;
    return approval;
  }
  async function checkPersistedProviderIntent(approval: unknown, p: unknown, signal: AbortSignal) {
    const ctx = requests.getStore(),
      s = ctx?.snapshot;
    return (
      !!s &&
      s.phase === 'enroll' &&
      ctx?.intent === approval &&
      record(p) &&
      same(s.scope, p.scope) &&
      p.id === s.request.reference &&
      p.fingerprint === s.row.public_fingerprint &&
      (await unchanged(s, 'post', signal))
    );
  }
  async function readIndependentlyReviewedAssociation(req: unknown, signal: AbortSignal) {
    const s = requests.getStore()?.snapshot;
    if (
      !s ||
      s.phase !== 'reconcile' ||
      !record(req) ||
      !same(s.scope, req.scope) ||
      req.requestReference !== s.request.reference ||
      req.publicFingerprint !== s.row.public_fingerprint ||
      !valid(s.row.review_digest) ||
      !s.row.venue_key_ref ||
      !(await unchanged(s, 'reconcile', signal))
    )
      return null;
    return Object.freeze({
      scope: s.scope,
      requestReference: s.request.reference,
      publicFingerprint: s.row.public_fingerprint,
      venueKeyRef: s.row.venue_key_ref,
      reviewDigest: s.row.review_digest,
    });
  }
  function isPrivateOwnerScopeCurrent(scope: unknown) {
    const s = requests.getStore()?.snapshot;
    return !!s && same(s.scope, scope) && live(s) && (s.phase !== 'probe_current' || pins.gapRecovery?.() === true);
  }
  function resolveTrustedExactTarget(t: string, index: number) {
    const s = requests.getStore()?.snapshot;
    if (!s || (s.phase !== 'probe' && !(pins.gapRecovery?.() && s.phase === 'probe_current')) || !live(s) || s.scope.ticker !== t || s.scope.exchangeIndex !== index)
      return null;
    const r = s.row,
      openMs = Number(r.open_ms),
      closeMs = Number(r.close_ms);
    if (
      !observationAllowed(r, now()) ||
      !Number.isSafeInteger(openMs) ||
      !Number.isSafeInteger(closeMs) ||
      closeMs - openMs !== 900000 ||
      closeMs <= now() ||
      !valid(r.target_digest) ||
      !r.strike ||
      !Number.isFinite(r.strike) ||
      r.strike <= 0 ||
      (r.side !== 'YES' && r.side !== 'NO') ||
      !r.limit_ticks ||
      !Number.isSafeInteger(r.limit_ticks) ||
      r.limit_ticks < 1 ||
      r.limit_ticks > 5300 ||
      !r.contracts ||
      !Number.isSafeInteger(r.contracts) ||
      r.contracts < 1
    )
      return null;
    return Object.freeze({
      ticker: t,
      exchangeIndex: index,
      openMs,
      closeMs,
      strike: r.strike,
      side: r.side,
      limitTicks: r.limit_ticks,
      contracts: r.contracts,
    });
  }
  return {
    bind,
    clearGaps: () => gaps.clear(),
    stageApprovedOwner,
    authorizeProviderOwnerIntent,
    checkPersistedProviderIntent,
    readIndependentlyReviewedAssociation,
    isPrivateOwnerScopeCurrent,
    resolveTrustedExactTarget,
  };
}
