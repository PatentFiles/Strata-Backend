  -- Inserted by direct-review-plan.mjs only after the ordinary binder has
  -- verified the installation, authenticated owner, both keys and receipt.
  -- old digest = encode(sha256(convert_to(service_binding::text,'UTF8')),'hex')
  -- Read the old UUID, digest and deadline under controlled operator access.
  -- No prior owner decision, authority, run, role or grant is replaced.
  DECLARE
    previous private.strata_direct_review_custody_v1%ROWTYPE;
    old_slot CONSTANT uuid:='@@OLD_SLOT@@';
    old_deadline CONSTANT timestamptz:='@@OLD_UNTIL@@';
    old_digest CONSTANT text:='@@OLD_DIGEST@@';
    cutover timestamptz;
  BEGIN
    IF current_setting('server_version_num')::int/10000<>17
       OR current_setting('session_replication_role')<>'origin'
       OR current_setting('transaction_isolation')<>'read committed'
       OR old_slot=slot OR old_deadline>clock_timestamp()
       OR NOT pg_try_advisory_xact_lock(72521347)
    THEN RAISE EXCEPTION 'custody_renewal_input_refused'; END IF;

    -- The account was locked first by the common binder. The stopped,
    -- released lease and current epoch must agree even for a repeated plan.
    PERFORM 1 FROM public.v13_production_account a
      JOIN private.kalshi_account_worker_lease w
        ON w.execution_account_id=a.id AND w.owner_user_id=a.owner_user_id
       AND w.financial_account_id=a.kalshi_connection_id AND w.provider_connection_id=row_data.provider
       AND w.credential_fingerprint=row_data.execution
      WHERE a.id=target AND a.owner_user_id=row_data.owner
        AND NOT a.execution_enabled AND a.kill_switch
        AND w.state='released' AND NOT w.arm_requested AND NOT w.account_kill
        AND EXISTS(SELECT FROM private.strata_maintenance_flat_v1 f WHERE f.account_id=a.id)
        AND NOT EXISTS(SELECT FROM private.strata_owner_arm_attempt r WHERE r.execution_account_id=a.id
          AND r.control_epoch=a.owner_control_epoch AND r.state IN ('PREPARING','READY','STARTING','STARTED'))
        AND NOT EXISTS(SELECT FROM private.strata_direct_rounding_authority d WHERE d.account_id=a.id
          AND d.state='APPROVED' AND d.revoked_at IS NULL AND d.run_binding->>'epoch'=a.owner_control_epoch::text)
      FOR SHARE OF w;
    IF NOT FOUND THEN RAISE EXCEPTION 'custody_renewal_not_stopped'; END IF;

    SELECT * INTO previous FROM private.strata_direct_review_custody_v1
      WHERE id=old_slot FOR UPDATE;
    IF NOT FOUND OR (previous.account_id=target AND previous.owner_user_id=row_data.owner
       AND previous.financial_account_id=row_data.financial AND previous.provider_connection_id=row_data.provider
       AND previous.execution_fingerprint=row_data.execution AND previous.verification_fingerprint=row_data.verification
       AND previous.valid_until=old_deadline
       AND (diagnostic->>'observedAtMs')::bigint<=floor(extract(epoch FROM previous.configured_at)*1000)
       AND encode(sha256(convert_to(previous.service_binding::text,'UTF8')),'hex')=old_digest
       AND previous.service_binding->>'issuerRevision' ~ '^[0-9a-f]{40}$'
       AND previous.service_binding->>'issuerSourceDigest' ~ '^[0-9a-f]{64}$'
       AND (previous.service_binding->>'issuerRevision'<>binding->>'issuerRevision'
            OR previous.service_binding->>'issuerSourceDigest'=binding->>'issuerSourceDigest')
       AND previous.service_binding-ARRAY['issuerRevision','issuerSourceDigest']
          =binding-ARRAY['issuerRevision','issuerSourceDigest']) IS NOT TRUE
    THEN RAISE EXCEPTION 'custody_predecessor_drift'; END IF;

    -- Use one timestamp to link the two immutable slots. A lost response
    -- can be checked by repeating the exact plan, never by adopting a
    -- separately withdrawn slot or extending either deadline in place.
    IF previous.revoked_at IS NULL THEN
      IF EXISTS(SELECT FROM private.strata_direct_review_custody_v1 WHERE id=slot)
        THEN RAISE EXCEPTION 'custody_replacement_exists'; END IF;
      cutover:=clock_timestamp();
      UPDATE private.strata_direct_review_custody_v1 SET revoked_at=cutover
        WHERE id=old_slot AND revoked_at IS NULL;
      IF NOT FOUND THEN RAISE EXCEPTION 'custody_predecessor_drift'; END IF;
    ELSE
      cutover:=previous.revoked_at;
      PERFORM 1 FROM private.strata_direct_review_custody_v1
        WHERE id=slot AND configured_at=cutover AND revoked_at IS NULL FOR UPDATE;
      IF NOT FOUND THEN RAISE EXCEPTION 'custody_predecessor_retired'; END IF;
    END IF;
    -- @@BIND_SLOT@@
    IF cutover<old_deadline OR deadline<=clock_timestamp()
       OR NOT EXISTS(SELECT FROM private.strata_direct_review_custody_v1
         WHERE id=old_slot AND revoked_at=cutover)
       OR NOT EXISTS(SELECT FROM private.strata_direct_review_custody_v1
         WHERE id=slot AND configured_at=cutover AND valid_until=deadline
           AND revoked_at IS NULL AND account_id=target AND service_binding=binding
           AND owner_user_id=row_data.owner AND financial_account_id=row_data.financial
           AND provider_connection_id=row_data.provider AND execution_fingerprint=row_data.execution
           AND verification_fingerprint=row_data.verification)
    THEN RAISE EXCEPTION 'custody_replacement_unverified'; END IF;
  END;
