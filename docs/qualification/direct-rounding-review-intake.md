# Direct account evidence intake

For the retained diagnostic, the ordinary authenticated endpoint `POST /rounding/direct/review` accepts only `accountId` from the confirmed AAL2 owner. Its transaction is read-only. The current [owner decision service](direct-rounding-issuer.md) has its own private preview, explicit confirmation and revocation. The ordinary API and worker cannot record either decision.

## Historical evidence

The historical evidence comes from the single `direct_rounding_review_complete` event on [the guarded Railway run](https://railway.com/project/e254aec8-5b93-4938-b344-1020d5f854b4/service/9a58fc83-23bb-470a-9b1d-4be1f7931348?environmentId=76dec66a-693b-41b3-9a28-70278bad6a8f&id=d45975d8-79b5-4a96-b6c5-f4d7a81d5d48) at 2026-12-12 00:53:30 UTC. Its [producer](https://github.com/PatentFiles/Strata-Backend/blob/1d3acdb4841aff475346d48d22d2701377e40c80/artifacts/api-server/src/lib/strata/directRoundingPreflight.ts) authenticated the two read requests and completed the scope check. The diagnostic intentionally did not roll out.

The server retains the deployment, diagnostic revision, observation time and three digests. It reconstructs the exact V1 receipt in producer field order with the current commissioned account, subaccount 1, exchange 2 and both verified credential fingerprints. Neither key, account identifier nor response body is in the retained artifact. A copied digest in a browser request has no standing. The original event did not contain an owner, document, reviewer, validity grant or release authorization. The current owner comes from the account and both owner-scoped credential joins. A passing preview is a comparison with historical evidence, never a fresh runtime receipt.

Check the applicable [rounding documentation](https://docs.kalshi.com/getting_started/fee_rounding). The policy digest binds the versioned monetary rules. The diagnostic establishes historical account scope only. An approval cannot be inferred from balance formatting, a fee decision, a release approval or this document.

The older two-person rehearsal is confined to a synthetic fixture that explicitly refuses the retained receipt. It is outside the owner route.
