-- Reviewed fragment for inclusion in a single PG17 installation transaction.
-- The outer transaction must pin both private gates, verify their ACLs and
-- custody, lock all mutable inputs, prove stopped/flat state and check grants
-- again before commit. Use SET LOCAL search_path=pg_catalog. No data edits.
DO $held_policy$
DECLARE
 guard_oid constant oid:='private.strata_review_policy_guard()'::regprocedure;
 policy_oid constant oid:='public.v13_live_money_policy'::regclass;
 anchor constant text:=$anchor$ ELSIF NEW.entry_limit_source<>'SIGNAL_REFERENCE_OFFER' THEN$anchor$;
 -- Extend the INSERT path only. The immutable UPDATE and each preexisting
 -- legacy / release-successor path are preserved byte for byte.
 addition constant text:=$cash$ ELSIF TG_OP='INSERT' AND NEW.entry_limit_source='DIRECT_CHAMPION_IOC_V2:SCOUT=520000:CONFIRM=530000:NATIVE_ZERO=1'
   AND NEW.capital_limit_cents=NEW.max_entry_stake_cents THEN
   IF (session_user='strata_direct_review_service' AND current_user='strata_champion_policy_writer'
       AND current_setting('transaction_isolation')='serializable'
       AND current_setting('transaction_read_only')='off' AND current_setting('row_security')='on'
       AND current_setting('session_replication_role')='origin'
       AND NEW.state='APPROVED' AND NEW.max_entry_stake_cents BETWEEN 500 AND 2500000
       AND NEW.max_entry_all_in_cents=NEW.max_entry_stake_cents
       AND NEW.max_daily_loss_cents=NEW.capital_limit_cents AND NEW.max_total_loss_cents=NEW.capital_limit_cents
       AND NEW.fee_policy_version='owner_attested_historical_terms_v1') IS NOT TRUE
     OR NOT EXISTS (
      SELECT 1 FROM private.strata_class_review_v2 c
      JOIN public.v13_live_money_policy p ON p.id=c.predecessor AND p.policy_hash=c.previous_hash
        AND p.state='REVOKED' AND p.execution_account_id=c.account_id
      JOIN private.strata_class_review_v2 prev ON prev.policy_id=p.id AND prev.policy_hash=p.policy_hash
        AND prev.confirmed_at=p.approved_at AND prev.owner_id=c.owner_id AND prev.account_id=c.account_id
        AND prev.predecessor=p.supersedes_policy_id AND prev.transition_xid<>pg_current_xact_id()
        AND prev.decision=encode(sha256(convert_to(prev.evidence::text,'UTF8')),'hex')
        AND prev.policy_id='class-v2-'||prev.release_sha||'-'||prev.decision
      JOIN public.strata_configured_stake st ON st.execution_account_id=c.account_id
      JOIN public.v13_production_account a ON a.id=c.account_id AND a.owner_user_id=c.owner_id AND a.policy_id=p.id
        AND a.kill_switch AND NOT a.execution_enabled AND a.commissioned AND a.subaccount=1 AND a.exchange_index=2
        AND a.reserved_micros=0 AND a.blocked_reason IS NULL AND a.cash_precision_verified
        AND a.cash_micros>=NEW.max_entry_stake_cents::bigint*10000
        AND a.reconciled_at<=clock_timestamp() AND a.reconciled_at+interval '5 seconds'>clock_timestamp()
        AND a.owner_held_policy=jsonb_build_object('name','HOLD_TO_SETTLEMENT_V1','ownerId',c.owner_id,
             'accountId',c.account_id,'policyId',p.id,'policyHash',p.policy_hash)
      JOIN private.strata_direct_review_custody_v1 slot ON slot.id::text=c.evidence->>'custody'
        AND slot.account_id=c.account_id AND slot.owner_user_id=c.owner_id AND slot.revoked_at IS NULL
        AND slot.financial_account_id=a.kalshi_connection_id AND slot.execution_fingerprint=a.key_fingerprint
        AND slot.configured_at<=c.confirmed_at AND slot.valid_until>clock_timestamp()
        AND slot.service_binding->>'issuerRevision'=c.release_sha
        AND slot.service_binding->>'issuerSourceDigest'=c.evidence->>'source'
      WHERE c.transition_xid=pg_current_xact_id() AND c.policy_id=NEW.id AND c.policy_hash=NEW.policy_hash
        AND c.policy_id='class-v2-'||c.release_sha||'-'||c.decision
        AND c.decision=encode(sha256(convert_to(c.evidence::text,'UTF8')),'hex')
        AND c.predecessor=NEW.supersedes_policy_id AND c.owner_id::text=NEW.approved_by
        AND c.account_id=NEW.execution_account_id AND NEW.version=p.version+1 AND NEW.policy_hash<>p.policy_hash
        AND c.confirmed_at=NEW.approved_at AND c.confirmed_at>prev.confirmed_at AND c.confirmed_at<=clock_timestamp()
        AND NOT EXISTS(SELECT FROM private.strata_class_revocation_v2 r WHERE r.policy_id IN (p.id,c.policy_id))
        AND NOT (c.evidence ? 'successorConsent') AND NOT (c.evidence ? 'publicationCapture')
        AND c.evidence->>'policyConfirmation'='I_APPROVE_MY_OWN_STAKE_RISK_POLICY_REVISION'
        AND c.evidence->>'sessionDigest' ~ '^[0-9a-f]{64}$'
        AND c.evidence->>'previewDigest' ~ '^[0-9a-f]{64}$'
        AND c.evidence @> jsonb_build_object('previousDecision',prev.decision,'owner',c.owner_id,'account',c.account_id,
          'previous',p.id,'hash',p.policy_hash,'sha',c.release_sha,'version',NEW.entry_limit_source,
          'action','approve','aal','aal2','hold','HOLD_TO_SETTLEMENT_V1',
          'confirmation','APPROVE_CHAMPION_CEILING_V2_WITH_HOLD',
          'stakeConsent','APPROVE_HELD_CHAMPION_CASH_ALL_IN_V1',
          'modelConsent','BIND_SAME_HISTORICAL_FEE_SOURCE_TO_CHAMPION_POLICY_V1',
          'scoutMicros',520000,'confirmMicros',530000,'entryCents',NEW.max_entry_stake_cents,
          'allInCents',NEW.max_entry_all_in_cents,'capitalCents',NEW.capital_limit_cents,'stakeRevision',st.revision+1,
          'presetId','strata-cash-all-in-no-loss-v1','presetRevision',1,'allocationPercent',100,
          'selectedPresetId','strata-cash-all-in-no-loss-v1',
          'previousFeeMs',p.max_fee_evidence_age_ms,'feeMs',NEW.max_fee_evidence_age_ms)
        AND c.evidence @> jsonb_build_object('cashDigest',a.evidence_digest,'cashMicros',a.cash_micros::text,
          'accountRevision',a.revision::text,'epoch',a.owner_control_epoch::text,'execution',a.key_fingerprint,
          'feeDigest',a.fee_artifact_digest,'feeVersion',p.fee_policy_version,'sourceKind','OWNER_ATTESTED_HISTORICAL_BASELINE',
          'genuineSourceVerified',false,'sourceCaptureId',NULL,'marketFeeCheckRequired',true,
          'entryRevoked',false,'knownPublicationChange',false,'accountCaptureConflict',false,'platformCaptureConflict',false)
        AND a.fee_artifact_digest='c326a69f596a11e8f8be2620402d39a8d4823920c21cc97c93a114d862699601'
        AND st.configured_stake_cents=p.max_entry_stake_cents AND st.configured_stake_cents=p.max_entry_all_in_cents
        AND st.risk_capital_cents=p.capital_limit_cents AND st.risk_capital_cents=p.max_daily_loss_cents
        AND st.risk_capital_cents=p.max_total_loss_cents AND st.revision BETWEEN 1 AND 2147483646
        AND st.risk_preset_revision=1 AND ((st.risk_preset_id='strata-fixed-15-no-loss-cap-v1'
          AND st.configured_stake_cents=1500 AND st.risk_capital_cents=4500 AND NOT (prev.evidence ? 'stakeRevision'))
         OR (st.risk_preset_id='strata-cash-all-in-no-loss-v1' AND st.configured_stake_cents=st.risk_capital_cents
          AND st.configured_stake_cents<>NEW.max_entry_stake_cents
          AND prev.evidence @> jsonb_build_object('stakeRevision',st.revision,'presetId',st.risk_preset_id,
            'presetRevision',1,'allocationPercent',100,'entryCents',st.configured_stake_cents,
            'allInCents',st.configured_stake_cents,'capitalCents',st.risk_capital_cents)))
        AND prev.evidence->>'successorModel'=c.evidence->>'previousModel'
        AND c.evidence->>'successorModel'=c.evidence->>'nonce'
        AND p.fee_source_url='strata-durable-owner-fee://'||(c.evidence->>'previousModel')
        AND NEW.fee_source_url='strata-durable-owner-fee://'||(c.evidence->>'successorModel')
        AND NEW.fee_source_url<>p.fee_source_url
        AND to_jsonb(NEW)-ARRAY['fee_source_url','id','version','supersedes_policy_id','state','created_at',
           'approved_at','policy_hash','capital_limit_cents','max_entry_stake_cents','max_entry_all_in_cents',
           'max_daily_loss_cents','max_total_loss_cents']
          =to_jsonb(p)-ARRAY['fee_source_url','id','version','supersedes_policy_id','state','created_at',
           'approved_at','policy_hash','capital_limit_cents','max_entry_stake_cents','max_entry_all_in_cents',
           'max_daily_loss_cents','max_total_loss_cents'])
     THEN RAISE EXCEPTION 'held_cash_transition_unverified'; END IF;
