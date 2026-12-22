-- Seed only temporary relations in a new single-user cluster. Six-argument
-- reference roles and service schemas must be wholly absent.
BEGIN;
SET LOCAL search_path=pg_catalog;
DO $fence$ BEGIN
 IF session_user<>'inert_stake_probe' OR session_user<>current_user OR
    current_database()<>'postgres' OR current_setting('server_version_num')::int/10000<>17 OR
    current_setting('listen_addresses')<>'' OR current_setting('unix_socket_directories')<>'' OR
    inet_server_addr() IS NOT NULL OR inet_client_addr() IS NOT NULL OR
    to_regnamespace('private') IS NOT NULL OR to_regclass('public.v13_production_account') IS NOT NULL OR
    EXISTS(SELECT FROM pg_roles WHERE rolname IN ('strata_direct_flex_run_service','strata_champion_flex_run_issuer'))
 THEN RAISE EXCEPTION 'not_disposable'; END IF;
END $fence$;
CREATE TEMP TABLE v13_production_account(
 id text PRIMARY KEY,owner_user_id uuid,subaccount bigint,exchange_index bigint,kalshi_connection_id uuid,
 owner_control_epoch bigint, policy_id text,fee_artifact_digest text,evidence_digest text,key_fingerprint text,
 commissioned boolean,cash_precision_verified boolean,execution_enabled boolean,kill_switch boolean,
 blocked_reason text,reserved_micros bigint,cash_micros bigint,reconciled_at timestamptz,owner_held_policy jsonb);
CREATE TEMP TABLE v13_live_money_policy(
 id text PRIMARY KEY,execution_account_id text,policy_hash text,supersedes_policy_id text,
 state text,entry_limit_source text,require_full_depth boolean,max_open_positions int,max_entry_stake_cents int,
 max_entry_all_in_cents int,fee_source_url text,fee_policy_version text,fee_formula_version text,
 entry_time_in_force text,capital_limit_cents int);
CREATE TEMP TABLE strata_configured_stake(execution_account_id text PRIMARY KEY,configured_stake_cents int,revision int);
CREATE TEMP TABLE strata_owner_arm_attempt(
 request_id uuid PRIMARY KEY,execution_account_id text,owner_user_id uuid,state text,
 control_epoch bigint,release_commit_sha text,final_policy_hash text,final_fee_digest text,
 final_key_fingerprint text,final_stake_cents int,created_at timestamptz,expires_at timestamptz);
CREATE TEMP TABLE strata_durable_owner_fee_model(model_id uuid PRIMARY KEY,owner_user_id uuid,
 execution_account_id text,release_commit_sha text,approved_policy_hash text,official_source_digest text,
 policy_version text, formula_version text,source_kind text);
CREATE TEMP TABLE strata_durable_owner_fee_state(model_id uuid PRIMARY KEY,entry_revoked boolean,
 known_publication_change boolean,monitor_state text);
CREATE TEMP TABLE kalshi_account_worker_lease(execution_account_id text PRIMARY KEY,
 owner_user_id uuid,financial_account_id uuid,provider_connection_id uuid,credential_fingerprint text,
 fencing_token bigint,state text,arm_requested boolean,account_kill boolean);
CREATE TEMP TABLE strata_direct_review_custody_v1(id uuid PRIMARY KEY,service_binding jsonb,account_id text,
 owner_user_id uuid,financial_account_id uuid,provider_connection_id uuid,execution_fingerprint text,
 configured_at timestamptz,valid_until timestamptz,revoked_at timestamptz);
-- @ORIGINAL_FOUR_TEMP_TABLES@
CREATE TEMP TABLE sample AS SELECT cents,gen_random_uuid() AS person,gen_random_uuid() AS request,
 gen_random_uuid() AS nonce,gen_random_uuid() AS slot,gen_random_uuid() AS financial, gen_random_uuid() AS provider,
 gen_random_uuid() AS prior,gen_random_uuid() AS model,repeat('a',40) AS sha,
 repeat('b',64) AS sid,repeat('c',64) AS fee,repeat('d',64) AS cash,repeat('e',64) AS signer,
 repeat('f',64) AS ph,repeat('1',64) AS oldhash,clock_timestamp() AS ts,
 jsonb_build_object('mode','OWNER_ONLY','issuerRevision',repeat('a',40)) AS binding,
 'strata-account-'||left(md5(cents::text),24) AS acct,
 encode(sha256(convert_to(cents::text,'UTF8')),'hex') AS decision,
 'class-flex-v3-'||repeat('a',40)||'-'||encode(sha256(convert_to(cents::text,'UTF8')),'hex') AS policy
 FROM (VALUES(2001),(2503)) v(cents);
