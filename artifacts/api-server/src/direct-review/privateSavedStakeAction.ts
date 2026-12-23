import type { RequestHandler } from 'express';
import type { JWTVerifyGetKey } from 'jose';
import { createStrataAccess, authenticatedArmSession, verifySupabaseAccessToken } from '../lib/strata/supabaseAuth';
import { isAccount } from '../lib/strata/directRoundingReviewEvidence';
import { inspectSavedStakeTransaction, type SavedStakeReviewPort } from './savedStakeReviewTransaction';

type Scope = Parameters<typeof inspectSavedStakeTransaction>[1];
type Amendment = Readonly<{
  accountId: string; expectedRevision: number; cents: number;
  confirmation: 'I_APPROVE_MY_OWN_STAKE_RISK_POLICY_REVISION';
  presetId: 'strata-cash-all-in-allocation-100pct-v1'; presetRevision: 1;
  capitalBudgetCents: number;
}>;
type OriginalSave = (owner: string, request: Amendment) =>
  Promise<{ok: false} | {ok: true; stakeRevision: number; unchanged?: true}>;
type Port = {action: 'save'; save: OriginalSave} |
  {action: 'preview'|'confirm'; issuer: SavedStakeReviewPort};
const closed = { executionAuthority:'NONE', releaseAuthorized:false, tradingAuthorized:false } as const;
function exactAmendment(value: unknown): value is Amendment {
  if (!value || typeof value !== 'object' || Object.getPrototypeOf(value) !== Object.prototype) return false;
  const r = value as Record<string,unknown>;
  return Object.keys(r).sort().join(',') ===
    'accountId,capitalBudgetCents,cents,confirmation,expectedRevision,presetId,presetRevision' &&
    isAccount(r.accountId) && typeof r.expectedRevision === 'number' &&
    Number.isSafeInteger(r.expectedRevision) && r.expectedRevision > 0 && r.expectedRevision < 2147483646 &&
    typeof r.cents === 'number' && Number.isSafeInteger(r.cents) && r.cents >= 500 && r.cents <= 4500 &&
    r.confirmation === 'I_APPROVE_MY_OWN_STAKE_RISK_POLICY_REVISION' &&
    r.presetId === 'strata-cash-all-in-allocation-100pct-v1' &&
    r.presetRevision === 1 && r.capitalBudgetCents === r.cents;
}

// Unmounted on managed builds. Bind each action to ONE scoped server capability.
// No forwarded sessions, database handles from the API, or implicit SAVE on review.
// A caller may only review a freshly saved revision from this same AAL2 session.
export function privateSavedStakeAction(scope: Scope, keys: JWTVerifyGetKey, port: Port): RequestHandler[] {
  const issuer = scope.binding.authIssuer;
  if (!/^https:\/\/[a-z0-9.-]+\/auth\/v1$/.test(issuer) || scope.binding.mode !== 'OWNER_ONLY')
    throw Error('invalid_saved_terms_scope');
  const origin = new URL(issuer).origin;
  const path = '/rounding/direct/owner/saved-terms/' + port.action;
  const access = createStrataAccess({
    verifyToken: token => verifySupabaseAccessToken(token, {supabaseUrl:origin,keys}),
    roleOf: async () => null, // self only. There is no administrator or role override.
  });
  const boundary: RequestHandler = (req,res,next) => {
    res.set('Cache-Control','private, no-store');
    const host = req.get('host') ?? '';
    if (req.method !== 'POST' || req.originalUrl !== path || !req.is('application/json') ||
        req.socket.remoteAddress !== '127.0.0.1' || !/^127\.0\.0\.1:\d{1,5}$/.test(host) ||
        req.get('origin') !== 'http://'+host || req.get('forwarded') !== undefined ||
        req.get('x-forwarded-for') !== undefined || req.headersDistinct.authorization?.length !== 1 ||
        req.headersDistinct.host?.length !== 1 || req.headersDistinct.origin?.length !== 1) {
      res.status(403).json({ok:false,...closed});
      return;
    }
    next();
  };
  const processAction: RequestHandler = async (req,res) => {
    let unresolved = false;
    try {
      const owner = res.locals.strata.subject;
      const before = authenticatedArmSession(owner);
      if (scope.binding.authIssuer !== issuer || scope.binding.mode !== 'OWNER_ONLY') throw Error();
      if (port.action === 'save') {
        if (!exactAmendment(req.body)) throw Error();
        const input = Object.freeze({...req.body}) as Amendment;
        unresolved = true;
        const r = await port.save(owner,input);
        const after = authenticatedArmSession(owner);
        if (before.digest !== after.digest || before.expires !== after.expires) throw Error();
        if (!r.ok || r.unchanged || r.stakeRevision !== input.expectedRevision + 1) throw Error();
        res.json({ok:true,revision:r.stakeRevision,cents:input.cents,reviewRecorded:false,...closed});
        return;
      }
      const result = await inspectSavedStakeTransaction(port.issuer,scope,owner,port.action,req.body);
      res.json({ok:true,...result,...closed});
    } catch (error) {
      if (res.headersSent || res.destroyed) return;
      const unknown = unresolved || (error instanceof Error && error.message === 'review_outcome_unknown_no_retry');
      res.status(unknown ? 503 : 403).json({ok:false,reason:unknown ? 'read_back_before_retry' : 'refused',...closed});
    }
  };
  return [boundary, access.requireUser, processAction];
}
