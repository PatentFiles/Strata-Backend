# Direct rounding: production approval path and stopped release

Owner authorization for engineering and rollout is already confirmed. This note does not issue a review, change live state, add a second owner activation step, or require a new detached signing scheme.

## What is already done

- [PR #492](https://github.com/PatentFiles/Strata-Backend/pull/492) contains the authenticated Railway diagnostic, run with the commissioned execution credential and subaccount in place. Reuse its retained evidence if the credential pair, account scope and rounding documentation still match. Never export keys.
- Sizing-only candidate `fae6ae53447375a0871e65960949f8441d4fc5ca`, based on #497, passed both restricted-role fee modes with order submission disabled. Those results do not qualify a different worker SHA.
- The private registry exists. The worker can read it but cannot insert or approve. Neither the existing fee approval screens nor a GitHub PR review writes this registry. Do not reuse the disposable SQL fixture for production.

## Missing change: an authenticated admin workflow

1. Resolve the approved administrator from the authenticated Strata session and verify the current role server-side. Use the existing AAL2 and confirmed-admin patterns in `userExecutionRouter.ts` and `apiFeeHumanApprovals.ts`; don't repurpose an existing monetary fee grant. Do not accept a browser-supplied reviewer identity.
2. Retrieve the retained diagnostic through the server, independently review the Direct rounding result against the applicable documentation, and recheck the commissioned owner/account and both current credential fingerprints. Show the reviewer the verified scope and results, with no secret contents. Retain an audit record of the authenticated review and bind its digest to the diagnostic, documentation and reviewer. The diagnostic digest alone is not the review digest.
3. Give only a dedicated approval component permission to record the result. On confirmation, recheck the reviewed scope and serialize on the existing account lock in a READ COMMITTED transaction. Keep unapproved drafts outside the live registry. An approved renewal must revoke the prior generation and publish the validated next generation atomically; stale or mismatched submissions must leave the registry unchanged. Read back the resulting scope and expiry. Keep app/worker roles read-only and leave the bot stopped.
4. Test only the new workflow: wrong identity/role, document or credential mismatch, expired evidence, duplicate approval, concurrent renewal, and inability of the runtime role to approve. Do not repeat unchanged #492 sizing tests.

## Remaining rollout checks

- Verify the exact final worker with orders disabled. Confirm Direct sizing in both fee modes and a later crossing after an independently verified terminal zero fill. Require a distinct fresh signal and one atomic attempt; fail closed for unknown, partial, stale, or duplicate cases. The current recross artifact is review-only and cannot send.
- Deploy only the authorized exact build while stopped. Check the actual serving SHA matches the production selector and that the worker obtains fresh Direct evidence. Keep the existing $15 all-in cap, $45 capital ceiling and entry limits.
- Obtain a fresh signed flat reconciliation with no open orders/positions and $0 reserved. A dashboard status refresh or local ledger balance is not that proof. Brady controls ARM and START.
