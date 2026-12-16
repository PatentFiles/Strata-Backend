# Deployment-maintenance retirement

Owner request: remove the extra deployment-maintenance approvals and prevent
the retired workflow from returning. This supersedes the owner/shared
maintenance runbooks for this unused installation.

The runtime no longer imports the PIN/RELEASE service, controller scheduler,
inventory delivery, or successor-generation admission. Both independent bot
runtimes retain their normal owner scope, cancellation epoch, worker fencing,
cash/position reconciliation, HOLD, fee/risk limits and one-use order permits.

The migration applies only to an unused, closed, stopped, flat installation.
It refuses any prior owner pin, disable receipt, signed inventory, trust
enrollment or successor activation. It removes precisely five obsolete
control triggers, makes old audit tables read-only, retires their activation
functions, and records original definitions and before/after financial hashes.
It neither changes nor approves an account, policy, stake, balance or trade.

The original Champion V2 pricing migration and financial authorizations are
not rewritten by this retirement. No financial decision is attributed to a
person who did not make it. Ordinary deliberate START remains separate from
routine deployment maintenance.

## Preventing reintroduction
The build and required CI check inspect the backend's production import graph
and frontend source. Known retired routes, configuration and activation calls
fail with a notice addressed to Brady and all contributors. A separate CI job,
which never checks out contributor code, posts that notice to the failed PR.

This is repository enforcement, not access to anyone's private ChatGPT chat.
Repository administrators still control their own privileges and could change
the policy; no software can honestly promise otherwise.

## Audit and rollback
Historical source is archived under docs/archive/retired-deployment-maintenance.
The database records prior definitions and immutable audit rows. Do not delete
history, restore previous execution flags, or recreate an old PIN. A failed
transaction rolls back. A lost result requires reading the retirement receipt
before retrying. Roll back application code only if compatible with the
retired schema; reintroducing this workflow requires a separately reviewed
architecture change, not an automatic down migration.

The versioned operator SQL is docs/qualification/20261216060417_retire_unused_maintenance_workflow.sql. It targets the already-installed optional maintenance schema; it is not part of automatic fresh-database bootstrap. Record its SHA-256 and the managed migration receipt before any retry.
