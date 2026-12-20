  -- Only direct-review-plan.mjs rebind inserts this block into the owner binder.
  -- Replace an unused technical slot for a corrected build before its deadline.
  -- Renewal of expired custody remains a separate operation.
  DECLARE
    previous private.strata_direct_review_custody_v1%ROWTYPE;
    old_slot CONSTANT uuid:='@@OLD_SLOT@@';
    old_deadline CONSTANT timestamptz:='@@OLD_UNTIL@@';
    old_digest CONSTANT text:='@@OLD_DIGEST@@';
    cutover timestamptz;
  BEGIN
    IF current_setting('server_version_num')::int/10000<>17 OR current_database()<>'postgres'
       OR current_setting('session_replication_role')<>'origin'
       OR current_setting('transaction_isolation')<>'read committed'
       OR old_slot=slot OR old_deadline<>deadline OR old_deadline<=clock_timestamp()
       OR NOT pg_try_advisory_xact_lock(72521347)
    THEN RAISE EXCEPTION 'custody_rebind_input_refused'; END IF;

    -- Refuse hidden rows. The common binder already holds the owner, account
    -- and credential rows. Serialize even inserts into initially empty tables.
    SET LOCAL row_security=off;
    LOCK TABLE public.v13_production_account,private.kalshi_account_worker_lease,private.strata_owner_arm_attempt,
      public.v13_production_intent,public.v13_production_position,public.v13_live_money_policy,
      private.strata_emergency_exit_reservations,private.strata_protective_exit_local_no_send,
      private.strata_economic_exit_discharge,private.strata_economic_settlement_receipt,
      public.v13_production_event,private.strata_economic_exit_discharge_cancel,
      private.strata_economic_settlement_cancel,private.strata_direct_rounding_authority,
      private.strata_direct_rounding_review_audit,private.strata_direct_review_custody_v1,
      private.strata_class_review_v2,private.strata_class_revocation_v2,
      private.kalshi_owner_topups,private.strata_manual_profit_withdrawals,private.kalshi_owner_shard_allocations,
      private.kalshi_owner_pilot_transfers,private.strata_auto_withdrawal_maintenance
      IN SHARE ROW EXCLUSIVE MODE;
    IF NOT EXISTS(SELECT FROM pg_class WHERE oid='private.strata_champion_clear_v2'::regclass
          AND relowner=current_user::regrole AND reloptions @> ARRAY['security_barrier=true','security_invoker=false']
          AND encode(sha256(convert_to(pg_get_viewdef(oid,false),'UTF8')),'hex')='15f2a36506ea1fab2ed7638507577d64f4d0d06c2b29bccc4fc5bd32efbeb2c3')
       OR EXISTS(SELECT FROM public.v13_production_account a
          WHERE a.execution_enabled IS DISTINCT FROM false OR a.kill_switch IS DISTINCT FROM true
             OR a.blocked_reason IS NOT NULL OR a.reserved_micros IS DISTINCT FROM 0
             OR NOT EXISTS(SELECT FROM private.strata_champion_clear_v2 f WHERE f.account_id=a.id))
       OR EXISTS(SELECT FROM private.kalshi_account_worker_lease WHERE state IS DISTINCT FROM 'released'
          OR arm_requested IS DISTINCT FROM false OR account_kill IS DISTINCT FROM false)
       OR NOT EXISTS(SELECT FROM private.kalshi_account_worker_lease WHERE execution_account_id=target
          AND owner_user_id=row_data.owner AND financial_account_id=row_data.financial
          AND provider_connection_id=row_data.provider AND credential_fingerprint=row_data.execution
          AND released_at IS NOT NULL AND fencing_token>0)
       OR EXISTS(SELECT FROM private.strata_owner_arm_attempt r JOIN public.v13_production_account a
          ON r.execution_account_id=a.id WHERE r.control_epoch>a.owner_control_epoch
          OR (r.control_epoch=a.owner_control_epoch AND r.state IN ('PREPARING','READY','STARTING','STARTED')))
       OR EXISTS(SELECT FROM private.kalshi_owner_topups WHERE state='active')
       OR EXISTS(SELECT FROM private.strata_manual_profit_withdrawals WHERE state IN ('prepared','attempted','pending','uncertain'))
       OR EXISTS(SELECT FROM private.kalshi_owner_shard_allocations WHERE state IN ('prepared','attempted','uncertain'))
       OR EXISTS(SELECT FROM private.kalshi_owner_pilot_transfers WHERE state IN ('prepared','attempted','uncertain'))
       OR EXISTS(SELECT FROM private.strata_auto_withdrawal_maintenance WHERE state IS DISTINCT FROM 'completed')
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
    IF EXISTS(SELECT FROM private.strata_class_review_v2) OR EXISTS(SELECT FROM private.strata_class_revocation_v2)
       OR EXISTS(SELECT FROM private.strata_direct_rounding_authority d JOIN public.v13_production_account a
          ON d.account_id=a.id WHERE (d.account_id=target AND d.issued_at>=date_trunc('milliseconds',previous.configured_at))
          OR (d.state='APPROVED' AND d.revoked_at IS NULL
            AND (d.run_binding->>'epoch' IS NULL OR (d.run_binding->>'epoch')::numeric>=a.owner_control_epoch)))
       OR EXISTS(SELECT FROM private.strata_direct_rounding_review_audit WHERE account_id=target
          AND review_bytes::jsonb#>>'{evidence,custodyId}' IN (old_slot::text,slot::text))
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
