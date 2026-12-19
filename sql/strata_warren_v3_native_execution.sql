-- Warren V3 native execution binding, schema version 1.
-- Staged additive migration: NEVER run from application startup.
-- No account, balance, reserve, selection, policy, credential or lease is seeded.
-- The existing account/intent/position/event tables remain the money ledger.
BEGIN;
SET LOCAL lock_timeout='1500ms';
SET LOCAL statement_timeout='15000ms';
CREATE SCHEMA IF NOT EXISTS private;

CREATE TABLE private.strata_warren_v3_source (
 id text PRIMARY KEY,
 account_id text NOT NULL REFERENCES public.v13_production_account(id),
 owner_user_id uuid NOT NULL,
 crossing_key text NOT NULL,
 plan_bytes text NOT NULL,
 plan_digest text NOT NULL CHECK(plan_digest ~ '^[a-f0-9]{64}$'),
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 UNIQUE(id,account_id),
 UNIQUE(account_id,plan_digest),
 CHECK(plan_digest=encode(sha256(convert_to(plan_bytes,'UTF8')),'hex')),
 CHECK((plan_bytes::jsonb)->>'version' IS NOT DISTINCT FROM 'WV3_ORDER_PLAN'),
 CHECK(crossing_key IS NOT DISTINCT FROM ((plan_bytes::jsonb)->>'market'||':wv3:'||id))
);

ALTER TABLE public.v13_production_intent ADD COLUMN warren_v3_source_id text;
ALTER TABLE public.v13_production_intent ADD CONSTRAINT warren_v3_source_fk
 FOREIGN KEY(warren_v3_source_id,account_id)
 REFERENCES private.strata_warren_v3_source(id,account_id);
CREATE UNIQUE INDEX warren_v3_one_intent_per_source
 ON public.v13_production_intent(account_id,warren_v3_source_id)
 WHERE warren_v3_source_id IS NOT NULL;
-- Preserve the original source rule verbatim for every non-V3 row.
ALTER TABLE public.v13_production_intent DROP CONSTRAINT v13_production_entry_source;
ALTER TABLE public.v13_production_intent ADD CONSTRAINT v13_production_entry_source CHECK(
 (warren_v3_source_id IS NULL AND (
  (kind='ENTRY' AND num_nonnulls(evaluation_id,direct_source_id)=1 AND crossing_key IS NOT NULL AND parent_id IS NULL)
  OR (kind='EXIT' AND parent_id IS NOT NULL AND direct_source_id IS NULL)))
 OR (warren_v3_source_id IS NOT NULL AND evaluation_id IS NULL AND direct_source_id IS NULL
  AND ((kind='ENTRY' AND crossing_key IS NOT NULL AND parent_id IS NULL)
    OR (kind='EXIT' AND crossing_key IS NULL AND parent_id IS NOT NULL)))
);

CREATE TABLE private.strata_warren_v3_runtime (
 account_id text PRIMARY KEY REFERENCES public.v13_production_account(id),
 owner_user_id uuid NOT NULL,
 state_bytes text NOT NULL,
 state_digest text NOT NULL CHECK(state_digest ~ '^[a-f0-9]{64}$'),
 revision bigint NOT NULL CHECK(revision>=0),
 active_intent_id text REFERENCES public.v13_production_intent(id),
 position_intent_id text REFERENCES public.v13_production_intent(id),
 updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 CHECK(state_digest=encode(sha256(convert_to(state_bytes,'UTF8')),'hex')),
 CHECK((state_bytes::jsonb)->>'version' IS NOT DISTINCT FROM 'WV3_ORDER_STATE'),
 CHECK(((state_bytes::jsonb)->>'revision')::bigint IS NOT DISTINCT FROM revision)
);

