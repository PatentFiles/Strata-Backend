-- Review-only audit storage for the isolated approval component. No grants,
-- startup changes, human attestations or application migrations.
CREATE TABLE private.strata_direct_rounding_review_audit (
  account_id text NOT NULL,
  scope_generation bigint NOT NULL CHECK (scope_generation > 0),
  review_record_digest text NOT NULL UNIQUE CHECK (review_record_digest ~ '^[a-f0-9]{64}$'),
  review_bytes text NOT NULL CHECK (octet_length(review_bytes) BETWEEN 1 AND 8192),
  PRIMARY KEY (account_id,scope_generation),
  CHECK (encode(sha256(convert_to(review_bytes,'UTF8')),'hex')=review_record_digest),
  FOREIGN KEY (account_id,scope_generation)
    REFERENCES private.strata_direct_rounding_authority(account_id,scope_generation)
    DEFERRABLE INITIALLY DEFERRED
);
ALTER TABLE private.strata_direct_rounding_review_audit ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.strata_direct_rounding_review_audit FROM PUBLIC, anon, authenticated;
