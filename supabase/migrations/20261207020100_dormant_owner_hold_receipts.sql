-- Dormant HOLD install, phase 2. The phase-1 gate remains on any failure.
BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';
SET LOCAL search_path = pg_catalog;
LOCK TABLE public.v13_production_account IN ACCESS EXCLUSIVE MODE;
DO $guard$
BEGIN
  IF current_setting('session_replication_role') <> 'origin' OR NOT EXISTS (
    SELECT FROM pg_constraint k
    WHERE k.conrelid = 'public.v13_production_account'::regclass
      AND k.conname = 'strata_hold_install_pending' AND k.contype = 'c'
      AND k.convalidated AND NOT k.condeferrable
      AND pg_get_expr(k.conbin, k.conrelid) = '(owner_held_policy IS NULL)'
  ) THEN RAISE EXCEPTION 'dormant_hold_phase_one_required'; END IF;
  IF NOT EXISTS (SELECT FROM pg_catalog.pg_trigger t
    JOIN pg_catalog.pg_proc p ON p.oid=t.tgfoid
    JOIN pg_catalog.pg_attribute a ON a.attrelid=t.tgrelid AND a.attname='owner_held_policy'
    WHERE t.tgrelid='public.v13_production_account'::regclass AND NOT t.tgisinternal
      AND t.tgname='strata_check_owner_held_policy' AND t.tgenabled IN ('O','A') AND t.tgtype=23
      AND t.tgfoid=to_regprocedure('public.strata_check_owner_held_policy()') AND a.atttypid='jsonb'::regtype AND NOT a.attisdropped
      AND NOT a.attnotnull AND NOT a.atthasdef AND a.attidentity='' AND a.attgenerated=''
      AND NOT t.tgdeferrable AND NOT t.tginitdeferred AND t.tgqual IS NULL AND t.tgnargs=0
      AND NOT p.prosecdef AND p.proconfig=ARRAY['search_path=pg_catalog']
      AND ARRAY(SELECT col.attname::text FROM unnest(t.tgattr::smallint[]) n
        JOIN pg_catalog.pg_attribute col ON col.attrelid=t.tgrelid AND col.attnum=n ORDER BY col.attname)
          =ARRAY['id','owner_held_policy','owner_user_id']
      AND encode(sha256(convert_to(p.prosrc,'UTF8')),'hex')='f286648e0f0540e7b5365d1199ece46f43d2afeec600d0615700b96a688f201e')
  THEN RAISE EXCEPTION 'exact_0052_required_before_owner_hold_receipts'; END IF;
END $guard$;

CREATE TABLE private.strata_owner_hold_adoption (
  execution_account_id text PRIMARY KEY,
  owner_user_id uuid NOT NULL,
  request_id uuid NOT NULL,
  committing_xid xid8 NOT NULL DEFAULT pg_current_xact_id(),
  payload jsonb NOT NULL,
  receipt_digest text NOT NULL CHECK(receipt_digest ~ '^[0-9a-f]{64}$'),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE(owner_user_id,request_id),
  FOREIGN KEY(execution_account_id,owner_user_id)
    REFERENCES public.v13_production_account(id,owner_user_id),
  CHECK ((jsonb_typeof(payload)='object' AND payload->>'accountId'=execution_account_id
    AND payload->>'ownerId'=owner_user_id::text AND payload->>'requestId'=request_id::text
    AND payload->>'commitXid'=committing_xid::text AND payload->>'name'='HOLD_TO_SETTLEMENT_V1'
    AND payload->>'releaseSha' ~ '^[0-9a-f]{40}$' AND payload->>'policyHash' ~ '^[0-9a-f]{64}$'
    AND payload->>'retirementDigest' ~ '^[0-9a-f]{64}$' AND payload->>'exchangeDigest' ~ '^[0-9a-f]{64}$'
    AND payload->>'scopeDigest' ~ '^[0-9a-f]{64}$' AND payload->'tradingAuthorized'='false'::jsonb) IS TRUE)
);
ALTER TABLE private.strata_owner_hold_adoption ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.strata_owner_hold_adoption FROM PUBLIC;

-- Insert the audit row BEFORE the NULL-to-exact bind. Existing bindings can
-- never acquire a manufactured owner receipt in a later transaction.
CREATE FUNCTION private.strata_guard_hold_adoption_receipt()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $body$
BEGIN
  IF TG_OP<>'INSERT' THEN RAISE EXCEPTION 'owner_hold_receipt_immutable'; END IF;
  IF NEW.committing_xid<>pg_current_xact_id() OR NOT EXISTS (
    SELECT FROM public.v13_production_account a JOIN public.v13_live_money_policy p ON p.id=a.policy_id
    JOIN public.strata_configured_stake s ON s.execution_account_id=a.id
    WHERE a.id=NEW.execution_account_id AND a.owner_user_id=NEW.owner_user_id AND a.subaccount=1 AND a.exchange_index=2
      AND a.owner_held_policy IS NULL AND a.kill_switch IS TRUE AND a.execution_enabled IS FALSE
      AND p.execution_account_id=a.id AND p.state='APPROVED' AND p.policy_hash=NEW.payload->>'policyHash'
      AND p.id=NEW.payload->>'policyId' AND p.version::text=NEW.payload->>'policyVersion'
      AND s.revision::text=NEW.payload->>'stakeRevision')
  THEN RAISE EXCEPTION 'owner_hold_receipt_requires_current_unbound_account'; END IF;
  RETURN NEW;
END $body$;