INSERT INTO pg_temp.v13_production_account SELECT acct,person,1,2,financial,8,policy,fee,cash,signer,
 true,true,true,false,NULL,0,cents::bigint*10000,ts,
 jsonb_build_object('name','HOLD_TO_SETTLEMENT_V1','ownerId',person,'accountId',acct,'policyId',policy,'policyHash',ph)
 FROM pg_temp.sample;
INSERT INTO pg_temp.v13_live_money_policy SELECT policy,acct,ph,'previous','APPROVED','DIRECT_CHAMPION_FLEX_ALL_IN_V1',
 true,1,cents,cents,'strata-durable-owner-fee://'||model::text,'owner_attested_historical_terms_v1',
 'standard-quadratic-0.07-v1','IOC',4500 FROM pg_temp.sample;
INSERT INTO pg_temp.strata_configured_stake SELECT acct,cents,2 FROM pg_temp.sample;
INSERT INTO pg_temp.strata_durable_owner_fee_model SELECT model,person,acct,sha,ph,fee,
 'owner_attested_historical_terms_v1','standard-quadratic-0.07-v1','OWNER_ATTESTED_HISTORICAL_BASELINE' FROM pg_temp.sample;
INSERT INTO pg_temp.strata_durable_owner_fee_state SELECT model,false,false,'unchanged' FROM pg_temp.sample
 UNION ALL SELECT prior,true,false,'unchanged' FROM pg_temp.sample;
INSERT INTO pg_temp.kalshi_account_worker_lease SELECT acct,person,financial,provider,signer,31,'released',false,false FROM pg_temp.sample;
INSERT INTO pg_temp.strata_direct_review_custody_v1 SELECT slot,binding,acct,person,financial,provider,signer,
 ts-interval '60 seconds', ts+interval '90 seconds',NULL FROM pg_temp.sample;
INSERT INTO pg_temp.strata_champion_flex_staged_receipt_v3(
 nonce,owner_user_id,execution_account_id,release_sha,previous_policy_id,previous_policy_hash,stake_cents,
 configured_stake_revision,control_epoch,custody_id,owner_session_digest,challenge_digest,fee_artifact_digest,accepted_at)
 SELECT nonce,person,acct,sha,'previous',oldhash,cents,1,7,slot,sid,decision,fee,ts FROM pg_temp.sample;
INSERT INTO pg_temp.strata_champion_flex_transition_v3(
 nonce,account_id,owner_id,release_sha,owner_session_digest,cash_evidence_digest,decision_digest,
 prior_policy_id,next_policy_id,prior_stake_revision,control_epoch,stake_cents,prior_fee_model_id,next_fee_model_id,
 prior_policy_hash,next_policy_hash,confirmed_at,fee_digest)
 SELECT nonce,acct,person,sha,sid,cash,decision,'previous',policy,1,7,cents,prior,model,oldhash,ph,ts,fee FROM pg_temp.sample;
COMMIT;
-- Separate committed READY. The review sees neither an uncommitted SAVE nor an ARM by the reader.
BEGIN;
INSERT INTO pg_temp.strata_owner_arm_attempt SELECT request,acct,person,'READY',8,sha,ph,fee,signer,cents,
 ts,ts+interval '3 minutes' FROM pg_temp.sample;
INSERT INTO pg_temp.strata_champion_flex_ready_v3(
 request_id,saved_receipt_id,owner_id,account_id,control_epoch,release_sha,policy_hash,fee_digest,
 fee_model_id,owner_session_digest,stake_cents,stake_revision)
 SELECT request,nonce,person,acct,8,sha,ph,fee,model,sid,cents,2 FROM pg_temp.sample;
COMMIT;
