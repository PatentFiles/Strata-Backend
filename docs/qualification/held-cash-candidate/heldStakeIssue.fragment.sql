-- Candidate body for private.strata_held_stake_gate_v1(p_custody uuid,
-- p_binding jsonb,p_subject uuid,p_account text,p_input jsonb) RETURNS jsonb.
-- The authenticated private service supplies its verified binding. No grants,
-- role changes or deployment are performed by this file.
DECLARE
 mode text:=p_input->>'action';
 writing boolean:=mode IN ('locked','approve');
 sha text:=p_binding->>'issuerRevision';
 version_name constant text:='DIRECT_CHAMPION_IOC_V2:SCOUT=520000:CONFIRM=530000:NATIVE_ZERO=1';
 action_name constant text:='approve';
 issued timestamptz; at_time timestamptz; valid_before timestamptz;
 c private.strata_direct_review_custody_v1%ROWTYPE;
 p public.v13_live_money_policy%ROWTYPE;
 prev private.strata_class_review_v2%ROWTYPE;
 next_row public.v13_live_money_policy%ROWTYPE;
 next_id text; next_hash text; fee_ms integer; source_model uuid; successor uuid;
 pair record; state_row record; routing jsonb; proof jsonb; fingerprint text; diagnostic jsonb;
 original_receipt text; snapshot_ms bigint; expiry_ms bigint; terms jsonb;
 source_info jsonb; funding_clear boolean;
