# Warren: filled-order visibility lag, recovery-loop continuity and known settlement

## Boundary

This release changes only the isolated Warren execution implementation and an owner-authenticated recovery route. Champion/C52/C53 thresholds, worker, sizing, ledger and policies remain unchanged. It does not increase stake, remove fee/exit reserves, manufacture Direct eligibility, extend quote freshness, force entries, grant a financial approval, or start a worker.

## Corrected failures

A signed fill can briefly appear before its acknowledged order reaches the history endpoint. Before the older persistent held-recovery fallback, an actively armed Warren owner session can now perform at most three sequential signed GET collections inside the existing 15-second bounded runner. The exact prior POST acknowledgment, immutable fill identity, owner, restricted credential, policy, lease holder/token, current heartbeat, account and global control state are checked before each read and again after a successful snapshot. The ordinary native ledger still must reconcile the entire snapshot. There is no order resend or rearm write. A persistent or contradictory gap retains the existing conservative recovery behavior. An abandoned transport invalidates local entry authority instead of overlapping more recovery reads.

A typed `FreshHeldExitNoLongerQualifies` or `ExactPreparedExitPending` means the trusted pre-send path did not submit a new exit. During held recovery, this observation no longer stops the scheduler. The next tick uses fresh evidence and continues position/settlement monitoring. A matching error *string* is not accepted as that proof. KILL, lost fencing, unknown sends, accounting ambiguity and unreconciled financial discrepancies retain their original protections.

## Known filled positions are not UNKNOWN entries

The new `/api/strata/me/warren-settled-position` surface is routed through the existing authenticated owner/runtime boundary. It refuses non-Warren runtimes and selections. `preview` is read-only and requires a stopped/stale or released exact-owner lease, one known terminal filled entry with one remaining position, its exact reserve, valid current restricted credential/policy, and no pending independent transfer, ARM or unresolved protective order.

Retained historical EXIT records may remain transport-UNKNOWN even after financial settlement. Only the existing canonical economic-discharge proof can exclude them from unresolved exposure. Their original records and financial receipts remain intact. Receipt digests and row versions enter the scope digest; signed history must contain the exact recorded settlement and no contradictory late exit order or fill. Missing, revoked or inconsistent receipts still refuse recovery.

The complete signed snapshot must prove no exchange exposure, known terminal orders, all prior recorded fills/events, exactly one new final settlement matching the known position, and exact cash conservation. A public final market result, stale ledger balance or missing order is not sufficient. The preview shows cash before/after, P&L and reserve release separately; releasing a reserve is not new income.

## Explicit accounting confirmation

`apply` requires the authenticated owner, exact target, preview digest, a new request UUID and the explicit no-start confirmation. It repeats signed reads and locks the account, selection, lease, policy, credentials, independent activity, intents and positions. The existing frozen Warren native ledger calculates settlement, P&L and reservation release. In the same transaction, final flatness/cash are proved, the lease is released with a newer fence, the account remains killed/disarmed for entries, and an immutable request receipt is stored. No balance or reserve is cleared manually.

A concurrent or changed account cannot reuse the preview. A lost COMMIT response is UNKNOWN: the exact saved request is read back through `outcome`, never automatically replayed. `cancel` records only an account-serialized request tombstone; it cannot cancel an exchange order or modify money. An in-flight/late accounting apply must observe that terminal record or lose its locked scope. If accounting already committed, cancellation returns the existing recorded result rather than pretending it was undone.

The frontend journals the request by owner and backend before dispatch, coordinates tabs with Web Locks, requires a checkbox and deliberate confirmation, aborts stale owner-session UI work, and retains ambiguous outcomes until verified readback or durable cancellation. No result triggers ARM/START automatically. A verified recovery remains stopped; a new ARM and separate START run the existing current checks.

## Validation and rollout

- Actual Warren scheduler tests: typed no-send continuity and untyped financial/fence failures still stop.
- Actual signed-history mapper and bounded GET helper: acknowledgment visibility, finite retries, scope loss, changed fill, missing complete coverage.
- Disposable native PostgreSQL: win/loss cash conservation, versioned non-Direct risk envelope preservation, exact reserve release, wrong owner/runtime/selection, live lease/ARM/funding blockers, missing/changed signed evidence, concurrent applies, atomic rollback, canceled requests, and ambiguous COMMIT readback.
- Retained economic EXIT receipt integration: previously booked historical financial settlement does not block a different position; invalidating canonical proof denies recovery and retains all accounting.
- Authenticated route tests, frontend strict response/journal guards, actual ARM hook cancellation and C52 separation, and React StrictMode panel flows.
- Existing C52 byte baseline and Warren dependency/source-manifest checks remain required. Native tests run on PostgreSQL 16 and 17 in CI.

Deploy only the merged qualified Warren runtime. The existing router forwards owner routes and intent headers without retry. Publish the paired frontend and verify its serving source/asset manifest. Do not declare account recovery complete until the owner-confirmed request has a matching recorded receipt, zero reserve, verified exact cash and a released stopped lease.

Rollback is code deployment after observing current worker state, not deletion of receipts or restoration of old financial rows. All settlement/audit history remains authoritative. A rollback cannot replay a request that already committed or was canceled.