$cash$;
 prior_terms constant text:=$prior_terms$(capital_limit_cents = 4500) AND (max_entry_stake_cents = 1500) AND (max_entry_all_in_cents = 1500)$prior_terms$;
 next_terms constant text:=$next_terms$(((capital_limit_cents = 4500) AND (max_entry_stake_cents = 1500) AND (max_entry_all_in_cents = 1500)) OR ((max_entry_stake_cents >= 500) AND (max_entry_stake_cents <= 2500000) AND (capital_limit_cents = max_entry_stake_cents) AND (max_entry_all_in_cents = max_entry_stake_cents) AND (max_daily_loss_cents = capital_limit_cents) AND (max_total_loss_cents = capital_limit_cents) AND (fee_policy_version = 'owner_attested_historical_terms_v1'::text)))$next_terms$;
 prior_check constant text:='edb1e195af1ba96e0464907f640479ec1d10a5b34c5cd15eb7360f0260d1c785';
 next_check constant text:='80681cfa190eb9dddd95b10e4cc9b95064920ce1187fc56ff1046a8882c9c01e';
 original constant text:='594e25a237d8901b70cf052985899e89bdecb3e2475fe437298b8f9d54fe2c52';
 successor constant text:='e626c471992fb168d72c17f0d529b625b5557bc69066655d25d4f124919ad3fc';
 original_cash constant text:='27b621e70399b2881630961edc0a397441c1e8bd9bceb59742b6849224beb39a';
 successor_cash constant text:='aaf959daaede5b07a2142a6c079e3ffdadf074a515de1e278d40eceea0250729';
 guard_body text; guard_digest text; guard_acl aclitem[]; expected text;
 check_ddl text; check_digest text; prior_comment text; patched text; replacement text;
