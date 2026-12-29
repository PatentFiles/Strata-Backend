  -- Only direct-review-plan.mjs rebind inserts this block into the owner binder.
  -- Replace an unused technical slot for a corrected build before its deadline.
  -- Renewal of expired custody remains a separate operation.
  DECLARE
    previous private.strata_direct_review_custody_v1%ROWTYPE;
    old_slot CONSTANT uuid:='@@OLD_SLOT@@';
    old_deadline CONSTANT timestamptz:='@@OLD_UNTIL@@';
    old_digest CONSTANT text:='@@OLD_DIGEST@@';
    cutover timestamptz;
    first_install boolean;
    renewal_started timestamptz;
  BEGIN
    IF current_setting('server_version_num')::int/10000<>17 OR current_database()<>'postgres'
       OR current_setting('session_replication_role')<>'origin'
       OR current_setting('transaction_isolation')<>'read committed'
       OR old_slot=slot OR old_deadline<>deadline OR old_deadline<=clock_timestamp()
       OR NOT pg_try_advisory_xact_lock(72521347)
    THEN RAISE EXCEPTION 'custody_rebind_input_refused'; END IF;

    -- The existing binder already holds the owner and credential rows.
    -- All issuers lock this account before its custody. Exclude changes to
    -- this account, policy, stake and lease without freezing other owners.
    SET LOCAL row_security=off;
    PERFORM 1 FROM public.v13_production_account a
      WHERE a.id=target AND a.owner_user_id=row_data.owner FOR UPDATE NOWAIT;
    IF NOT FOUND THEN RAISE EXCEPTION 'custody_account_unavailable'; END IF;
    PERFORM 1 FROM private.kalshi_account_worker_lease WHERE execution_account_id=target FOR UPDATE NOWAIT;
    PERFORM 1 FROM public.strata_configured_stake WHERE execution_account_id=target FOR SHARE NOWAIT;
    PERFORM 1 FROM public.v13_live_money_policy WHERE execution_account_id=target FOR SHARE NOWAIT;
    PERFORM 1 FROM private.strata_direct_review_custody_v1 WHERE account_id=target FOR UPDATE NOWAIT;
    -- Preserve the original fleet-idle requirement before the first class
    -- decision. A signed account correction has its own consumed receipt.
    first_install:=NOT EXISTS(SELECT FROM private.strata_class_review_v2 WHERE account_id=target);
    IF NOT EXISTS(SELECT FROM pg_class WHERE oid='private.strata_champion_clear_v2'::regclass
          AND relowner=current_user::regrole AND reloptions @> ARRAY['security_barrier=true','security_invoker=false']
          AND encode(sha256(convert_to(pg_get_viewdef(oid,false),'UTF8')),'hex')='15f2a36506ea1fab2ed7638507577d64f4d0d06c2b29bccc4fc5bd32efbeb2c3')
       OR EXISTS(SELECT FROM public.v13_production_account a
          WHERE (first_install OR a.id=target) AND (a.execution_enabled IS DISTINCT FROM false OR a.kill_switch IS DISTINCT FROM true
             OR a.blocked_reason IS NOT NULL OR a.reserved_micros IS DISTINCT FROM 0
             OR NOT EXISTS(SELECT FROM private.strata_champion_clear_v2 f WHERE f.account_id=a.id)))
       OR EXISTS(SELECT FROM private.kalshi_account_worker_lease WHERE (first_install OR execution_account_id=target) AND (state IS DISTINCT FROM 'released'
          OR arm_requested IS DISTINCT FROM false OR account_kill IS DISTINCT FROM false))
       OR NOT EXISTS(SELECT FROM private.kalshi_account_worker_lease WHERE execution_account_id=target
          AND owner_user_id=row_data.owner AND financial_account_id=row_data.financial
          AND provider_connection_id=row_data.provider AND credential_fingerprint=row_data.execution
          AND released_at IS NOT NULL AND fencing_token>0)
       OR EXISTS(SELECT FROM private.strata_owner_arm_attempt r JOIN public.v13_production_account a
          ON r.execution_account_id=a.id WHERE (first_install OR a.id=target) AND (r.control_epoch>a.owner_control_epoch
          OR (r.control_epoch=a.owner_control_epoch AND r.state IN ('PREPARING','READY','STARTING','STARTED'))))
       OR EXISTS(SELECT FROM private.kalshi_owner_topups WHERE (first_install OR execution_account_id=target) AND state='active')
       OR EXISTS(SELECT FROM private.strata_manual_profit_withdrawals WHERE (first_install OR execution_account_id=target) AND state IN ('prepared','attempted','pending','uncertain'))
       OR EXISTS(SELECT FROM private.kalshi_owner_shard_allocations WHERE (first_install OR execution_account_id=target) AND state IN ('prepared','attempted','uncertain'))
       OR EXISTS(SELECT FROM private.kalshi_owner_pilot_transfers WHERE (first_install OR execution_account_id=target) AND state IN ('prepared','attempted','uncertain'))
       OR EXISTS(SELECT FROM private.strata_auto_withdrawal_maintenance WHERE (first_install OR execution_account_id=target) AND state IS DISTINCT FROM 'completed')
    THEN RAISE EXCEPTION 'custody_rebind_not_stopped'; END IF;

    SELECT * INTO previous FROM private.strata_direct_review_custody_v1 WHERE id=old_slot FOR UPDATE;
    IF NOT FOUND OR (previous.account_id=target AND previous.owner_user_id=row_data.owner
       AND previous.financial_account_id=row_data.financial AND previous.provider_connection_id=row_data.provider
       AND previous.execution_fingerprint=row_data.execution AND previous.verification_fingerprint=row_data.verification
       AND previous.valid_until=old_deadline AND previous.configured_at<clock_timestamp()
       AND (diagnostic->>'observedAtMs')::bigint<=floor(extract(epoch FROM previous.configured_at)*1000)
       AND encode(sha256(convert_to(previous.service_binding::text,'UTF8')),'hex')=old_digest
       AND previous.service_binding->>'issuerRevision' ~ '^[0-9a-f]{40}$'
       AND previous.service_binding->>'issuerSourceDigest' ~ '^[0-9a-f]{64}$'
       AND previous.service_binding->>'issuerRevision'<>binding->>'issuerRevision'
       -- Strategy-only releases may retain identical issuer code. The exact
       -- predecessor, changed revision, account, signer, unused scope and
       -- unchanged deadline still bind this metadata-only transition.
       AND binding->>'issuerSourceDigest' ~ '^[a-f0-9]{64}$'
       AND previous.service_binding-ARRAY['issuerRevision','issuerSourceDigest']
          =binding-ARRAY['issuerRevision','issuerSourceDigest']) IS NOT TRUE
    THEN RAISE EXCEPTION 'custody_predecessor_drift'; END IF;
    -- A signed stopped renewal can follow the existing, immutable C52/53
    -- class decision. Accept only that exact predecessor. It must be from
    -- a different, retired custody and cannot authorize the replacement.
    -- No review, mandate, policy, account or expiry is mutated here.
    renewal_started:=previous.configured_at;
    IF NOT first_install THEN
      IF NOT EXISTS(SELECT FROM pg_proc p WHERE p.oid=to_regprocedure(
            'private.strata_held_stake_gate_v1(uuid,jsonb,uuid,text,jsonb)')
            AND p.proowner='strata_champion_policy_writer'::regrole AND p.prosecdef
            AND encode(sha256(convert_to(p.prosrc,'UTF8')),'hex')='e03636fbe2a8f07344040820f09af2531dd5ef3b14cfddb59c6f7e01a1b09d9d')
        OR (SELECT count(*) FROM private.strata_class_review_v2 WHERE account_id=target)<>1
      THEN RAISE EXCEPTION 'custody_rebind_unverified_class_history'; END IF;
      -- The signed stopped renewal is the one root. Account rows are
      -- locked above. Inspect all intervals from the root to the unused
      -- current slot, rather than trusting the immediately prior image.
      BEGIN
         SELECT renewed.configured_at INTO STRICT renewal_started
         FROM private.strata_class_review_v2 r
          JOIN public.v13_production_account a ON a.id=r.account_id AND a.owner_user_id=r.owner_id
          JOIN public.v13_live_money_policy p ON p.execution_account_id=a.id AND p.id=a.policy_id
          JOIN public.strata_configured_stake s ON s.execution_account_id=a.id
          JOIN private.strata_direct_review_custody_v1 prior ON prior.id::text=r.evidence->>'custody'
           AND prior.owner_user_id=r.owner_id AND prior.account_id=r.account_id
          JOIN private.strata_direct_review_custody_v1 renewed ON renewed.account_id=target
           AND renewed.configured_at=prior.revoked_at AND renewed.valid_until=previous.valid_until
          JOIN private.stopped_signer_request_v1 q ON q.next_id=renewed.id AND q.account=a.id AND q.owner_id=r.owner_id
          JOIN private.stopped_signer_consumed_v1 z ON z.nonce=q.nonce
          JOIN private.stopped_signer_claim_v1 claim ON claim.nonce=q.nonce
          JOIN private.stopped_signer_observation_v1 o ON o.nonce=q.nonce
         WHERE r.account_id=target AND r.owner_id=row_data.owner AND r.policy_id=p.id
           AND r.policy_hash=p.policy_hash AND p.state='APPROVED'
           AND p.entry_limit_source='DIRECT_CHAMPION_IOC_V2:SCOUT=520000:CONFIRM=530000:NATIVE_ZERO=1'
           AND a.owner_held_policy->>'name'='HOLD_TO_SETTLEMENT_V1'
           AND a.owner_held_policy->>'policyHash'=p.policy_hash
           AND q.epoch+1=a.owner_control_epoch AND q.policy=r.policy_hash
           AND q.stake_revision=s.revision AND q.stake_cents=s.configured_stake_cents
           AND q.revision=renewed.service_binding->>'issuerRevision' AND q.valid_until=renewed.valid_until
           AND renewed.id NOT IN (prior.id,slot) AND renewed.configured_at<renewed.valid_until
           AND renewed.service_binding->>'issuerSourceDigest' ~ '^[0-9a-f]{64}$'
           AND q.revision NOT IN (r.release_sha,binding->>'issuerRevision')
           AND renewed.service_binding->>'issuerSourceDigest' NOT IN
             (r.evidence->>'source',binding->>'issuerSourceDigest')
           AND (SELECT count(*) FILTER(WHERE hop.id=renewed.id)=1
                AND count(*) FILTER(WHERE hop.id=old_slot)=1
                AND count(DISTINCT hop.id)=count(*)
                AND count(DISTINCT (hop.service_binding->>'issuerRevision'))=count(*)
                AND count(DISTINCT (hop.service_binding->>'issuerSourceDigest'))=count(*)
                AND max(hop.configured_at)=previous.configured_at
                AND bool_and((hop.configured_at=hop.previous_end
                 AND hop.configured_at<hop.valid_until
                 AND (hop.id=old_slot OR (hop.configured_at<hop.revoked_at
                   AND hop.revoked_at<=previous.configured_at))
                 AND to_jsonb(hop)-ARRAY['id','service_binding','configured_at','revoked_at','previous_end']=
                     to_jsonb(previous)-ARRAY['id','service_binding','configured_at','revoked_at']
                 AND hop.service_binding-ARRAY['issuerRevision','issuerSourceDigest']=
                     binding-ARRAY['issuerRevision','issuerSourceDigest']
                 AND hop.service_binding->>'issuerRevision' ~ '^[0-9a-f]{40}$'
                 AND hop.service_binding->>'issuerSourceDigest' ~ '^[0-9a-f]{64}$'
                 AND hop.service_binding->>'issuerRevision' NOT IN (r.release_sha,binding->>'issuerRevision')
                 AND hop.service_binding->>'issuerSourceDigest' NOT IN
                     (r.evidence->>'source',binding->>'issuerSourceDigest')
                 AND NOT EXISTS(SELECT FROM private.stopped_signer_request_v1 other_request
                    WHERE other_request.next_id=hop.id AND other_request.nonce<>q.nonce)
                 AND NOT EXISTS(SELECT FROM private.strata_direct_rounding_authority used
                    WHERE used.account_id=target
                      AND used.run_binding->>'releaseSha'=hop.service_binding->>'issuerRevision')) IS TRUE)
              FROM (SELECT bridge.*,lag(bridge.revoked_at,1,prior.revoked_at)
                 OVER (ORDER BY bridge.configured_at,bridge.id) AS previous_end
               FROM private.strata_direct_review_custody_v1 bridge
               WHERE bridge.account_id=target AND bridge.id NOT IN (prior.id,slot)
                AND (bridge.configured_at>=prior.revoked_at OR bridge.revoked_at IS NULL
                     OR bridge.revoked_at>prior.revoked_at)) hop)
           AND prior.financial_account_id=row_data.financial AND prior.provider_connection_id=row_data.provider
           AND prior.execution_fingerprint=row_data.execution AND prior.verification_fingerprint=row_data.verification
           AND prior.service_binding-ARRAY['issuerRevision','issuerSourceDigest']=
               binding-ARRAY['issuerRevision','issuerSourceDigest']
           AND prior.service_binding->>'issuerSourceDigest'=r.evidence->>'source'
           AND r.evidence->>'source' NOT IN (previous.service_binding->>'issuerSourceDigest',binding->>'issuerSourceDigest')
           AND o.observed_ms BETWEEN q.created_ms AND claim.claimed_ms
           AND z.decided_ms BETWEEN claim.claimed_ms AND q.created_ms+5000
           AND prior.id=q.old_id AND prior.id NOT IN(old_slot,slot) AND prior.revoked_at=renewed.configured_at
           AND prior.valid_until<=prior.revoked_at AND r.confirmed_at>=prior.configured_at
           AND r.confirmed_at<prior.valid_until AND r.confirmed_at<renewed.configured_at
           AND r.release_sha=prior.service_binding->>'issuerRevision'
           AND r.release_sha NOT IN(previous.service_binding->>'issuerRevision',binding->>'issuerRevision')
           AND r.decision=encode(sha256(convert_to(r.evidence::text,'UTF8')),'hex')
           AND r.evidence->>'epoch' ~ '^[1-9][0-9]*$' AND (r.evidence->>'epoch')::numeric<q.epoch
           AND r.evidence @> jsonb_build_object('owner',r.owner_id,'account',r.account_id,'aal','aal2',
             'action','approve','sha',r.release_sha,'hash',r.previous_hash,'previous',r.predecessor,
             'hold','HOLD_TO_SETTLEMENT_V1','version',p.entry_limit_source);
      EXCEPTION WHEN no_data_found OR too_many_rows THEN
        RAISE EXCEPTION 'custody_rebind_unverified_class_history';
      END;
      IF EXISTS(SELECT FROM private.strata_owner_sha_approvals WHERE execution_account_id=target
                  AND confirmed_at>=date_trunc('milliseconds',renewal_started))
      THEN RAISE EXCEPTION 'custody_rebind_decision_exists'; END IF;
      IF EXISTS(SELECT FROM private.strata_held_cash_request_v1 request
         WHERE request.account=target
           AND request.deadline_ms>floor(extract(epoch FROM clock_timestamp())*1000))
      THEN RAISE EXCEPTION 'custody_rebind_inflight_request'; END IF;
    END IF;
    IF EXISTS(SELECT FROM private.strata_class_revocation_v2 x JOIN private.strata_class_review_v2 r USING(policy_id)
                WHERE r.account_id=target)
       OR EXISTS(SELECT FROM private.strata_owner_arm_attempt WHERE execution_account_id=target
                   AND created_at>=date_trunc('milliseconds',renewal_started))
       OR EXISTS(SELECT FROM private.strata_direct_rounding_authority d JOIN public.v13_production_account a
          ON d.account_id=a.id WHERE d.account_id=target AND (d.issued_at>=date_trunc('milliseconds',renewal_started)
          OR (d.state='APPROVED' AND d.revoked_at IS NULL
            AND (d.run_binding->>'epoch' IS NULL OR (d.run_binding->>'epoch')::numeric>=a.owner_control_epoch))))
       OR EXISTS(SELECT FROM private.strata_direct_rounding_review_audit WHERE account_id=target
          AND review_bytes::jsonb#>>'{evidence,custodyId}' IN (
           SELECT id::text FROM private.strata_direct_review_custody_v1
             WHERE account_id=target AND configured_at>=renewal_started
           UNION ALL SELECT slot::text))
    THEN RAISE EXCEPTION 'custody_rebind_decision_exists'; END IF;

    -- An ambiguous commit may be read back only as the identical linked pair.
    IF previous.revoked_at IS NULL THEN
      IF EXISTS(SELECT FROM private.strata_direct_review_custody_v1 WHERE id=slot)
        THEN RAISE EXCEPTION 'custody_replacement_exists'; END IF;
      cutover:=clock_timestamp();
      UPDATE private.strata_direct_review_custody_v1 SET revoked_at=cutover WHERE id=old_slot AND revoked_at IS NULL;
      IF NOT FOUND THEN RAISE EXCEPTION 'custody_predecessor_drift'; END IF;
    ELSE
      cutover:=previous.revoked_at;
      PERFORM 1 FROM private.strata_direct_review_custody_v1
        WHERE id=slot AND configured_at=cutover AND revoked_at IS NULL FOR UPDATE;
      IF NOT FOUND THEN RAISE EXCEPTION 'custody_predecessor_retired'; END IF;
    END IF;
    -- @@BIND_SLOT@@
    IF cutover<=previous.configured_at OR cutover>clock_timestamp() OR deadline<=clock_timestamp()
       OR NOT EXISTS(SELECT FROM private.strata_direct_review_custody_v1 c WHERE c.id=old_slot AND c.revoked_at=cutover
           AND to_jsonb(c)-'revoked_at'=to_jsonb(previous)-'revoked_at')
       OR NOT EXISTS(SELECT FROM private.strata_direct_review_custody_v1 c WHERE c.id=slot
           AND c.configured_at=cutover AND c.service_binding=binding AND c.revoked_at IS NULL
           AND to_jsonb(c)-ARRAY['id','service_binding','configured_at','revoked_at']
               =to_jsonb(previous)-ARRAY['id','service_binding','configured_at','revoked_at'])
    THEN RAISE EXCEPTION 'custody_replacement_unverified'; END IF;
  END;