CREATE TABLE private.strata_warren_v3_event (
 account_id text NOT NULL REFERENCES public.v13_production_account(id),
 event_id uuid NOT NULL,
 revision bigint NOT NULL CHECK(revision>0),
 event_bytes text NOT NULL,
 event_digest text NOT NULL,
 state_digest text NOT NULL CHECK(state_digest ~ '^[a-f0-9]{64}$'),
 recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY(account_id,event_id),
 UNIQUE(account_id,revision),
 CHECK(event_digest=encode(sha256(convert_to(event_bytes,'UTF8')),'hex')),
 CHECK(event_id IS NOT DISTINCT FROM ((event_bytes::jsonb)->>'id')::uuid)
);

-- A committed claim is NEVER returned again, including after a process death.
-- A DELETE claim is separate from a POST claim; cancellation is not finality.
CREATE TABLE private.strata_warren_v3_wire_claim (
 id uuid PRIMARY KEY,
 account_id text NOT NULL REFERENCES public.v13_production_account(id),
 intent_id text NOT NULL REFERENCES public.v13_production_intent(id),
 operation text NOT NULL CHECK(operation IN ('SUBMIT','CANCEL')),
 body_bytes text NOT NULL,
 body_digest text NOT NULL,
 claimed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 UNIQUE(intent_id,operation),
 CHECK(body_digest=encode(sha256(convert_to(body_bytes,'UTF8')),'hex'))
);

CREATE FUNCTION private.strata_warren_v3_immutable() RETURNS trigger
 LANGUAGE plpgsql SET search_path=pg_catalog AS $$ BEGIN
 RAISE EXCEPTION 'warren_v3_append_only_record'; END $$;
CREATE TRIGGER warren_v3_source_immutable BEFORE UPDATE OR DELETE ON private.strata_warren_v3_source
 FOR EACH ROW EXECUTE FUNCTION private.strata_warren_v3_immutable();
CREATE TRIGGER warren_v3_event_immutable BEFORE UPDATE OR DELETE ON private.strata_warren_v3_event
 FOR EACH ROW EXECUTE FUNCTION private.strata_warren_v3_immutable();
CREATE TRIGGER warren_v3_claim_immutable BEFORE UPDATE OR DELETE ON private.strata_warren_v3_wire_claim
 FOR EACH ROW EXECUTE FUNCTION private.strata_warren_v3_immutable();

CREATE FUNCTION private.strata_warren_v3_intent_binding() RETURNS trigger
 LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE s private.strata_warren_v3_source; p jsonb; owner_id uuid;
BEGIN
 IF TG_OP='UPDATE' THEN
  IF OLD.warren_v3_source_id IS DISTINCT FROM NEW.warren_v3_source_id THEN
   RAISE EXCEPTION 'warren_v3_intent_source_immutable'; END IF;
  IF NEW.warren_v3_source_id IS NOT NULL AND
   ROW(OLD.request,OLD.decision,OLD.policy_hash,OLD.fee_fingerprint,OLD.capability_digest,OLD.evaluation_id,OLD.direct_source_id,OLD.client_order_id,OLD.parent_id,OLD.market,OLD.side,OLD.kind,OLD.account_id,OLD.crossing_key)
    IS DISTINCT FROM
   ROW(NEW.request,NEW.decision,NEW.policy_hash,NEW.fee_fingerprint,NEW.capability_digest,NEW.evaluation_id,NEW.direct_source_id,NEW.client_order_id,NEW.parent_id,NEW.market,NEW.side,NEW.kind,NEW.account_id,NEW.crossing_key)
  THEN RAISE EXCEPTION 'warren_v3_intent_identity_immutable'; END IF;
 END IF;
 IF NEW.warren_v3_source_id IS NULL THEN RETURN NEW; END IF;
 SELECT * INTO STRICT s FROM private.strata_warren_v3_source WHERE id=NEW.warren_v3_source_id AND account_id=NEW.account_id;
 SELECT owner_user_id INTO STRICT owner_id FROM public.v13_production_account WHERE id=NEW.account_id;
 p:=s.plan_bytes::jsonb;
 IF owner_id IS DISTINCT FROM s.owner_user_id OR NEW.market IS DISTINCT FROM p->>'market'
  OR NEW.side IS DISTINCT FROM p->>'side' OR NEW.policy_hash IS DISTINCT FROM p->>'policyHash'
  OR NEW.request IS DISTINCT FROM p OR NEW.client_order_id !~ '^wv3-[a-f0-9-]{36}$'
  OR (NEW.kind='ENTRY' AND (p->>'action' IS DISTINCT FROM 'BUY' OR NEW.crossing_key IS DISTINCT FROM s.crossing_key))
  OR (NEW.kind='EXIT' AND (p->>'action' IS DISTINCT FROM 'SELL' OR NOT EXISTS(
   SELECT 1 FROM public.v13_production_intent parent WHERE parent.id=NEW.parent_id
    AND parent.account_id=NEW.account_id AND parent.kind='ENTRY'
    AND parent.warren_v3_source_id IS NOT NULL AND parent.market=NEW.market AND parent.side=NEW.side)))
 THEN RAISE EXCEPTION 'warren_v3_native_intent_binding_invalid'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER warren_v3_intent_binding BEFORE INSERT OR UPDATE ON public.v13_production_intent
 FOR EACH ROW EXECUTE FUNCTION private.strata_warren_v3_intent_binding();