BEGIN
 IF (session_user='strata_direct_review_service' AND current_user='strata_champion_policy_writer'
   AND current_setting('transaction_isolation')='serializable'
   AND current_setting('session_replication_role')='origin' AND current_setting('row_security')='on'
   AND current_setting('transaction_read_only')=CASE WHEN writing THEN 'off' ELSE 'on' END
   AND mode IN ('resolve','snapshot','locked','approve') AND p_subject IS NOT NULL
   AND ((mode='resolve')=(p_account IS NULL))
   AND sha ~ '^[0-9a-f]{40}$' AND p_binding->>'mode'='OWNER_ONLY'
   AND p_binding->>'documentationPolicyDigest' ~ '^[0-9a-f]{64}$'
   AND p_binding->>'issuerSourceDigest' ~ '^[0-9a-f]{64}$'
   AND (mode='approve' OR p_input=jsonb_build_object('action',mode))) IS NOT TRUE
 THEN RAISE EXCEPTION 'held_scope_refused'; END IF;
 IF mode='resolve' THEN
   -- Resolve the saved revision from the authenticated owner and installation.
   -- Also usable after an uncertain acknowledgement. No signer, lock or write.
   RETURN (SELECT jsonb_build_object('account',slot.account_id,'owner',slot.owner_user_id,
       'amount',st.configured_stake_cents,'capital',st.risk_capital_cents,
       'revision',st.revision,'preset',st.risk_preset_id)
     FROM private.strata_direct_review_custody_v1 slot
     JOIN public.v13_production_account acct ON acct.id=slot.account_id AND acct.owner_user_id=slot.owner_user_id
     JOIN public.strata_configured_stake st ON st.execution_account_id=acct.id AND st.risk_preset_revision=1
     JOIN public.v13_live_money_policy pol ON pol.execution_account_id=acct.id AND pol.id=acct.policy_id
       AND pol.state='APPROVED' AND pol.entry_limit_source=version_name
       AND pol.max_entry_stake_cents=st.configured_stake_cents AND pol.max_entry_all_in_cents=st.configured_stake_cents
       AND pol.capital_limit_cents=st.risk_capital_cents
       AND acct.owner_held_policy=jsonb_build_object('name','HOLD_TO_SETTLEMENT_V1','ownerId',acct.owner_user_id,
         'accountId',acct.id,'policyId',pol.id,'policyHash',pol.policy_hash)
     JOIN private.strata_runtime_auth_user_v1 u ON u.id=acct.owner_user_id
     WHERE slot.id=p_custody AND slot.owner_user_id=p_subject AND slot.service_binding=p_binding
      AND u.email_confirmed_at IS NOT NULL AND (u.banned_until IS NULL OR u.banned_until<=clock_timestamp())
      AND slot.configured_at<=clock_timestamp() AND slot.valid_until>clock_timestamp() AND slot.revoked_at IS NULL);
 END IF;
 IF writing THEN
   -- A transaction-scoped lock acquired after taking a snapshot is too late.
   -- The reviewed host pins publication before BEGIN and destroys a connection
   -- when it cannot prove release. Refuse a missing shared lock here too.
   IF NOT EXISTS(SELECT FROM pg_locks WHERE locktype='advisory' AND pid=pg_backend_pid()
     AND classid=1958371201::oid AND objid=1::oid AND objsubid=2 AND granted AND pg_locks.mode='ShareLock')
   THEN RAISE EXCEPTION 'held_publication_unpinned'; END IF;
   -- STOP, cash writers and the final order check serialize on this account.
   PERFORM 1 FROM public.v13_production_account acct JOIN private.strata_direct_review_custody_v1 slot
      ON slot.account_id=acct.id AND slot.owner_user_id=acct.owner_user_id
    WHERE slot.id=p_custody AND slot.service_binding=p_binding AND slot.revoked_at IS NULL
      AND slot.valid_until>clock_timestamp() AND acct.id=p_account AND acct.owner_user_id=p_subject
      AND acct.kill_switch AND NOT acct.execution_enabled FOR UPDATE OF acct;
   IF NOT FOUND THEN RAISE EXCEPTION 'held_owner_lock_refused'; END IF;
   PERFORM 1 FROM private.strata_direct_review_custody_v1 WHERE id=p_custody FOR SHARE;
   PERFORM 1 FROM private.kalshi_account_worker_lease WHERE execution_account_id=p_account
    AND owner_user_id=p_subject FOR UPDATE;
 END IF;
 SELECT * INTO STRICT c FROM private.strata_direct_review_custody_v1
  WHERE id=p_custody AND account_id=p_account AND owner_user_id=p_subject AND service_binding=p_binding
    AND configured_at<=clock_timestamp() AND revoked_at IS NULL AND valid_until>clock_timestamp();
 IF writing THEN
   PERFORM 1 FROM private.strata_runtime_auth_user_v1 WHERE id=p_subject FOR SHARE;
   PERFORM 1 FROM private.kalshi_connection_credentials k WHERE k.owner_user_id=p_subject
     AND k.financial_account_id=c.financial_account_id AND k.revoked_at IS NULL
     AND k.role IN ('restricted_execution','verification') FOR SHARE;
   PERFORM 1 FROM public.strata_configured_stake WHERE execution_account_id=p_account FOR UPDATE;
   PERFORM 1 FROM public.v13_live_money_policy WHERE execution_account_id=p_account AND state='APPROVED' FOR UPDATE;
   PERFORM pg_advisory_xact_lock_shared(1958371201,1);
 END IF;
 IF c.account_id IS DISTINCT FROM 'strata-account-'||left(encode(sha256(convert_to(
     'strata:v13:'||c.provider_connection_id::text||':1:2','UTF8')),'hex'),24)
   OR (SELECT count(*) FROM private.kalshi_connection_credentials k WHERE k.owner_user_id=p_subject
     AND k.financial_account_id=c.financial_account_id AND k.revoked_at IS NULL
     AND k.role IN ('restricted_execution','verification'))<>2
 THEN RAISE EXCEPTION 'held_credential_ambiguous'; END IF;
 SELECT e.id::text AS exec_id,v.id::text AS verify_id,e.key_fingerprint AS execution,v.key_fingerprint AS verification,
    extract(epoch FROM e.verified_at)::text AS exec_at,extract(epoch FROM v.verified_at)::text AS verify_at
   INTO STRICT pair FROM private.strata_runtime_auth_user_v1 u
   JOIN private.kalshi_connection_credentials e ON e.owner_user_id=u.id AND e.financial_account_id=c.financial_account_id
   JOIN private.kalshi_connection_credentials v ON v.owner_user_id=u.id AND v.financial_account_id=c.financial_account_id
   WHERE u.id=p_subject AND u.email_confirmed_at IS NOT NULL AND (u.banned_until IS NULL OR u.banned_until<=clock_timestamp())
     AND e.role='restricted_execution' AND v.role='verification' AND e.revoked_at IS NULL AND v.revoked_at IS NULL
     AND e.provider_connection_id=c.provider_connection_id AND v.provider_connection_id=c.provider_connection_id
     AND e.key_fingerprint=c.execution_fingerprint AND v.key_fingerprint=c.verification_fingerprint
     AND e.verified_at<=clock_timestamp() AND v.verified_at<=clock_timestamp()
     AND e.verification_reason='credential_verified' AND v.verification_reason='credential_verified'
     AND e.key_fingerprint<>v.key_fingerprint;
 routing:=jsonb_build_object('connection',c.financial_account_id,'provider',c.provider_connection_id,
   'executionId',pair.exec_id,'verificationId',pair.verify_id,'executionAt',pair.exec_at,
   'verificationAt',pair.verify_at,'verification',pair.verification);
  diagnostic:=c.service_binding->'diagnostic';
  original_receipt:=format(
    '{"kind":"DIRECT_SCOPE_REVIEW_ONLY_V1","executionAuthority":"NONE","accountId":%s,"subaccount":1,"exchangeIndex":2,"executionFingerprint":%s,"verificationFingerprint":%s,"observedAtMs":%s,"ok":true,"balanceResponseDigest":%s,"keyMetadataDigest":%s}',
    to_json(c.account_id),to_json(pair.execution),to_json(pair.verification),
    (diagnostic->>'observedAtMs')::bigint,to_json(diagnostic->>'balanceResponseDigest'),to_json(diagnostic->>'keyMetadataDigest'));
  IF (encode(sha256(convert_to(original_receipt,'UTF8')),'hex')=diagnostic->>'receiptDigest'
    AND diagnostic->>'keyMetadataDigest' ~ '^[a-f0-9]{64}$'
    AND diagnostic->>'balanceResponseDigest' ~ '^[a-f0-9]{64}$'
    AND (diagnostic->>'observedAtMs')::bigint BETWEEN 1 AND floor(extract(epoch FROM c.configured_at)*1000))
    IS NOT TRUE THEN RETURN NULL; END IF;
 SELECT acct.revision::text AS revision,acct.owner_control_epoch::text AS epoch,acct.owner_held_policy AS held,
    acct.policy_id,acct.reconciled_at,acct.evidence_digest,acct.cash_micros::text AS cash,
    acct.fee_artifact_digest AS fee,lease.fencing_token::text AS fence,
    jsonb_build_object('id',saved.risk_preset_id,'amount',saved.configured_stake_cents,'capital',saved.risk_capital_cents,
       'revision',saved.revision,'presetRevision',saved.risk_preset_revision) AS stake
 INTO STRICT state_row FROM public.v13_production_account acct
 JOIN public.strata_configured_stake saved ON saved.execution_account_id=acct.id
 JOIN private.kalshi_account_worker_lease lease ON lease.execution_account_id=acct.id AND lease.owner_user_id=acct.owner_user_id
 WHERE acct.id=p_account AND acct.owner_user_id=p_subject AND acct.kalshi_connection_id=c.financial_account_id
   AND acct.key_fingerprint=c.execution_fingerprint AND acct.kill_switch AND NOT acct.execution_enabled
   AND acct.commissioned AND acct.subaccount=1 AND acct.exchange_index=2 AND acct.blocked_reason IS NULL
   AND acct.reserved_micros=0 AND acct.cash_precision_verified AND acct.reconciled_at<=clock_timestamp()
   AND acct.reconciled_at+interval '5 seconds'>clock_timestamp()
   AND lease.state='released' AND NOT lease.arm_requested AND NOT lease.account_kill
   AND lease.financial_account_id=c.financial_account_id AND lease.provider_connection_id=c.provider_connection_id
   AND lease.credential_fingerprint=c.execution_fingerprint
   AND EXISTS(SELECT FROM private.strata_champion_clear_v2 ready WHERE ready.account_id=acct.id)
   AND NOT EXISTS(SELECT FROM private.strata_owner_arm_attempt ar WHERE ar.execution_account_id=acct.id AND
    (ar.control_epoch>acct.owner_control_epoch OR (ar.control_epoch=acct.owner_control_epoch
     AND ar.state IN ('PREPARING','READY','STARTING','STARTED'))))
   AND NOT EXISTS(SELECT FROM private.strata_direct_rounding_authority d WHERE d.account_id=acct.id
    AND d.state='APPROVED' AND d.revoked_at IS NULL AND
    (d.run_binding->>'epoch' IS NULL OR (d.run_binding->>'epoch')::numeric>=acct.owner_control_epoch));
 SELECT NOT EXISTS(SELECT FROM private.kalshi_owner_topups WHERE execution_account_id=p_account AND state='active')
   AND NOT EXISTS(SELECT FROM private.strata_manual_profit_withdrawals WHERE execution_account_id=p_account AND state IN ('prepared','attempted','pending','uncertain'))
   AND NOT EXISTS(SELECT FROM private.kalshi_owner_shard_allocations WHERE execution_account_id=p_account AND state IN ('prepared','attempted','uncertain'))
   AND NOT EXISTS(SELECT FROM private.kalshi_owner_pilot_transfers WHERE execution_account_id=p_account AND state IN ('prepared','attempted','uncertain'))
   AND NOT EXISTS(SELECT FROM private.strata_auto_withdrawal_maintenance WHERE execution_account_id=p_account AND state IS DISTINCT FROM 'completed')
 INTO funding_clear;
 IF funding_clear IS NOT TRUE THEN RAISE EXCEPTION 'held_funding_in_progress'; END IF;
 SELECT * INTO STRICT p FROM public.v13_live_money_policy WHERE id=state_row.policy_id AND execution_account_id=p_account
  AND state='APPROVED' AND created_by=p_subject::text AND approved_by=created_by AND champion_selected_by=created_by
  AND entry_limit_source=version_name AND fee_policy_version='owner_attested_historical_terms_v1';
 SELECT cr.* INTO STRICT prev FROM private.strata_class_review_v2 cr
  WHERE cr.policy_id=p.id AND cr.account_id=p_account AND cr.owner_id=p_subject
   AND cr.policy_hash=p.policy_hash AND cr.predecessor=p.supersedes_policy_id AND cr.confirmed_at=p.approved_at
   AND cr.decision=encode(sha256(convert_to(cr.evidence::text,'UTF8')),'hex')
   AND cr.policy_id='class-v2-'||cr.release_sha||'-'||cr.decision
   AND NOT EXISTS(SELECT FROM private.strata_class_revocation_v2 rev WHERE rev.policy_id=p.id);
 IF state_row.held IS DISTINCT FROM jsonb_build_object('name','HOLD_TO_SETTLEMENT_V1','ownerId',p_subject,
      'accountId',p_account,'policyId',p.id,'policyHash',p.policy_hash)
 THEN RAISE EXCEPTION 'held_scope_changed'; END IF;
 SELECT m.model_id,
   jsonb_build_object('id',m.model_id,'owner',m.owner_user_id,'account',m.execution_account_id,
    'policyHash',m.approved_policy_hash,'source',m.official_source_digest,'release',m.release_commit_sha,
    'approvedAtMs',floor(extract(epoch FROM m.approved_at)*1000)::bigint,'mode',m.source_kind,
    'confirmation',m.confirmation,'policyVersion',m.policy_version,'formula',m.formula_version,'effectiveDate',m.effective_date,
    'sourceCaptureId',m.source_capture_id,'genuineSourceVerified',m.genuine_source_verified,
    'bindingVerified',m.approved_policy_hash=p.policy_hash AND m.official_source_digest=state_row.fee,
    'baselineId',b.baseline_id,'baselineKind',b.source_kind,'baselineDigest',b.content_sha256,
    'retainedDigest',encode(sha256(b.original_bytes),'hex'),'baselineDate',b.effective_date,
    'baselineFormula',b.formula_version,'baselineEnabled',b.source_kind=m.source_kind AND b.content_sha256=m.official_source_digest,
    'upload',CASE WHEN b.baseline_id='platform-upload-'||state_row.fee THEN
      (SELECT jsonb_build_object('id',up.upload_id::text,'latestId',(SELECT max(upload_id)::text FROM private.strata_platform_uploaded_fee_schedule),
         'baselineId',up.baseline_id,'terms',up.supported_terms_id,
         'withdrawn',EXISTS(SELECT FROM private.strata_platform_fee_withdrawal w WHERE w.upload_id=up.upload_id))
       FROM private.strata_platform_uploaded_fee_schedule up WHERE up.baseline_id=b.baseline_id ORDER BY up.upload_id DESC LIMIT 1)
     ELSE NULL END,
    'monitor',fs.monitor_state,'knownPublicationChange',fs.known_publication_change,'entryRevoked',fs.entry_revoked,
    'accountCaptureConflict',EXISTS(SELECT FROM private.strata_railway_official_fee_capture_v5 x
        WHERE x.execution_account_id=p_account AND x.content_sha256 IS DISTINCT FROM state_row.fee),
    'platformCaptureConflict',EXISTS(SELECT FROM private.strata_platform_official_fee_capture_v1 x
        WHERE x.content_sha256 IS DISTINCT FROM state_row.fee))
  INTO STRICT source_model,source_info
  FROM private.strata_durable_owner_fee_model m
  JOIN private.strata_durable_owner_fee_state fs USING(model_id)
  JOIN private.strata_durable_historical_baseline b ON b.baseline_id=m.historical_baseline_id
  WHERE m.execution_account_id=p_account AND m.owner_user_id=p_subject AND m.approved_policy_hash=p.policy_hash
   AND p.fee_source_url='strata-durable-owner-fee://'||m.model_id::text AND m.official_source_digest=state_row.fee;
 -- Confirm the active receipt was issued under the same custody or the
 -- directly renewed, identical route and historical fee lineage.
 PERFORM 1
 FROM private.strata_direct_review_custody_v1 origin
 JOIN public.v13_live_money_policy predecessor ON predecessor.id=prev.predecessor
  AND predecessor.execution_account_id=p_account AND predecessor.policy_hash=prev.previous_hash
  AND predecessor.state='REVOKED' AND predecessor.approved_by=p_subject::text
 JOIN private.strata_durable_owner_fee_model old_fee
  ON old_fee.model_id::text=prev.evidence->>'previousModel' AND old_fee.owner_user_id=p_subject
  AND old_fee.execution_account_id=p_account AND old_fee.approved_policy_hash=predecessor.policy_hash
  AND predecessor.fee_source_url='strata-durable-owner-fee://'||old_fee.model_id::text
 JOIN private.strata_durable_owner_fee_state retired ON retired.model_id=old_fee.model_id AND retired.entry_revoked
 JOIN private.strata_durable_owner_fee_model active_fee
  ON active_fee.model_id=source_model AND active_fee.model_id<>old_fee.model_id
  AND active_fee.model_id::text=prev.evidence->>'successorModel'
  AND active_fee.release_commit_sha=prev.evidence->>'modelOrigin'
  AND active_fee.historical_baseline_id=prev.evidence->>'baseline'
  AND old_fee.release_commit_sha=active_fee.release_commit_sha AND old_fee.approved_at<=prev.confirmed_at
  AND old_fee.source_capture_id IS NULL AND NOT old_fee.genuine_source_verified
  AND old_fee.source_kind=active_fee.source_kind AND old_fee.confirmation=active_fee.confirmation
  AND old_fee.policy_version=active_fee.policy_version AND old_fee.formula_version=active_fee.formula_version
  AND old_fee.effective_date=active_fee.effective_date AND old_fee.historical_baseline_id=active_fee.historical_baseline_id
  AND old_fee.official_source_digest=active_fee.official_source_digest
 WHERE origin.id::text=prev.evidence->>'custody' AND origin.account_id=p_account AND origin.owner_user_id=p_subject
  AND origin.execution_fingerprint=c.execution_fingerprint AND origin.verification_fingerprint=c.verification_fingerprint
  AND origin.financial_account_id=c.financial_account_id AND origin.provider_connection_id=c.provider_connection_id
  AND origin.configured_at<=prev.confirmed_at AND prev.confirmed_at<origin.valid_until
  AND (origin.id=c.id OR (origin.valid_until<=origin.revoked_at AND (
    origin.revoked_at=c.configured_at OR
    -- A stopped renewal may be rebound at most twice before use. Read
    -- every interval on this account, including malformed overlaps. The
    -- rebind transaction verifies the consumed signer receipt and that
    -- neither intermediate slot issued a decision. Never extend expiry.
    (SELECT count(*) BETWEEN 1 AND 2
       AND count(DISTINCT hop.id)=count(*)
       AND count(DISTINCT (hop.service_binding->>'issuerRevision'))=count(*)
       AND count(DISTINCT (hop.service_binding->>'issuerSourceDigest'))=count(*)
       AND max(hop.revoked_at)=c.configured_at
       AND bool_and((hop.configured_at=hop.previous_end
        AND hop.configured_at<hop.revoked_at AND hop.revoked_at<c.valid_until
        AND hop.valid_until=c.valid_until
        AND hop.owner_user_id=c.owner_user_id AND hop.financial_account_id=c.financial_account_id
        AND hop.provider_connection_id=c.provider_connection_id
        AND hop.execution_fingerprint=c.execution_fingerprint
        AND hop.verification_fingerprint=c.verification_fingerprint
        AND hop.service_binding-ARRAY['issuerRevision','issuerSourceDigest']=
            c.service_binding-ARRAY['issuerRevision','issuerSourceDigest']
        AND hop.service_binding->>'issuerRevision' ~ '^[0-9a-f]{40}$'
        AND hop.service_binding->>'issuerSourceDigest' ~ '^[0-9a-f]{64}$'
        AND hop.service_binding->>'issuerRevision' NOT IN (prev.release_sha,sha)
        AND hop.service_binding->>'issuerSourceDigest' NOT IN
           (prev.evidence->>'source',p_binding->>'issuerSourceDigest')
        AND NOT EXISTS(SELECT FROM private.strata_class_review_v2 used
           WHERE used.account_id=p_account AND used.evidence->>'custody'=hop.id::text)
        AND NOT EXISTS(SELECT FROM private.strata_direct_rounding_authority issued_run
           WHERE issued_run.account_id=p_account
             AND issued_run.run_binding->>'releaseSha'=hop.service_binding->>'issuerRevision')) IS TRUE)
     FROM (SELECT bridge.*,lag(bridge.revoked_at,1,origin.revoked_at)
       OVER (ORDER BY bridge.configured_at,bridge.id) AS previous_end
       FROM private.strata_direct_review_custody_v1 bridge
       WHERE bridge.account_id=p_account AND bridge.id NOT IN (origin.id,c.id)
         AND (bridge.configured_at>=origin.revoked_at OR bridge.revoked_at IS NULL
              OR bridge.revoked_at>origin.revoked_at)) hop)
  )))
  AND origin.service_binding->>'issuerRevision'=prev.release_sha
  AND origin.service_binding->>'issuerSourceDigest'=prev.evidence->>'source'
  AND origin.service_binding-ARRAY['issuerRevision','issuerSourceDigest']=c.service_binding-ARRAY['issuerRevision','issuerSourceDigest']
  AND prev.evidence @> routing AND prev.evidence->>'execution'=pair.execution
  AND prev.evidence->>'documentation'=p_binding->>'documentationPolicyDigest'
  AND prev.evidence->>'diagnostic'=diagnostic->>'receiptDigest'
  AND prev.evidence->>'feeDigest'=state_row.fee AND prev.evidence->>'feeVersion'=p.fee_policy_version
  AND prev.evidence->>'formula'=p.fee_formula_version
  AND prev.evidence->>'rules'=encode(sha256(convert_to('DIRECT_OWNER_RUN_V2:1:2:CHAMPION:NATIVE_ZERO:'||
         (p_binding->>'documentationPolicyDigest'),'UTF8')),'hex');
 IF NOT FOUND THEN RAISE EXCEPTION 'held_prior_chain_unverified'; END IF;
 snapshot_ms:=floor(extract(epoch FROM clock_timestamp())*1000)::bigint;
 expiry_ms:=floor(extract(epoch FROM c.valid_until)*1000)::bigint;
 IF mode IN ('snapshot','locked') THEN
   RETURN jsonb_build_object('now',snapshot_ms,'owner',p_subject,'account',p_account,
    'sha',sha,'issuerDigest',p_binding->>'issuerSourceDigest','custody',p_custody,'custodyExpires',expiry_ms,
    'policy',to_jsonb(p),'proofDigest',prev.decision,'priorChainVerified',true,
    'held',state_row.held,'stake',state_row.stake,'accountRevision',state_row.revision,'epoch',state_row.epoch,
    'fence',state_row.fence,'route',routing,'credentialBinding',encode(sha256(convert_to(routing::text,'UTF8')),'hex'),
    'executionFingerprint',pair.execution,'killSwitch',true,'executionEnabled',false,'released',true,
    'accountClear',funding_clear,'armRequested',false,'flat',true,'cashMicros',state_row.cash,
    'reservedMicros','0','signedCashDigest',state_row.evidence_digest,
    'signedAt',floor(extract(epoch FROM state_row.reconciled_at)*1000)::bigint,
    'evidenceValidUntilMs',expiry_ms,'model',source_info);
 END IF;
 proof:=p_input->'fields';
 issued:=(proof->>'issued')::timestamptz;
 at_time:=(p_input->>'approvedAt')::timestamptz;
 next_hash:=p_input->>'nextHash';
 successor:=(proof->>'nonce')::uuid;
 fee_ms:=p.max_fee_evidence_age_ms;
 fingerprint:=encode(sha256(convert_to(proof::text,'UTF8')),'hex');
 valid_before:=least(c.valid_until,issued+interval '120 seconds',
   state_row.reconciled_at+interval '5 seconds',to_timestamp((p_input->>'expiresMs')::bigint/1000.0));
 -- Reconstruct all durable routing and credential fields from the locked
 -- records. No caller-controlled amount can replace the approved terms.
 terms:=routing||jsonb_build_object('rules',encode(sha256(convert_to('DIRECT_OWNER_RUN_V2:1:2:CHAMPION:NATIVE_ZERO:'||
    (p_binding->>'documentationPolicyDigest'),'UTF8')),'hex'),
   'documentation',p_binding->>'documentationPolicyDigest','diagnostic',diagnostic->>'receiptDigest',
   'source',p_binding->>'issuerSourceDigest','custody',c.id,'execution',pair.execution,
   'accountRevision',state_row.revision,'cashDigest',state_row.evidence_digest,'cashMicros',state_row.cash,
   'signedAtMs',floor(extract(epoch FROM state_row.reconciled_at)*1000)::bigint,
   'champion',p.strategy_parameter_set_id,'parameters',p.strategy_parameter_hash,'brtiMs',3000,
   'quoteMs',p.max_quote_age_ms,'observedOffer','IMMUTABLE_QUALIFICATION','sizing','WORST_PRICE_ALL_IN',
   'timeInForce','IOC','native','ONE_DISTINCT_SIGNED_TERMINAL_ZERO_SAME_CLASS');
 IF (p_input=jsonb_build_object('action','approve','fields',proof,'nextHash',next_hash,
    'approvedAt',p_input->'approvedAt','expiresMs',p_input->'expiresMs','digest',fingerprint)
    AND p_input->>'expiresMs' ~ '^[0-9]{13}$' AND at_time IS NOT NULL
    AND jsonb_typeof(p_input->'expiresMs')='number' AND jsonb_typeof(proof)='object' AND proof @> terms
    AND proof->>'previousCashDigest' ~ '^[a-f0-9]{64}$' AND proof->>'previousCashDigest'<>state_row.evidence_digest
    AND jsonb_typeof(proof->'confirmedAfterMs')='number'
    AND (proof->>'confirmedAfterMs')::bigint BETWEEN ceil(extract(epoch FROM issued)*1000)::bigint
        AND floor(extract(epoch FROM state_row.reconciled_at)*1000)::bigint
    AND issued>=c.configured_at AND at_time>=date_trunc('milliseconds',state_row.reconciled_at)
    AND at_time<=clock_timestamp() AND at_time<valid_before AND clock_timestamp()<valid_before)
 IS NOT TRUE THEN RAISE EXCEPTION 'held_credential_or_cash_changed'; END IF;
DECLARE
  a record;
  st record;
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
 SELECT revision,fee_artifact_digest,reconciled_at,owner_control_epoch,key_fingerprint,minimum_exit_micros INTO STRICT a FROM public.v13_production_account
   WHERE id=p_account AND owner_user_id=p_subject AND policy_id=p.id AND kill_switch AND NOT execution_enabled
     AND owner_control_epoch::text=proof->>'epoch' AND fee_artifact_digest=proof->>'feeDigest'
     AND key_fingerprint=proof->>'execution' AND commissioned AND subaccount=1 AND exchange_index=2
     AND blocked_reason IS NULL AND cash_precision_verified AND reserved_micros=0
     AND cash_micros>=amount::bigint*10000 AND evidence_digest=proof->>'cashDigest'
     AND revision::text=state_row.revision AND cash_micros::text=state_row.cash
     AND reconciled_at=state_row.reconciled_at AND reconciled_at+interval '5 seconds'>clock_timestamp()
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
 SELECT id,revision INTO STRICT st FROM public.strata_configured_stake WHERE execution_account_id=p_account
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

END;
