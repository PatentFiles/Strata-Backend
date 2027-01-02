-- Local synthetic PG17 SELECT only. No objects, role changes, writes or live relations.
-- The adjacent predicate is projected with CTE aliases, simulated visibility and typed arguments.
-- Expected: 71 cases, 5 matches, empty failures, true. No rebind or trading authority.
WITH outcomes AS MATERIALIZED (
 SELECT t.*,answer.* FROM (VALUES
  ('two_renewals',true),
  ('rebuild_unused',true),
  ('overlap',false),
  ('wrong_key',false),
  ('wrong_parent',false),
  ('wrong_final_epoch',false),
  ('wrong_saved_terms',false),
  ('missing_ready',false),
  ('short_signature',false),
  ('late',false),
  ('missing_consumption',false),
  ('resigned_wrong_terms',false),
  ('missing_predecessor',false),
  ('wrong_predecessor',false),
  ('third_orphan',false),
  ('prior_revocation',false),
  ('revocation',false),
  ('rebuild_used',false),
  ('rebuild_repeat_sha',false),
  ('rebuild_extra_envelope',false),
  ('audit_use',false),
  ('later_decision',false),
  ('later_arm',false),
  ('inflight',false),
  ('wrong_decision',false),
  ('deadline_changed',false),
  ('partial_visibility',false),
  ('request_fork',false),
  ('claimed_fork',false),
  ('complete_fork',false),
  ('pending_prepare',false),
  ('empty_prior',false),
  ('prior_wrong_model',false),
  ('one_decision_legacy',false),
  ('prior_policy_drift',false),
  ('stale_authority',false),
  ('older_pending_arm',false),
  ('incomplete_flat',false),
  ('reverified',false),
  ('key_revoked',false),
  ('topup',false),
  ('withdrawal',false),
  ('allocation',false),
  ('transfer',false),
  ('maintenance',false),
  ('direction',false),
  ('same_slot',false),
  ('retired_slot',false),
  ('extend',false),
  ('target_replay',false),
  ('source_replay',false),
  ('old_digest',false),
  ('wrong_prior_digest',false),
  ('changed_revision',false),
  ('changed_fence',false),
  ('exec_drift',false),
  ('verify_drift',false),
  ('wrong_anchor',false),
  ('wrong_target',false),
  ('wrong_source',false),
  ('wrong_route',false),
  ('new_digest',false),
  ('timeout_one',true),
  ('timeout_mixed',true),
  ('rebuild_timeouts',true),
  ('timeout_invalid_observation',false),
  ('timeout_bad_scope',false),
  ('timeout_overlap',false),
  ('timeout_not_dead',false),
  ('timeout_claimed',false),
  ('timeout_missing_ready',false)
 ) AS t(label,expected)
 CROSS JOIN LATERAL (
 WITH fx_basis AS MATERIALIZED (
SELECT
 '00000000-0000-4000-8000-000000000101'::uuid AS subject,
 'strata-account-'||repeat('a',24) AS account,
 '00000000-0000-4000-8000-000000000102'::uuid AS financial,
 '00000000-0000-4000-8000-000000000103'::uuid AS provider,
 date_trunc('seconds',statement_timestamp())-interval '1 hour' AS anchor,
 repeat('a',64) AS policy,repeat('d',64) AS execution,repeat('e',64) AS verification,
 repeat('f',64) AS fee,'DIRECT_CHAMPION_IOC_V2:SCOUT=520000:CONFIRM=530000:NATIVE_ZERO=1' AS version
),
fx_strata_direct_review_custody_v1 AS MATERIALIZED (
SELECT i,('00000000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid AS id,
 account AS account_id,subject AS owner_user_id,financial AS financial_account_id,
 provider AS provider_connection_id,execution AS execution_fingerprint,CASE WHEN t.label='wrong_key' AND i=2 THEN repeat('9',64) ELSE verification END AS verification_fingerprint,
 jsonb_build_object('mode','OWNER_ONLY','issuerRevision',repeat(CASE WHEN i=4 AND t.label='rebuild_repeat_sha' THEN '3' ELSE i::text END,40),'issuerSourceDigest',repeat(i::text,64),
 'documentationPolicyDigest',repeat('4',64),'diagnostic',jsonb_build_object('receiptDigest',repeat('5',64))) AS service_binding,
 anchor+(CASE WHEN i=4 THEN 3300 ELSE i*1000 END)*interval '1 second' AS configured_at,
 anchor+(CASE WHEN i>=3 THEN 4500 ELSE i*1000+500 END)*interval '1 second' AS valid_until,
 CASE WHEN i<3 THEN anchor+(i+1)*interval '1000 seconds' + CASE WHEN i=2 AND t.label='overlap' THEN interval '1 microsecond' ELSE interval '0' END
      WHEN i=3 AND left(t.label,8)='rebuild_' THEN anchor+interval '3300 seconds' END AS revoked_at
 FROM fx_basis CROSS JOIN generate_series(1,CASE WHEN left(t.label,8)='rebuild_' THEN 4 ELSE 3 END) AS n(i)
),
base_request AS MATERIALIZED (
SELECT d.i,('00000000-0000-4000-8000-'||lpad((d.i+10)::text,12,'0'))::uuid AS nonce,
 ('00000000-0000-4000-8000-'||lpad((d.i+20)::text,12,'0'))::uuid AS deployment,
 '302a300506032b6570032100'||repeat(d.i::text,64) AS spki,repeat(d.i::text,64) AS plan,
 repeat((d.i+1)::text,64) AS scope,d.service_binding->>'issuerRevision' AS revision,
 CASE WHEN t.label='wrong_parent' AND d.i=3 THEN d.id ELSE s.id END AS old_id,d.id AS next_id,d.valid_until,d.account_id AS account,d.owner_user_id AS owner_id,
 (extract(epoch FROM d.configured_at)*1000)::bigint-1500 AS created_ms,(CASE WHEN t.label='wrong_final_epoch' AND d.i=3 THEN 12 ELSE 8+d.i END)::bigint AS epoch,
 repeat('a',64) AS policy,4::bigint AS stake_revision,(CASE WHEN d.i=2 AND t.label='wrong_saved_terms' THEN 500 ELSE 2000 END)::bigint AS stake_cents
 FROM fx_strata_direct_review_custody_v1 d JOIN fx_strata_direct_review_custody_v1 s ON d.i=s.i+1 WHERE d.i<=3 OR t.label='rebuild_extra_envelope'
),
fx_stopped_signer_request_v1 AS MATERIALIZED (
 SELECT * FROM base_request
 UNION ALL SELECT 6,'00000000-0000-4000-8000-000000000061'::uuid,'00000000-0000-4000-8000-000000000062'::uuid,
 '302a300506032b6570032100'||repeat('a',64),repeat('b',64),repeat('c',64),repeat('d',40),old_id,
 '00000000-0000-4000-8000-000000000063'::uuid,valid_until,account,owner_id,created_ms,epoch,policy,stake_revision,stake_cents
 FROM base_request WHERE i=2 AND t.label IN ('request_fork','claimed_fork','complete_fork')
 UNION ALL SELECT j,('00000000-0000-4000-8000-'||lpad((j+100)::text,12,'0'))::uuid,
 ('00000000-0000-4000-8000-'||lpad((j+200)::text,12,'0'))::uuid,
 '302a300506032b6570032100'||repeat(j::text,64),repeat(j::text,64),
 CASE WHEN t.label='timeout_bad_scope' AND j=8 THEN repeat('b',64) ELSE scope END,
 repeat('5',40),old_id,
 ('00000000-0000-4000-8000-'||lpad((j+300)::text,12,'0'))::uuid,
 valid_until,account,owner_id,created_ms-CASE WHEN j=8 AND t.label='timeout_not_dead' THEN 5000
 WHEN j=8 AND t.label='timeout_overlap' THEN 30500 ELSE (10-j)*10000 END,epoch,policy,stake_revision,stake_cents
 FROM base_request CROSS JOIN generate_series(7,CASE WHEN t.label='timeout_one' THEN 7 ELSE 8 END) AS many(j)
 WHERE i=3 AND (left(t.label,8)='timeout_' OR t.label='rebuild_timeouts')
),
fx_stopped_signer_boot_v1 AS MATERIALIZED (
SELECT i,deployment,revision,spki,
 to_timestamp(created_ms/1000.0)-interval '5 seconds' AS created_at FROM fx_stopped_signer_request_v1
),
fx_stopped_prepare_v1 AS MATERIALIZED (
SELECT i,deployment,revision,spki,plan,scope,
 account,owner_id,epoch,policy,stake_revision,stake_cents,created_ms-1000 AS created_ms FROM fx_stopped_signer_request_v1
 UNION ALL SELECT 9,'00000000-0000-4000-8000-000000000095'::uuid,revision,repeat('7',64),repeat('8',64),scope,
 account,owner_id,epoch,policy,stake_revision,stake_cents,floor(extract(epoch FROM statement_timestamp())*1000)::bigint
 FROM base_request WHERE i=2 AND t.label='pending_prepare'
),
fx_stopped_prepare_ready_v1 AS MATERIALIZED (
SELECT i,deployment,plan,scope,created_ms+250 AS ready_ms FROM fx_stopped_prepare_v1 WHERE NOT (i=2 AND t.label='missing_ready') AND NOT (i=8 AND t.label='timeout_missing_ready')
),
fx_stopped_signer_observation_v1 AS MATERIALIZED (
SELECT i,nonce,created_ms+CASE WHEN i=7 AND t.label='timeout_invalid_observation' THEN 5001 ELSE 400 END AS observed_ms,
 repeat('a',CASE WHEN i=3 AND t.label='short_signature' THEN 127 ELSE 128 END) AS signature,repeat('b',64) AS snapshot,repeat('c',64) AS history FROM fx_stopped_signer_request_v1 WHERE (i<>6 OR t.label<>'request_fork') AND i<>8
),
fx_stopped_signer_claim_v1 AS MATERIALIZED (
SELECT i,nonce,created_ms+600 AS claimed_ms,
 repeat(i::text,64) AS claimant FROM fx_stopped_signer_request_v1 WHERE (i<>6 OR t.label<>'request_fork') AND (i<7 OR (i=7 AND t.label='timeout_claimed'))
),
fx_stopped_signer_consumed_v1 AS MATERIALIZED (
SELECT i,nonce,created_ms+CASE WHEN i=2 AND t.label='late' THEN 5001 ELSE 850 END AS decided_ms,
 repeat('1',64) AS account_projection,repeat('2',64) AS preserved FROM fx_stopped_signer_request_v1 WHERE NOT (i=2 AND t.label='missing_consumption') AND (i<>6 OR t.label='complete_fork') AND i<7
),
fx_kalshi_account_worker_lease AS MATERIALIZED (
SELECT account AS execution_account_id,subject AS owner_user_id,
 provider AS provider_connection_id,financial AS financial_account_id,execution AS credential_fingerprint,
 anchor AS released_at,9::bigint AS fencing_token,'released'::text AS state,false AS arm_requested,false AS account_kill FROM fx_basis
),
fx_strata_configured_stake AS MATERIALIZED (
SELECT account AS execution_account_id,2000 AS configured_stake_cents,
 2000 AS risk_capital_cents,'strata-cash-all-in-no-loss-v1'::text AS risk_preset_id,1 AS risk_preset_revision,4 AS revision
 FROM fx_basis
),
base_prior AS MATERIALIZED (
 SELECT 1 AS n,subject AS owner_id,account AS account_id,repeat('b',64) AS policy_hash,
   anchor+interval '1001 seconds' AS confirmed_at,repeat('1',40) AS release_sha,
   CASE WHEN t.label='empty_prior' THEN '{}'::jsonb ELSE
   jsonb_build_object('custody',c.id,'source',repeat('1',64),'sha',repeat('1',40),'owner',subject,
    'account',account,'previous','before','hash',repeat('9',64),'execution',execution,'verification',verification,
    'action','approve','aal','aal2','confirmation','APPROVE_CHAMPION_CEILING_V2_WITH_HOLD',
    'hold','HOLD_TO_SETTLEMENT_V1','version',version,'feeDigest',fee,'entryCents',1500,'capitalCents',4500,
    'successorModel',CASE WHEN t.label='prior_wrong_model' THEN 'other' ELSE 'prev' END) END AS evidence
 FROM fx_basis b JOIN fx_strata_direct_review_custody_v1 c ON c.i=1
),
old_receipt AS MATERIALIZED (
 SELECT n,owner_id,account_id,'class-v2-'||release_sha||'-'||encode(sha256(convert_to(evidence::text,'UTF8')),'hex') AS policy_id,
   policy_hash,confirmed_at,release_sha,evidence,encode(sha256(convert_to(evidence::text,'UTF8')),'hex') AS decision,
   'before'::text AS predecessor,repeat('9',64) AS previous_hash FROM base_prior
),
reviews AS MATERIALIZED (
 SELECT * FROM old_receipt
 UNION ALL

 SELECT 2,r.owner_id,r.account_id,'latest',b.policy,b.anchor+interval '1010 seconds',r.release_sha,
 jsonb_build_object('custody',c.id,'source',repeat('1',64),'sha',r.release_sha,'owner',r.owner_id,
 'account',r.account_id,'previous',r.policy_id,'hash',r.policy_hash,'execution',b.execution,'verification',b.verification,
 'action','approve','aal','aal2','confirmation','APPROVE_CHAMPION_CEILING_V2_WITH_HOLD','hold','HOLD_TO_SETTLEMENT_V1',
 'version',b.version,'champion','v13-champion-2-c52-confirm53',
 'parameters','314e7b49f5cd9782175dbb88fb7a05bbf80bb4c5e1458d0d48a15348b35f6161',
 'quoteMs',2000,'feeMs',2000,'scoutMicros',520000,'confirmMicros',530000,'brtiMs',3000,
 'stakeConsent','APPROVE_HELD_CHAMPION_CASH_ALL_IN_V1',
 'policyConfirmation','I_APPROVE_MY_OWN_STAKE_RISK_POLICY_REVISION',
 'modelConsent','BIND_SAME_HISTORICAL_FEE_SOURCE_TO_CHAMPION_POLICY_V1',
 'entryCents',2000,'allInCents',CASE WHEN t.label='resigned_wrong_terms' THEN 500 ELSE 2000 END,'capitalCents',2000,'presetId','strata-cash-all-in-no-loss-v1',
 'selectedPresetId','strata-cash-all-in-no-loss-v1','allocationPercent',100,'presetRevision',1,
 'stakeRevision',4,'feeVersion','owner_attested_historical_terms_v1','feeDigest',b.fee,'formula','standard-quadratic-0.07-v1',
 'marketFeeCheckRequired',true,'genuineSourceVerified',false,'sourceCaptureId',NULL,
 'successorModel','next','nonce','next','previousModel','prev','previousDecision',CASE WHEN t.label='wrong_predecessor' THEN repeat('e',64) ELSE r.decision END,
 'sessionDigest',repeat('a',64),'previewDigest',repeat('b',64),'cashDigest',repeat('c',64))
 ||jsonb_build_object('previousFeeMs',2000,'feeConsent',NULL,'executionId','execution-id','verificationId','verification-id',
    'executionAt',extract(epoch FROM b.anchor)::text,'verificationAt',extract(epoch FROM b.anchor)::text)
 ||jsonb_build_object('epoch','9','connection',b.financial,'provider',b.provider,'documentation',repeat('4',64),'diagnostic',repeat('5',64)),
 '',r.policy_id,r.policy_hash FROM old_receipt r CROSS JOIN fx_basis b
 JOIN fx_strata_direct_review_custody_v1 c ON c.i=1
),
fixed AS MATERIALIZED (
 SELECT n,owner_id,account_id,policy_hash,confirmed_at,release_sha,evidence,
        encode(sha256(convert_to(evidence::text,'UTF8')),'hex') AS decision,predecessor,previous_hash FROM reviews
),
fx_strata_class_review_v2 AS MATERIALIZED (
 SELECT r.*,'class-v2-'||release_sha||'-'||decision AS policy_id FROM fixed r WHERE (n=2 OR t.label<>'missing_predecessor') AND (n=1 OR t.label<>'one_decision_legacy')
 UNION ALL SELECT r.*,'orphan' FROM fixed r WHERE n=1 AND t.label='third_orphan'
),
fx_strata_class_revocation_v2 AS MATERIALIZED (
 SELECT policy_id FROM fx_strata_class_review_v2 WHERE (n=1 AND t.label='prior_revocation') OR (n=2 AND t.label='revocation')
),
fx_strata_current_class_v2 AS MATERIALIZED (
SELECT policy_id,decision FROM fx_strata_class_review_v2 r
 WHERE NOT EXISTS(SELECT FROM fx_strata_class_revocation_v2 v WHERE v.policy_id=r.policy_id)
),
fx_v13_live_money_policy AS MATERIALIZED (
SELECT r.policy_id AS id,r.account_id AS execution_account_id,
 r.owner_id::text AS approved_by,r.owner_id::text AS created_by,r.owner_id::text AS champion_selected_by,
 CASE WHEN n=1 THEN 'REVOKED' ELSE 'APPROVED' END AS state,n AS version,r.confirmed_at AS approved_at,b.version AS entry_limit_source,
 'strata-durable-owner-fee://'||CASE WHEN n=1 THEN 'prev' ELSE 'next' END AS fee_source_url,
 r.policy_hash,r.predecessor AS supersedes_policy_id,CASE WHEN n=1 THEN 1500 ELSE 2000 END AS max_entry_stake_cents,CASE WHEN n=1 THEN 1500 ELSE 2000 END AS max_entry_all_in_cents,
 CASE WHEN n=1 THEN 4500 ELSE 2000 END AS capital_limit_cents,CASE WHEN n=1 THEN 4500 ELSE 2000 END AS max_daily_loss_cents,CASE WHEN n=1 THEN 4500 ELSE 2000 END AS max_total_loss_cents,
 'v13-champion-2-c52-confirm53'::text AS strategy_parameter_set_id,
 '314e7b49f5cd9782175dbb88fb7a05bbf80bb4c5e1458d0d48a15348b35f6161'::text AS strategy_parameter_hash,
 'V1.3'::text AS strategy_version,'v13-first-qualifying-cross-v2'::text AS entry_policy_version,
 'IOC'::text AS entry_time_in_force,1 AS max_open_positions,(n=2 OR t.label<>'prior_policy_drift') AS require_full_depth,
 2000 AS max_quote_age_ms,2000 AS max_fee_evidence_age_ms,'owner_attested_historical_terms_v1'::text AS fee_policy_version,
 'standard-quadratic-0.07-v1'::text AS fee_formula_version FROM fx_strata_class_review_v2 r CROSS JOIN fx_basis b
),
fx_v13_production_account AS MATERIALIZED (
SELECT account AS id,subject AS owner_user_id,execution AS key_fingerprint,
 financial AS kalshi_connection_id,true AS commissioned,true AS kill_switch,false AS execution_enabled,NULL::text AS blocked_reason,
 1::bigint AS revision,0::bigint AS reserved_micros,1 AS subaccount,2 AS exchange_index,fee AS fee_artifact_digest,12 AS owner_control_epoch,r.policy_id,
 jsonb_build_object('name','HOLD_TO_SETTLEMENT_V1','ownerId',subject,'accountId',account,'policyId',r.policy_id,'policyHash',policy) AS owner_held_policy
 FROM fx_basis CROSS JOIN fx_strata_class_review_v2 r WHERE n=2
),
fx_strata_direct_rounding_authority AS MATERIALIZED (
 SELECT account AS account_id,
  jsonb_build_object('releaseSha',CASE WHEN t.label='stale_authority' THEN repeat('1',40) ELSE repeat('3',40) END,'epoch','12') AS run_binding,
  'APPROVED'::text AS state,NULL::timestamptz AS revoked_at,anchor AS issued_at FROM fx_basis WHERE t.label IN ('rebuild_used','stale_authority')
),
fx_strata_direct_rounding_review_audit AS MATERIALIZED (
 SELECT account_id,jsonb_build_object('evidence',jsonb_build_object('custodyId',id))::text AS review_bytes FROM fx_strata_direct_review_custody_v1 WHERE i=3 AND t.label='audit_use'
),
fx_strata_owner_sha_approvals AS MATERIALIZED (SELECT account AS execution_account_id, statement_timestamp() AS confirmed_at FROM fx_basis WHERE t.label='later_decision'
),
fx_strata_owner_arm_attempt AS MATERIALIZED (SELECT account AS execution_account_id, CASE WHEN t.label='later_arm' THEN statement_timestamp() ELSE anchor END AS created_at,
 12::bigint AS control_epoch,'READY'::text AS state FROM fx_basis WHERE t.label IN ('later_arm','older_pending_arm')
),
fx_strata_held_cash_request_v1 AS MATERIALIZED (
 SELECT account_id AS account,id AS custody,floor(extract(epoch FROM statement_timestamp())*1000)+100 AS deadline_ms FROM fx_strata_direct_review_custody_v1 WHERE i=3 AND t.label='inflight'
),
fx_strata_champion_clear_v2 AS MATERIALIZED (
 SELECT account AS account_id FROM fx_basis WHERE t.label<>'incomplete_flat'
),
fx_kalshi_connection_credentials AS MATERIALIZED (
 SELECT subject AS owner_user_id,financial AS financial_account_id,provider AS provider_connection_id,
  'execution-id'::text AS id,'restricted_execution'::text AS role,execution AS key_fingerprint,
  'credential_verified'::text AS verification_reason,anchor AS verified_at,NULL::timestamptz AS revoked_at FROM fx_basis
 UNION ALL SELECT subject,financial,provider,'verification-id','verification',verification,
  'credential_verified',anchor+CASE WHEN t.label='reverified' THEN interval '1 microsecond' ELSE interval '0' END,
  CASE WHEN t.label='key_revoked' THEN anchor END FROM fx_basis
),
fx_kalshi_owner_topups AS MATERIALIZED (
 SELECT account AS execution_account_id,'active'::text AS state FROM fx_basis WHERE t.label='topup'
),
fx_strata_manual_profit_withdrawals AS MATERIALIZED (
 SELECT account AS execution_account_id,'uncertain'::text AS state FROM fx_basis WHERE t.label='withdrawal'
),
fx_kalshi_owner_shard_allocations AS MATERIALIZED (
 SELECT account AS execution_account_id,'attempted'::text AS state FROM fx_basis WHERE t.label='allocation'
),
fx_kalshi_owner_pilot_transfers AS MATERIALIZED (
 SELECT account AS execution_account_id,'prepared'::text AS state FROM fx_basis WHERE t.label='transfer'
),
fx_strata_auto_withdrawal_maintenance AS MATERIALIZED (
 SELECT account AS execution_account_id,'prepared'::text AS state FROM fx_basis WHERE t.label='maintenance'
),
fx_strata_champion_direction_review AS MATERIALIZED (
 SELECT account AS execution_account_id,statement_timestamp()+interval '10 seconds' AS expires_at FROM fx_basis WHERE t.label='direction'
),
expected AS MATERIALIZED (
 SELECT b.subject,b.account,c.id AS terminal,c.service_binding AS binding,b.policy,2000::bigint AS cents,4::bigint AS stake_rev,
   12::bigint AS epoch,CASE WHEN t.label='wrong_decision' THEN repeat('f',64) ELSE f.decision END AS expected_decision,
   c.valid_until + CASE WHEN t.label='deadline_changed' THEN interval '1 millisecond' ELSE interval '0' END AS expected_until,
   CASE WHEN t.label='same_slot' THEN c.id
        WHEN t.label='retired_slot' THEN '00000000-0000-4000-8000-000000000001'::uuid
        ELSE '00000000-0000-4000-8000-000000000077'::uuid END AS next_slot,
   c.valid_until + CASE WHEN t.label='extend' THEN interval '1 millisecond' ELSE interval '0' END AS next_until,
   repeat(CASE WHEN t.label='target_replay' THEN '2' ELSE '7' END,40) AS next_sha,
   repeat(CASE WHEN t.label='source_replay' THEN '3' ELSE '7' END,64) AS next_source,
   CASE WHEN t.label='old_digest' THEN repeat('1',64) ELSE encode(sha256(convert_to(c.service_binding::text,'UTF8')),'hex') END AS old_digest,
   CASE WHEN t.label='wrong_prior_digest' THEN repeat('f',64) ELSE prior.decision END AS prior_decision,
   CASE WHEN t.label='changed_revision' THEN 2 ELSE 1 END AS acct_revision,
   CASE WHEN t.label='changed_fence' THEN 10 ELSE 9 END AS lease_fence,
   CASE WHEN t.label='exec_drift' THEN repeat('5',64) ELSE b.execution END AS exec_fp,
   CASE WHEN t.label='verify_drift' THEN repeat('5',64) ELSE b.verification END AS verify_fp,
   CASE WHEN t.label='wrong_anchor' THEN '00000000-0000-4000-8000-000000000002' ELSE '00000000-0000-4000-8000-000000000003' END::uuid AS renewal_slot
 FROM fx_basis b JOIN fx_strata_direct_review_custody_v1 c ON c.revoked_at IS NULL JOIN fixed f ON f.n=2 JOIN fixed prior ON prior.n=1
),
projected AS MATERIALIZED (
 SELECT e.*,binding||jsonb_build_object(
   'issuerRevision',CASE WHEN t.label='wrong_target' THEN repeat('8',40) ELSE next_sha END,
   'issuerSourceDigest',CASE WHEN t.label='wrong_source' THEN repeat('8',64) ELSE next_source END)
   ||CASE WHEN t.label='wrong_route' THEN '{"extra":true}'::jsonb ELSE '{}'::jsonb END AS next_binding FROM expected e
),
args AS MATERIALIZED (
 SELECT p.*,CASE WHEN t.label='new_digest' THEN repeat('8',64)
   ELSE encode(sha256(convert_to(next_binding::text,'UTF8')),'hex') END AS new_digest FROM projected p
),
input AS MATERIALIZED (/* generated */)
 ) AS answer
)
SELECT count(*) AS cases,
 count(*) FILTER(WHERE historical_match) AS matches,
 coalesce(array_agg(label ORDER BY label) FILTER(WHERE historical_match IS DISTINCT FROM expected
          OR authority IS DISTINCT FROM 'NONE'),ARRAY[]::text[]) AS failures,
 count(*)=71 AND bool_and(historical_match IS NOT DISTINCT FROM expected AND authority IS NOT DISTINCT FROM 'NONE') AS passed
FROM outcomes;