BEGIN
 IF (current_user=session_user AND current_setting('search_path')='pg_catalog'
     AND current_setting('server_version_num')::int/10000=17
     AND current_setting('session_replication_role')='origin'
     AND current_setting('transaction_read_only')='off' AND NOT pg_is_in_recovery()
     AND ((session_user='v13_test' AND current_database() ~ '^v13_disposable_[0-9]+$'
       AND host(inet_server_addr())='127.0.0.1' AND host(inet_client_addr())='127.0.0.1'
       AND EXISTS(SELECT FROM pg_roles WHERE rolname=session_user AND rolsuper))
      OR (session_user='postgres' AND current_database()='postgres'
       AND EXISTS(SELECT FROM pg_roles WHERE rolname=current_user AND rolcreaterole AND NOT rolsuper)
       AND EXISTS(SELECT FROM pg_roles WHERE oid=10 AND rolname='supabase_admin' AND rolsuper)
       AND EXISTS(SELECT FROM private.strata_direct_review_custody_v1
         WHERE service_binding @> '{"projectId":"e254aec8-5b93-4938-b344-1020d5f854b4","environmentId":"76dec66a-693b-41b3-9a28-70278bad6a8f","serviceId":"264f8ac0-fceb-44ce-89ca-febcf35ba30b","authIssuer":"https://wqsmfbzfbiilhtzpqbrb.supabase.co/auth/v1","mode":"OWNER_ONLY"}'::jsonb)))
     AND pg_try_advisory_xact_lock(72521347)
     AND pg_try_advisory_xact_lock(hashtextextended('strata:owner-review-install:v1',0))) IS NOT TRUE
 THEN RAISE EXCEPTION 'held_policy_wrong_target_or_lock'; END IF;
 LOCK TABLE public.v13_live_money_policy IN ACCESS EXCLUSIVE MODE NOWAIT;
 IF NOT EXISTS(SELECT FROM pg_class WHERE oid=policy_oid AND relkind='r' AND NOT relispartition
             AND relowner=current_user::regrole AND relrowsecurity)
    OR EXISTS(SELECT FROM pg_inherits WHERE inhparent=policy_oid OR inhrelid=policy_oid)
    OR NOT EXISTS(SELECT FROM pg_roles WHERE rolname='strata_champion_policy_writer'
         AND NOT (rolsuper OR rolbypassrls OR rolcanlogin OR rolinherit OR rolcreaterole OR rolcreatedb OR rolreplication)
         AND NOT has_schema_privilege(oid,'private','CREATE'))
    OR NOT EXISTS(SELECT FROM pg_roles WHERE rolname='strata_direct_review_service'
         AND NOT (rolsuper OR rolbypassrls OR rolcreaterole OR rolcreatedb OR rolreplication)
         AND NOT has_schema_privilege(oid,'private','CREATE')
         AND NOT pg_has_role(oid,'strata_champion_policy_writer','MEMBER'))
 THEN RAISE EXCEPTION 'held_policy_table_or_principal_drift'; END IF;
 IF EXISTS(
  SELECT FROM (VALUES
    ('private.strata_class_review_v2'::regclass,'immutable_class_receipt',
       'private.strata_immutable_class_receipt()'::regprocedure,27,'3e468b675d2ddb58b45eff20c2f7e681418ee174f4a36a2dd4fc7f9e1b7f3caa'),
    ('private.strata_class_revocation_v2'::regclass,'immutable_class_revocation',
       'private.strata_immutable_class_receipt()'::regprocedure,27,'3e468b675d2ddb58b45eff20c2f7e681418ee174f4a36a2dd4fc7f9e1b7f3caa'),
    ('public.v13_production_account'::regclass,'champion_policy_id_v2',
       'public.strata_check_owner_held_policy()'::regprocedure,19,'bbb7c5349ac8827414f19a5c4329415b3bc41b5bf5d4dbbc7413561491511264')
  ) AS req(tbl,trig,func,kind,pin)
  WHERE NOT EXISTS(
    SELECT 1 FROM pg_trigger t JOIN pg_proc f ON f.oid=t.tgfoid
    WHERE t.tgrelid=req.tbl AND t.tgname=req.trig AND t.tgfoid=req.func AND t.tgtype=req.kind
      AND t.tgenabled='O' AND NOT t.tgisinternal AND t.tgnargs=0 AND NOT f.prosecdef
      AND f.proconfig=ARRAY['search_path=pg_catalog']
      AND encode(sha256(convert_to(f.prosrc,'UTF8')),'hex')=req.pin
      AND CASE WHEN req.kind=27 THEN t.tgqual IS NULL AND cardinality(t.tgattr::smallint[])=0
        ELSE t.tgqual IS NOT NULL AND cardinality(t.tgattr::smallint[])=1 AND t.tgattr[0]=(
         SELECT attnum FROM pg_attribute WHERE attrelid=req.tbl AND attname='policy_id' AND NOT attisdropped) END))
 THEN RAISE EXCEPTION 'held_policy_receipt_or_hold_trigger_drift'; END IF;
 SELECT f.prosrc,f.proacl INTO STRICT guard_body,guard_acl
 FROM pg_proc f JOIN pg_trigger t ON t.tgfoid=f.oid
 WHERE f.oid=guard_oid AND NOT f.prosecdef AND f.proowner=current_user::regrole
   AND f.proconfig=ARRAY['search_path=pg_catalog'] AND f.prorettype='trigger'::regtype
   AND f.prolang=(SELECT oid FROM pg_language WHERE lanname='plpgsql')
   AND f.provolatile='v' AND NOT f.proisstrict AND NOT f.proleakproof AND f.proparallel='u'
   AND t.tgname='review_immutable_class' AND t.tgrelid=policy_oid AND t.tgtype=23
   AND t.tgenabled='O' AND NOT t.tgisinternal AND t.tgqual IS NULL AND t.tgnargs=0
   AND cardinality(t.tgattr::smallint[])=0;
 SELECT pg_get_constraintdef(oid,false),obj_description(oid,'pg_constraint') INTO STRICT check_ddl,prior_comment
 FROM pg_constraint WHERE conrelid=policy_oid AND conname='v13_live_money_policy_entry_mode_check'
   AND contype='c' AND convalidated AND conislocal AND NOT connoinherit AND coninhcount=0;
 guard_digest:=encode(sha256(convert_to(guard_body,'UTF8')),'hex');
 check_digest:=encode(sha256(convert_to(check_ddl,'UTF8')),'hex');
 IF check_digest=next_check AND guard_digest IN (original_cash,successor_cash) THEN RETURN; END IF;
 IF (check_digest=prior_check AND guard_digest IN (original,successor)
     AND cardinality(string_to_array(guard_body,anchor))=2
     AND cardinality(string_to_array(check_ddl,prior_terms))=2) IS NOT TRUE
 THEN RAISE EXCEPTION 'held_policy_prior_mismatch'; END IF;
 expected:=CASE guard_digest WHEN original THEN original_cash WHEN successor THEN successor_cash END;
 patched:=replace(guard_body,anchor,addition||anchor);
 replacement:=replace(check_ddl,prior_terms,next_terms);
 IF encode(sha256(convert_to(patched,'UTF8')),'hex') IS DISTINCT FROM expected
    OR encode(sha256(convert_to(replacement,'UTF8')),'hex') IS DISTINCT FROM next_check
 THEN RAISE EXCEPTION 'held_policy_patch_drift'; END IF;
 -- PostgreSQL validates all existing rows against the new predicate while
 -- the old one remains in force. The rename and guard replacement are atomic.
 EXECUTE format('ALTER TABLE public.v13_live_money_policy ADD CONSTRAINT strata_held_policy_terms_v1 %s',replacement);
 IF NOT EXISTS(SELECT FROM pg_constraint WHERE conrelid=policy_oid AND conname='strata_held_policy_terms_v1'
     AND contype='c' AND convalidated AND pg_get_constraintdef(oid,false)=replacement)
 THEN RAISE EXCEPTION 'held_policy_check_deparse_drift'; END IF;
 EXECUTE format('CREATE OR REPLACE FUNCTION private.strata_review_policy_guard() RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS %L',patched);
 ALTER TABLE public.v13_live_money_policy DROP CONSTRAINT v13_live_money_policy_entry_mode_check;
 ALTER TABLE public.v13_live_money_policy RENAME CONSTRAINT strata_held_policy_terms_v1 TO v13_live_money_policy_entry_mode_check;
 IF prior_comment IS NOT NULL THEN
    EXECUTE format('COMMENT ON CONSTRAINT v13_live_money_policy_entry_mode_check ON public.v13_live_money_policy IS %L',prior_comment);
 END IF;
 IF NOT EXISTS(SELECT FROM pg_proc f JOIN pg_trigger t ON t.tgfoid=f.oid
      WHERE f.oid=guard_oid AND f.proowner=current_user::regrole AND f.proacl IS NOT DISTINCT FROM guard_acl
        AND NOT f.prosecdef AND f.proconfig=ARRAY['search_path=pg_catalog'] AND f.prosrc=patched
        AND t.tgname='review_immutable_class' AND t.tgrelid=policy_oid AND t.tgtype=23 AND t.tgenabled='O'
        AND NOT t.tgisinternal AND t.tgqual IS NULL AND t.tgnargs=0 AND cardinality(t.tgattr::smallint[])=0)
    OR NOT EXISTS(SELECT FROM pg_constraint WHERE conrelid=policy_oid AND conname='v13_live_money_policy_entry_mode_check'
      AND contype='c' AND convalidated AND pg_get_constraintdef(oid,false)=replacement
      AND obj_description(oid,'pg_constraint') IS NOT DISTINCT FROM prior_comment)
 THEN RAISE EXCEPTION 'held_policy_install_drift'; END IF;
END $held_policy$;
