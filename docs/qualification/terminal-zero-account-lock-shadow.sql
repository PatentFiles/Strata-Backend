-- Scratch-only design. Not a Supabase production migration or order permission.
CREATE SCHEMA scratch_terminal_zero;
REVOKE ALL ON SCHEMA scratch_terminal_zero FROM PUBLIC;
CREATE TABLE scratch_terminal_zero.approved_scope (
 account_id text NOT NULL, market text NOT NULL, policy_hash text NOT NULL, release_sha text NOT NULL,
 enabled boolean NOT NULL DEFAULT false, expires_at timestamptz NOT NULL,
 PRIMARY KEY (account_id, market)
);
CREATE TABLE scratch_terminal_zero.verified_projection (
 projection_id uuid PRIMARY KEY, account_id text NOT NULL, market text NOT NULL,
 policy_hash text NOT NULL, release_sha text NOT NULL,
 source_generation smallint NOT NULL CHECK (source_generation=1),
 original_intent_id uuid NOT NULL, original_crossing_id uuid NOT NULL,
 successor_crossing_id uuid NOT NULL, terminal_receipt_digest text NOT NULL,
 account_revision bigint NOT NULL, account_evidence_digest text NOT NULL,
 flat_reconciled_at timestamptz NOT NULL, source_oldest_at timestamptz NOT NULL,
 source_observed_at timestamptz NOT NULL, ends_at timestamptz NOT NULL,
 CHECK (original_crossing_id <> successor_crossing_id),
 CHECK (flat_reconciled_at <= source_observed_at AND source_oldest_at <= source_observed_at AND source_observed_at < ends_at)
);
COMMENT ON TABLE scratch_terminal_zero.verified_projection IS
 'Synthetic verifier projection only; live receipt verification, lease, immutable evidence, cash and authorization are NOT implemented.';
CREATE TABLE scratch_terminal_zero.shadow_claim (
 account_id text NOT NULL, market text NOT NULL,
 original_intent_id uuid NOT NULL UNIQUE, successor_crossing_id uuid NOT NULL UNIQUE,
 projection_id uuid NOT NULL UNIQUE REFERENCES scratch_terminal_zero.verified_projection,
 claimed_at timestamptz NOT NULL,
 PRIMARY KEY (account_id, market)
);
CREATE FUNCTION scratch_terminal_zero.try_shadow_claim(candidate uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,scratch_terminal_zero AS $$
DECLARE acct public.v13_production_account%ROWTYPE;
        v scratch_terminal_zero.verified_projection%ROWTYPE;
        a scratch_terminal_zero.approved_scope%ROWTYPE;
        t timestamptz;
        inserted integer;
BEGIN
 SELECT * INTO v FROM scratch_terminal_zero.verified_projection WHERE projection_id=candidate;
 IF NOT FOUND THEN RETURN false; END IF;
 -- This is the exact repository account table and FOR UPDATE lock predicate.
 SELECT * INTO acct FROM public.v13_production_account WHERE id=v.account_id FOR UPDATE;
 IF NOT FOUND OR acct.kill_switch OR NOT acct.execution_enabled OR acct.blocked_reason IS NOT NULL
 OR acct.reserved_micros<>0 OR acct.revision IS DISTINCT FROM v.account_revision
 OR acct.evidence_digest IS DISTINCT FROM v.account_evidence_digest
 OR acct.reconciled_at IS DISTINCT FROM v.flat_reconciled_at THEN RETURN false; END IF;
 -- A scope update/revocation and a competing claim serialize on the same row.
 SELECT * INTO a FROM scratch_terminal_zero.approved_scope
 WHERE account_id=v.account_id AND market=v.market FOR UPDATE;
 IF NOT FOUND THEN RETURN false; END IF;
 t := clock_timestamp(); -- check current time after any lock wait
 IF NOT a.enabled OR a.expires_at<=t OR a.policy_hash<>v.policy_hash OR a.release_sha<>v.release_sha
 OR v.flat_reconciled_at>t OR t-v.flat_reconciled_at>interval '5 seconds'
 OR v.source_observed_at>t OR t-v.source_oldest_at>interval '5 seconds' OR v.ends_at<=t
 THEN RETURN false; END IF;
 INSERT INTO scratch_terminal_zero.shadow_claim
 VALUES(v.account_id,v.market,v.original_intent_id,v.successor_crossing_id,v.projection_id,t)
 ON CONFLICT DO NOTHING;
 GET DIAGNOSTICS inserted = ROW_COUNT;
 RETURN inserted=1;
END $$;
REVOKE ALL ON ALL TABLES IN SCHEMA scratch_terminal_zero FROM PUBLIC;
REVOKE ALL ON FUNCTION scratch_terminal_zero.try_shadow_claim(uuid) FROM PUBLIC;
