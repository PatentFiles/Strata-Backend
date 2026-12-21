-- Empty, forced RLS, no roles/grants. Separately reviewed issuer can stage.
CREATE TABLE private.strata_reader_provider_one_post_v1 (
  request_ref text PRIMARY KEY CHECK (request_ref ~ '^[a-f0-9]{64}$'),
  key_fingerprint text NOT NULL CHECK (key_fingerprint ~ '^[a-f0-9]{64}$'),
  issuer_binding text NOT NULL CHECK (issuer_binding ~ '^[a-f0-9]{64}$'),
  owner_id uuid NOT NULL,
  account_id text NOT NULL,
  session_digest text NOT NULL CHECK(session_digest ~ '^[a-f0-9]{64}$'),
  release_sha text NOT NULL CHECK(release_sha ~ '^[a-f0-9]{40}$'),
  subaccount integer NOT NULL CHECK(subaccount BETWEEN 1 AND 63),
  exchange_index integer NOT NULL CHECK(exchange_index>=0),
  valid_until timestamptz NOT NULL,
  revoked_at timestamptz,
  outcome_unknown_at timestamptz
);
ALTER TABLE private.strata_reader_provider_one_post_v1 ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.strata_reader_provider_one_post_v1 FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.strata_reader_provider_one_post_v1 FROM PUBLIC;
