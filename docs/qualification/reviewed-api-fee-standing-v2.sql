-- Optional PG17 upgrade, stopped service only. No grant or approval is issued.
BEGIN;
SET LOCAL search_path=pg_catalog;
SET LOCAL lock_timeout='2s';
SET LOCAL statement_timeout='15s';
ALTER TABLE private.strata_api_fee_standing_models
 ADD COLUMN standing_confirmation text,
 DROP CONSTRAINT standing_model_bounded,
 ADD CONSTRAINT standing_model_terms CHECK ((
   (standing_confirmation IS NULL AND isfinite(valid_until) AND valid_until>signed_at
      AND valid_until<=signed_at+interval '30 days')
   OR (standing_confirmation='I_INDEPENDENTLY_ATTEST_THIS_EXACT_KXBTC15M_FEE_MODEL_UNTIL_REVOKED_OR_SCOPE_CHANGES_V2'
      AND isfinite(signed_at) AND valid_until='infinity'::timestamptz)
 ) IS TRUE);
ALTER TABLE private.strata_api_fee_standing_delegations
 DROP CONSTRAINT strata_api_fee_standing_delegations_confirmation_check,
 DROP CONSTRAINT owner_fee_delegation_bounded,
 ADD CONSTRAINT standing_delegation_terms CHECK ((
   isfinite(lease_expires_at) AND lease_expires_at<=valid_until AND (
    (confirmation='I_AUTHORIZE_MY_ACCOUNT_FOR_STANDING_KXBTC15M_FEE_MODEL_V1' AND isfinite(valid_until)
        AND valid_until>granted_at AND valid_until<=granted_at+interval '30 days') OR
    (confirmation='I_AUTHORIZE_THIS_REVIEWED_KXBTC15M_FEE_POLICY_UNTIL_REVOKED_OR_SCOPE_CHANGES_V2' AND isfinite(granted_at)
        AND valid_until='infinity'::timestamptz))
 ) IS TRUE);

-- No UPDATE may turn either finite approval into an open-ended decision.
-- Keep scoped revocations terminal and allow only the technical lease to move.
CREATE FUNCTION private.guard_reviewed_standing_terms_v2() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $fn$
DECLARE
 is_delegation boolean:=TG_TABLE_NAME='strata_api_fee_standing_delegations';
 mutable text[]:=ARRAY['revoked_at','revocation_reason'];
BEGIN
 IF TG_OP='DELETE' THEN
   IF NOT isfinite(OLD.valid_until) THEN RAISE EXCEPTION 'standing_history_required'; END IF;
   RETURN OLD;
 END IF;
 IF TG_OP='UPDATE' THEN
   IF isfinite(NEW.valid_until) AND isfinite(OLD.valid_until) THEN RETURN NEW; END IF;
   IF is_delegation THEN mutable:=array_append(mutable,'lease_expires_at'); END IF;
   IF (to_jsonb(NEW)-mutable) IS DISTINCT FROM (to_jsonb(OLD)-mutable)
       OR OLD.revoked_at IS NOT NULL
       OR (NEW.revoked_at IS NULL AND NEW.revocation_reason IS DISTINCT FROM OLD.revocation_reason)
       OR (NEW.revoked_at IS NOT NULL AND (to_jsonb(NEW)->'lease_expires_at') IS DISTINCT FROM (to_jsonb(OLD)->'lease_expires_at'))
   THEN RAISE EXCEPTION 'standing_decision_immutable'; END IF;
 END IF;
 IF is_delegation THEN
   IF NOT isfinite(NEW.valid_until) AND NEW.revoked_at IS NULL AND
     (NEW.lease_expires_at>clock_timestamp()+interval '15 minutes' OR NEW.granted_at>clock_timestamp()) THEN
     RAISE EXCEPTION 'standing_observation_out_of_bounds';
   END IF;
   IF TG_OP='INSERT' AND (NOT isfinite(NEW.valid_until) OR EXISTS(
      SELECT 1 FROM private.strata_api_fee_standing_models sm WHERE sm.model_id=NEW.model_id AND NOT isfinite(sm.valid_until)))
      AND NOT EXISTS (
      SELECT 1 FROM private.strata_api_fee_standing_models m WHERE m.model_id=NEW.model_id
       AND m.release_commit_sha=NEW.release_commit_sha AND m.reviewer_admin_id<>NEW.owner_user_id
       AND m.signed_at<=NEW.granted_at AND m.revoked_at IS NULL
       AND NOT isfinite(m.valid_until) AND NOT isfinite(NEW.valid_until) FOR SHARE)
   THEN RAISE EXCEPTION 'standing_model_mismatch'; END IF;
 END IF;
 RETURN NEW;
END $fn$;
REVOKE EXECUTE ON FUNCTION private.guard_reviewed_standing_terms_v2() FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER guard_reviewed_model_terms_v2 BEFORE UPDATE OR DELETE ON private.strata_api_fee_standing_models
 FOR EACH ROW EXECUTE FUNCTION private.guard_reviewed_standing_terms_v2();
CREATE TRIGGER guard_reviewed_owner_terms_v2 BEFORE INSERT OR UPDATE OR DELETE ON private.strata_api_fee_standing_delegations
 FOR EACH ROW EXECUTE FUNCTION private.guard_reviewed_standing_terms_v2();
COMMIT;
