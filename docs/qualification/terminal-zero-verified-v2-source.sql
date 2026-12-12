-- Review source-only V2 identity in an already isolated explicit candidate schema.
-- No alter on V1 source or order tables, no grants and no worker startup hook.
CREATE TABLE strata_terminal_zero_candidate.verified_v2_source (
 id uuid PRIMARY KEY, account_id text NOT NULL REFERENCES public.v13_production_account(id), market text NOT NULL,
 original_intent_id text NOT NULL REFERENCES public.v13_production_intent(id), producer_observation_id uuid NOT NULL UNIQUE,
 prior_receipt_id text NOT NULL REFERENCES public.v13_production_observation(id),
 current_receipt_id text NOT NULL REFERENCES public.v13_production_observation(id),
 body jsonb NOT NULL CHECK(body->>'schema'='TERMINAL_ZERO_RECROSS_SOURCE_V2' AND body->>'executionAuthority'='NONE'),
 body_digest text NOT NULL CHECK(body_digest~'^[a-f0-9]{64}$'),
 fencing_token bigint NOT NULL CHECK(fencing_token>0),
 previous_source_id uuid UNIQUE REFERENCES strata_terminal_zero_candidate.verified_v2_source(id),
 UNIQUE(account_id,market,fencing_token)
);
CREATE FUNCTION strata_terminal_zero_candidate.reject_source_rewrite() RETURNS trigger LANGUAGE plpgsql
SECURITY INVOKER SET search_path=pg_catalog AS $$BEGIN RAISE EXCEPTION 'terminal_zero_v2_source_immutable'; END$$;
CREATE TRIGGER terminal_zero_v2_source_immutable BEFORE UPDATE OR DELETE
 ON strata_terminal_zero_candidate.verified_v2_source FOR EACH ROW EXECUTE FUNCTION strata_terminal_zero_candidate.reject_source_rewrite();
REVOKE ALL ON strata_terminal_zero_candidate.verified_v2_source FROM PUBLIC;
REVOKE ALL ON FUNCTION strata_terminal_zero_candidate.reject_source_rewrite() FROM PUBLIC;

