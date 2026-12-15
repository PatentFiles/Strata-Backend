-- Disposable PG17 fixture only. No operational credentials or authority.
DO $$ BEGIN IF current_database() NOT LIKE 'v13_disposable_maintenance_%' OR
 session_user<>'v13_test' OR inet_server_addr()<>'127.0.0.1' THEN RAISE EXCEPTION 'fixture only'; END IF; END $$;
CREATE ROLE strata_api_runtime NOLOGIN NOINHERIT NOSUPERUSER NOBYPASSRLS;
CREATE ROLE maintenance_fixture LOGIN INHERIT NOSUPERUSER NOBYPASSRLS NOCREATEROLE;
GRANT strata_api_runtime TO maintenance_fixture;
CREATE ROLE strata_direct_review_service NOLOGIN;
CREATE ROLE anon NOLOGIN;
CREATE ROLE authenticated NOLOGIN;
CREATE ROLE service_role NOLOGIN;
CREATE SCHEMA private;
CREATE TABLE private.strata_runtime_auth_user_v1(id uuid PRIMARY KEY,email_confirmed_at timestamptz,banned_until timestamptz);
CREATE TABLE public.financial_accounts(id uuid PRIMARY KEY,user_id uuid,provider text);
CREATE TABLE private.provider_connections(id uuid PRIMARY KEY,financial_account_id uuid,vault_secret_id uuid);
CREATE TABLE private.kalshi_connection_credentials(id uuid PRIMARY KEY,owner_user_id uuid,financial_account_id uuid,provider_connection_id uuid,
 key_fingerprint text,role text,revoked_at timestamptz,verified_at timestamptz,verification_reason text,vault_secret_id uuid);
CREATE TABLE public.v13_production_account(id text PRIMARY KEY,owner_user_id uuid,subaccount int DEFAULT 1,exchange_index int DEFAULT 2,
 kalshi_connection_id uuid,key_fingerprint text,commissioned boolean DEFAULT true,execution_enabled boolean DEFAULT true,
 kill_switch boolean DEFAULT false,blocked_reason text,cash_precision_verified boolean DEFAULT true,cash_micros bigint DEFAULT 45000000,
 initial_cash_micros bigint DEFAULT 45000000,reserved_micros bigint DEFAULT 0,policy_id text,reconciled_at timestamptz DEFAULT now(),
 owner_held_policy jsonb DEFAULT '{"name":"HOLD_TO_SETTLEMENT_V1"}',fee_artifact_digest text DEFAULT repeat('c',64),
 revision bigint DEFAULT 7, owner_control_epoch bigint DEFAULT 11);
CREATE TABLE public.v13_live_money_policy(id text PRIMARY KEY,execution_account_id text,state text,created_by text,approved_by text,
 policy_hash text,fee_policy_version text,max_entry_stake_cents int DEFAULT 1500,max_entry_all_in_cents int DEFAULT 1500);
CREATE TABLE public.strata_configured_stake(execution_account_id text PRIMARY KEY,configured_stake_cents int DEFAULT 1500);
CREATE TABLE private.kalshi_account_worker_lease(execution_account_id text PRIMARY KEY,owner_user_id uuid,fencing_token bigint DEFAULT 23,
 financial_account_id uuid,provider_connection_id uuid,credential_fingerprint text,vault_secret_id uuid,
 holder_id text DEFAULT 'retained-holder',arm_requested boolean DEFAULT false,account_kill boolean DEFAULT false,state text DEFAULT 'released',
 heartbeat_at timestamptz DEFAULT now()-interval '1 day');
CREATE TABLE private.strata_owner_arm_attempt(request_id uuid PRIMARY KEY,execution_account_id text,owner_user_id uuid,control_epoch bigint,
 state text,expires_at timestamptz,stage text,reason text,release_commit_sha text,final_policy_hash text,
 final_fee_digest text,final_key_fingerprint text,final_stake_cents int);
CREATE TABLE public.v13_production_event(account_id text,cash_delta_micros bigint);
CREATE TABLE public.v13_production_intent(id text PRIMARY KEY,account_id text,client_order_id text,kind text,state text,terminal boolean,
 reserved_micros bigint,created_at timestamptz DEFAULT now(),request jsonb);
