-- A new, non-executable opaque commitment. No IDs, signing data or
-- account terms are exposed by the single column. Install inside the locked
-- rebind transaction only. Deliberately no IF NOT EXISTS or upsert.
CREATE TABLE private.strata_held_renewal_link_v1 (
  digest bytea PRIMARY KEY CHECK (octet_length(digest)=32)
);
ALTER TABLE private.strata_held_renewal_link_v1 ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.strata_held_renewal_link_v1 FROM PUBLIC,anon,authenticated,service_role;
CREATE POLICY held_renewal_link_reader ON private.strata_held_renewal_link_v1
 FOR SELECT TO strata_champion_policy_writer USING (true);
GRANT SELECT(digest) ON private.strata_held_renewal_link_v1 TO strata_champion_policy_writer;
-- Membership of an earlier live slot is not sufficient. Admission is
-- read-committed; after a maintenance transition re-read the current slot
-- on INSERT even if a caller sampled it before taking the account lock.
CREATE POLICY held_request_current_link ON private.strata_held_cash_request_v1
 AS RESTRICTIVE FOR INSERT TO strata_direct_review_writer
 WITH CHECK(EXISTS(SELECT FROM private.strata_direct_review_custody_v1 current_link
     WHERE current_link.id=strata_held_cash_request_v1.custody
       AND current_link.account_id=strata_held_cash_request_v1.account
       AND current_link.owner_user_id=strata_held_cash_request_v1.subject
       AND current_link.service_binding->>'issuerRevision'=strata_held_cash_request_v1.issuer_sha
       AND current_link.service_binding->>'issuerSourceDigest'=strata_held_cash_request_v1.issuer_source
       AND current_link.execution_fingerprint=strata_held_cash_request_v1.fingerprint
       AND current_link.revoked_at IS NULL AND current_link.configured_at<=clock_timestamp()
       AND current_link.valid_until>clock_timestamp()
       AND strata_held_cash_request_v1.deadline_ms>floor(extract(epoch FROM clock_timestamp())*1000)
       AND strata_held_cash_request_v1.deadline_ms<=floor(extract(epoch FROM current_link.valid_until)*1000)));
