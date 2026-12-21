-- Requires the fixture in readerHostEvidence.disposable.sql and a second
-- session running the withdrawal. Configure expected as busy, refused, or
-- rollback before calling psql -X -v expected=... on the restricted login.
\set ON_ERROR_STOP on
SELECT 1/((current_database() ~ '^v13_disposable_[0-9]+$'
     AND session_user='strata_private_market_reader_runtime_v1'
     AND current_user=session_user AND inet_server_addr() IS NULL
     AND current_setting('listen_addresses')='' AND :'expected' IN ('busy','refused','rollback'))::int);
BEGIN;
SET LOCAL statement_timeout='6s';
SET LOCAL reader_test.mode=:'expected';
DO $$
DECLARE o uuid:=md5('local-reader-owner-3')::uuid;
 ref text:=encode(sha256(convert_to('["'||o::text||'","fixture-3"]','UTF8')),'hex');
 fp text:=repeat('3',64); r text:=repeat('e',40); issuer text:=repeat('c',64);
 x record; won boolean;
BEGIN
 SELECT * INTO STRICT x FROM private.read_reader_provider_post_guard_v1(ref,fp,issuer,r,1);
 BEGIN
   won:=private.consume_reader_provider_post_guard_v1(ref,o,x.account_id,x.session_digest,r,
     x.ticker,1,2,x.order_fingerprint,fp,issuer,now()+interval '60s',x.valid_until);
   IF current_setting('reader_test.mode')<>'rollback' OR won IS DISTINCT FROM true
   THEN RAISE EXCEPTION 'unexpected_claim'; END IF;
 EXCEPTION WHEN raise_exception THEN
   IF SQLERRM<>'reader_host_claim_'||current_setting('reader_test.mode') THEN RAISE; END IF;
 END;
END $$;
ROLLBACK;
\echo PASS withdrawal arbitration :expected
