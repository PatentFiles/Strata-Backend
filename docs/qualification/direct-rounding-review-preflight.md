# Proposed Direct-rounding administrator handoff preflight

**An offline consistency check, not production approval.** This proposal is separate from PR #492. There is no existing production issuer, IAM mapping, or signing format for this handoff in the audited release, so the format below is proposed, not an authoritative producer or validation endpoint. No approval records, ARM/START, trading capability, network requests, signing operations, or configuration changes are made by this utility.

## What a clear result means

The detached Ed25519 signature verifies with the public key whose SHA-256 DER/SPKI fingerprint was pinned independently to the expected reviewer. Every signed scope field equals the independently trusted pin, the private local diagnostic receipt bytes equal the pinned SHA-256, and the proposed review validity window includes the local clock.

A clear result does **not** establish that the actual reviewer is authorized, that their key is still valid in an identity system, that the authenticated diagnostic conveys sufficient evidence, or that the runtime has authorized an order. It does not verify a Kalshi signing transcript, the actual serving build, or the live registry. A privileged administrator must independently verify those facts using their organizational process before treating the signed material as input to any review. The eventual release must still use the normal exact-SHA and account checks. File pins are not observations of a running deployment.

## Trust boundary

1. Obtain the reviewer ID, out-of-band reviewed signing-key fingerprint, exact account/owner/credential scope, diagnostic receipt digest, documentation policy digest, generation and proposed candidate/rollout SHA from an already authenticated organizational channel. The verifier and the issuer must not derive those pins from the same envelope or an attacker-controlled attachment. The sizing candidate SHA and final integrated rollout SHA can differ legitimately; pin both. Also pin the separately expected Railway platform Git SHA. This must equal the planned rollout SHA; it is not read from Railway by the tool.
2. Keep the original trusted diagnostic receipt bytes local. Use only non-secret credential **fingerprints**, never an API key, private key, token, connection string, or vault export. This tool accepts only an Ed25519 public PEM key. The detached reviewer signature is produced outside this workflow via an independently trusted review signing process; this tool does not provide such a process.
3. Verify with a trustworthy local UTC clock. The proposed handoff envelope allows at most 24 hours from issue to expiry; this cap is not a production-registry policy. No offline decision can tell whether an authority has since been revoked or a later generation has superseded it.

If you only have the previously authenticated Kalshi reads or the old diagnostic runner log, that alone is **not** a review signature or an authenticated production administrator identity. Missing trusted inputs must result in denial; don't generate a substitute signer or a new receipt just to make the tool pass.

## Serving-release parity is a separate check

An old #492-only release signature must be refused once the trusted pins identify a later integrated release. Refresh the pins from independently verified release evidence when the release changes; the offline tool cannot discover a newer serving build or know whether the pin file itself is stale.

After a controlled rollout with order submission still disabled, an authorized operator must gather read-only serving provenance for the **final release containing both #492 and the recross change**. Verify the serving worker's exact commit, Railway's actual platform Git SHA (RAILWAY_GIT_COMMIT_SHA), and the configured selector STRATA_DIRECT_PRECISION_RELEASE_SHA all exactly equal the approved integrated rollout commit in the pins. Verify the configured owner/account selector matches the same reviewed scope. Separately confirm the actual authenticated owner/operator rollout approval for that exact deployment and, where applicable, a fresh runtime receipt under the approved registry scope. The offline signature check neither inspects nor creates these approvals, does not establish serving parity, and must not enable trading.

## File format and invocation

All expected scope fields must be present in both exact canonical JSON records. UTF-8 sorted keys, tight punctuation with no surrounding whitespace/trailing newline, unique keys, and no undeclared fields. Decimal integers are canonical JSON numbers. Time strings must be UTC with millisecond precision: YYYY-MM-DDTHH:mm:ss.sssZ. The signature is standard canonical Base64 of exactly 64 Ed25519 signature bytes over the envelope's raw canonical JSON bytes (an optional terminal newline is allowed only in the signature file, not the JSON). An Ed25519 ASCII PEM PUBLIC KEY with DER SPKI payload is mandatory; neither a PEM private key nor a key embedded in an envelope is accepted.

Shared scope fields:

| Field | Value |
| --- | --- |
| account_id, owner_user_id | Exact commissioned Strata account ID and owner UUID |
| environment, subaccount, exchange_index | PRODUCTION, 1, 2 |
| execution_credential_fingerprint, verification_credential_fingerprint | Distinct pinned lowercase SHA-256 fingerprints |
| diagnostic_receipt_sha256, documentation_policy_sha256 | Pinned lowercase SHA-256 digests |
| candidate_commit_sha, rollout_commit_sha | Exact lowercase Git commit SHA-1s, not a branch or a source tree |
| scope_generation | Positive safe integer, explicitly pinned |
| reviewer_user_id | Independently bound reviewer UUID |

The out-of-band pins add kind = STRATA_DIRECT_ROUNDING_OUT_OF_BAND_PINS_V1 reviewer_public_key_spki_sha256 and expected_railway_git_commit_sha (must equal rollout_commit_sha). The signed review adds purpose = STRATA_DIRECT_ROUNDING_REVIEW_HANDOFF_V1, issued_at_utc and expires_at_utc. The canonical JSON byte order is the sorted field-name order in each record.

Files must be directly readable regular files, not symlinks or pipes. Review/pins are at most 8 KiB, key at most 2 KiB, signature at most 256 bytes, and receipt at most 1 MiB. Node 20 or newer on macOS or Linux; no npm packages, production DB URL, internet, or environment variables needed.

~~~sh
node scripts/qualification/direct-rounding-review-preflight.mjs \
  --trusted-pins trusted-out-of-band.json \
  --review signed-review.json \
  --public-key reviewer-ed25519-public.pem \
  --signature signed-review.sig.b64 \
  --receipt diagnostic-receipt.bin
~~~

Exit 0 prints {"preflight":"CLEAR","production_authority":"NONE"}. Any refusal exits 1 and emits a single redacted JSON DENY line with a fixed reason code; no identifiers, paths, fingerprints, digests, keys, receipt bytes, or underlying exceptions appear. CLEAR can be reported as *preflight clear only*. Never pass this output to a Registry, ARM/START, or deployment command.

Run the tests with:

~~~sh
node --test scripts/qualification/direct-rounding-review-preflight.test.mjs
~~~

All test signers, scope and receipts are generated or synthetic. Test keys never leave the test process; do not use them for any real review.
