-- Disposable-only projected ingest fixture: never install in a service DB.
BEGIN;
CREATE SCHEMA durable_ingress_qa;
REVOKE ALL ON SCHEMA durable_ingress_qa FROM PUBLIC;
CREATE ROLE qa_ingress NOLOGIN;
CREATE ROLE qa_client NOLOGIN;
GRANT USAGE ON SCHEMA durable_ingress_qa TO qa_ingress,qa_client;
CREATE TABLE durable_ingress_qa.scope(account text, owner_id text, generation bigint,
 first_id bigint NOT NULL, active boolean NOT NULL, erased boolean NOT NULL DEFAULT false,
 PRIMARY KEY(account,owner_id,generation),CHECK(NOT (active AND erased)));
CREATE UNIQUE INDEX scope_active ON durable_ingress_qa.scope(account) WHERE active;
CREATE TABLE durable_ingress_qa.outbox(id bigint PRIMARY KEY, account text NOT NULL, owner_id text NOT NULL,
 digest text NOT NULL CHECK (digest ~ '^[a-f0-9]{64}$'));
CREATE TABLE durable_ingress_qa.receipt(account text, owner_id text, generation bigint, id bigint,
 digest text NOT NULL, PRIMARY KEY(account,owner_id,generation,id),
 FOREIGN KEY(account,owner_id,generation) REFERENCES durable_ingress_qa.scope);
REVOKE ALL ON ALL TABLES IN SCHEMA durable_ingress_qa FROM PUBLIC;
CREATE FUNCTION durable_ingress_qa.project(p_account text,p_owner text,p_generation bigint,p_id bigint)
 RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE k durable_ingress_qa.scope%ROWTYPE; e durable_ingress_qa.outbox%ROWTYPE; saved text;
BEGIN
 SELECT * INTO k FROM durable_ingress_qa.scope
  WHERE (account,owner_id,generation)=(p_account,p_owner,p_generation) AND active AND NOT erased FOR SHARE;
 IF NOT FOUND OR p_id<k.first_id THEN RETURN 'REFUSED'; END IF;
 SELECT * INTO e FROM durable_ingress_qa.outbox WHERE id=p_id AND account=p_account AND owner_id=p_owner;
 IF NOT FOUND THEN RETURN 'REFUSED'; END IF;
 INSERT INTO durable_ingress_qa.receipt VALUES(p_account,p_owner,p_generation,p_id,e.digest)
 ON CONFLICT DO NOTHING;
 SELECT digest INTO saved FROM durable_ingress_qa.receipt
  WHERE (account,owner_id,generation,id)=(p_account,p_owner,p_generation,p_id);
 IF saved IS DISTINCT FROM e.digest THEN RAISE EXCEPTION 'digest conflict'; END IF;
 RETURN 'ACK';
END$$;
REVOKE ALL ON FUNCTION durable_ingress_qa.project(text,text,bigint,bigint) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION durable_ingress_qa.project(text,text,bigint,bigint) TO qa_ingress;
INSERT INTO durable_ingress_qa.scope VALUES ('a','oa',1,1,true,false),('b','ob',1,1,true,false);
-- This synthetic commit represents the trusted source/intent transaction, not an analytics ack.
INSERT INTO durable_ingress_qa.outbox VALUES (1,'a','oa',repeat('a',64)),(2,'b','ob',repeat('b',64));
COMMIT;
BEGIN;
SET LOCAL ROLE qa_ingress;
SELECT durable_ingress_qa.project('a','oa',1,1);
ROLLBACK;
BEGIN;
SET LOCAL ROLE qa_ingress;
DO $$ BEGIN
 IF durable_ingress_qa.project('a','oa',1,1)<>'ACK' OR durable_ingress_qa.project('a','oa',1,1)<>'ACK' OR
    durable_ingress_qa.project('b','ob',1,2)<>'ACK' OR durable_ingress_qa.project('a','ob',1,1)<>'REFUSED' OR
    durable_ingress_qa.project('b','ob',1,1)<>'REFUSED' THEN RAISE EXCEPTION 'routing/retry assertion'; END IF;
 BEGIN INSERT INTO durable_ingress_qa.receipt VALUES ('a','oa',1,3,'fake'); RAISE EXCEPTION 'direct write allowed';
 EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END$$;
COMMIT;
BEGIN;
SET LOCAL ROLE qa_client;
DO $$ BEGIN
 BEGIN PERFORM durable_ingress_qa.project('a','oa',1,1); RAISE EXCEPTION 'public projector allowed';
 EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END$$;
ROLLBACK;
DO $$ BEGIN IF (SELECT count(*) FROM durable_ingress_qa.receipt)<>2 THEN RAISE EXCEPTION 'dedupe'; END IF; END$$;
BEGIN;
UPDATE durable_ingress_qa.scope SET active=false,erased=true WHERE account='a' AND owner_id='oa';
DELETE FROM durable_ingress_qa.receipt WHERE account='a' AND owner_id='oa';
INSERT INTO durable_ingress_qa.scope VALUES('a','oa',2,3,true,false);
COMMIT;
BEGIN;
SET LOCAL ROLE qa_ingress;
DO $$ BEGIN
 IF durable_ingress_qa.project('a','oa',1,1)<>'REFUSED' OR durable_ingress_qa.project('a','oa',2,1)<>'REFUSED' OR
    durable_ingress_qa.project('b','ob',1,2)<>'ACK' THEN RAISE EXCEPTION 'erasure/generation assertion'; END IF;
END$$;
COMMIT;
SELECT count(*)=1 AS only_other_owner_projection FROM durable_ingress_qa.receipt;
SELECT count(*)=2 AS original_outbox_unchanged FROM durable_ingress_qa.outbox;
