# Restricted issuer review on disposable PostgreSQL 17

This is a source compatibility check for the inert candidate. It installs no application objects. The verifier can return a match only in a dedicated local PostgreSQL 17 single-user session. It has no write path. All work uses a fresh temporary cluster with network access denied by the host, no TCP or Unix listeners and no provider connection, application process or order client.

## Reproduce

Start with the reviewed source tree 78000e7d028f5bf882e92e97662f58766dda0ed6 (dc39fc39611d4a05e1f3ed694b769df31155085b). Use the review branch that adds issue-chain.review.sql.inc alongside this directory. From this directory on macOS with sandbox-exec and locally installed PostgreSQL 17 binaries, run

```sh
env -i /absolute/path/to/python3 -I -B run.py /absolute/path/to/postgresql17/bin
```

The runner verifies the exact frozen issuer body, inert schema, prior review fragment, connection source and generated SQL. It refuses other source versions. It uses no existing cluster or environment variables. The prior issuer body is compiled as a temporary invoker function with its original hash. Its role check must refuse the test identity. There is no matching six-argument call to the new verifier. The two additional inputs represent independently verified service custody and a previously committed revision. The synthetic values do not prove authentication.

The first two transactions seed temporary SAVE and READY records with real transaction IDs. The four registry relation declarations retain the checked constraints. Other tables are typed projections of the columns used by the predicates. The uninstalled policy variant occurs only in those synthetic projections. The V2 schema and its guards remain unchanged. No service roles are created. The verifier keeps the account-first lock and original joins and share locks. All test variants run in one transaction with savepoints and an explicit final rollback. The runner checks that both temporary functions disappeared and removes the disposable cluster.

## What must still be proved

A positive match is only an inspection result. It always carries false execution authority and records no permission. This test cannot establish managed-role privileges, RLS enforcement, a live session, contention, or actual issuance. A production design must independently validate the owner and current custody slot, bind the immutable committed revision before and after claim, and keep the earliest applicable deadline through commit. Never treat a projected revision or this diagnostic as an approval. Single-user setup is intentionally isolated from the runtime. Do not install the fixture or either function on a service.
