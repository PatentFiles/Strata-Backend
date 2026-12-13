// No implicit upgrade. The two signed decisions are distinct from the short
// observation lease. Both are rechecked on the exact release on each use.
export const MODEL_UNTIL_REVOKED="I_INDEPENDENTLY_ATTEST_THIS_EXACT_KXBTC15M_FEE_MODEL_UNTIL_REVOKED_OR_SCOPE_CHANGES_V2";
export const OWNER_UNTIL_REVOKED="I_AUTHORIZE_THIS_REVIEWED_KXBTC15M_FEE_POLICY_UNTIL_REVOKED_OR_SCOPE_CHANGES_V2";
export const reviewedScopePinned=(sha:string)=>/^[0-9a-f]{40}$/.test(sha)&&
  process.env.STRATA_REVIEWED_API_STANDING_SHA===sha;

// Aliases d, m are the locked delegation and reviewed model in both queries.
// to_jsonb allows a V1-only database to keep operating before the opt-in DDL.
export function reviewedTermsSql(enabled:"$8" | "$9"){
 return `((
   d.confirmation='I_AUTHORIZE_MY_ACCOUNT_FOR_STANDING_KXBTC15M_FEE_MODEL_V1'
   AND isfinite(d.valid_until) AND isfinite(m.valid_until)
   AND d.valid_until>d.granted_at AND d.valid_until<=d.granted_at+interval '30 days'
   AND m.valid_until>m.signed_at AND m.valid_until<=m.signed_at+interval '30 days'
 ) OR (
   ${enabled}::boolean AND d.confirmation='${OWNER_UNTIL_REVOKED}'
   AND to_jsonb(m)->>'standing_confirmation'='${MODEL_UNTIL_REVOKED}'
   AND d.valid_until='infinity'::timestamptz AND m.valid_until='infinity'::timestamptz
   AND isfinite(d.granted_at) AND isfinite(m.signed_at)
   AND d.granted_at<=clock_timestamp() AND m.signed_at<=d.granted_at
 ))`;
}
