# Champion pricing completion and Warren release isolation

This release keeps Champion's reviewed 52-cent SCOUT / 53-cent CONFIRM ceilings,
IOC sizing, historical-fee consent and per-run owner authority unchanged.
Warren retains its entry parameters and isolated exit implementation. Champion's
first-read and class-price release pins no longer opt Warren into those paths.

## Production order

1. Qualify the exact merged backend and both private issuer build targets.
2. Require all accounts stopped, released, flat and without pending funding or
   ARM work. Open a short, explicit maintenance PIN with the current build and
   this target. Do not leave an unused window open as a deployment placeholder.
3. From the exact target image, with all three execution switches false, run
   `operatorStoppedPricingPreparationMain.mjs` using its explicit request UUID,
   window, account census and operator label. It collects real signed flatness,
   refuses missing/stale evidence, locks every account and lease, rechecks
   original history and disables only already-stopped eligibility.
   Cash, fees, policy, strategy, consent, positions and historical orders are
   byte-checked unchanged. This is an operator stop, not an owner PIN or consent.
   It preserves the global PIN, records one receipt, and never enables anything.
   If COMMIT is uncertain, inspect the exact saved receipt; do not create a new
   request to work around uncertainty.
4. Run the unmodified `champion-v2-install.sql` through the managed installer.
   Every original guard remains mandatory. Rollback before the first pricing
   approval uses the existing `champion-v2-preconsent-down.sql`; never overwrite
   an approved successor or erase an immutable decision.
5. Renew only the exact expired private issuer custody slot with the generated
   renewal plan, verified source digest and explicit deadline. Keep its login,
   signing keys and private ingress separate from the ordinary worker.
6. Verify both the actual private issuer preflight and restricted worker catalog
   checks. Complete RELEASE/CLOSED using the original maintenance procedure,
   then qualify the new exact release pins. Keep all accounts stopped.
7. Each owner performs their own authenticated ARM and START. Brady additionally
   reviews and confirms the changed Champion pricing and fee terms in the
   private owner page, and approves the exact prepared Direct run. Operators
   cannot supply these approvals or infer them from a prior consent.

The disable-only CLI is not imported by the HTTP API, accepts no financial
terms, forbids all outbound HTTP methods except GET, and has no order adapter.
Its fixture uses synthetic signed-evidence ports and a disposable PostgreSQL
database. Production readiness still requires the real signed reads and exact
serving build; a passing fixture does not authorize a trade.

## Regression evidence

The required native matrix now exercises both fee modes with the real private
owner browser and signed loopback order adapter, old-price-policy refusal,
terminal-zero recross, historical fee successor approval, missing consent,
revocation, wrong policy hash, stale market evidence and expired wire evidence.
Warren's existing full isolated execution/accounting suite remains required.
