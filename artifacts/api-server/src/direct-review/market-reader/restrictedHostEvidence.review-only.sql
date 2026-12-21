-- Private market-reader host evidence. Review only, default empty.
-- Apply after the five reader guards in a separately approved database.
-- No enrollment, grants of trading access, account updates or credentials.
-- External custody retains the original reviewed evidence. Each digest points
-- to that independently verified source. The reader cannot issue or amend it.
BEGIN;

CREATE ROLE strata_reader_host_definer_v1 NOLOGIN NOINHERIT NOSUPERUSER
 NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
GRANT USAGE ON SCHEMA private TO strata_reader_host_definer_v1;

-- Fingerprint of the provisioning public key (SPKI DER) and digest of its
-- provider key ID must both match the private host's independently held key.
CREATE TABLE private.strata_reader_host_issuer_v1 (
 issuer_binding text PRIMARY KEY CHECK (issuer_binding ~ '^[a-f0-9]{64}$'),
 release_sha text NOT NULL CHECK (release_sha ~ '^[a-f0-9]{40}$'),
 issuer_review_digest text NOT NULL UNIQUE CHECK (issuer_review_digest ~ '^[a-f0-9]{64}$'),
 provisioning_fingerprint text NOT NULL CHECK (provisioning_fingerprint ~ '^[a-f0-9]{64}$'),
 provisioning_id_digest text NOT NULL CHECK (provisioning_id_digest ~ '^[a-f0-9]{64}$'),
 reviewed_at timestamptz NOT NULL CHECK (isfinite(reviewed_at)),
 valid_until timestamptz NOT NULL CHECK (isfinite(valid_until) AND valid_until>reviewed_at),
 revoked_at timestamptz,
 UNIQUE (issuer_binding,release_sha)
);

-- Exactly one reviewed, provider read-only intent per original enrollment.
-- Reader fingerprint uses the broker's PEM representation of the public half.
CREATE TABLE private.strata_reader_host_intent_v1 (
 request_ref text PRIMARY KEY REFERENCES private.strata_reader_enrollment_grants_v1(reference),
 issuer_binding text NOT NULL,
 release_sha text NOT NULL,
 owner_id uuid NOT NULL,
 account_id text NOT NULL CHECK (account_id ~ '^[a-zA-Z0-9_-]{1,128}$'),
 session_digest text NOT NULL CHECK (session_digest ~ '^[a-f0-9]{64}$'),
 ticker text NOT NULL CHECK (ticker ~ '^KXBTC15M-[A-Z0-9]{5,90}-[0-9]{2}$'),
 subaccount integer NOT NULL CHECK (subaccount BETWEEN 1 AND 63),
 exchange_index integer NOT NULL CHECK (exchange_index=2),
 order_fingerprint text NOT NULL CHECK (order_fingerprint ~ '^[a-f0-9]{64}$'),
 public_fingerprint text NOT NULL UNIQUE CHECK (public_fingerprint ~ '^[a-f0-9]{64}$'
                                              AND public_fingerprint<>order_fingerprint),
 intent_digest text NOT NULL UNIQUE CHECK (intent_digest ~ '^[a-f0-9]{64}$'),
 reviewed_at timestamptz NOT NULL CHECK (isfinite(reviewed_at)),
 valid_until timestamptz NOT NULL CHECK (isfinite(valid_until) AND valid_until>reviewed_at),
 revoked_at timestamptz,
 -- The custodian pins the observation terms BEFORE consuming enrollment.
 -- No price/class/window is accepted from the private client.
 signal_class text NOT NULL CHECK (signal_class IN ('SCOUT','CONFIRM')),
 parameter_hash text NOT NULL CHECK (parameter_hash='314e7b49f5cd9782175dbb88fb7a05bbf80bb4c5e1458d0d48a15348b35f6161'),
 open_ms bigint NOT NULL CHECK (open_ms>0 AND open_ms%1000=0),
 close_ms bigint NOT NULL CHECK (close_ms-open_ms=900000 AND close_ms<=8640000000000000),
 strike double precision NOT NULL CHECK (strike>0 AND strike<'Infinity'::double precision),
 side text NOT NULL CHECK (side IN ('YES','NO')),
 limit_ticks integer NOT NULL CHECK (limit_ticks BETWEEN 1 AND
     CASE signal_class WHEN 'SCOUT' THEN 5200 WHEN 'CONFIRM' THEN 5300 ELSE 0 END),
 contracts integer NOT NULL CHECK (contracts BETWEEN 1 AND 1000000),
 UNIQUE(request_ref,open_ms,close_ms,strike,side,limit_ticks,contracts),
 FOREIGN KEY (issuer_binding,release_sha)
   REFERENCES private.strata_reader_host_issuer_v1(issuer_binding,release_sha),
 UNIQUE (request_ref,intent_digest,public_fingerprint),
 UNIQUE (request_ref,intent_digest,ticker,exchange_index)
);

