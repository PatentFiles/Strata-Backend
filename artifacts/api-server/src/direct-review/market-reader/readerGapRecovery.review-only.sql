-- Optional private-reader recovery, reviewed separately from v1. Empty at install.
-- Only an independent custodian may record a fresh owner-reviewed decision after
-- a gap. No INSERT on that evidence is granted to the reader or its definer.
-- Exactly one recovery per original spent probe. No rollover, key enrollment,
-- grant reset, trading authority, automatic issuance, or live migration.
BEGIN;
-- The definer records the observed gap once, only after a spent and still
-- current probe. Neither an HTTP request nor a reviewer supplies the event
-- identity, transaction or timestamp. The event conveys no permission.
CREATE TABLE private.strata_reader_recovery_event_v1 (
 request_ref text PRIMARY KEY REFERENCES private.strata_reader_host_target_v1(request_ref),
 event_id uuid NOT NULL UNIQUE DEFAULT gen_random_uuid(),
 target_digest text NOT NULL REFERENCES private.strata_reader_host_target_v1(target_digest),
 registration_revision text NOT NULL CHECK (registration_revision ~ '^[a-f0-9]{64}$'),
 spent_at timestamptz NOT NULL CHECK (isfinite(spent_at)),
 observed_at timestamptz NOT NULL DEFAULT clock_timestamp() CHECK (isfinite(observed_at) AND observed_at>spent_at),
 event_xid xid8 NOT NULL DEFAULT pg_current_xact_id(),
 expires_at timestamptz NOT NULL CHECK (isfinite(expires_at) AND expires_at>observed_at),
 revoked_at timestamptz CHECK (revoked_at IS NULL),
 UNIQUE(request_ref,event_id,target_digest,registration_revision,spent_at)
);
CREATE TABLE private.strata_reader_recovery_review_v1 (
 event_id uuid NOT NULL UNIQUE,
 review_xid xid8 NOT NULL,
 request_ref text PRIMARY KEY REFERENCES private.strata_reader_host_target_v1(request_ref),
 target_digest text NOT NULL REFERENCES private.strata_reader_host_target_v1(target_digest),
 registration_revision text NOT NULL CHECK (registration_revision ~ '^[a-f0-9]{64}$'),
 grant_digest text NOT NULL UNIQUE CHECK (grant_digest ~ '^[a-f0-9]{64}$'
   AND grant_digest NOT IN (registration_revision,target_digest)),
 spent_at timestamptz NOT NULL CHECK (isfinite(spent_at)),
 reviewed_at timestamptz NOT NULL CHECK (isfinite(reviewed_at) AND reviewed_at>spent_at),
 expires_at timestamptz NOT NULL CHECK (isfinite(expires_at) AND expires_at>reviewed_at
   AND expires_at<=reviewed_at+interval '90 seconds'),
 purpose text NOT NULL CHECK (purpose='KALSHI_MARKET_READER_GAP_RECOVERY'),
 orders_disabled boolean NOT NULL CHECK (orders_disabled),
 revoked_at timestamptz,
 UNIQUE(request_ref, event_id, grant_digest),
 FOREIGN KEY(request_ref,event_id,target_digest,registration_revision,spent_at)
   REFERENCES private.strata_reader_recovery_event_v1(request_ref,event_id,target_digest,registration_revision,spent_at)
);
CREATE TABLE private.strata_reader_recovery_claim_v1 (
 event_id uuid NOT NULL UNIQUE,
 request_ref text PRIMARY KEY,
 grant_digest text NOT NULL UNIQUE,
 consumed_at timestamptz NOT NULL CHECK (isfinite(consumed_at)),
 revoked_at timestamptz CHECK (revoked_at IS NULL),
 FOREIGN KEY(request_ref,event_id,grant_digest)
   REFERENCES private.strata_reader_recovery_review_v1(request_ref,event_id,grant_digest)
);
DO $tables$
DECLARE rel text;
BEGIN
 FOREACH rel IN ARRAY ARRAY['strata_reader_recovery_event_v1','strata_reader_recovery_review_v1','strata_reader_recovery_claim_v1'] LOOP
   EXECUTE format('ALTER TABLE private.%I ENABLE ROW LEVEL SECURITY',rel);
   EXECUTE format('ALTER TABLE private.%I FORCE ROW LEVEL SECURITY',rel);
   EXECUTE format('REVOKE ALL ON private.%I FROM PUBLIC,strata_private_market_reader_runtime_v1',rel);
   EXECUTE format('GRANT SELECT ON private.%I TO strata_reader_host_definer_v1',rel);
   EXECUTE format($p$CREATE POLICY reader_recovery_read ON private.%I FOR SELECT
      TO strata_reader_host_definer_v1 USING (session_user='strata_private_market_reader_runtime_v1'
          AND current_user='strata_reader_host_definer_v1')$p$,rel);
   EXECUTE format('CREATE TRIGGER immutable_evidence BEFORE UPDATE OR DELETE ON private.%I
     FOR EACH ROW EXECUTE FUNCTION private.reject_reader_host_rewrite_v1()',rel);
   EXECUTE format('CREATE TRIGGER retain_evidence BEFORE TRUNCATE ON private.%I
     FOR EACH STATEMENT EXECUTE FUNCTION private.reject_reader_host_rewrite_v1()',rel);
 END LOOP;
END $tables$;
-- No issuer grant here. A separately reviewed custodian must have narrow
-- event visibility, never write or rewrite event IDs or timestamps.
CREATE FUNCTION private.stamp_reader_gap_review_v1() RETURNS trigger
 LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path=pg_catalog SET row_security=on AS $stamp$
DECLARE event_time timestamptz;
BEGIN
 IF TG_RELID<>'private.strata_reader_recovery_review_v1'::regclass
    OR session_user IN ('strata_private_market_reader_runtime_v1','strata_reader_host_definer_v1')
    OR current_user IN ('strata_private_market_reader_runtime_v1','strata_reader_host_definer_v1')
    OR current_setting('session_replication_role')<>'origin'
    OR NEW.reviewed_at IS NOT NULL OR NEW.review_xid IS NOT NULL OR NEW.revoked_at IS NOT NULL
 THEN RAISE EXCEPTION 'reader_review_rejected'; END IF;
 SELECT ev.observed_at INTO event_time FROM private.strata_reader_recovery_event_v1 ev
 WHERE ev.request_ref=NEW.request_ref AND ev.event_id=NEW.event_id
   AND ev.target_digest=NEW.target_digest AND ev.registration_revision=NEW.registration_revision
   AND ev.spent_at=NEW.spent_at AND ev.expires_at>=NEW.expires_at
   AND pg_xact_status(ev.event_xid)='committed'
   AND ev.observed_at<transaction_timestamp();
 IF NOT FOUND THEN RAISE EXCEPTION 'reader_review_rejected'; END IF;
 NEW.reviewed_at:=clock_timestamp();
 NEW.review_xid:=pg_current_xact_id();
 IF NEW.reviewed_at<=event_time THEN RAISE EXCEPTION 'reader_review_rejected'; END IF;
 RETURN NEW;
END $stamp$;
REVOKE ALL ON FUNCTION private.stamp_reader_gap_review_v1() FROM PUBLIC;
CREATE TRIGGER stamp_review BEFORE INSERT ON private.strata_reader_recovery_review_v1
 FOR EACH ROW EXECUTE FUNCTION private.stamp_reader_gap_review_v1();
GRANT INSERT(request_ref,target_digest,registration_revision,spent_at,expires_at)
 ON private.strata_reader_recovery_event_v1 TO strata_reader_host_definer_v1;
CREATE POLICY reader_recovery_record ON private.strata_reader_recovery_event_v1 FOR INSERT
 TO strata_reader_host_definer_v1 WITH CHECK (session_user='strata_private_market_reader_runtime_v1'
     AND current_user='strata_reader_host_definer_v1');
GRANT INSERT(request_ref,event_id,grant_digest,consumed_at) ON private.strata_reader_recovery_claim_v1
 TO strata_reader_host_definer_v1;
CREATE POLICY reader_recovery_consume ON private.strata_reader_recovery_claim_v1 FOR INSERT
 TO strata_reader_host_definer_v1 WITH CHECK (session_user='strata_private_market_reader_runtime_v1'
     AND current_user='strata_reader_host_definer_v1');
CREATE FUNCTION private.reader_gap_recovery_guard_v1(
 p_ref text,p_owner uuid,p_session text,p_release text,p_ticker text,p_issuer text,
 p_session_until timestamptz,p_public text,p_revision text,p_target text,
 p_event_id uuid,p_consumed_digest text
) RETURNS TABLE(receipt text,deadline timestamptz)
 LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog SET row_security=on AS $guard$
DECLARE observed timestamptz;
BEGIN
 IF session_user<>'strata_private_market_reader_runtime_v1'
    OR current_user<>'strata_reader_host_definer_v1'
    OR current_setting('transaction_isolation')<>'read committed'
    OR current_setting('session_replication_role')<>'origin'
    OR (p_event_id IS NULL AND p_consumed_digest IS NOT NULL)
    OR NOT pg_try_advisory_xact_lock(hashtextextended(p_issuer,713542))
    OR NOT pg_try_advisory_xact_lock(hashtextextended(p_ref,713543))
 THEN RETURN; END IF;
 IF p_event_id IS NULL THEN
   INSERT INTO private.strata_reader_recovery_event_v1 AS ev
     (request_ref,target_digest,registration_revision,spent_at,expires_at)
   SELECT p_ref,e.target_digest,p_revision,g.consumed_at,e.expires_at
   FROM private.read_reader_host_evidence_v1(
     p_ref,p_owner,p_session,p_release,p_ticker,p_issuer,p_session_until,'probe_current',p_public) e
   JOIN private.strata_reader_probe_grants_v1 g ON g.reference=p_ref
   WHERE e.target_digest=p_target AND g.consumed_at IS NOT NULL AND e.expires_at>clock_timestamp()
   ON CONFLICT DO NOTHING RETURNING ev.event_id::text,ev.expires_at INTO receipt,deadline;
   IF FOUND AND deadline>clock_timestamp() THEN RETURN NEXT; END IF;
   RETURN;
 END IF;
 -- The original admission, association, account, issuer, credential, price
 -- class, target and deadlines must still be current. Never reset that row.
 SELECT r.grant_digest,least(r.expires_at,e.expires_at) INTO receipt,deadline
 FROM private.read_reader_host_evidence_v1(
   p_ref,p_owner,p_session,p_release,p_ticker,p_issuer,p_session_until,'probe_current',p_public) e
 JOIN private.strata_reader_recovery_review_v1 r ON r.request_ref=p_ref
 JOIN private.strata_reader_recovery_event_v1 v ON v.request_ref=r.request_ref AND v.event_id=r.event_id
 JOIN private.strata_reader_probe_grants_v1 g ON g.reference=r.request_ref
 WHERE e.target_digest=r.target_digest AND r.target_digest=p_target
   AND r.registration_revision=p_revision AND r.spent_at=g.consumed_at
   AND r.grant_digest NOT IN (e.intent_digest,e.review_digest,p_ref)
   AND r.purpose='KALSHI_MARKET_READER_GAP_RECOVERY' AND r.orders_disabled
   AND r.event_id=p_event_id AND r.reviewed_at>v.observed_at AND r.reviewed_at<=clock_timestamp()
   AND pg_xact_status(r.review_xid)='committed' AND r.revoked_at IS NULL
   AND r.expires_at<=e.expires_at AND r.expires_at>clock_timestamp();
 IF NOT FOUND OR receipt IS NULL OR deadline IS NULL THEN RETURN; END IF;
 observed:=clock_timestamp();
 IF observed>=deadline THEN RETURN; END IF;
 IF p_consumed_digest IS NULL THEN
   INSERT INTO private.strata_reader_recovery_claim_v1(request_ref,event_id,grant_digest,consumed_at)
   VALUES (p_ref,p_event_id,receipt,observed) ON CONFLICT DO NOTHING;
   IF NOT FOUND THEN RETURN; END IF;
 ELSIF p_consumed_digest<>receipt OR NOT EXISTS (
   SELECT FROM private.strata_reader_recovery_claim_v1 c
   WHERE c.request_ref=p_ref AND c.event_id=p_event_id AND c.grant_digest=receipt AND c.consumed_at<=observed)
 THEN RETURN; END IF;
 IF clock_timestamp()<deadline THEN RETURN NEXT; END IF;
END $guard$;
ALTER FUNCTION private.reader_gap_recovery_guard_v1(text,uuid,text,text,text,text,timestamptz,text,text,text,uuid,text)
 OWNER TO strata_reader_host_definer_v1;
REVOKE ALL ON FUNCTION private.reader_gap_recovery_guard_v1(text,uuid,text,text,text,text,timestamptz,text,text,text,uuid,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION private.reader_gap_recovery_guard_v1(text,uuid,text,text,text,text,timestamptz,text,text,text,uuid,text)
 TO strata_private_market_reader_runtime_v1;
COMMIT;
