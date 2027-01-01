-- Existing accounts, balances, policies and immutable intent history are untouched.
BEGIN;
SET LOCAL lock_timeout='3s';
SET LOCAL statement_timeout='30s';
CREATE TABLE private.strata_gtb_selection(
 request_id uuid PRIMARY KEY, account_id text NOT NULL, owner_id uuid NOT NULL,
 policy_hash text NOT NULL CHECK(policy_hash ~ '^[0-9a-f]{64}$'),
 release_sha text NOT NULL CHECK(release_sha ~ '^[0-9a-f]{40}$'),
 selection_revision bigint NOT NULL CHECK(selection_revision>0),
 parameter_hash text NOT NULL CHECK(parameter_hash='e941388b66330c8ca3f6454ad92dede9d90797b838b87b749605cf211b5a6cb1'),
 consent text NOT NULL CHECK(consent='I_SELECT_GTB_POST_ONLY_GTC_AUTO_ALLOCATION_WITHIN_SAVED_STAKE_V1'),
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 UNIQUE(account_id,owner_id,selection_revision),
 UNIQUE(request_id,account_id,owner_id,policy_hash)
);
CREATE TABLE private.strata_gtb_source(
 id uuid PRIMARY KEY, request_id uuid NOT NULL, account_id text NOT NULL, owner_id uuid NOT NULL,
 policy_hash text NOT NULL, batch_id uuid NOT NULL, market text NOT NULL CHECK(market LIKE 'KXBTC15M-%'),
 side text NOT NULL CHECK(side IN ('YES','NO')),client_id text NOT NULL UNIQUE,
 evidence jsonb NOT NULL CHECK(jsonb_typeof(evidence)='object' AND evidence ?& ARRAY['observation','budget','orders','expiresMs','fees']),
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 FOREIGN KEY(request_id,account_id,owner_id,policy_hash)
 REFERENCES private.strata_gtb_selection(request_id,account_id,owner_id,policy_hash),
 UNIQUE(batch_id,side), UNIQUE(id,account_id,market,policy_hash,client_id,side)
);
ALTER TABLE private.strata_gtb_selection ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.strata_gtb_source ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.strata_gtb_selection,private.strata_gtb_source FROM PUBLIC,anon,authenticated,service_role,strata_api_runtime;
GRANT SELECT,INSERT ON private.strata_gtb_selection,private.strata_gtb_source TO strata_api_runtime;
CREATE POLICY gtb_read_selection ON private.strata_gtb_selection FOR SELECT TO strata_api_runtime USING (true);
CREATE POLICY gtb_record_selection ON private.strata_gtb_selection FOR INSERT TO strata_api_runtime WITH CHECK (true);
CREATE POLICY gtb_read_source ON private.strata_gtb_source FOR SELECT TO strata_api_runtime USING (true);
CREATE POLICY gtb_record_source ON private.strata_gtb_source FOR INSERT TO strata_api_runtime WITH CHECK (true);
ALTER TABLE public.v13_production_intent ADD COLUMN gtb_source_id uuid,
 ADD CONSTRAINT gtb_bound_source FOREIGN KEY(gtb_source_id,account_id,market,policy_hash,client_order_id,side)
 REFERENCES private.strata_gtb_source(id,account_id,market,policy_hash,client_id,side) NOT VALID;
CREATE UNIQUE INDEX gtb_source_once ON public.v13_production_intent(gtb_source_id) WHERE gtb_source_id IS NOT NULL;
CREATE UNIQUE INDEX gtb_one_open_side ON public.v13_production_intent(account_id,side) WHERE gtb_source_id IS NOT NULL AND NOT terminal;
DO $migration$
DECLARE prior text;
BEGIN
 SELECT pg_get_expr(conbin,conrelid) INTO STRICT prior FROM pg_constraint
 WHERE conrelid='private.strata_owner_bot_selection'::regclass AND conname='strata_owner_bot_selection_bot_id_check';
 IF position('strike-fixed-reversal-ten' in prior)=0 OR position('gtb-get-the-bag-v1' in prior)>0 THEN RAISE EXCEPTION 'unexpected selection baseline'; END IF;
 ALTER TABLE private.strata_owner_bot_selection DROP CONSTRAINT strata_owner_bot_selection_bot_id_check;
 EXECUTE format('ALTER TABLE private.strata_owner_bot_selection ADD CONSTRAINT strata_owner_bot_selection_bot_id_check CHECK ((%s) OR bot_id=%L)',prior,'gtb-get-the-bag-v1');
 SELECT pg_get_expr(conbin,conrelid) INTO STRICT prior FROM pg_constraint
 WHERE conrelid='public.v13_production_intent'::regclass AND conname='v13_production_entry_source';
 IF position('strike-fixed-reversal-ten' in prior)=0 OR position('gtb_source_id' in prior)>0 THEN RAISE EXCEPTION 'unexpected intent baseline'; END IF;
 ALTER TABLE public.v13_production_intent DROP CONSTRAINT v13_production_entry_source;
 EXECUTE format($check$
 ALTER TABLE public.v13_production_intent ADD CONSTRAINT v13_production_entry_source CHECK (
 CASE WHEN gtb_source_id IS NOT NULL OR decision->>'strategyId'='gtb-get-the-bag-v1' THEN
 (gtb_source_id IS NOT NULL AND kind='ENTRY' AND parent_id IS NULL AND crossing_key IS NOT NULL
 AND evaluation_id IS NULL AND direct_source_id IS NULL AND strike_source_id IS NULL AND v5_source_id IS NULL
 AND decision->>'strategyId'='gtb-get-the-bag-v1' AND decision#>>'{source,bot_strategy_id}'='gtb-get-the-bag-v1'
 AND decision->>'sourceId'=gtb_source_id::text AND decision->>'parameterHash'='e941388b66330c8ca3f6454ad92dede9d90797b838b87b749605cf211b5a6cb1'
 AND request->>'market'=market AND request->>'side'=side AND request->>'action'='BUY'
 AND request->>'timeInForce'='GTC' AND request->'postOnly'='true'::jsonb AND request->'reduceOnly'='false'::jsonb
 AND request->>'clientOrderId'=client_order_id AND client_order_id='gtb-'||id
 AND request->>'contracts' ~ '^[1-9][0-9]{0,4}$' AND (request->>'contracts')::int<=10000
 AND (request->>'limitMicros')::int BETWEEN 10000 AND 990000
 AND (request->>'expirationTimeMs')::bigint>0) IS TRUE
 ELSE (%s) END) NOT VALID$check$,prior);
END $migration$;
COMMIT;
