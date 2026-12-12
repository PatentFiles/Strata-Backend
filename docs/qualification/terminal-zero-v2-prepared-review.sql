-- Disposable review schema only; never called by production startup or sender.
CREATE TABLE strata_terminal_zero_candidate.prepare_claim (
 account_id text NOT NULL, market text NOT NULL,
 source_id uuid NOT NULL UNIQUE REFERENCES strata_terminal_zero_candidate.verified_v2_source(id),
 PRIMARY KEY (account_id,market)
);
CREATE TABLE strata_terminal_zero_candidate.prepared_review (
 source_id uuid PRIMARY KEY REFERENCES strata_terminal_zero_candidate.prepare_claim(source_id),
 contracts integer NOT NULL CHECK(contracts>0), limit_micros integer NOT NULL CHECK(limit_micros BETWEEN 1 AND 999999),
 planned_all_in_cents integer NOT NULL CHECK(planned_all_in_cents>0), stake_cents integer NOT NULL CHECK(stake_cents>0),
 fee_fingerprint text NOT NULL, brti_sequence bigint NOT NULL CHECK(brti_sequence>0),
 execution_authority text NOT NULL CHECK(execution_authority='NONE')
);
ALTER TABLE strata_terminal_zero_candidate.prepare_claim ADD CONSTRAINT prepare_claim_requires_review
  FOREIGN KEY(source_id) REFERENCES strata_terminal_zero_candidate.prepared_review(source_id) DEFERRABLE INITIALLY DEFERRED;
CREATE TRIGGER terminal_zero_prepare_claim_immutable BEFORE UPDATE OR DELETE
 ON strata_terminal_zero_candidate.prepare_claim FOR EACH ROW EXECUTE FUNCTION strata_terminal_zero_candidate.reject_source_rewrite();
CREATE TRIGGER terminal_zero_prepared_review_immutable BEFORE UPDATE OR DELETE
 ON strata_terminal_zero_candidate.prepared_review FOR EACH ROW EXECUTE FUNCTION strata_terminal_zero_candidate.reject_source_rewrite();
REVOKE ALL ON strata_terminal_zero_candidate.prepare_claim,strata_terminal_zero_candidate.prepared_review FROM PUBLIC;

