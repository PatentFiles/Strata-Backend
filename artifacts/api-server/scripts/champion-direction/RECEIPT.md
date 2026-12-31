# Independent verification of a stopped direction choice

## What this patch records

The private service compares the committed preference in a separate AAL2 request through the existing read-only PostgreSQL probe. After a match, an independently restricted database identity appends a digest and timestamps for that review. The identity can neither inspect the journal nor change existing rows. Recording a second result for the same review fails. The probe keeps its existing read-only profile.

A later authenticated request uses compareRecordedDirection to rebuild the same choice under the account lock, including the original owner, session, epoch, strategy, class, held policy, release, direction and stake revisions. The comparison binds the trusted issuer source and custody slot. Those pins must come from the verified host. The read independently checks the original confirmation digest and time window. A newer choice supersedes older rows.

The journal records a historical observation. The recorder is a trusted witness. Its insert timestamp does not establish when COMMIT returned or that service custody is still current. An interrupted commit returns an unknown outcome and must not be automatically replayed. No comparison handle, signed market data, credential, balance or bearer is persisted. A historical match has no execution authority or transferable approval.

## Reproduce without orders

Follow the network-isolated PostgreSQL 17 procedure in SNAPSHOT-REVIEW.md with a fresh empty socket-only cluster and 500 cents. Include docs/qualification/direction-receipt-disabled.review.sql at its repository-relative path. The fixture activates its disposable test login only after checking the socket and isolated cluster. Never use a hosted database or a real credential.

The fixture sends a synthetic owner confirmation through the actual router and its post-commit callback. The private comparison receives a separately verified synthetic session. The resulting record must survive exactly once, with the verification role unable to append and the recorder unable to read. The second authenticated request checks the stored choice against current account state. The synthetic next-epoch case separately exercises the same owner and run validators with proposed inputs. No transition to live authority occurs.

## Release boundary

The SQL proposal is outside the migration runner. It creates a disabled role. No production identity, private service route, worker or public endpoint is configured by this patch. The existing API and private service must never exchange bearer credentials. The independent verification transport needs its own authenticated owner context and verified deployment identity. Do not pass requests from a browser directly to the internal verifier.

The remaining run decision requires explicit owner intent, current custody, a fresh signed account check, the approved direction policy and exact stake, a single run and lease, revocation and a final worker check. The current ARM and START guards reject a historical observation alone. Any live executor change requires separate fingerprint review and qualification with submission disabled. This patch leaves those checks in place.