-- Both halves are checked at COMMIT, including wall time after possible lock
-- waits. A durable receipt cannot exist without the bind or vice versa.
CREATE FUNCTION private.strata_finish_hold_adoption()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $body$
DECLARE account_key text;
BEGIN
  IF TG_TABLE_SCHEMA='public' THEN
    IF NEW.owner_held_policy IS NULL THEN RETURN NULL; END IF;
    IF TG_OP='UPDATE' AND OLD.owner_held_policy IS NOT NULL THEN RETURN NULL; END IF;
    account_key=NEW.id;
  ELSE
    account_key=NEW.execution_account_id;
  END IF;
  IF NOT EXISTS (
    SELECT FROM private.strata_owner_hold_adoption r
    JOIN public.v13_production_account a ON a.id=r.execution_account_id AND a.owner_user_id=r.owner_user_id
    WHERE a.id=account_key AND r.committing_xid=pg_current_xact_id() AND a.kill_switch IS TRUE AND a.execution_enabled IS FALSE
      AND a.policy_id=r.payload->>'policyId' AND a.owner_held_policy=jsonb_build_object(
        'name','HOLD_TO_SETTLEMENT_V1','ownerId',r.owner_user_id,'accountId',a.id,'policyId',a.policy_id,'policyHash',r.payload->>'policyHash')
      AND floor(extract(epoch FROM clock_timestamp())*1000)::bigint >= (r.payload->>'observedAtMs')::bigint
      AND floor(extract(epoch FROM clock_timestamp())*1000)::bigint < (r.payload->>'validUntilMs')::bigint)
  THEN RAISE EXCEPTION 'owner_hold_commit_pair_or_freshness_unverified'; END IF;
  RETURN NULL;
END $body$;
REVOKE ALL ON FUNCTION private.strata_guard_hold_adoption_receipt(),private.strata_finish_hold_adoption() FROM PUBLIC;
CREATE TRIGGER strata_guard_hold_adoption_receipt BEFORE INSERT OR UPDATE OR DELETE ON private.strata_owner_hold_adoption
FOR EACH ROW EXECUTE FUNCTION private.strata_guard_hold_adoption_receipt();
CREATE CONSTRAINT TRIGGER strata_hold_receipt_pair_at_commit AFTER INSERT ON private.strata_owner_hold_adoption
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION private.strata_finish_hold_adoption();
CREATE CONSTRAINT TRIGGER strata_hold_binding_pair_at_commit AFTER INSERT OR UPDATE OF owner_held_policy ON public.v13_production_account
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION private.strata_finish_hold_adoption();
-- Counter any direct default grants on the three objects created above.
DO $new_object_acls$
DECLARE
  entry record;
BEGIN
  FOR entry IN
    WITH new_objects(kind, target, owner_oid, privileges) AS (
      SELECT 'TABLE', 'private.strata_owner_hold_adoption', c.relowner,
             coalesce(c.relacl, acldefault('r', c.relowner))
      FROM pg_class c WHERE c.oid = 'private.strata_owner_hold_adoption'::regclass
      UNION ALL
      SELECT 'FUNCTION', p.oid::regprocedure::text, p.proowner,
             coalesce(p.proacl, acldefault('f', p.proowner))
      FROM pg_proc p WHERE p.oid IN (
        'private.strata_guard_hold_adoption_receipt()'::regprocedure,
        'private.strata_finish_hold_adoption()'::regprocedure)
    )
    SELECT DISTINCT o.kind, o.target, role.rolname
    FROM new_objects o CROSS JOIN LATERAL aclexplode(o.privileges) a
    JOIN pg_roles role ON role.oid = a.grantee
    WHERE a.grantee <> o.owner_oid
  LOOP
    EXECUTE format('REVOKE ALL ON %s %s FROM %I', entry.kind, entry.target, entry.rolname);
  END LOOP;
END;
$new_object_acls$;

-- None of the review/runtime roles may own, inherit ownership of, or write the new
-- receipt table. Row security has no application policy in this dormant release.
DO $dormant$
DECLARE
  receipts regclass := 'private.strata_owner_hold_adoption'::regclass;
BEGIN
  IF NOT EXISTS (
    SELECT FROM pg_class c WHERE c.oid = receipts AND c.relrowsecurity
      AND NOT EXISTS (SELECT FROM pg_policy WHERE polrelid = c.oid)
      AND NOT EXISTS (
        SELECT FROM aclexplode(coalesce(c.relacl, acldefault('r', c.relowner))) a
        WHERE a.grantee <> c.relowner)
      AND NOT EXISTS (
        SELECT FROM pg_attribute col CROSS JOIN LATERAL aclexplode(col.attacl) a
        WHERE col.attrelid = c.oid AND a.grantee <> c.relowner)
      AND NOT EXISTS (
        SELECT FROM pg_roles role
        WHERE role.rolname IN ('anon','authenticated','service_role','strata_api_runtime')
          AND (role.rolsuper OR pg_has_role(role.oid,c.relowner,'MEMBER')
            OR has_table_privilege(role.oid,c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,TRIGGER,REFERENCES')
            OR has_any_column_privilege(role.oid,c.oid,'SELECT,INSERT,UPDATE,REFERENCES')))
  ) THEN RAISE EXCEPTION 'dormant_hold_receipt_permissions_unverified'; END IF;
END;
$dormant$;

-- At COMMIT the two reviewed deferred receipt/binding triggers take over from
-- the temporary null-only constraint. This transaction never writes an account.
ALTER TABLE public.v13_production_account DROP CONSTRAINT strata_hold_install_pending;
COMMIT;
