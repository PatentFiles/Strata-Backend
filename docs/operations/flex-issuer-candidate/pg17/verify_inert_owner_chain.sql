-- Disposable PG17 single-user check only. No service grants, DML or network.
-- All relation references are session-local. This is not an issuing function.
CREATE FUNCTION pg_temp.verify_inert_owner_chain(
 p_owner uuid, p_request uuid, p_session text, p_expiry bigint, p_release text,
 p_binding jsonb, p_reviewed_custody uuid, p_committed_revision bigint
) RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER VOLATILE
SET search_path=pg_catalog SET row_security=on AS $review$
DECLARE a record; x record; checked_at timestamptz; start_by timestamptz;
 denied constant jsonb:='{"matched":false,"execution_authority":false,"permission_recorded":false}';
BEGIN
 IF session_user<>'inert_stake_probe' OR current_user<>session_user OR
    current_database()<>'postgres' OR current_setting('server_version_num')::int/10000<>17 OR
    current_setting('listen_addresses')<>'' OR current_setting('unix_socket_directories')<>'' OR
    inet_server_addr() IS NOT NULL OR inet_client_addr() IS NOT NULL OR
    current_setting('session_replication_role')<>'origin' OR
    current_setting('transaction_isolation')<>'read committed' OR
    p_owner IS NULL OR p_request IS NULL OR p_reviewed_custody IS NULL OR
    p_committed_revision IS NULL OR p_committed_revision NOT BETWEEN 2 AND 2147483647 OR
    p_session IS NULL OR p_session !~ '^[a-f0-9]{64}$' OR
    p_release IS NULL OR p_release !~ '^[a-f0-9]{40}$' OR
    p_binding->>'issuerRevision' IS DISTINCT FROM p_release OR
    p_binding->>'mode' IS DISTINCT FROM 'OWNER_ONLY' OR
    p_expiry IS NULL OR p_expiry NOT BETWEEN 1 AND 253402300799999 OR
    p_expiry<=extract(epoch from clock_timestamp())*1000 THEN RETURN denied; END IF;
 SELECT acct.id,acct.owner_control_epoch,acct.policy_id,acct.fee_artifact_digest,
        acct.evidence_digest,acct.key_fingerprint
  INTO STRICT a
 FROM pg_temp.v13_production_account acct
 WHERE acct.owner_user_id=p_owner AND acct.subaccount=1 AND acct.exchange_index=2
   AND acct.commissioned AND acct.cash_precision_verified AND acct.execution_enabled
   AND NOT acct.kill_switch AND acct.blocked_reason IS NULL AND acct.reserved_micros=0
   AND acct.evidence_digest ~ '^[a-f0-9]{64}$'
   AND acct.reconciled_at<=clock_timestamp() AND acct.reconciled_at>clock_timestamp()-interval '5 seconds'
   AND EXISTS(SELECT 1 FROM pg_temp.strata_owner_arm_attempt ra
       WHERE ra.request_id=p_request AND ra.owner_user_id=p_owner AND ra.execution_account_id=acct.id)
 FOR UPDATE;
 SELECT r.expires_at,cust.valid_until,acct.reconciled_at,r.created_at,cust.configured_at,
        st.accepted_at,t.confirmed_at,s.revision,t.stake_cents
 INTO STRICT x
 FROM pg_temp.v13_production_account acct
 JOIN pg_temp.v13_live_money_policy p ON p.id=acct.policy_id AND p.execution_account_id=acct.id
 JOIN pg_temp.strata_configured_stake s ON s.execution_account_id=acct.id
 JOIN pg_temp.strata_owner_arm_attempt r ON r.execution_account_id=acct.id AND r.owner_user_id=acct.owner_user_id
 JOIN pg_temp.strata_champion_flex_ready_v3 b ON b.request_id=r.request_id
 JOIN pg_temp.strata_champion_flex_transition_v3 t ON t.nonce=b.saved_receipt_id
 JOIN pg_temp.strata_champion_flex_staged_receipt_v3 st ON st.nonce=t.nonce
 JOIN pg_temp.strata_durable_owner_fee_model m ON m.model_id=t.next_fee_model_id
 JOIN pg_temp.strata_durable_owner_fee_state f ON f.model_id=m.model_id
 JOIN pg_temp.strata_durable_owner_fee_state prior ON prior.model_id=t.prior_fee_model_id
 JOIN pg_temp.kalshi_account_worker_lease w ON w.execution_account_id=acct.id AND w.owner_user_id=acct.owner_user_id
 JOIN pg_temp.strata_direct_review_custody_v1 cust ON cust.account_id=acct.id AND cust.owner_user_id=acct.owner_user_id
 WHERE acct.id=a.id AND acct.owner_user_id=p_owner
   AND r.request_id=p_request AND r.state='READY' AND r.release_commit_sha=p_release
   AND r.control_epoch=a.owner_control_epoch AND r.final_policy_hash=p.policy_hash
   AND r.final_fee_digest=a.fee_artifact_digest AND r.final_key_fingerprint=a.key_fingerprint
   AND b.account_id=a.id AND b.owner_id=p_owner AND b.control_epoch=r.control_epoch AND b.release_sha=p_release
   AND b.owner_session_digest=p_session AND b.execution_authority IS FALSE AND b.policy_hash=p.policy_hash
   AND b.fee_digest=r.final_fee_digest AND b.fee_model_id=m.model_id
   AND b.stake_cents=r.final_stake_cents AND b.stake_cents=t.stake_cents AND b.stake_revision=s.revision
   AND t.owner_id=p_owner AND t.account_id=a.id AND t.release_sha=p_release AND t.execution_authority IS FALSE
   AND t.next_policy_id=p.id AND t.next_policy_hash=p.policy_hash AND s.revision=t.prior_stake_revision+1
   AND st.execution_authority IS FALSE AND st.owner_user_id=p_owner AND st.execution_account_id=a.id
   AND st.release_sha=p_release AND st.stake_cents=t.stake_cents AND st.configured_stake_revision=t.prior_stake_revision
   AND st.owner_session_digest=t.owner_session_digest AND st.fee_artifact_digest=t.fee_digest
   AND t.transition_xid IS DISTINCT FROM pg_current_xact_id_if_assigned()
   AND p.id LIKE 'class-flex-v3-'||p_release||'-%'
   AND p.state='APPROVED' AND p.entry_limit_source='DIRECT_CHAMPION_FLEX_ALL_IN_V1' AND p.require_full_depth
   AND p.max_open_positions=1 AND p.max_entry_stake_cents=t.stake_cents AND p.max_entry_all_in_cents=t.stake_cents
   AND s.configured_stake_cents=t.stake_cents
   AND acct.owner_held_policy=jsonb_build_object('name','HOLD_TO_SETTLEMENT_V1','ownerId',p_owner,
        'accountId',a.id,'policyId',p.id,'policyHash',p.policy_hash)
   AND p.fee_source_url='strata-durable-owner-fee://'||m.model_id::text
   AND m.owner_user_id=p_owner AND m.execution_account_id=a.id AND m.approved_policy_hash=p.policy_hash
   AND m.official_source_digest=t.fee_digest AND m.official_source_digest=a.fee_artifact_digest
   AND m.policy_version=p.fee_policy_version AND m.formula_version=p.fee_formula_version
   AND m.source_kind='OWNER_ATTESTED_HISTORICAL_BASELINE'
   AND NOT f.entry_revoked AND NOT f.known_publication_change AND f.monitor_state<>'changed' AND prior.entry_revoked
   AND w.state='released' AND NOT w.arm_requested AND NOT w.account_kill
   AND cust.service_binding=p_binding AND cust.revoked_at IS NULL AND cust.valid_until>clock_timestamp()
   AND acct.evidence_digest=a.evidence_digest AND acct.reconciled_at<=clock_timestamp()
   AND acct.reconciled_at>clock_timestamp()-interval '5 seconds' AND r.expires_at>clock_timestamp()
   AND p_expiry > extract(epoch from clock_timestamp())*1000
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
 AND s.revision=p_committed_revision AND s.xmin=t.transition_xid::xid
 AND t.transition_xid<pg_current_xact_id()
 AND r.xmin<>pg_current_xact_id()::xid AND b.xmin<>pg_current_xact_id()::xid
 AND p.entry_time_in_force='IOC' AND p.capital_limit_cents>=t.stake_cents
 AND t.stake_cents BETWEEN 500 AND 4500 AND w.fencing_token>0
 AND NOT EXISTS(SELECT FROM pg_temp.strata_champion_flex_active_run_v3 g
       WHERE g.request_id=p_request OR g.saved_receipt_id=t.nonce)
 FOR SHARE OF p,s,r,b,t,st,m,f,prior,w,cust;
 -- All clock tests run again after the final row lock.
