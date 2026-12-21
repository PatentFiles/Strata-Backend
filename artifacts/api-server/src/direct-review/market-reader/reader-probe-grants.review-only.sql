-- Default-off/review-only. No automatic migrations, service-role access or issuer.
CREATE TABLE private.strata_reader_probe_grants_v1 (
 reference text PRIMARY KEY CHECK (reference ~ '^[a-f0-9]{64}$'),
 owner_id uuid NOT NULL,
 account_id text NOT NULL,
 session_digest text NOT NULL CHECK (session_digest ~ '^[a-f0-9]{64}$'),
 release_sha text NOT NULL CHECK (release_sha ~ '^[a-f0-9]{40}$'),
 ticker text NOT NULL CHECK (ticker ~ '^KXBTC15M-[A-Z0-9]{5,90}-[0-9]{2}$'),
 subaccount integer NOT NULL CHECK (subaccount BETWEEN 1 AND 63),
 exchange_index integer NOT NULL CHECK (exchange_index >= 0),
 order_fingerprint text NOT NULL CHECK (order_fingerprint ~ '^[a-f0-9]{64}$'),
 purpose text NOT NULL CHECK(purpose='KALSHI_MARKET_READER_PROBE'),
 orders_disabled boolean NOT NULL CHECK(orders_disabled),
 expires_at timestamptz NOT NULL,
 revoked_at timestamptz,
 consumed_at timestamptz
);
ALTER TABLE private.strata_reader_probe_grants_v1 ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.strata_reader_probe_grants_v1 FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.strata_reader_probe_grants_v1 FROM PUBLIC;

CREATE TABLE private.strata_reader_enrollment_grants_v1 (
 reference text PRIMARY KEY CHECK (reference ~ '^[a-f0-9]{64}$'),
 owner_id uuid NOT NULL,
 account_id text NOT NULL,
 session_digest text NOT NULL CHECK (session_digest ~ '^[a-f0-9]{64}$'),
 release_sha text NOT NULL CHECK (release_sha ~ '^[a-f0-9]{40}$'),
 ticker text NOT NULL CHECK (ticker ~ '^KXBTC15M-[A-Z0-9]{5,90}-[0-9]{2}$'),
 subaccount integer NOT NULL CHECK (subaccount BETWEEN 1 AND 63),
 exchange_index integer NOT NULL CHECK (exchange_index >= 0),
 order_fingerprint text NOT NULL CHECK (order_fingerprint ~ '^[a-f0-9]{64}$'),
 purpose text NOT NULL CHECK(purpose='KALSHI_MARKET_READER_ENROLLMENT'),
 orders_disabled boolean NOT NULL CHECK(orders_disabled),
 expires_at timestamptz NOT NULL,
 revoked_at timestamptz,
 consumed_at timestamptz
);
ALTER TABLE private.strata_reader_enrollment_grants_v1 ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.strata_reader_enrollment_grants_v1 FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.strata_reader_enrollment_grants_v1 FROM PUBLIC;
