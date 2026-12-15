# Shared maintenance disable experiment

**Review only. No production installer or activation path.** The SQL accepts
only the PG17 loopback disposable test database and its dedicated test role.
It is not a startup migration. There is no enable, automatic restore, role
grant or owner decision. Do not install this on a live system.

## What the experiment proves

The pre-existing maintenance phase operation freezes execution. A single
technical batch in an exact PIN window advances the existing serial once,
increments each owned account's control epoch and revision, increments its
released lease token, and sets only the two execution flags on the account.
An already disabled unowned account is counted and left untouched. Account
kill, owner PIN/RELEASE receipts, consent, policy, cash, reserves, positions,
and intent history do not change. The batch rejects an active owner PIN,
an unresolved economic or funding state, and a still-current bound run.
The existing installer must independently pass all of its checks.

The batch records one technical receipt. A caller losing the commit response
must read that exact window, pair, digest and generation, never replay a
decision on an assumption. A failure before commit keeps the previously
opened PIN phase intact. Rollback of the unconsented policy schema and
CLOSED both leave the deny guards in force. Even a stale session cannot
turn off those guards through a session setting. The legacy owner path
remains installed. A delayed owner decision cannot mix with this batch.

## Reproduce only in isolation

Use a clean checkout with frozen workspace dependencies, Node 24, pnpm 9.15.9,
PG17 tools first on PATH, no credentials, and OS egress denied except loopback.
From repository root run

```sh
node artifacts/api-server/scripts/run-v13-disposable-postgres.mjs src/routes/sharedDisable.postgres.test.ts
```

Only this test selects the crash exercise. The launcher creates a new database,
strips credentials, disables execution, blocks external socket and fetch calls,
stops the disposable server immediately, restarts it and verifies recovery
in a new process. It then stops and removes the cluster. The fixture calls
the existing scope and exchange-proof readers against synthetic accounts,
a generated test signer, and a fake feed. It observes all owners before
locks and rereads their scopes while locked. This is no live exchange
attestation. The technical SQL alone cannot establish the origin of a digest.

## Why it cannot replace the current production path

1. A trusted, restricted, credential-in-place collector is missing. It must
   bind the full census, unscheduled workers on every replica, fresh authenticated
   flatness, conserved cash, history, keys, and immutable build pair to one
   generation. No raw keys or caller-asserted proof may reach the operator.
   Repeat the scope and timing checks under lock and at commit. A changed
   account, revoked key, delayed receipt or unknown in-flight send must block.
   The offline coordinator does not implement production trust or scheduling.
2. Existing workers share a database identity. In accountScopedExecution.ts
   ARM_LEASE_SQL can arm a released row without an expected release generation.
   personalExecutionSupervisor.ts also has a claim path without ownerArmFence.
   No database-only cleanup can distinguish a delayed old request from a new
   authorized one after unconditional denial is removed. Keep the denial in
   place. Do not rely on a client-provided SHA or session variable. This
   experiment makes further trading impossible even after CLOSED.
3. Production needs a reviewed generation-aware protocol, including an
   enforced boundary that old writers cannot use. Fence incumbent and Warren
   replicas, drain signed unknowns, require the exact authenticated successor
   for future owner activation, claim, renewal, preparation and dispatch,
   and compare the expected generation, account epoch, token and run in the
   locked decision. Prevent direct legacy writes from bypassing that boundary.
   Retain STOP, revocation, reconciliation and historical EXIT recovery. A
   release must leave accounts off until fresh owner action. Exercise old and
   new binaries concurrently, replay after restart, late source/holder changes,
   lost replies and both fee modes before considering promotion.

This patch does not qualify a new trading build, replace issuer custody, or
clear ARM/START. The existing authenticated per-owner route is unchanged.