IF x.expires_at IS NULL OR NOT isfinite(x.expires_at)
 OR x.valid_until IS NULL OR NOT isfinite(x.valid_until)
 OR p_expiry IS NULL OR x.reconciled_at IS NULL OR NOT isfinite(x.reconciled_at)
 OR x.created_at IS NULL OR NOT isfinite(x.created_at)
 OR NOT isfinite(x.configured_at) OR NOT isfinite(x.accepted_at) OR NOT isfinite(x.confirmed_at)
THEN RETURN denied; END IF;
checked_at:=clock_timestamp();
start_by:=least(x.expires_at,x.valid_until,to_timestamp(p_expiry/1000.0),x.reconciled_at+interval '5 seconds');
IF checked_at<x.reconciled_at OR checked_at<x.created_at OR checked_at>=start_by THEN RETURN denied; END IF;
 RETURN jsonb_build_object('matched',true,'execution_authority',false,'permission_recorded',false,
      'stake_cents',x.stake_cents,'revision',x.revision,'expires_at',start_by);
EXCEPTION WHEN no_data_found OR too_many_rows THEN RETURN denied;
END
$review$;
REVOKE ALL ON FUNCTION pg_temp.verify_inert_owner_chain(uuid,uuid,text,bigint,text,jsonb,uuid,bigint) FROM PUBLIC;
