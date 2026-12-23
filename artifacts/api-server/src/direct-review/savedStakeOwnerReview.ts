import { V13_CHAMPION_PARAMETER_SET, V13_CHAMPION_PARAMETER_HASH, V13_ENTRY_POLICY_VERSION } from '@workspace/v13-strategy';
import { authenticatedArmSession } from '../lib/strata/supabaseAuth';
import { approvedFromRow } from '../lib/strata/approvedPolicyRow';
import { computeV13LiveMoneyPolicyHash } from '../lib/v13MoneyPolicyCodec';
import { digest } from '../lib/v13-production/types';
import { isAccount, isDigest, isUser } from '../lib/strata/directRoundingReviewEvidence';

type Data = Record<string, unknown>;
type Release = Readonly<{
  custodyId: string;
  binding: Readonly<{
    mode: string;
    authIssuer: string;
    issuerRevision: string;
    issuerSourceDigest: string;
  }>;
  tree: string;
  backendDigest: string;
}>;
const sha = /^[0-9a-f]{40}$/;
const factOnly = 'VERIFY_SAVED_TERMS_ONLY_V1';
const refuse = (): never => { throw Error('saved_stake_review_refused'); };
const row = (x: unknown): x is Data =>
  !!x && typeof x === 'object' && !Array.isArray(x) &&
  (Object.getPrototypeOf(x) === Object.prototype || Object.getPrototypeOf(x) === null);
const exact = (r: Data, names: string[]) =>
  Object.keys(r).length === names.length && names.every(k => Object.hasOwn(r,k));
const positive = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n > 0;

// Only the issuer's own AAL2 request may reach this adapter. It accepts no browser
// identity, permissions, session digests, policy rows, deadlines or release pins.
// The caller owns a restricted SERIALIZABLE transaction: roll back on any throw,
// check liveness at COMMIT and never advertise a confirmed result until COMMIT.
// A missing acknowledgement is indeterminate and must never be retried here.
// No live route or permission is installed by this module.
export async function reviewSavedStake(
  owner: string,
  action: 'preview' | 'confirm',
  body: unknown,
  scope: Release,
  lockedRead: (values: unknown[]) => Promise<unknown>,
) {
  const confirm = action === 'confirm';
  if ((!confirm && action !== 'preview') || !isUser(owner) || !row(body) ||
      !exact(body, confirm ? ['accountId','revision','cents','previewDigest','confirmation'] :
        ['accountId','revision']) || !isAccount(body.accountId) || !positive(body.revision) ||
      (confirm && (body.confirmation !== factOnly || !isDigest(body.previewDigest) || !positive(body.cents))))
    return refuse();
  const {accountId,revision,cents,previewDigest} = body;
  const {binding,custodyId,tree,backendDigest} = scope;
  if (!isUser(custodyId) || binding.mode !== 'OWNER_ONLY' ||
      !/^https:\/\/[a-z0-9.-]+\/auth\/v1$/.test(binding.authIssuer) ||
      !sha.test(binding.issuerRevision) || !isDigest(binding.issuerSourceDigest) ||
      !sha.test(tree) || !isDigest(backendDigest)) return refuse();
  const service = JSON.stringify(binding);
  const current = authenticatedArmSession(owner);
  const checkCurrent = (deadline: number) => {
    const again = authenticatedArmSession(owner);
    if (again.digest !== current.digest || again.expires !== current.expires ||
        Date.now() >= deadline || deadline > current.expires || scope.custodyId !== custodyId ||
        scope.tree !== tree || scope.backendDigest !== backendDigest ||
        JSON.stringify(scope.binding) !== service) return refuse();
  };
  checkCurrent(current.expires);
  const r = await lockedRead([owner,accountId,revision,current.digest,current.expires,
    custodyId,binding.issuerRevision,tree,backendDigest,service,confirm ? previewDigest : null]);
  if (!row(r) || r.execution_authority !== false || r.recorded !== confirm ||
      r.revision !== revision || !positive(r.deadline) || !positive(r.cents) ||
      r.cents < 500 || r.cents > 4500 || !isDigest(r.digest) ||
      (confirm && (r.digest !== previewDigest || r.cents !== cents)) ||
      !row(r.audit) || !row(r.policy) || !isDigest(r.auditDigest)) return refuse();
  const policy = approvedFromRow(r.policy);
  const a = r.audit;
  if (r.policy.state !== 'APPROVED' || r.policy.execution_account_id !== accountId ||
      !policy || !policy.id || !policy.approvedAt || policy.createdBy !== owner ||
      policy.approvedBy !== owner || policy.approvedAt.getTime() > Date.now() || !isDigest(policy.policyHash) ||
      policy.strategyParameterSetId !== V13_CHAMPION_PARAMETER_SET.id ||
      policy.strategyParameterHash !== V13_CHAMPION_PARAMETER_HASH ||
      policy.entryPolicyVersion !== V13_ENTRY_POLICY_VERSION ||
      policy.championSelectedBy !== owner || !isDigest(policy.championSelectionEvidenceHash) ||
      !policy.championSelectedAt || policy.championSelectedAt.getTime() > Date.now() ||
      !policy.championSelectionReviewId ||
      computeV13LiveMoneyPolicyHash(policy) !== policy.policyHash ||
      policy.capitalLimitCents !== r.cents || policy.maxEntryStakeCents !== r.cents ||
      policy.maxEntryAllInCents !== r.cents || policy.maxOpenPositions !== 1 ||
      policy.entryTimeInForce !== 'IOC' || !policy.requireFullDepth ||
      !exact(a,['ownerId','accountId','stakeCents','policyId','priorApprovalsRevoked','reason']) ||
      a.ownerId !== owner || a.accountId !== accountId || a.stakeCents !== r.cents ||
      a.policyId !== policy.id || !Number.isSafeInteger(a.priorApprovalsRevoked) ||
      Number(a.priorApprovalsRevoked) < 0 ||
      a.reason !== 'stake_or_risk_envelope_changed_requires_requalification' ||
      digest(a) !== r.auditDigest) return refuse();
  checkCurrent(r.deadline);
  return Object.freeze({
    accountId, revision, cents: r.cents, previewDigest: r.digest, validBeforeMs: r.deadline,
    releaseSha: binding.issuerRevision, reviewRecorded: confirm, executionAuthority:'NONE',
    releaseAuthorized:false, tradingAuthorized:false,
  } as const);
}