-- A provider public key identifier alone is never proof of association.
-- A post response or locally inferred reference must never populate this table.
CREATE TABLE private.strata_reader_host_association_v1 (
 request_ref text PRIMARY KEY REFERENCES private.strata_reader_provider_one_post_v1(request_ref),
 intent_digest text NOT NULL,
 public_fingerprint text NOT NULL,
 venue_key_ref text NOT NULL UNIQUE CHECK (venue_key_ref ~ '^[A-Za-z0-9_-]{1,128}$'),
 review_digest text NOT NULL UNIQUE CHECK (review_digest ~ '^[a-f0-9]{64}$' AND review_digest<>intent_digest),
 reviewed_at timestamptz NOT NULL CHECK (isfinite(reviewed_at)),
 valid_until timestamptz NOT NULL CHECK (isfinite(valid_until) AND valid_until>reviewed_at),
 revoked_at timestamptz,
 FOREIGN KEY (request_ref,intent_digest,public_fingerprint)
   REFERENCES private.strata_reader_host_intent_v1(request_ref,intent_digest,public_fingerprint),
 UNIQUE (request_ref,intent_digest,review_digest)
);

-- A pinned comparison target, never a quote, live status or permission to trade.
CREATE TABLE private.strata_reader_host_target_v1 (
 request_ref text PRIMARY KEY REFERENCES private.strata_reader_probe_grants_v1(reference),
 intent_digest text NOT NULL,
 review_digest text NOT NULL,
 ticker text NOT NULL,
 exchange_index integer NOT NULL,
 open_ms bigint NOT NULL CHECK (open_ms>0 AND open_ms%1000=0),
 close_ms bigint NOT NULL CHECK (close_ms-open_ms=900000 AND close_ms<=8640000000000000),
 strike double precision NOT NULL CHECK (strike>0 AND strike<'Infinity'::double precision),
 side text NOT NULL CHECK (side IN ('YES','NO')),
 limit_ticks integer NOT NULL CHECK (limit_ticks BETWEEN 1 AND 5300),
 contracts integer NOT NULL CHECK (contracts BETWEEN 1 AND 1000000),
 target_digest text NOT NULL UNIQUE CHECK (target_digest ~ '^[a-f0-9]{64}$'
                                           AND target_digest NOT IN (intent_digest,review_digest)),
 reviewed_at timestamptz NOT NULL CHECK (isfinite(reviewed_at)),
 valid_until timestamptz NOT NULL CHECK (isfinite(valid_until) AND valid_until>reviewed_at),
 revoked_at timestamptz,
 FOREIGN KEY (request_ref,open_ms,close_ms,strike,side,limit_ticks,contracts)
   REFERENCES private.strata_reader_host_intent_v1(request_ref,open_ms,close_ms,strike,side,limit_ticks,contracts),
 FOREIGN KEY (request_ref,intent_digest,ticker,exchange_index)
   REFERENCES private.strata_reader_host_intent_v1(request_ref,intent_digest,ticker,exchange_index),
 FOREIGN KEY (request_ref,intent_digest,review_digest)
   REFERENCES private.strata_reader_host_association_v1(request_ref,intent_digest,review_digest)
);

