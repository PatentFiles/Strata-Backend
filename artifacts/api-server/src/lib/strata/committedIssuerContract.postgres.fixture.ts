export const reviewOnlySchema = String.raw`-- Disposable contract, never a migration. None of these roles or objects
-- has a production name or grants any entry/exit permission.
DO $guard$ BEGIN
 IF current_user<>'v13_test' OR session_user<>current_user OR
    current_database() !~ '^v13_disposable_[0-9]+$' OR
    inet_server_addr() IS DISTINCT FROM '127.0.0.1'::inet OR
    inet_client_addr() IS DISTINCT FROM '127.0.0.1'::inet OR
    current_setting('server_version_num')::int/10000<>17 OR
    to_regclass('public.v13_production_account') IS NOT NULL OR
    to_regclass('private.strata_champion_flex_active_run_v3') IS NOT NULL OR
    to_regclass('public.shadow_slot') IS NULL THEN RAISE EXCEPTION 'disposable_only'; END IF;
END $guard$;

CREATE ROLE v13_check_owner LOGIN NOINHERIT NOSUPERUSER NOBYPASSRLS;
CREATE ROLE v13_check_worker LOGIN NOINHERIT NOSUPERUSER NOBYPASSRLS;
CREATE ROLE v13_check_writer NOLOGIN NOINHERIT NOSUPERUSER NOBYPASSRLS;
CREATE ROLE v13_check_reader NOLOGIN NOINHERIT NOSUPERUSER NOBYPASSRLS;
CREATE SCHEMA review_only;
REVOKE ALL ON SCHEMA review_only FROM PUBLIC;
GRANT USAGE ON SCHEMA review_only TO v13_check_owner,v13_check_worker,v13_check_writer,v13_check_reader;
GRANT USAGE ON SCHEMA private TO v13_check_writer,v13_check_reader;

-- Populated only by the disposable fixture's independent issuer/custodian.
-- Keep prior decision, custody identity and mutable revocation separate.
CREATE TABLE review_only.origin(
 request_id uuid PRIMARY KEY REFERENCES public.ready(id), saved_id uuid NOT NULL UNIQUE REFERENCES public.saved(nonce),
 account_id text NOT NULL REFERENCES public.configured(account_id), owner_id uuid NOT NULL,
 release_sha text NOT NULL, scope jsonb NOT NULL, saved_xid xid NOT NULL, proof_hash bytea NOT NULL,
 slot uuid NOT NULL, financial uuid NOT NULL, reviewed_at timestamptz NOT NULL,
 expires_at timestamptz NOT NULL, lock_only boolean NOT NULL DEFAULT false CHECK(NOT lock_only)
);
CREATE TABLE review_only.custody(
 request_id uuid PRIMARY KEY REFERENCES review_only.origin, slot uuid NOT NULL,
 binding jsonb NOT NULL, valid_until timestamptz NOT NULL, revoked boolean NOT NULL DEFAULT false,
 lock_only boolean NOT NULL DEFAULT false CHECK(NOT lock_only)
);
CREATE TABLE review_only.receipt(
 id uuid PRIMARY KEY, request_id uuid UNIQUE NOT NULL REFERENCES review_only.origin,
 saved_id uuid UNIQUE NOT NULL, scope_hash bytea NOT NULL, cash_at_review text NOT NULL,
 released_token bigint NOT NULL, valid_before timestamptz NOT NULL, written_xid xid8 NOT NULL,
 execution_authority boolean NOT NULL DEFAULT false CHECK(NOT execution_authority)
);
CREATE TABLE review_only.observed_start(
 request_id uuid PRIMARY KEY REFERENCES review_only.receipt(request_id),
 receipt_id uuid UNIQUE NOT NULL REFERENCES review_only.receipt(id),
 holder text NOT NULL, fence bigint NOT NULL, start_cash text NOT NULL, claim_xid xid8 NOT NULL,
 execution_authority boolean NOT NULL DEFAULT false CHECK(NOT execution_authority)
);
CREATE TRIGGER immutable BEFORE UPDATE OR DELETE ON review_only.origin FOR EACH ROW EXECUTE FUNCTION public.reject_edit();
CREATE TRIGGER immutable BEFORE UPDATE OR DELETE ON review_only.receipt FOR EACH ROW EXECUTE FUNCTION public.reject_edit();
CREATE TRIGGER immutable BEFORE UPDATE OR DELETE ON review_only.observed_start FOR EACH ROW EXECUTE FUNCTION public.reject_edit();
REVOKE ALL ON ALL TABLES IN SCHEMA review_only FROM PUBLIC;
ALTER TABLE review_only.receipt ENABLE ROW LEVEL SECURITY;
ALTER TABLE review_only.receipt FORCE ROW LEVEL SECURITY;
ALTER TABLE review_only.observed_start ENABLE ROW LEVEL SECURITY;
ALTER TABLE review_only.observed_start FORCE ROW LEVEL SECURITY;
CREATE POLICY inert_insert ON review_only.receipt FOR INSERT TO v13_check_writer
 WITH CHECK (execution_authority IS FALSE);
CREATE POLICY inert_read ON review_only.receipt FOR SELECT TO v13_check_reader
 USING (execution_authority IS FALSE AND request_id::text=current_setting('review_only.request',true));
CREATE POLICY inert_read ON review_only.observed_start FOR SELECT TO v13_check_reader
 USING (execution_authority IS FALSE AND request_id::text=current_setting('review_only.request',true));
GRANT INSERT ON review_only.receipt TO v13_check_writer;
GRANT SELECT ON review_only.receipt,review_only.observed_start,public.active TO v13_check_reader;
GRANT UPDATE(lock_only) ON public.active TO v13_check_reader;
GRANT SELECT, UPDATE(lock_only) ON review_only.origin,review_only.custody,public.configured,
  public.ready,public.saved,private.kalshi_account_worker_lease TO v13_check_writer,v13_check_reader;
GRANT SELECT ON public.v13_production_intent,public.v13_production_position TO v13_check_writer,v13_check_reader;

-- Lock the account first, then re-read the committed facts under the same
-- READ COMMITTED transaction. No caller clock, amount, role or policy.
CREATE FUNCTION review_only.bound(p_request uuid,p_owner uuid,p_release text)
 RETURNS TABLE(scope jsonb, proof_hash bytea, account_id text, saved_id uuid, deadline timestamptz,
   proof_until timestamptz, started boolean, cash text, observed_ms bigint, holder text, token bigint, state text,
   armed boolean, heartbeat timestamptz) LANGUAGE plpgsql VOLATILE SECURITY INVOKER
 SET search_path=pg_catalog SET row_security=on AS $bound$
BEGIN
 IF current_setting('transaction_isolation')<>'read committed'
 OR current_setting('transaction_read_only')<>'off' OR current_setting('session_replication_role')<>'origin'
 OR p_release IS NULL OR p_release !~ '^[0-9a-f]{40}$' THEN RETURN; END IF;
 PERFORM 1 FROM public.configured a JOIN review_only.origin o ON a.account_id=o.account_id
    WHERE o.request_id=p_request AND o.owner_id=p_owner AND a.own=p_owner FOR UPDATE OF a;
 IF NOT FOUND THEN RETURN; END IF;
 RETURN QUERY
 SELECT o.scope,o.proof_hash,a.account_id,o.saved_id,
    least(to_timestamp(b.deadline/1000.0),o.expires_at,c.valid_until),least(o.expires_at,c.valid_until),b.started,
    a.evidence_digest,a.observed_ms,w.holder_id,w.fencing_token,w.state,w.arm_requested,w.heartbeat_at
 FROM review_only.origin o JOIN review_only.custody c ON c.request_id=o.request_id
 JOIN public.saved t ON t.nonce=o.saved_id JOIN public.ready b ON b.id=o.request_id AND b.nonce=o.saved_id
 JOIN public.configured a ON a.account_id=o.account_id AND a.own=o.owner_id
 JOIN private.kalshi_account_worker_lease w ON w.execution_account_id=a.account_id AND w.owner_user_id=a.own
 WHERE o.request_id=p_request AND o.owner_id=p_owner AND a.release_sha=p_release AND o.release_sha=p_release
   AND b.deadline IS NOT NULL AND o.reviewed_at<=clock_timestamp() AND o.expires_at>o.reviewed_at AND isfinite(o.expires_at)
   AND o.xmin::text<>pg_current_xact_id()::text AND t.xmin=o.saved_xid AND NOT t.execution_authority
   AND t.xmin::text<>pg_current_xact_id()::text AND b.xmin::text<>pg_current_xact_id()::text
   AND t.scope=o.scope AND b.scope=o.scope AND o.proof_hash=sha256(convert_to(t.proof,'UTF8'))
   AND o.scope->'executionAuthority'='false'::jsonb AND o.scope->>'variant'='DIRECT_CHAMPION_FLEX_ALL_IN_V1'
   AND a.mode=o.scope->>'variant' AND o.scope->>'releaseSha'=p_release
   AND o.scope->>'ownerId'=p_owner::text AND o.scope->>'requestId'=p_request::text
   AND o.scope->>'accountId'=a.account_id AND o.scope->>'nonce'=o.saved_id::text
   AND o.scope->>'controlEpoch'=a.epoch::text AND o.scope->>'credentialFingerprint'=a.credential
   AND o.scope->>'policyHash'=a.policy_hash AND a.revision>=2 AND a.cents BETWEEN 500 AND 4500
   AND o.scope->>'stakeRevision'=a.revision::text AND o.scope->>'priorStakeRevision'=(a.revision-1)::text
   AND o.scope->>'stakeCents'=a.cents::text AND o.scope#>>'{tradePolicy,stakeCents}'=a.cents::text
   AND o.scope#>>'{tradePolicy,allInCents}'=a.cents::text AND o.scope#>>'{tradePolicy,holding}'='HOLD_TO_SETTLEMENT_V1'
   AND o.scope#>>'{tradePolicy,limitCents}'='4500' AND o.scope#>>'{tradePolicy,maxOpenPositions}'='1'
   AND o.scope#>'{tradePolicy,requireFullDepth}'='true'::jsonb
   AND w.financial_account_id=o.financial AND w.credential_fingerprint=a.credential AND NOT w.account_kill
   AND c.slot=o.slot AND o.scope->>'custodyId'=c.slot::text AND c.binding=o.scope->'binding'
   AND c.binding->>'mode'='OWNER_ONLY' AND c.binding->>'issuerRevision'=p_release
   AND c.binding->>'custody'=o.slot::text AND NOT c.revoked AND isfinite(c.valid_until)
   AND c.valid_until>clock_timestamp() AND a.custody_active AND a.fee_active AND NOT a.stopped
   AND a.cash_micros>=a.cents::bigint*10000 AND a.reserved_micros=0 AND a.evidence_digest ~ '^[0-9a-f]{64}$'
   AND NOT EXISTS(SELECT 1 FROM public.v13_production_position p
        WHERE p.account_id=a.account_id AND (p.quantity_hundredths<>0 OR p.basis_micros<>0))
   AND NOT EXISTS(SELECT 1 FROM public.v13_production_intent i
        WHERE i.account_id=a.account_id AND (i.terminal IS NOT TRUE OR i.reserved_micros<>0))
 FOR SHARE OF a,o,c,b,t,w;
END $bound$;
REVOKE ALL ON FUNCTION review_only.bound(uuid,uuid,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION review_only.bound(uuid,uuid,text) TO v13_check_writer,v13_check_reader;

CREATE FUNCTION review_only.record(p_owner uuid,p_request uuid,p_session text,p_session_expiry bigint,p_release text)
 RETURNS uuid LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog SET row_security=on
 AS $record$
DECLARE r record; stamp timestamptz; receipt uuid:=gen_random_uuid(); cutoff timestamptz;
BEGIN
 IF session_user<>'v13_check_owner' OR current_user<>'v13_check_writer' OR p_session IS NULL
    OR p_session !~ '^[0-9a-f]{64}$' OR p_session_expiry IS NULL THEN RETURN NULL; END IF;
 SELECT * INTO r FROM review_only.bound(p_request,p_owner,p_release);
 IF NOT FOUND OR r.started IS DISTINCT FROM false OR r.state IS DISTINCT FROM 'released'
    OR r.armed IS DISTINCT FROM false OR r.holder IS NOT NULL OR r.token IS NULL OR r.token<0
    OR r.scope->>'ownerSessionDigest' IS DISTINCT FROM p_session THEN RETURN NULL; END IF;
 stamp:=clock_timestamp();
 cutoff:=least(r.deadline,to_timestamp(p_session_expiry/1000.0),to_timestamp(r.observed_ms/1000.0)+interval '5 seconds');
 IF r.observed_ms IS NULL OR r.observed_ms>extract(epoch FROM stamp)*1000 OR cutoff<=stamp THEN RETURN NULL; END IF;
 INSERT INTO review_only.receipt(id,request_id,saved_id,scope_hash,cash_at_review,released_token,valid_before,written_xid)
 VALUES(receipt,p_request,r.saved_id,sha256(convert_to(r.scope::text,'UTF8')||r.proof_hash),
        r.cash,r.token,cutoff,pg_current_xact_id())
 ON CONFLICT DO NOTHING;
 IF NOT FOUND THEN RETURN NULL; END IF;
 IF cutoff<=clock_timestamp() THEN RAISE EXCEPTION 'review_expired'; END IF;
 RETURN receipt;
END $record$;
ALTER FUNCTION review_only.record(uuid,uuid,text,bigint,text) OWNER TO v13_check_writer;
REVOKE ALL ON FUNCTION review_only.record(uuid,uuid,text,bigint,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION review_only.record(uuid,uuid,text,bigint,text) TO v13_check_owner;

-- This method can only inspect an existing independent test actor's committed
-- START observation. It neither creates a grant nor operates any account.
CREATE FUNCTION review_only.check_final(p_owner uuid,p_request uuid,p_receipt uuid,p_release text,
 p_holder text,p_fence bigint,p_revision bigint,p_amount integer,p_policy text,p_session text)
 RETURNS text LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog SET row_security=on
 AS $check$
DECLARE r record; stamp timestamptz; matched boolean;
BEGIN
 IF session_user<>'v13_check_worker' OR current_user<>'v13_check_reader' OR p_request IS NULL
   OR p_holder IS NULL OR p_holder='' OR p_fence IS NULL OR p_fence<1 OR p_session IS NULL
   OR p_amount IS NULL OR p_revision IS NULL OR p_policy IS NULL THEN RETURN NULL; END IF;
 PERFORM set_config('review_only.request',p_request::text,true);
 SELECT * INTO r FROM review_only.bound(p_request,p_owner,p_release);
 IF NOT FOUND OR r.started IS DISTINCT FROM true OR r.state IS DISTINCT FROM 'owned' OR r.armed IS DISTINCT FROM true
   OR r.holder IS DISTINCT FROM p_holder OR r.token IS DISTINCT FROM p_fence
   OR r.scope->>'stakeRevision' IS DISTINCT FROM p_revision::text
   OR r.scope->>'stakeCents' IS DISTINCT FROM p_amount::text
   OR r.scope->>'policyHash' IS DISTINCT FROM p_policy
   OR r.scope->>'ownerSessionDigest' IS DISTINCT FROM p_session THEN RETURN NULL; END IF;
 SELECT true INTO matched
 FROM review_only.receipt q JOIN review_only.observed_start l ON l.receipt_id=q.id AND l.request_id=q.request_id
 JOIN public.active g ON g.request_id=q.request_id AND g.nonce=q.saved_id
 WHERE q.id=p_receipt AND q.request_id=p_request AND q.saved_id=r.saved_id
   AND q.written_xid<>l.claim_xid AND l.claim_xid<>pg_current_xact_id()
   AND q.scope_hash=sha256(convert_to(r.scope::text,'UTF8')||r.proof_hash)
   AND g.scope=r.scope AND NOT g.revoked AND NOT g.execution_authority AND NOT q.execution_authority
   AND NOT l.execution_authority AND g.start_cash_digest=l.start_cash AND l.start_cash=q.cash_at_review
   AND g.xmin::text=l.claim_xid::text AND l.holder=p_holder AND l.fence=p_fence AND l.fence=q.released_token+1
 FOR SHARE OF g;
 stamp:=clock_timestamp();
 -- The active row may have been locked longer than the remaining custody
 -- window. Evaluate live bounds after the last row lock. READY is admission-only.
 IF matched IS DISTINCT FROM true OR r.proof_until IS NULL OR stamp>=r.proof_until
   OR r.heartbeat IS NULL OR r.heartbeat>stamp
   OR r.heartbeat<=stamp-interval '5 seconds' OR r.observed_ms IS NULL OR r.observed_ms>extract(epoch FROM stamp)*1000
   OR r.observed_ms<=extract(epoch FROM stamp)*1000-5000 THEN RETURN NULL; END IF;
 RETURN 'INERT_REVIEW_MATCH';
END $check$;
ALTER FUNCTION review_only.check_final(uuid,uuid,uuid,text,text,bigint,bigint,integer,text,text)
 OWNER TO v13_check_reader;
REVOKE ALL ON FUNCTION review_only.check_final(uuid,uuid,uuid,text,text,bigint,bigint,integer,text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION review_only.check_final(uuid,uuid,uuid,text,text,bigint,bigint,integer,text,text)
 TO v13_check_worker;
`;
