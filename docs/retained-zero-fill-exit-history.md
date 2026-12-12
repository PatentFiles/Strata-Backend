# Retained terminal zero-fill EXIT history

The exchange may no longer return old canceled orders, even when the application
retains their terminal order IDs. A flat balance is not proof that a missing
order had no fill. Keep the complete live and historical signed read mandatory.

This additive repair gives reducing EXIT archives their own receipt kind,
`TERMINAL_ZERO_FILL_EXIT_ARCHIVE_V1`. ENTRY archive semantics remain unchanged.
The entire recovered historical snapshot must match an already committed,
immutable reconciliation digest. The EXIT's exact request and capability,
original filled parent, same account/market/side, and captured holding must all
match that snapshot. UNKNOWN, reserved, filled, cross-owner, mismatched, and
reappearing contradictory orders remain blockers. No row is inserted into a
fresh exchange response, and no order, fill, settlement or balance is rewritten.

An operator may append the verified archive receipt only at a locked, stopped,
flat boundary, retaining the original source observation and order records.
A separate fresh signed read must then prove current cash, complete history,
all financial events, and flat inventory. Archive recovery is not fee consent,
ARM, START, a no-send claim, or permission to replay a request.

Validation: `pnpm run typecheck`, then in `artifacts/api-server` run
`pnpm run test:owner-sha-renewal`, `pnpm run test:retained-zero-fill-exit`, and
`pnpm run test:owner-arm-lifecycle`. The native regression uses a new disposable
PostgreSQL instance with the real account/intent/source schema and constraints.
All exchange outcomes in tests are synthetic and orders are disabled.

Deploy only the exact protected-main candidate after its checks pass. Preserve
account controls and obtain a stopped/flat boundary for deployment. After the
historical proof is retained, re-run current signed diagnostics for each owner.
Owners still use ARM and explicitly START in the published matching frontend.
Rollback reverts code, not the append-only history. Old code may conservatively
block on the additional EXIT receipt; it must never delete it or replay orders.

The proof reader needs SELECT only on immutable observation/event rows, including
inside a locked account transition. It must not use FOR SHARE on those rows or
grant UPDATE to compensate. Native acceptance checks both ordinary and locked
reader calls under a non-superuser role that cannot UPDATE history.
