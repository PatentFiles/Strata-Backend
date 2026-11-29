# Wallets accounting release evidence

This change is accounting-only. A prior EXIT is excluded from an unresolved-exposure count only if the existing canonical verifier binds its owner, account, client order, reservation, booking, and settlement to the exact prior obligation. The original exit and transport history stay unchanged. Missing, mismatched, or contradictory evidence and nonzero reserves remain blockers.

## Reproduction

Run `pnpm --filter @workspace/api-server test:owner-unknown-recovery` and `pnpm --filter @workspace/api-server test:owner-unknown-recovery-postgres` on a disposable test environment. The combined regression uses the real PostgreSQL booking and discharge functions and synthetic exchange-read evidence. It records the second settlement once, reads back the exact receipt, keeps execution disabled, and verifies that a repeated request does not load the signer or post new accounting. It makes no live exchange requests or orders.

Mac qualification for the runtime code at `cf1e9659673e7456f179e008bfee3e1b9ab7dca0`: 230 offline tests, the combined PostgreSQL 16 and 17 case, the separate restricted accounting tests, typecheck, and API build passed. This note adds no runtime changes.

## Rollout

Require the protected exact-head release check before merging. After deployment, verify the serving commit. A successful deployment does not clear a production reserve or grant permission to replay an uncertain attempt. Resolve an existing attempt through authorized receipt readback and supported recovery; do not reset a browser latch, alter historical rows, or use this patch to ARM or START an account.