CREATE TABLE public.v13_production_position(account_id text,quantity_hundredths bigint,basis_micros bigint);
CREATE TABLE private.strata_emergency_exit_reservations(execution_account_id text,state text,client_order_id text);
CREATE TABLE private.strata_manual_profit_withdrawals(execution_account_id text,state text);
CREATE TABLE private.strata_auto_withdrawal_maintenance(execution_account_id text,state text);
CREATE TABLE private.kalshi_owner_topups(execution_account_id text,state text);
CREATE TABLE private.strata_economic_exit_discharge(execution_account_id text,request_id uuid,client_order_id text);
ALTER TABLE public.v13_production_intent ADD parent_id text,ADD exchange_order_id text,ADD filled_hundredths bigint,
 ADD capability_digest text,ADD dispatch_at timestamptz;
ALTER TABLE public.v13_production_position ADD id text;
ALTER TABLE public.v13_production_event ADD event_id text,ADD intent_id text,ADD digest text,ADD kind text,ADD payload jsonb,
 ADD pnl_micros bigint,ADD occurred_at timestamptz;
ALTER TABLE private.strata_emergency_exit_reservations ADD reservation_id uuid,ADD owner_user_id uuid,
 ADD trading_authorized boolean,ADD order_digest text,ADD worker_fencing_token bigint;
ALTER TABLE private.strata_economic_exit_discharge ADD booking_request_id uuid,ADD owner_user_id uuid,ADD entry_intent_id text,
 ADD exit_intent_id text,ADD reservation_id uuid,ADD settlement_event_id text,ADD settlement_digest text,ADD booking_digest text,
 ADD exit_request jsonb,ADD exit_capability_digest text,ADD exit_dispatch_at timestamptz,ADD marker_order_digest text,
 ADD transport_outcome text,ADD trading_authorized boolean,ADD prior_worker_fence bigint,ADD prior_revision bigint,
 ADD prior_control_epoch bigint,ADD posted_revision bigint,ADD control_epoch bigint,ADD worker_fence bigint;
CREATE TABLE private.strata_economic_settlement_receipt(request_id uuid,execution_account_id text,owner_user_id uuid,entry_intent_id text,
 exit_intent_id text,reservation_id uuid,settlement_event_id text,settlement_digest text,payload_digest text,transport_outcome text,
 trading_authorized boolean,payload jsonb,worker_fencing_token bigint,posted_revision bigint,control_epoch bigint);
CREATE TABLE private.strata_protective_exit_local_no_send(reservation_id uuid,client_order_id text);
CREATE TABLE private.strata_economic_exit_discharge_cancel(owner_user_id uuid,request_id uuid);
CREATE TABLE private.strata_economic_settlement_cancel(owner_user_id uuid,request_id uuid);
CREATE TABLE private.kalshi_owner_shard_allocations(execution_account_id text,state text);
CREATE TABLE private.kalshi_owner_pilot_transfers(execution_account_id text,state text);
-- Never make a synthetic ambiguous EXIT clear by assertion.
CREATE FUNCTION private.strata_has_economic_exit_discharge(text,text) RETURNS boolean LANGUAGE sql AS 'SELECT false';
CREATE TABLE private.retained_audit(owner_user_id uuid, approved boolean, record_id uuid DEFAULT gen_random_uuid());
GRANT USAGE ON SCHEMA private TO strata_api_runtime;
GRANT SELECT ON ALL TABLES IN SCHEMA private,public TO strata_api_runtime;
GRANT UPDATE(execution_enabled,kill_switch,revision,owner_control_epoch) ON public.v13_production_account TO strata_api_runtime;
GRANT UPDATE(state,arm_requested,account_kill) ON private.kalshi_account_worker_lease TO strata_api_runtime;
GRANT INSERT,UPDATE(state) ON private.strata_owner_arm_attempt,public.v13_production_intent TO strata_api_runtime;
GRANT UPDATE(id) ON private.strata_runtime_auth_user_v1,private.kalshi_connection_credentials,public.v13_live_money_policy TO strata_api_runtime;
GRANT UPDATE(configured_stake_cents) ON public.strata_configured_stake TO strata_api_runtime;
