BEGIN READ ONLY;
SET LOCAL search_path=pg_catalog;
SET LOCAL row_security=off;
SET LOCAL lock_timeout='2s';
SET LOCAL statement_timeout='12s';
-- query begins
-- Read only. No names, identifiers, keys, balances or decision data leave the DB.
WITH records AS (
 SELECT a.id, a.execution_enabled AND NOT a.kill_switch AS needs_off,
   (a.execution_enabled IS FALSE AND a.kill_switch IS TRUE)
   OR (a.execution_enabled AND NOT a.kill_switch AND a.commissioned
      AND a.owner_user_id IS NOT NULL AND a.subaccount=1 AND a.exchange_index=2
      AND a.cash_precision_verified AND a.cash_micros>=0 AND a.reconciled_at IS NOT NULL
      AND a.owner_control_epoch>0 AND a.revision>=0
      AND w.state='released' AND NOT w.arm_requested AND NOT w.account_kill
      AND w.released_at IS NOT NULL AND w.fencing_token>0
      AND w.owner_user_id=a.owner_user_id AND w.financial_account_id=a.kalshi_connection_id
      AND w.credential_fingerprint=a.key_fingerprint
      AND p.execution_account_id=a.id AND p.state='APPROVED'
      AND (a.owner_held_policy IS NULL OR a.owner_held_policy=jsonb_build_object(
        'name','HOLD_TO_SETTLEMENT_V1','ownerId',a.owner_user_id,'accountId',a.id,
        'policyId',a.policy_id,'policyHash',p.policy_hash))) AS coherent,
   -- Bind replacements and ABA changes, even when values changed back.
   jsonb_build_array(a.id,a.xmin::text,a.ctid::text,a.revision,a.owner_control_epoch,
     a.owner_user_id,a.execution_enabled,a.kill_switch,a.key_fingerprint,a.policy_id,
     w.xmin::text,w.ctid::text,w.fencing_token,w.state,w.arm_requested,w.account_kill,
     p.xmin::text,p.ctid::text,p.policy_hash) AS scope
 FROM public.v13_production_account a
 LEFT JOIN private.kalshi_account_worker_lease w ON w.execution_account_id=a.id
 LEFT JOIN public.v13_live_money_policy p ON p.id=a.policy_id
)
SELECT count(*) AS total,count(*) FILTER (WHERE needs_off) AS affected,
 encode(sha256(convert_to(jsonb_agg(scope ORDER BY id COLLATE "C")::text,'UTF8')),'hex') AS inventory,
 (count(*)=count(DISTINCT id) AND count(*)>0 AND bool_and(coherent IS TRUE)
 AND NOT EXISTS(SELECT FROM public.v13_production_account a WHERE a.blocked_reason IS NOT NULL
   OR a.reserved_micros IS DISTINCT FROM 0 OR NOT EXISTS(
    SELECT FROM private.strata_maintenance_flat_v1 f WHERE f.account_id=a.id))
 AND NOT EXISTS(SELECT FROM private.kalshi_account_worker_lease WHERE state IS DISTINCT FROM 'released'
   OR arm_requested IS DISTINCT FROM false OR account_kill IS DISTINCT FROM false)
 -- This MUST occur before advancing any epoch, including for expired READY.
 AND NOT EXISTS(SELECT FROM private.strata_owner_arm_attempt r JOIN public.v13_production_account a
  ON r.execution_account_id=a.id WHERE r.control_epoch>a.owner_control_epoch OR
  (r.control_epoch=a.owner_control_epoch AND r.state IN ('PREPARING','READY','STARTING','STARTED')))
 AND NOT EXISTS(SELECT FROM private.strata_direct_rounding_authority d JOIN public.v13_production_account a
  ON d.account_id=a.id WHERE d.state='APPROVED' AND d.revoked_at IS NULL AND
  (d.run_binding->>'epoch' IS NULL OR (d.run_binding->>'epoch')::numeric>=a.owner_control_epoch))
 AND NOT EXISTS(SELECT FROM private.strata_direct_review_custody_v1
  WHERE revoked_at IS NULL AND valid_until>=clock_timestamp())
 AND NOT EXISTS(SELECT FROM private.kalshi_owner_topups WHERE state='active')
 AND NOT EXISTS(SELECT FROM private.strata_manual_profit_withdrawals WHERE state IN ('prepared','attempted','pending','uncertain'))
 AND NOT EXISTS(SELECT FROM private.kalshi_owner_shard_allocations WHERE state IN ('prepared','attempted','uncertain'))
 AND NOT EXISTS(SELECT FROM private.kalshi_owner_pilot_transfers WHERE state IN ('prepared','attempted','uncertain'))
 AND NOT EXISTS(SELECT FROM private.strata_auto_withdrawal_maintenance WHERE state IS DISTINCT FROM 'completed')
 AND (SELECT count(*)=1 FROM private.strata_maintenance_retirement_v1)
 -- No rule or non-internal trigger may intercept the four-column correction.
 AND NOT EXISTS(SELECT FROM pg_rewrite WHERE ev_class='public.v13_production_account'::regclass AND ev_type='2')
 AND NOT EXISTS(SELECT FROM pg_trigger t WHERE t.tgrelid='public.v13_production_account'::regclass
  AND NOT t.tgisinternal AND (t.tgtype::int & 16)=16 AND
  (cardinality(t.tgattr)=0 OR EXISTS(SELECT FROM pg_attribute att
    WHERE att.attrelid=t.tgrelid AND att.attnum=ANY(t.tgattr)
    AND att.attname IN ('execution_enabled','kill_switch','owner_control_epoch','revision'))))
 AND NOT EXISTS(SELECT FROM pg_trigger WHERE tgfoid='private.strata_pin_fence_v1()'::regprocedure)
 AND EXISTS(SELECT FROM pg_class WHERE oid='private.strata_maintenance_flat_v1'::regclass
   AND relowner=current_user::regrole AND reloptions @> ARRAY['security_barrier=true','security_invoker=false']
   AND encode(sha256(convert_to(pg_get_viewdef(oid,false),'UTF8')),'hex')='ac34b917e2785e174f548591e43577253c18b9f0755750509011adfe1d4a90d1')
 AND to_regclass('private.strata_class_review_v2') IS NULL
 AND to_regrole('strata_champion_policy_writer') IS NULL
 AND to_regclass('private.strata_champion_repair_v1') IS NULL) AS eligible
FROM records;
-- query ends
ROLLBACK;
