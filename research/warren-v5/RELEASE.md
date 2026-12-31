# STRIKE V5 one-second reversal

The funded identity is separate from Warren V4, Champion and the V5 data collector. A merge or schema installation starts no account. The runtime cannot issue its own release. No signing key belongs on the trading host.

## Signal and sizing

Use the two completed minutes ending 120 and 60 seconds before close. Require the recovery bar before the one-second mark. Read the first book at or after that mark and expire the opportunity at two seconds. Ignore missing, late or ambiguous observations. The trigger is the versioned rule in confirmedRebound.ts. Only YES immediate-or-cancel buys can reach the funded adapter. The limit is the observed ask, capped by the recovery ask plus half a cent and by ten cents.

Use the least of available cash, the approved fee-inclusive stake allocation, visible depth and 50 contracts. Preserve the fee and exit reserve. No re-entry in a market, averaging down, resting orders or retried submissions. A filled position is held to settlement. STOP disables entries and retains reconciliation. A stale generation may recover only. KILL remains authoritative.

## First funded trial

Collect 400 distinct owner-bound one-second observations using V5 Data Collection. The counter measures candidate markets. Each needs independent outcome evidence and the model must pass calibration before review.

For the first 100 fills, use the review process below with `"mode":"LIVE_TRIAL"` and `"trades":[]`. This authorizes only the trial fingerprint. The embedded full qualification report stays unqualified. Keep the calibration period fixed before the trial results and review every fill and loss for the later full release. Never invent receipts to populate the trial review. The two modes cannot substitute for each other.

After the signed trial release, explicitly select STRIKE V5 Live Trial while stopped. Confirm real money, save, ARM and START. The smaller of the approved allocation, $15 and remaining cumulative loss allowance bounds the entire order with fees and reserves. Cash, venue depth and signal limits still apply. Realized losses consume the $15 allowance permanently. Open basis and reservations reduce availability until resolved. Gains, resets, a new receipt, restarts and redeployments never replenish realized losses. After 100 settled markets or budget exhaustion no new trial entry is authorized. STOP and reconcile before changing selection. There is no automatic promotion. If the loss limit binds first, a full release can remain unavailable.

## Evidence review

1. Use original owner-scoped observations from readOriginalV5Observations with reversalOnly enabled. Import at most 96 per batch using appendOriginalV5Observations. Independently verify final outcomes against the exchange before attaching the outcome, timestamp and receipt digest with a separate trusted role. Never grant this role to the worker.
2. Prepare the Review input in releasePublisher.ts. Include the approved policy and fee schedule digests, exact deployed build, dated execution-cost estimates and evidence cutoff. For full qualification omit the trial mode and require at least 400 independent settled samples with a chronological holdout, followed by at least 100 distinct real completed markets with independently checked order, fee, settlement and cash receipts for this owner and rule. Resolve every original receipt and check the full population for exclusions before signing. Historical trade prints and unrelated V4 trades cannot stand in for these receipts.
3. Run `node research/warren-v5/release.mjs review evidence.json`. Inspect the calibration and qualification results and verify all underlying evidence. The reviewer signs the decoded bytesToSignBase64 value with an offline Ed25519 key only after approval. Encode the detached signature in base64. No tool here creates that signature.
4. Use STRATA_V5_REVIEW_PUBLIC_KEY with the trusted public SPKI DER in base64 on both verifier and publisher. Only the separate publisher receives STRATA_V5_REVIEW_DATABASE_URL. Use `node research/warren-v5/release.mjs publish evidence.json signature.base64` against the intended database with the account disabled. The insert checks the reviewed observations and resolved outcomes, scope, policy, fee schedule and expiry. The maximum release duration is 24 hours.
5. Production requires the existing STRIKE transport switch and STRATA_STRIKE_V5_LIVE_ENABLED. Owner selection, ARM and START are separate deliberate actions. Verify the correct account, model release, credential fingerprint, stake and zero unsettled exposure. Never equate the detector replay with a test of the funded model.

## Recovery and rollback

After STOP inspect signed order history, fills, final settlement, account cash and outstanding reservations before changing releases. An unknown POST remains reserved until the venue proves its status. A missing record alone cannot release cash. To revoke the model, mark its current release inadmissible using the independent reviewer role. Keep the worker's signed reconciliation path available until flat and released. Disable funded V5 and revert the application only after all V5 exposure is resolved. Retain sources, decisions, release records and ledger history. Never drop the source columns under outstanding trades.
