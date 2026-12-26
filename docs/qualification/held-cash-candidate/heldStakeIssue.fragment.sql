-- UNINSTALLED PL/pgSQL block for the private, owner-authenticated gate only.
-- No CREATE, GRANT, bypass or customer credential. NOT a standalone migration.
-- Enter only after: account-first lock, lease lock, source/custody and credential
-- checks, serializable snapshot, issuer-role/preflight, current-chain proof,
-- durable fee source validation & shared publication lock, fresh signed flat-cash
-- verification, withdrawal/top-up exclusion, original proof reconstruction.
-- proof is rebuilt on the server from those locked facts and exact input fields.
-- The host verifies the complete returned policy with the canonical codec before COMMIT.
DECLARE
  a public.v13_production_account%ROWTYPE;
  st public.strata_configured_stake%ROWTYPE;
  amount integer := (proof->>'entryCents')::integer;
  revised integer := (proof->>'stakeRevision')::integer;
  received bigint;
  wallet_view jsonb;
  cash_preset constant text := 'strata-cash-all-in-no-loss-v1';
  next_commissioning text;
BEGIN
 IF (session_user='strata_direct_review_service' AND current_user='strata_champion_policy_writer'
    AND current_setting('transaction_isolation')='serializable'
    AND current_setting('transaction_read_only')='off'
    AND current_setting('session_replication_role')='origin'
    AND current_setting('row_security')='on'
    AND mode='approve' AND action_name='approve'
    AND amount BETWEEN 500 AND 2500000 AND revised BETWEEN 2 AND 2147483647
    AND next_hash ~ '^[0-9a-f]{64}$' AND next_hash<>p.policy_hash
    AND successor IS NOT NULL AND successor<>source_model AND successor::text=proof->>'nonce'
    AND source_model::text=proof->>'previousModel' AND successor::text=proof->>'successorModel'
    AND c.id=p_custody AND c.owner_user_id=p_subject AND c.account_id=p_account AND c.service_binding=p_binding
    AND c.revoked_at IS NULL AND c.valid_until>clock_timestamp()
    AND at_time>=issued AND at_time<=clock_timestamp() AND clock_timestamp()<valid_before
    AND p.entry_limit_source=version_name AND p.fee_policy_version='owner_attested_historical_terms_v1'
    AND p.fee_source_url='strata-durable-owner-fee://'||source_model::text AND p.state='APPROVED'
    AND fee_ms=p.max_fee_evidence_age_ms AND fee_ms BETWEEN 1 AND 5000
    AND p.execution_account_id=p_account AND p.approved_by=p_subject::text AND p.created_by=p.approved_by
    AND p.champion_selected_by=p.approved_by AND p.max_open_positions=1 AND p.require_full_depth
    AND p.max_quote_age_ms BETWEEN 1 AND 5000
    AND proof->>'sessionDigest' ~ '^[0-9a-f]{64}$' AND proof->>'previewDigest' ~ '^[0-9a-f]{64}$'
    AND fingerprint=encode(sha256(convert_to(proof::text,'UTF8')),'hex')
    AND proof->>'owner'=p_subject::text AND proof->>'account'=p_account AND proof->>'sha'=sha
    AND proof->>'hash'=p.policy_hash AND proof->>'previous'=p.id AND proof->>'version'=version_name
    AND proof->>'action'='approve' AND NOT (proof ? 'successorConsent') AND proof->>'aal'='aal2'
    AND proof->>'stakeConsent'='APPROVE_HELD_CHAMPION_CASH_ALL_IN_V1'
    AND proof->>'confirmation'='APPROVE_CHAMPION_CEILING_V2_WITH_HOLD'
    AND proof->>'modelConsent'='BIND_SAME_HISTORICAL_FEE_SOURCE_TO_CHAMPION_POLICY_V1'
    AND proof->>'hold'='HOLD_TO_SETTLEMENT_V1' AND proof->'scoutMicros'='520000'::jsonb
    AND proof->'confirmMicros'='530000'::jsonb AND proof->>'presetId'=cash_preset
    AND proof->>'selectedPresetId'=cash_preset
    AND proof->'presetRevision'='1'::jsonb AND proof->'allocationPercent'='100'::jsonb
    AND proof->'stakeRevision'=to_jsonb(revised) AND proof->'entryCents'=to_jsonb(amount)
    AND proof->'capitalCents'=to_jsonb(amount) AND proof->'allInCents'=to_jsonb(amount)
    AND proof->>'feeDigest'='c326a69f596a11e8f8be2620402d39a8d4823920c21cc97c93a114d862699601'
    AND proof->>'previousDecision'=prev.decision AND prev.policy_id=p.id AND prev.policy_hash=p.policy_hash
    AND prev.confirmed_at=p.approved_at AND prev.account_id=p_account AND prev.owner_id=p_subject
    AND prev.decision=encode(sha256(convert_to(prev.evidence::text,'UTF8')),'hex')
    AND NOT EXISTS(SELECT FROM private.strata_class_revocation_v2 WHERE policy_id=p.id))
 IS NOT TRUE THEN RAISE EXCEPTION 'held_revision_unverified'; END IF;
 SELECT * INTO STRICT a FROM public.v13_production_account
   WHERE id=p_account AND owner_user_id=p_subject AND policy_id=p.id AND kill_switch AND NOT execution_enabled
     AND owner_control_epoch::text=proof->>'epoch' AND fee_artifact_digest=proof->>'feeDigest'
     AND key_fingerprint=proof->>'execution' AND commissioned AND subaccount=1 AND exchange_index=2
     AND blocked_reason IS NULL AND cash_precision_verified AND reserved_micros=0
     AND cash_micros>=amount::bigint*10000 AND evidence_digest=proof->>'cashDigest'
     AND reconciled_at<=issued AND reconciled_at+interval '5 seconds'>clock_timestamp()
     AND owner_held_policy=jsonb_build_object('name','HOLD_TO_SETTLEMENT_V1','ownerId',p_subject,
       'accountId',p_account,'policyId',p.id,'policyHash',p.policy_hash) FOR UPDATE;
 PERFORM 1 FROM private.kalshi_account_worker_lease l WHERE l.execution_account_id=p_account
     AND l.owner_user_id=p_subject AND l.fencing_token::text=proof->>'fencingToken'
     AND l.state='released' AND NOT l.arm_requested AND NOT l.account_kill FOR UPDATE;
 IF NOT FOUND OR EXISTS(SELECT 1 FROM private.strata_owner_arm_attempt x WHERE x.execution_account_id=p_account
   AND x.control_epoch>=a.owner_control_epoch AND x.state IN ('PREPARING','READY','STARTING','STARTED'))
   OR NOT EXISTS(SELECT 1 FROM private.strata_champion_clear_v2 WHERE account_id=p_account)
   OR EXISTS(SELECT 1 FROM public.v13_production_position x WHERE x.account_id=p_account
     AND (x.quantity_hundredths IS DISTINCT FROM 0 OR x.basis_micros IS DISTINCT FROM 0))
 THEN RAISE EXCEPTION 'held_account_not_clear'; END IF;
 SELECT * INTO STRICT st FROM public.strata_configured_stake WHERE execution_account_id=p_account
     AND revision=revised-1 AND risk_preset_revision=1 AND configured_stake_cents=p.max_entry_stake_cents
     AND configured_stake_cents=p.max_entry_all_in_cents AND risk_capital_cents=p.capital_limit_cents
     AND risk_capital_cents=p.max_daily_loss_cents AND risk_capital_cents=p.max_total_loss_cents
     AND ((risk_preset_id='strata-fixed-15-no-loss-cap-v1' AND configured_stake_cents=1500 AND risk_capital_cents=4500)
       OR (risk_preset_id=cash_preset AND risk_capital_cents=configured_stake_cents AND configured_stake_cents<>amount
           AND prev.evidence->'stakeRevision'=to_jsonb(revised-1) AND prev.evidence->>'presetId'=cash_preset
           AND prev.evidence->'entryCents'=to_jsonb(configured_stake_cents))) FOR UPDATE;
 -- Verify V2 historical owner evidence under the same shared publication lock
 -- as platform upload/withdrawal and enrollment. Earlier verified information
 -- is not authority to bypass this read. An upload is not an issuer capture.
 PERFORM pg_advisory_xact_lock_shared(1958371201,1);
 PERFORM 1 FROM private.strata_durable_owner_fee_model m
   JOIN private.strata_durable_owner_fee_state fs USING(model_id)
   JOIN private.strata_durable_historical_baseline b ON b.baseline_id=m.historical_baseline_id
   WHERE m.model_id=source_model AND m.execution_account_id=p_account AND m.owner_user_id=p_subject
     AND m.approved_policy_hash=p.policy_hash AND p.fee_source_url='strata-durable-owner-fee://'||m.model_id::text
     AND m.model_id<>successor AND m.approved_at<=issued AND m.release_commit_sha ~ '^[0-9a-f]{40}$'
     AND proof->>'modelOrigin'=m.release_commit_sha
     AND proof->'modelApprovedAtMs'=to_jsonb(floor(extract(epoch FROM m.approved_at)*1000)::bigint)
     AND NOT fs.entry_revoked AND NOT fs.known_publication_change
     AND fs.monitor_state IN ('never_checked','unchanged','unavailable')
     AND proof->>'publicationMonitor'=fs.monitor_state AND NOT (proof ? 'publicationCapture')
     AND proof->'entryRevoked'='false'::jsonb AND proof->'knownPublicationChange'='false'::jsonb
     AND proof->'accountCaptureConflict'='false'::jsonb AND proof->'platformCaptureConflict'='false'::jsonb
     AND proof->'marketFeeCheckRequired'='true'::jsonb
     AND m.source_kind='OWNER_ATTESTED_HISTORICAL_BASELINE' AND b.source_kind=m.source_kind
     AND proof->>'sourceKind'=m.source_kind AND proof->>'baseline'=b.baseline_id
     AND NOT m.genuine_source_verified AND m.source_capture_id IS NULL
     AND proof->'sourceCaptureId'='null'::jsonb AND proof->'genuineSourceVerified'='false'::jsonb
     AND m.confirmation='I_APPROVE_OWNER_ATTESTED_HISTORICAL_FEE_TERMS_V1'
     AND proof->>'modelConfirmation'=m.confirmation
     AND m.policy_version=p.fee_policy_version AND proof->>'feeVersion'=m.policy_version
     AND m.formula_version=p.fee_formula_version AND m.formula_version='standard-quadratic-0.07-v1'
     AND proof->>'formula'=m.formula_version AND proof->'feeMs'=to_jsonb(p.max_fee_evidence_age_ms)
     AND proof->'previousFeeMs'=proof->'feeMs' AND proof->'feeConsent'='null'::jsonb
     AND b.formula_version=m.formula_version AND m.effective_date=b.effective_date AND b.effective_date='2026-07-07'
     AND proof->>'effectiveDate'='2026-07-07'
     AND m.official_source_digest=a.fee_artifact_digest AND b.content_sha256=a.fee_artifact_digest
     AND encode(sha256(b.original_bytes),'hex')=a.fee_artifact_digest
     AND proof->>'retainedDigest'=b.content_sha256 AND proof->>'baselineDigest'=b.content_sha256
     AND a.fee_artifact_digest='c326a69f596a11e8f8be2620402d39a8d4823920c21cc97c93a114d862699601'
     AND ((b.baseline_id='repository-july-07-2026-c326a69f-v1' AND proof->'uploadId'='null'::jsonb
           AND proof->'supportedTerms'='null'::jsonb AND proof->'publicationWithdrawn'='null'::jsonb)
      OR (b.baseline_id='platform-upload-'||a.fee_artifact_digest AND EXISTS(
       SELECT FROM private.strata_platform_uploaded_fee_schedule u WHERE u.baseline_id=b.baseline_id
       AND u.supported_terms_id='kalshi-july-07-2026-eea4ebde-v1'
       AND proof->'uploadId'=to_jsonb(u.upload_id::text) AND proof->>'supportedTerms'=u.supported_terms_id
       AND proof->'publicationWithdrawn'='false'::jsonb
       AND u.upload_id=(SELECT max(upload_id) FROM private.strata_platform_uploaded_fee_schedule)
       AND NOT EXISTS(SELECT FROM private.strata_platform_fee_withdrawal w WHERE w.upload_id=u.upload_id))))
     AND NOT EXISTS(SELECT FROM private.strata_railway_official_fee_capture_v5 x
        WHERE x.execution_account_id=p_account AND x.content_sha256 IS DISTINCT FROM a.fee_artifact_digest)
     AND NOT EXISTS(SELECT FROM private.strata_platform_official_fee_capture_v1 x
        WHERE x.content_sha256 IS DISTINCT FROM a.fee_artifact_digest)
   FOR UPDATE OF fs;
 IF NOT FOUND THEN RAISE EXCEPTION 'held_source_changed'; END IF;
 next_id:='class-v2-'||sha||'-'||fingerprint;
 INSERT INTO private.strata_class_review_v2
   (policy_id,account_id,owner_id,predecessor,previous_hash,policy_hash,release_sha,decision,evidence,confirmed_at)
   VALUES (next_id,p_account,p_subject,p.id,p.policy_hash,next_hash,sha,fingerprint,proof,at_time);
 UPDATE public.v13_live_money_policy SET state='REVOKED' WHERE id=p.id AND state='APPROVED' AND policy_hash=p.policy_hash;
 IF NOT FOUND THEN RAISE EXCEPTION 'predecessor_changed'; END IF;
 INSERT INTO public.v13_live_money_policy
       (id,version,supersedes_policy_id,state,execution_account_id,created_by,
        strategy_version,strategy_parameter_set_id,strategy_parameter_hash,entry_policy_version,
        champion_selection_review_id,champion_selection_evidence_hash,champion_selected_by,champion_selected_at,
        capital_limit_cents,max_entry_stake_cents,max_entry_all_in_cents,max_open_positions,
        max_daily_loss_cents,max_total_loss_cents,max_quote_age_ms,max_fee_evidence_age_ms,
        fee_policy_version,fee_source_url,fee_formula_version,require_full_depth,
        entry_time_in_force,entry_limit_source,policy_hash,approved_by,approved_at)
       SELECT next_id,version+1,id,'APPROVED',execution_account_id,created_by,
        strategy_version,strategy_parameter_set_id,strategy_parameter_hash,entry_policy_version,
        champion_selection_review_id,champion_selection_evidence_hash,champion_selected_by,champion_selected_at,
        amount,amount,amount,max_open_positions,
        amount,amount,max_quote_age_ms,fee_ms,
        fee_policy_version,coalesce('strata-durable-owner-fee://'||successor::text,fee_source_url),fee_formula_version,require_full_depth,
        entry_time_in_force,version_name,next_hash,approved_by,at_time FROM public.v13_live_money_policy
        WHERE id=p.id AND state='REVOKED' RETURNING * INTO STRICT next_row;
 IF successor IS NOT NULL THEN
   INSERT INTO private.strata_durable_owner_fee_model
    (model_id,owner_user_id,execution_account_id,release_commit_sha,approved_policy_hash,
     source_capture_id,official_source_digest,policy_version,formula_version,effective_date,
     confirmation,genuine_source_verified,source_kind,historical_baseline_id)
   SELECT successor,owner_user_id,execution_account_id,release_commit_sha,next_hash,
     source_capture_id,official_source_digest,policy_version,formula_version,effective_date,
     confirmation,genuine_source_verified,source_kind,historical_baseline_id
    FROM private.strata_durable_owner_fee_model WHERE model_id=source_model
      AND owner_user_id=p_subject AND execution_account_id=p_account AND approved_policy_hash=p.policy_hash;
   IF NOT FOUND THEN RAISE EXCEPTION 'fee_predecessor_changed'; END IF;
   -- Never copy a monitor result or assert source authenticity on a new model.
   INSERT INTO private.strata_durable_owner_fee_state(model_id) VALUES(successor);
   PERFORM 1 FROM private.strata_durable_owner_fee_model m
    JOIN private.strata_durable_owner_fee_state fs USING(model_id)
    WHERE m.model_id=successor AND m.owner_user_id=p_subject AND m.execution_account_id=p_account
     AND m.approved_policy_hash=next_hash AND m.release_commit_sha=proof->>'modelOrigin'
     AND m.historical_baseline_id=proof->>'baseline' AND m.official_source_digest=proof->>'feeDigest'
     AND m.source_capture_id IS NULL AND NOT m.genuine_source_verified
     AND m.source_kind=proof->>'sourceKind' AND m.confirmation=proof->>'modelConfirmation'
     AND m.policy_version=p.fee_policy_version AND m.formula_version=p.fee_formula_version
     AND m.effective_date='2026-07-07' AND fs.monitor_state='never_checked'
     AND NOT fs.entry_revoked AND NOT fs.known_publication_change;
   IF NOT FOUND THEN RAISE EXCEPTION 'held_source_rebind_invalid'; END IF;
   UPDATE private.strata_durable_owner_fee_state SET entry_revoked=true
    WHERE model_id=source_model AND NOT entry_revoked AND NOT known_publication_change
      AND monitor_state=proof->>'publicationMonitor';
   IF NOT FOUND THEN RAISE EXCEPTION 'fee_predecessor_revoked'; END IF;
 END IF;
 UPDATE public.v13_production_account SET policy_id=next_id,
   owner_held_policy=owner_held_policy||jsonb_build_object('policyId',next_id,'policyHash',next_hash)
   WHERE id=p_account AND owner_user_id=p_subject AND policy_id=p.id AND kill_switch AND NOT execution_enabled;
 IF NOT FOUND THEN RAISE EXCEPTION 'hold_transition_failed'; END IF;
 -- Flush the existing deferred historical-capture check under its restricted
 -- writer. The account and publication locks remain held until commit.
 IF successor IS NOT NULL THEN
   SET CONSTRAINTS private.durable_enrollment_deadline IMMEDIATE;
   SET CONSTRAINTS private.durable_enrollment_deadline DEFERRED;
 END IF;

 -- Write risk and historical receipt atomically. The held-policy trigger protects
 -- the one permitted reassignment; independently updated audit fields must match
 -- the same transition in the same transaction.
 UPDATE public.strata_configured_stake SET configured_stake_cents=amount,risk_capital_cents=amount,
   risk_preset_id=cash_preset,risk_preset_revision=1,revision=revised,updated_at=at_time
   WHERE execution_account_id=p_account AND revision=st.revision AND id=st.id;
 IF NOT FOUND THEN RAISE EXCEPTION 'held_revision_changed'; END IF;
 -- Recompute exactly as ownerStakePolicyAmendment with deterministic JSON field order.
 next_commissioning:=encode(sha256(convert_to('{"accountId":'||to_json(p_account)::text||
   ',"fingerprint":'||to_json(a.key_fingerprint)::text||',"fee":'||to_json(a.fee_artifact_digest)::text||
   ',"policyId":'||to_json(next_id)::text||'}','UTF8')),'hex');
 UPDATE public.v13_production_account SET revision=revision+1,commissioning_digest=next_commissioning
   WHERE id=p_account AND owner_user_id=p_subject AND policy_id=next_id AND revision=a.revision
   AND kill_switch AND NOT execution_enabled AND owner_held_policy->>'policyHash'=next_hash;
 IF NOT FOUND THEN RAISE EXCEPTION 'held_receipt_changed'; END IF;
 UPDATE private.strata_owner_sha_approvals SET revoked_at=at_time WHERE owner_user_id=p_subject
   AND execution_account_id=p_account AND revoked_at IS NULL;
 GET DIAGNOSTICS received=ROW_COUNT;
 IF EXISTS(SELECT FROM private.strata_owner_sha_approvals WHERE owner_user_id=p_subject
    AND execution_account_id=p_account AND revoked_at IS NULL)
    OR clock_timestamp()>=least(c.valid_until,valid_before,a.reconciled_at+interval '5 seconds')
 THEN RAISE EXCEPTION 'held_gate_expired'; END IF;
 -- ARM can renew a superseded release only if these two immutable observations
 -- agree with the revocation time and the account's newly approved policy.
 -- The wallet consent is part of the authenticated SAVE request, bound into
 -- the decision separately from the new price and historical-fee consent.
 IF proof->>'policyConfirmation' IS DISTINCT FROM 'I_APPROVE_MY_OWN_STAKE_RISK_POLICY_REVISION'
    OR next_row.approved_at IS DISTINCT FROM at_time OR next_row.approved_by IS DISTINCT FROM p_subject::text
    OR next_row.id IS DISTINCT FROM next_id OR next_row.policy_hash IS DISTINCT FROM next_hash
 THEN RAISE EXCEPTION 'held_risk_consent_unverified'; END IF;
 DECLARE
   audit_kind text;
   audit_payload jsonb;
   wire text;
   amendment jsonb:=jsonb_build_object('ownerId',p_subject,'accountId',p_account,
     'oldPolicyId',p.id,'newPolicyId',next_id,'previousFeeModelId',source_model,
     'newFeeModelId',successor,'previousFeeSourceDigest',a.fee_artifact_digest,
     'previousMaxStakeCents',p.max_entry_stake_cents,'newMaxStakeCents',amount,
     'policyVersion',next_row.version,'confirmation',proof->>'policyConfirmation',
     'presetSelection',jsonb_build_object('presetId',cash_preset,'presetRevision',1,'capitalBudgetCents',amount));
   invalidation jsonb:=jsonb_build_object('ownerId',p_subject,'accountId',p_account,
     'stakeCents',amount,'policyId',next_id,'priorApprovalsRevoked',received,
     'reason','stake_or_risk_envelope_changed_requires_requalification');
 BEGIN
   FOR audit_kind,audit_payload IN
     SELECT 'OWNER_STAKE_POLICY_AMENDMENT',amendment
     UNION ALL SELECT 'OWNER_STAKE_RELEASE_INVALIDATED',invalidation
     UNION ALL SELECT 'OWNER_ACTIVATION_REQUEST',jsonb_build_object('accountId',p_account,
       'policyId',next_id,'feeDigest',a.fee_artifact_digest,'stakeCents',amount,
       'commissioningDigest',next_commissioning,'minimumExitMicros',a.minimum_exit_micros)
       WHERE EXISTS(SELECT FROM public.v13_production_observation o
          WHERE o.account_id=p_account AND o.kind='OWNER_ACTIVATION_REQUEST')
   LOOP
     -- Match v13-production/types.canonical for these exact server-created
     -- scalar records with one nested preset. Never hash jsonb::text directly.
     SELECT canon INTO STRICT wire FROM LATERAL (
       SELECT '{'||string_agg(to_json(k)::text||':'||
          CASE WHEN jsonb_typeof(v)='object' THEN
            (SELECT '{'||string_agg(to_json(sk)::text||':'||sv::text,',' ORDER BY sk COLLATE "C")||'}'
             FROM jsonb_each(v) nested(sk,sv))
          ELSE v::text END,',' ORDER BY k COLLATE "C")||'}' AS canon
   FROM jsonb_each(audit_payload) fields(k,v)
     ) encoded;
     IF wire IS NULL OR wire::jsonb IS DISTINCT FROM audit_payload
       THEN RAISE EXCEPTION 'held_audit_encoding_invalid'; END IF;
     INSERT INTO public.v13_production_observation(id,account_id,kind,payload,digest,observed_at)
       VALUES(gen_random_uuid()::text,p_account,audit_kind,audit_payload,
         encode(sha256(convert_to(wire,'UTF8')),'hex'),at_time);
     IF NOT FOUND THEN RAISE EXCEPTION 'held_audit_not_recorded'; END IF;
   END LOOP;
 END;
 -- Read back the wallet after all writes. INTO STRICT rejects a missing or
 -- ambiguous identity. Never echo request fields as persisted values.
 SELECT jsonb_build_object(
   'ownerUserId',acct.owner_user_id,'executionAccountId',acct.id,
   'executionAccountExists',acct.id IS NOT NULL,'configuredStakeCents',saved.configured_stake_cents,
   'riskCapitalCents',saved.risk_capital_cents,'riskPresetId',saved.risk_preset_id,
   'riskPresetRevision',saved.risk_preset_revision,'stakeRevision',saved.revision,
   'policyApproved',pol.state='APPROVED','policyVersion',pol.version,
   'policyId',pol.id,'policyHash',pol.policy_hash,
   'approvedMaxEntryStakeCents',pol.max_entry_stake_cents,
   'approvedMaxEntryAllInCents',pol.max_entry_all_in_cents)
 INTO STRICT wallet_view
 FROM public.v13_production_account acct
 JOIN public.strata_configured_stake saved ON saved.execution_account_id=acct.id
 JOIN public.v13_live_money_policy pol ON pol.id=acct.policy_id AND pol.execution_account_id=acct.id
 JOIN private.kalshi_account_worker_lease lease ON lease.execution_account_id=acct.id
   AND lease.owner_user_id=acct.owner_user_id
 WHERE acct.id=p_account AND acct.owner_user_id=p_subject AND acct.kill_switch AND NOT acct.execution_enabled
   AND acct.revision=a.revision+1 AND acct.commissioning_digest=next_commissioning
   AND lease.state='released' AND NOT lease.arm_requested AND NOT lease.account_kill
   AND lease.fencing_token::text=proof->>'fencingToken'
   AND acct.owner_held_policy=jsonb_build_object('name','HOLD_TO_SETTLEMENT_V1','ownerId',acct.owner_user_id,
      'accountId',acct.id,'policyId',pol.id,'policyHash',pol.policy_hash)
   AND saved.id=st.id AND saved.revision=revised AND saved.risk_preset_revision=1
   AND saved.risk_preset_id=cash_preset AND saved.risk_preset_id=proof->>'selectedPresetId'
   AND saved.risk_capital_cents=amount AND saved.configured_stake_cents=amount
   AND pol.id=next_id AND pol.policy_hash=next_hash AND pol.state='APPROVED'
   AND pol.approved_by=p_subject::text AND pol.version=p.version+1 AND pol.supersedes_policy_id=p.id
   AND pol.capital_limit_cents=amount AND pol.max_entry_all_in_cents=amount AND pol.max_entry_stake_cents=amount;
 IF clock_timestamp()>=least(c.valid_until,valid_before,a.reconciled_at+interval '5 seconds')
 THEN RAISE EXCEPTION 'held_audit_deadline_expired'; END IF;
 -- Return only facts reloaded under the same locks. Zero revoked approvals
 -- is valid on a stopped account if no unrevoked approval remains.
 RETURN jsonb_build_object('decision',fingerprint,'policy',to_jsonb(next_row),'view',wallet_view,
   'retired',EXISTS(SELECT FROM public.v13_live_money_policy prior
     JOIN private.strata_durable_owner_fee_state prior_fee ON prior_fee.model_id=source_model
     WHERE prior.id=p.id AND prior.execution_account_id=p_account AND prior.policy_hash=p.policy_hash
       AND prior.state='REVOKED' AND prior_fee.entry_revoked),
   'armInvalidated',NOT EXISTS(SELECT FROM private.strata_owner_arm_attempt attempt
     WHERE attempt.execution_account_id=p_account AND attempt.control_epoch>=a.owner_control_epoch
       AND attempt.state IN ('PREPARING','READY','STARTING','STARTED')),
   'noActivePriorApprovals',NOT EXISTS(SELECT FROM private.strata_owner_sha_approvals approval_row
     WHERE approval_row.owner_user_id=p_subject AND approval_row.execution_account_id=p_account
       AND approval_row.revoked_at IS NULL),
   'now',floor(extract(epoch FROM clock_timestamp())*1000)::bigint,
   'priorApprovalsRevoked',received,'commissioningDigest',next_commissioning,
   'revision',revised,'modelId',successor,'presetId',cash_preset,'amount',amount,'authority','NONE');
END;
