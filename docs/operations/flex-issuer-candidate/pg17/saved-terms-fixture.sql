-- Disposable single-user database only. No role, grant, API listener or server.
CREATE SCHEMA private;
CREATE TABLE public.v13_production_account (
 id text PRIMARY KEY,owner_user_id uuid NOT NULL,subaccount int,exchange_index int,
 commissioned boolean,cash_precision_verified boolean,policy_id text,owner_control_epoch bigint,
 kalshi_connection_id uuid,fee_artifact_digest text,key_fingerprint text,commissioning_digest text,
 cash_micros bigint,reserved_micros bigint,reconciled_at timestamptz,revision bigint,
 blocked_reason text,kill_switch boolean,execution_enabled boolean
);
CREATE TABLE public.v13_live_money_policy (
 id text PRIMARY KEY,version int,supersedes_policy_id text,state text,execution_account_id text,
 created_by text,strategy_version text,strategy_parameter_set_id text,strategy_parameter_hash text,
 entry_policy_version text,champion_selection_review_id text,champion_selection_evidence_hash text,
 champion_selected_by text,champion_selected_at timestamptz,capital_limit_cents int,
 max_entry_stake_cents int,max_entry_all_in_cents int,max_open_positions int,max_daily_loss_cents int,
 max_total_loss_cents int,max_quote_age_ms int,max_fee_evidence_age_ms int,fee_policy_version text,
 fee_source_url text,fee_formula_version text,require_full_depth boolean,entry_time_in_force text,
 entry_limit_source text,policy_hash text,approved_by text,approved_at timestamptz
);
CREATE TABLE public.strata_configured_stake (
 id text PRIMARY KEY,execution_account_id text UNIQUE,configured_stake_cents int,revision int,
 updated_at timestamptz,risk_preset_id text,risk_preset_revision int,risk_capital_cents int
);
CREATE TABLE public.v13_production_observation(id text PRIMARY KEY,account_id text,kind text,payload jsonb,digest text);
CREATE TABLE public.v13_production_position(account_id text,quantity_hundredths bigint);
CREATE TABLE public.v13_production_intent(account_id text,state text);
CREATE TABLE private.kalshi_account_worker_lease (
 execution_account_id text PRIMARY KEY,owner_user_id uuid,state text,arm_requested boolean,
 account_kill boolean,heartbeat_at timestamptz,financial_account_id uuid,provider_connection_id uuid,
 credential_fingerprint text,fencing_token bigint
);
CREATE TABLE private.strata_direct_review_custody_v1 (
 id uuid PRIMARY KEY,account_id text,owner_user_id uuid,financial_account_id uuid,
 provider_connection_id uuid,execution_fingerprint text,service_binding jsonb,
 configured_at timestamptz,valid_until timestamptz,revoked_at timestamptz
);
CREATE TABLE private.strata_owner_sha_approvals (
 approval_id uuid PRIMARY KEY,owner_user_id uuid,execution_account_id text,revoked_at timestamptz
);
INSERT INTO public.v13_production_account VALUES (
 'strata-account-111111111111111111111111','11111111-1111-4111-8111-111111111111',1,2,
 true,true,'initial',7,'22222222-2222-4222-8222-222222222222',repeat('a',64),repeat('b',64),
 repeat('d',64),50000000,0,clock_timestamp()-interval '2 seconds',1,NULL,false,false);
INSERT INTO public.strata_configured_stake SELECT id,id,1500,1,now(),'prior',1,1500 FROM public.v13_production_account;
INSERT INTO private.kalshi_account_worker_lease
 SELECT id,owner_user_id,'released',false,false,NULL,kalshi_connection_id,
 '33333333-3333-4333-8333-333333333333',key_fingerprint,3 FROM public.v13_production_account;
INSERT INTO private.strata_direct_review_custody_v1
 SELECT gen_random_uuid(),execution_account_id,owner_user_id,financial_account_id,
 provider_connection_id,credential_fingerprint,jsonb_build_object('issuerRevision',repeat('a',40),
 'mode','OWNER_ONLY','issuerSourceDigest',repeat('e',64),'authIssuer','https://synthetic.invalid/auth/v1'),
 now()-interval '1 minute',now()+interval '2 minutes',NULL FROM private.kalshi_account_worker_lease;
INSERT INTO private.strata_owner_sha_approvals SELECT gen_random_uuid(),owner_user_id,id,NULL FROM public.v13_production_account;
-- Fault injection changes actual row values at their write boundary. No application hooks.
CREATE FUNCTION private.fixture_save_fault() RETURNS trigger LANGUAGE plpgsql AS $fault$
DECLARE fault text:=current_setting('fixture.fault',true);
BEGIN
 IF TG_TABLE_NAME='strata_configured_stake' THEN
  IF fault='preset' THEN NEW.risk_preset_id:='other'; END IF;
  IF fault='capital' THEN NEW.risk_capital_cents:=NEW.risk_capital_cents+1; END IF;
  IF fault='revision' THEN NEW.revision:=NEW.revision+1; END IF;
 ELSIF TG_TABLE_NAME='v13_live_money_policy' THEN
  IF fault='policy' THEN NEW.max_quote_age_ms:=NEW.max_quote_age_ms+1; END IF;
 ELSIF TG_TABLE_NAME='strata_owner_saved_terms_v1' THEN
  IF fault='session' THEN NEW.owner_session_digest:=repeat('0',64); END IF;
  IF fault='deny_insert' THEN RAISE EXCEPTION 'fixture_refusal'; END IF;
 ELSIF TG_TABLE_NAME='v13_production_observation' THEN
  IF fault='audit' AND NEW.kind='OWNER_STAKE_RELEASE_INVALIDATED' THEN RETURN NULL; END IF;
 END IF;
 RETURN NEW;
END
$fault$;
CREATE TRIGGER preset_fault BEFORE UPDATE ON public.strata_configured_stake
 FOR EACH ROW EXECUTE FUNCTION private.fixture_save_fault();
CREATE TRIGGER policy_fault BEFORE INSERT ON public.v13_live_money_policy
 FOR EACH ROW EXECUTE FUNCTION private.fixture_save_fault();
CREATE TRIGGER audit_fault BEFORE INSERT ON public.v13_production_observation
 FOR EACH ROW EXECUTE FUNCTION private.fixture_save_fault();
