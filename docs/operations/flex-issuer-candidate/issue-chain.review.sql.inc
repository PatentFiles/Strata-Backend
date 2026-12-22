-- Review fragment only. Not a function, migration, or issuer. Do not install.
-- Additional restrictions on the pinned issue-gate-body.sql locked SELECT.
-- Keep every original predicate and lock. p_reviewed_custody must come from
-- the service's verified IssuerScope.custodyId, never from a request body.
-- This input is absent from the current six-argument signature.
AND st.owner_session_digest=p_session
AND t.owner_session_digest=b.owner_session_digest
AND st.custody_id=cust.id
AND cust.id=p_reviewed_custody
AND st.control_epoch=t.control_epoch
AND t.control_epoch=r.control_epoch-1
AND st.transition_xid=t.transition_xid
AND st.previous_policy_id=t.prior_policy_id
AND st.previous_policy_hash=t.prior_policy_hash
AND p.supersedes_policy_id=t.prior_policy_id
AND m.release_commit_sha=p_release
AND t.cash_evidence_digest=acct.evidence_digest
AND acct.cash_micros>=t.stake_cents::bigint*10000
AND cust.financial_account_id=acct.kalshi_connection_id
AND w.financial_account_id=cust.financial_account_id
AND w.provider_connection_id=cust.provider_connection_id
AND w.credential_fingerprint=cust.execution_fingerprint
AND cust.execution_fingerprint=a.key_fingerprint
AND cust.configured_at<=st.accepted_at
AND st.accepted_at<=t.confirmed_at
AND t.confirmed_at<=r.created_at

-- Post-lock review only. These aliases stand for fields projected by the
-- preceding SELECT INTO STRICT ... FOR SHARE under the existing account lock.
-- Require finite/non-null values before LEAST (Postgres ignores NULL).
-- Recheck the same expiry inside START/claim and at any receipt commit.
IF r.expires_at IS NULL OR NOT isfinite(r.expires_at)
 OR cust.valid_until IS NULL OR NOT isfinite(cust.valid_until)
 OR p_expiry IS NULL OR acct.reconciled_at IS NULL OR NOT isfinite(acct.reconciled_at)
 OR r.created_at IS NULL OR NOT isfinite(r.created_at)
 OR NOT isfinite(cust.configured_at) OR NOT isfinite(st.accepted_at) OR NOT isfinite(t.confirmed_at)
THEN RETURN NULL; END IF;
checked_at:=clock_timestamp();
start_by:=least(r.expires_at,cust.valid_until,to_timestamp(p_expiry/1000.0),acct.reconciled_at+interval '5 seconds');
IF checked_at<acct.reconciled_at OR checked_at<r.created_at OR checked_at>=start_by THEN RETURN NULL; END IF;
-- Never substitute r.expires_at for start_by. This fragment performs no write.