-- Once reviewed, only one-way revocation is allowed. A definer needs
-- visibility of even revoked intent/post rows to reject a second stage.
CREATE FUNCTION private.reject_reader_host_rewrite_v1() RETURNS trigger
 LANGUAGE plpgsql SET search_path=pg_catalog AS $guard$
BEGIN
 IF TG_OP='UPDATE' AND OLD.revoked_at IS NULL AND NEW.revoked_at IS NOT NULL
    AND isfinite(NEW.revoked_at) AND NEW.revoked_at<=clock_timestamp()
    AND (to_jsonb(NEW)-'revoked_at')=(to_jsonb(OLD)-'revoked_at')
 THEN
    IF TG_TABLE_NAME IN ('strata_reader_host_issuer_v1','strata_reader_host_intent_v1') THEN
      PERFORM pg_advisory_xact_lock(hashtextextended(OLD.issuer_binding,713542));
    ELSE
      PERFORM pg_advisory_xact_lock(hashtextextended(OLD.request_ref,713543));
    END IF;
    RETURN NEW;
 END IF;
 RAISE EXCEPTION 'reader_host_evidence_immutable';
END $guard$;
REVOKE ALL ON FUNCTION private.reject_reader_host_rewrite_v1() FROM PUBLIC;
DO $tables$
DECLARE rel text;
BEGIN
 FOREACH rel IN ARRAY ARRAY['strata_reader_host_issuer_v1','strata_reader_host_intent_v1',
                            'strata_reader_host_association_v1','strata_reader_host_target_v1']
 LOOP
   EXECUTE format('ALTER TABLE private.%I ENABLE ROW LEVEL SECURITY',rel);
   EXECUTE format('ALTER TABLE private.%I FORCE ROW LEVEL SECURITY',rel);
   EXECUTE format('REVOKE ALL ON private.%I FROM PUBLIC, strata_private_market_reader_runtime_v1',rel);
   EXECUTE format('GRANT SELECT ON private.%I TO strata_reader_host_definer_v1',rel);
   EXECUTE format($policy$CREATE POLICY reader_host_read_v1 ON private.%I
     FOR SELECT TO strata_reader_host_definer_v1
     USING (session_user='strata_private_market_reader_runtime_v1'
            AND current_user='strata_reader_host_definer_v1')$policy$,rel);
   EXECUTE format('CREATE TRIGGER immutable_evidence BEFORE UPDATE OR DELETE ON private.%I
     FOR EACH ROW EXECUTE FUNCTION private.reject_reader_host_rewrite_v1()',rel);
   EXECUTE format('CREATE TRIGGER retain_evidence BEFORE TRUNCATE ON private.%I
     FOR EACH STATEMENT EXECUTE FUNCTION private.reject_reader_host_rewrite_v1()',rel);
 END LOOP;
END $tables$;

-- Only this isolated non-login definer receives evidence visibility. No
-- credential handle, vault reference, secret, balance or signing function.
GRANT SELECT ON private.strata_reader_enrollment_grants_v1,private.strata_reader_probe_grants_v1,
 private.strata_reader_provider_one_post_v1 TO strata_reader_host_definer_v1;
GRANT SELECT (id,owner_user_id,subaccount,exchange_index,key_fingerprint,kalshi_connection_id)
 ON public.v13_production_account TO strata_reader_host_definer_v1;
GRANT SELECT (id,user_id,provider) ON public.financial_accounts TO strata_reader_host_definer_v1;
GRANT SELECT (id,financial_account_id) ON private.provider_connections TO strata_reader_host_definer_v1;
GRANT SELECT (owner_user_id,financial_account_id,provider_connection_id,role,revoked_at,
              verified_at,verification_reason,key_fingerprint)
 ON private.kalshi_connection_credentials TO strata_reader_host_definer_v1;

CREATE POLICY reader_host_enrollment_v1 ON private.strata_reader_enrollment_grants_v1
 FOR SELECT TO strata_reader_host_definer_v1 USING
 (session_user='strata_private_market_reader_runtime_v1' AND current_user='strata_reader_host_definer_v1'
  AND orders_disabled AND purpose='KALSHI_MARKET_READER_ENROLLMENT' AND revoked_at IS NULL
  AND expires_at>clock_timestamp());
CREATE POLICY reader_host_probe_v1 ON private.strata_reader_probe_grants_v1
 FOR SELECT TO strata_reader_host_definer_v1 USING
 (session_user='strata_private_market_reader_runtime_v1' AND current_user='strata_reader_host_definer_v1'
  AND orders_disabled AND purpose='KALSHI_MARKET_READER_PROBE' AND revoked_at IS NULL
  AND expires_at>clock_timestamp());
CREATE POLICY reader_host_post_v1 ON private.strata_reader_provider_one_post_v1
 FOR SELECT TO strata_reader_host_definer_v1 USING
 (session_user='strata_private_market_reader_runtime_v1' AND current_user='strata_reader_host_definer_v1');
CREATE POLICY reader_host_account_v1 ON public.v13_production_account
 FOR SELECT TO strata_reader_host_definer_v1 USING
 (session_user='strata_private_market_reader_runtime_v1' AND current_user='strata_reader_host_definer_v1'
  AND EXISTS (SELECT 1 FROM private.strata_reader_enrollment_grants_v1 g
    WHERE g.account_id=v13_production_account.id AND g.owner_id=v13_production_account.owner_user_id
      AND g.subaccount=v13_production_account.subaccount AND g.exchange_index=v13_production_account.exchange_index
      AND g.order_fingerprint=v13_production_account.key_fingerprint));
CREATE POLICY reader_host_funding_v1 ON public.financial_accounts
 FOR SELECT TO strata_reader_host_definer_v1 USING
 (session_user='strata_private_market_reader_runtime_v1' AND current_user='strata_reader_host_definer_v1'
  AND provider='kalshi' AND EXISTS (SELECT 1 FROM public.v13_production_account a
    WHERE a.kalshi_connection_id=financial_accounts.id AND a.owner_user_id=financial_accounts.user_id));
CREATE POLICY reader_host_provider_v1 ON private.provider_connections
 FOR SELECT TO strata_reader_host_definer_v1 USING
 (session_user='strata_private_market_reader_runtime_v1' AND current_user='strata_reader_host_definer_v1'
  AND EXISTS (SELECT 1 FROM public.v13_production_account a
    WHERE a.kalshi_connection_id=provider_connections.financial_account_id));
CREATE POLICY reader_host_credential_v1 ON private.kalshi_connection_credentials
 FOR SELECT TO strata_reader_host_definer_v1 USING
 (session_user='strata_private_market_reader_runtime_v1' AND current_user='strata_reader_host_definer_v1'
  AND role='restricted_execution' AND revoked_at IS NULL
  AND EXISTS (SELECT 1 FROM public.v13_production_account a
    WHERE a.kalshi_connection_id=kalshi_connection_credentials.financial_account_id
      AND a.owner_user_id=kalshi_connection_credentials.owner_user_id));

CREATE FUNCTION private.read_reader_host_issuer_v1(p_issuer text,p_release text)
 RETURNS TABLE(issuer_review_digest text,valid_until timestamptz,
               provisioning_fingerprint text,provisioning_id_digest text)
 LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog SET row_security=on AS $read$
 SELECT i.issuer_review_digest,i.valid_until,i.provisioning_fingerprint,i.provisioning_id_digest
 FROM private.strata_reader_host_issuer_v1 i
 WHERE session_user='strata_private_market_reader_runtime_v1'
   AND current_user='strata_reader_host_definer_v1'
   AND current_setting('transaction_isolation')='read committed'
   AND current_setting('session_replication_role')='origin'
   AND i.issuer_binding=p_issuer AND i.release_sha=p_release
   AND i.reviewed_at<=clock_timestamp() AND i.revoked_at IS NULL AND i.valid_until>clock_timestamp()
 $read$;
ALTER FUNCTION private.read_reader_host_issuer_v1(text,text) OWNER TO strata_reader_host_definer_v1;
REVOKE ALL ON FUNCTION private.read_reader_host_issuer_v1(text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION private.read_reader_host_issuer_v1(text,text) TO strata_private_market_reader_runtime_v1;

-- Input pins are derived from the authenticated session and verified build.
-- Current evidence is scoped again inside the definer. No reference lookup
-- by account alone. Only the approved association can supply a public key ID.
CREATE FUNCTION private.read_reader_host_evidence_v1(
 p_ref text,p_owner uuid,p_session text,p_release text,p_ticker text,p_issuer text,
 p_session_until timestamptz,p_phase text,p_fingerprint text
) RETURNS TABLE(account_id text,subaccount integer,exchange_index integer,order_fingerprint text,
 public_fingerprint text,expires_at timestamptz,intent_digest text,venue_key_ref text,
 review_digest text,open_ms bigint,close_ms bigint,strike double precision,side text,
 limit_ticks integer,contracts integer,target_digest text,signal_class text,parameter_hash text)
 LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog SET row_security=on AS $read$
 WITH actual AS (
   SELECT g.account_id,g.owner_id,g.subaccount,g.exchange_index,g.order_fingerprint,g.ticker,
          g.reference,g.session_digest,g.release_sha,g.expires_at,g.consumed_at,c.verified_at,
          i.issuer_binding,i.valid_until AS issuer_until,i.reviewed_at AS issuer_at
   FROM private.strata_reader_enrollment_grants_v1 g
   JOIN private.strata_reader_host_issuer_v1 i ON i.issuer_binding=p_issuer AND i.release_sha=g.release_sha
   JOIN public.v13_production_account a ON a.id=g.account_id AND a.owner_user_id=g.owner_id
    AND a.subaccount=g.subaccount AND a.exchange_index=g.exchange_index AND a.key_fingerprint=g.order_fingerprint
   JOIN public.financial_accounts fa ON fa.id=a.kalshi_connection_id AND fa.user_id=g.owner_id AND fa.provider='kalshi'
   JOIN private.provider_connections pc ON pc.financial_account_id=fa.id
   JOIN private.kalshi_connection_credentials c ON c.owner_user_id=g.owner_id AND c.financial_account_id=fa.id
    AND c.provider_connection_id=pc.id AND c.role='restricted_execution' AND c.revoked_at IS NULL
    AND c.verified_at IS NOT NULL AND c.verification_reason='credential_verified'
   WHERE session_user='strata_private_market_reader_runtime_v1'
     AND current_user='strata_reader_host_definer_v1'
     AND current_setting('transaction_isolation')='read committed'
     AND current_setting('session_replication_role')='origin'
     AND p_ref=g.reference AND p_owner=g.owner_id AND p_session=g.session_digest
     AND p_release=g.release_sha AND p_ticker=g.ticker
     AND g.reference=encode(sha256(convert_to('["'||g.owner_id::text||'","'||g.account_id||'"]','UTF8')),'hex')
     AND g.account_id ~ '^[A-Za-z0-9_-]{1,128}$'
     AND g.purpose='KALSHI_MARKET_READER_ENROLLMENT' AND g.orders_disabled AND g.revoked_at IS NULL
     AND g.expires_at>clock_timestamp() AND isfinite(g.expires_at)
     AND isfinite(p_session_until) AND p_session_until>clock_timestamp()
     AND i.reviewed_at<=clock_timestamp() AND i.revoked_at IS NULL AND i.valid_until>clock_timestamp()
     AND c.key_fingerprint=g.order_fingerprint AND isfinite(c.verified_at) AND c.verified_at<=clock_timestamp()
     AND 1=(SELECT count(*) FROM private.kalshi_connection_credentials other
             WHERE other.owner_user_id=g.owner_id AND other.financial_account_id=fa.id
               AND other.role='restricted_execution' AND other.revoked_at IS NULL)
 )
 SELECT g.account_id,g.subaccount,g.exchange_index,g.order_fingerprint,h.public_fingerprint,
        least(p_session_until,g.expires_at,g.issuer_until,h.valid_until,p.valid_until,
              s.valid_until,b.expires_at,t.valid_until,
              CASE WHEN p_phase<>'reconcile' THEN to_timestamp(h.close_ms/1000) END),
        h.intent_digest,s.venue_key_ref,s.review_digest,h.open_ms,h.close_ms,h.strike,h.side,
        h.limit_ticks,h.contracts,t.target_digest,h.signal_class,h.parameter_hash
 FROM actual g
 LEFT JOIN private.strata_reader_host_intent_v1 h ON h.request_ref=g.reference
 LEFT JOIN private.strata_reader_provider_one_post_v1 p ON p.request_ref=g.reference
 LEFT JOIN private.strata_reader_host_association_v1 s ON s.request_ref=g.reference
   AND p_phase IN ('reconcile','probe','probe_current')
 LEFT JOIN private.strata_reader_probe_grants_v1 b ON b.reference=g.reference
   AND p_phase IN ('probe','probe_current')
 LEFT JOIN private.strata_reader_host_target_v1 t ON t.request_ref=g.reference
   AND p_phase IN ('probe','probe_current')
 WHERE CASE WHEN p_phase='stage' THEN
       p_fingerprint IS NULL AND g.consumed_at IS NULL AND h.request_ref IS NULL AND p.request_ref IS NULL
 ELSE
   h.issuer_binding=g.issuer_binding AND h.release_sha=g.release_sha AND h.owner_id=g.owner_id
   AND h.account_id=g.account_id AND h.session_digest=g.session_digest AND h.ticker=g.ticker
   AND h.subaccount=g.subaccount AND h.exchange_index=g.exchange_index AND h.order_fingerprint=g.order_fingerprint
   AND h.reviewed_at>=greatest(g.issuer_at,g.verified_at) AND h.reviewed_at<=clock_timestamp()
   AND h.valid_until>clock_timestamp() AND h.revoked_at IS NULL
   -- A previous unknown enrollment must still be reconcilable after close.
   AND (p_phase='reconcile' OR (
       p_phase IN ('enroll','post','probe','probe_current') AND h.exchange_index=2
       AND h.parameter_hash='314e7b49f5cd9782175dbb88fb7a05bbf80bb4c5e1458d0d48a15348b35f6161'
       AND h.limit_ticks BETWEEN 1 AND CASE h.signal_class WHEN 'SCOUT' THEN 5200 WHEN 'CONFIRM' THEN 5300 ELSE 0 END
       AND h.side IN ('YES','NO') AND h.contracts BETWEEN 1 AND 1000000
       AND h.strike>0 AND h.strike<'Infinity'::double precision
       AND h.close_ms-h.open_ms=900000 AND h.open_ms>0 AND h.open_ms%1000=0
       AND to_timestamp(h.open_ms/1000)<=clock_timestamp() AND to_timestamp(h.close_ms/1000)>clock_timestamp()))
   AND p.key_fingerprint=h.public_fingerprint AND p.key_fingerprint<>g.order_fingerprint
   AND p.owner_id=h.owner_id AND p.account_id=h.account_id AND p.issuer_binding=h.issuer_binding
   AND p.session_digest=h.session_digest AND p.release_sha=h.release_sha
   AND p.subaccount=h.subaccount AND p.exchange_index=h.exchange_index
   AND p.revoked_at IS NULL AND isfinite(p.valid_until) AND p.valid_until>clock_timestamp()
   AND CASE WHEN p_phase='enroll' THEN
       p_fingerprint IS NULL AND g.consumed_at IS NULL AND p.outcome_unknown_at IS NULL
     ELSE
       p_fingerprint=h.public_fingerprint AND g.consumed_at>=h.reviewed_at AND g.consumed_at<=clock_timestamp()
       AND CASE WHEN p_phase='post' THEN p.outcome_unknown_at IS NULL
         ELSE
           p.outcome_unknown_at>=g.consumed_at AND p.outcome_unknown_at<=s.reviewed_at
           AND s.intent_digest=h.intent_digest AND s.public_fingerprint=h.public_fingerprint
           AND s.reviewed_at<=clock_timestamp() AND s.valid_until>clock_timestamp() AND s.revoked_at IS NULL
           AND CASE WHEN p_phase='reconcile' THEN true
             ELSE
               b.account_id=g.account_id AND b.owner_id=g.owner_id AND b.session_digest=g.session_digest
               AND b.release_sha=g.release_sha AND b.ticker=g.ticker AND b.subaccount=g.subaccount
               AND b.exchange_index=g.exchange_index AND b.order_fingerprint=g.order_fingerprint
               AND b.purpose='KALSHI_MARKET_READER_PROBE' AND b.orders_disabled AND b.revoked_at IS NULL
               AND isfinite(b.expires_at) AND b.expires_at>clock_timestamp()
               AND t.intent_digest=s.intent_digest AND t.review_digest=s.review_digest
               AND t.ticker=g.ticker AND t.exchange_index=g.exchange_index
               AND (t.open_ms,t.close_ms,t.strike,t.side,t.limit_ticks,t.contracts)=
                   (h.open_ms,h.close_ms,h.strike,h.side,h.limit_ticks,h.contracts)
               AND t.reviewed_at>=s.reviewed_at AND t.reviewed_at<=clock_timestamp()
               AND t.valid_until>clock_timestamp() AND t.revoked_at IS NULL AND to_timestamp(t.close_ms/1000)>clock_timestamp()
               AND ((p_phase='probe' AND b.consumed_at IS NULL)
                 OR (p_phase='probe_current' AND b.consumed_at>=t.reviewed_at AND b.consumed_at<=clock_timestamp()))
           END
       END
   END
 END
 LIMIT 2
 $read$;
ALTER FUNCTION private.read_reader_host_evidence_v1(text,uuid,text,text,text,text,timestamptz,text,text)
 OWNER TO strata_reader_host_definer_v1;
REVOKE ALL ON FUNCTION private.read_reader_host_evidence_v1(text,uuid,text,text,text,text,timestamptz,text,text)
 FROM PUBLIC;
GRANT EXECUTE ON FUNCTION private.read_reader_host_evidence_v1(text,uuid,text,text,text,text,timestamptz,text,text)
 TO strata_private_market_reader_runtime_v1;

-- A TS pre-check cannot fence a later withdrawal of the reviewed intent.
-- Serialize the irreversible local one-post claim with both revocation paths.
-- A concurrent revoker wins immediately if it already holds the lock; a later
-- revoker waits until the claim commits/rolls back. No retry or socket here.
CREATE FUNCTION private.guard_reader_host_claim_v1() RETURNS trigger
 LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog SET row_security=on AS $guard$
DECLARE requested_ticker text;
BEGIN
 IF TG_RELID<>'private.strata_reader_provider_one_post_v1'::regclass
    OR session_user<>'strata_private_market_reader_runtime_v1'
    OR current_user<>'strata_reader_host_definer_v1'
    OR current_setting('transaction_isolation')<>'read committed'
    OR OLD.outcome_unknown_at IS NOT NULL OR NEW.outcome_unknown_at IS NULL
    OR NEW.outcome_unknown_at>clock_timestamp()
    OR (to_jsonb(OLD)-'outcome_unknown_at')<>(to_jsonb(NEW)-'outcome_unknown_at')
 THEN RAISE EXCEPTION 'reader_host_claim_refused'; END IF;
 IF NOT pg_try_advisory_xact_lock(hashtextextended(OLD.issuer_binding,713542))
 THEN RAISE EXCEPTION 'reader_host_claim_busy'; END IF;
 -- A *new* command under this volatile READ COMMITTED function sees a
 -- revocation even if it committed while the outer claim awaited a row lock.
 SELECT g.ticker INTO STRICT requested_ticker
 FROM private.strata_reader_enrollment_grants_v1 g
 WHERE g.reference=OLD.request_ref AND g.consumed_at<=NEW.outcome_unknown_at;
 -- The outer consume guard authenticates the actual session deadline.
 -- The trigger independently requires the exact reviewed post deadline.
 IF 1<>(SELECT count(*) FROM private.read_reader_host_evidence_v1(
      OLD.request_ref,OLD.owner_id,OLD.session_digest,OLD.release_sha,requested_ticker,
      OLD.issuer_binding,OLD.valid_until,'post',OLD.key_fingerprint))
 THEN RAISE EXCEPTION 'reader_host_claim_refused'; END IF;
 RETURN NEW;
END $guard$;
ALTER FUNCTION private.guard_reader_host_claim_v1() OWNER TO strata_reader_host_definer_v1;
REVOKE ALL ON FUNCTION private.guard_reader_host_claim_v1() FROM PUBLIC;
CREATE TRIGGER reader_host_claim_v1 BEFORE UPDATE OF outcome_unknown_at ON private.strata_reader_provider_one_post_v1
 FOR EACH ROW EXECUTE FUNCTION private.guard_reader_host_claim_v1();
-- This volatile trigger runs after the UPDATE obtains the grant lock.
-- Acquire the same locks as revocations and read a fresh committed snapshot.
-- A busy reviewer or missing exact evidence aborts the entire consumption.
CREATE FUNCTION private.guard_reader_host_consumption_v1() RETURNS trigger
 LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog SET row_security=on AS $guard$
DECLARE phase text; binding text; fp text;
BEGIN
 IF session_user<>'strata_private_market_reader_runtime_v1' OR current_user<>'strata_reader_host_definer_v1'
    OR current_setting('transaction_isolation')<>'read committed'
    OR OLD.consumed_at IS NOT NULL OR NEW.consumed_at IS NULL OR OLD.revoked_at IS NOT NULL
    OR NEW.consumed_at>clock_timestamp() OR OLD.expires_at<=clock_timestamp()
    OR (to_jsonb(OLD)-'consumed_at')<>(to_jsonb(NEW)-'consumed_at')
 THEN RAISE EXCEPTION 'reader_grant_refused'; END IF;
 IF TG_RELID='private.strata_reader_enrollment_grants_v1'::regclass THEN phase:='enroll';
 ELSIF TG_RELID='private.strata_reader_probe_grants_v1'::regclass THEN phase:='probe';
 ELSE RAISE EXCEPTION 'reader_grant_refused'; END IF;
 SELECT h.issuer_binding,h.public_fingerprint INTO binding,fp
   FROM private.strata_reader_host_intent_v1 h WHERE h.request_ref=OLD.reference;
 IF binding IS NULL OR NOT pg_try_advisory_xact_lock(hashtextextended(binding,713542))
    OR NOT pg_try_advisory_xact_lock(hashtextextended(OLD.reference,713543))
 THEN RAISE EXCEPTION 'reader_grant_refused'; END IF;
 IF 1<>(SELECT count(*) FROM private.read_reader_host_evidence_v1(
    OLD.reference,OLD.owner_id,OLD.session_digest,OLD.release_sha,OLD.ticker,binding,OLD.expires_at,
    phase,CASE WHEN phase='probe' THEN fp END))
 THEN RAISE EXCEPTION 'reader_grant_refused'; END IF;
 RETURN NEW;
END $guard$;
ALTER FUNCTION private.guard_reader_host_consumption_v1() OWNER TO strata_reader_host_definer_v1;
REVOKE ALL ON FUNCTION private.guard_reader_host_consumption_v1() FROM PUBLIC;
CREATE TRIGGER reader_enrollment_consumption_v1 BEFORE UPDATE OF consumed_at ON private.strata_reader_enrollment_grants_v1
 FOR EACH ROW EXECUTE FUNCTION private.guard_reader_host_consumption_v1();
CREATE TRIGGER reader_probe_consumption_v1 BEFORE UPDATE OF consumed_at ON private.strata_reader_probe_grants_v1
 FOR EACH ROW EXECUTE FUNCTION private.guard_reader_host_consumption_v1();
COMMIT;