ALTER TABLE private.strata_warren_v3_source ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.strata_warren_v3_runtime ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.strata_warren_v3_event ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.strata_warren_v3_wire_claim ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.strata_warren_v3_source,private.strata_warren_v3_runtime,
 private.strata_warren_v3_event,private.strata_warren_v3_wire_claim FROM PUBLIC;
REVOKE ALL ON FUNCTION private.strata_warren_v3_immutable(),
 private.strata_warren_v3_intent_binding() FROM PUBLIC;
DO $$ DECLARE r text; BEGIN
 FOREACH r IN ARRAY ARRAY['anon','authenticated','service_role'] LOOP
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname=r) THEN
   EXECUTE format('REVOKE ALL ON private.strata_warren_v3_source,private.strata_warren_v3_runtime,private.strata_warren_v3_event,private.strata_warren_v3_wire_claim FROM %I',r);
   EXECUTE format('REVOKE ALL ON FUNCTION private.strata_warren_v3_immutable(),private.strata_warren_v3_intent_binding() FROM %I',r);
  END IF;
 END LOOP;
END $$;

CREATE FUNCTION private.strata_warren_v3_runtime_binding() RETURNS trigger
 LANGUAGE plpgsql SET search_path=pg_catalog AS $$ BEGIN
 IF TG_OP='UPDATE' AND (ROW(OLD.account_id,OLD.owner_user_id) IS DISTINCT FROM ROW(NEW.account_id,NEW.owner_user_id)
   OR NEW.revision<>OLD.revision+1) THEN RAISE EXCEPTION 'warren_v3_runtime_revision_or_owner_changed'; END IF;
 IF NOT EXISTS(SELECT 1 FROM public.v13_production_account WHERE id=NEW.account_id AND owner_user_id=NEW.owner_user_id)
  OR (NEW.active_intent_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM public.v13_production_intent
   WHERE id=NEW.active_intent_id AND account_id=NEW.account_id AND warren_v3_source_id IS NOT NULL))
  OR (NEW.position_intent_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM public.v13_production_intent
   WHERE id=NEW.position_intent_id AND account_id=NEW.account_id AND kind='ENTRY' AND warren_v3_source_id IS NOT NULL))
 THEN RAISE EXCEPTION 'warren_v3_runtime_owned_intent_required'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER warren_v3_runtime_binding BEFORE INSERT OR UPDATE ON private.strata_warren_v3_runtime
 FOR EACH ROW EXECUTE FUNCTION private.strata_warren_v3_runtime_binding();
REVOKE ALL ON FUNCTION private.strata_warren_v3_runtime_binding() FROM PUBLIC;

-- No runtime-role grants until the exact production assembly is qualified.
COMMIT;
