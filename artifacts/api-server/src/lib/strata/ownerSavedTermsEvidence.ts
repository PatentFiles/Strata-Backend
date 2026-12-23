import { computeV13LiveMoneyPolicyHash } from "../v13MoneyPolicyCodec";
import { approvedFromRow } from "./approvedPolicyRow";
import { BUILD_PROVENANCE } from "../buildProvenance";
import { deployedGitSha } from "./deployedGitSha";
import { authenticatedArmSession, supabaseIssuer } from "./supabaseAuth";
import type { StrictPresetSelection } from "./strictPresetStake";

type Query = { query(sql: string, args?: unknown[]): Promise<{ rows: Record<string, unknown>[] }> };
const preset = "strata-cash-all-in-allocation-100pct-v1";
const refuse = (): never => { throw Error("owner_saved_terms_unverified"); };

// SAVE evidence only. Never issue, stage or restore a permission. The only
// opted-in scope is the exact preset supported by the revision inspector.
// Capture before awaiting anything. The owner and request remain live until
// the last synchronous check before COMMIT. Neither is taken from the body.
export function beginOwnerSavedTerms(
  owner: string, account: string, cents: number, previous: number | null,
  selection: StrictPresetSelection | undefined,
) {
  const pin = process.env.STRATA_OWNER_SAVED_TERMS_SHA;
  if (pin === undefined || selection?.presetId !== preset) return null;
  if (process.env.NODE_ENV !== 'test' || process.env.STRATA_OFFLINE_ORDERS_DISABLED !== 'true' ||
      process.env.RAILWAY_SERVICE_ID || process.env.V13_PRODUCTION_EXECUTION_ENABLED !== 'false' ||
      process.env.SUPABASE_URL !== 'https://synthetic.invalid') return refuse();
  const build = BUILD_PROVENANCE;
  const origin = process.env.SUPABASE_URL;
  if (!build || build.provenance !== "git-at-build" || build.dirty !== false ||
      !/^[0-9a-f]{40}$/.test(pin) || build.revision !== pin || deployedGitSha() !== pin ||
      !/^[0-9a-f]{40}$/.test(build.tree ?? "") || !/^[0-9a-f]{64}$/.test(build.sourceSha256) ||
      !origin || !/^https:\/\/[a-z0-9.-]+\/?$/.test(origin) ||
      previous === null || !Number.isSafeInteger(previous) || previous < 1 ||
      selection.presetRevision !== 1 || selection.capitalBudgetCents !== cents) return refuse();
  const session = authenticatedArmSession(owner);
  const stillCurrent = () => {
    const now = authenticatedArmSession(owner);
    if (now.digest !== session.digest || now.expires !== session.expires ||
        deployedGitSha() !== pin || process.env.STRATA_OWNER_SAVED_TERMS_SHA !== pin ||
        process.env.SUPABASE_URL !== origin) refuse();
  };
  return async (
    tx: Query, policy: string, hash: string | null, revision: number | null,
    invalidation: string, auditDigest: string, auditJson: string, confirmed: boolean,
  ) => {
    stillCurrent();
    if (!confirmed || !hash || revision !== previous + 1) return refuse();
    const proof = await tx.query(`SELECT fixture_guard.capture($1,$2,$3,$4,$5,$6,$7,$8,$9,
      $10,$11,$12,$13,$14,$15,$16) AS fact`,
      [account, owner, cents, revision, preset, policy, hash, invalidation, auditDigest, pin,
       supabaseIssuer(origin), build.tree, build.sourceSha256, session.digest, session.expires, auditJson]);
    const fact = proof.rows[0]?.fact as Record<string, unknown> | null;
    if (proof.rows.length !== 1 || !fact || fact.matched !== true ||
        fact.execution_authority !== false || typeof fact.nonce !== 'string') return refuse();
    // Original transaction has the policy lock. API access never includes custody.
    const checked = await tx.query(`SELECT * FROM public.v13_live_money_policy
      WHERE execution_account_id=$1 AND id=$2 AND state='APPROVED' AND policy_hash=$3`,
      [account, policy, hash]);
    if (checked.rows.length !== 1) return refuse();
    const stored = approvedFromRow(checked.rows[0]!);
    if (!stored || stored.policyHash !== hash || computeV13LiveMoneyPolicyHash(stored) !== hash) return refuse();
    stillCurrent();
  };
}
