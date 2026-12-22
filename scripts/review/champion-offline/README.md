# Champion offline validation proposal

Review-only source. No workflow or existing release file imports this directory. The public binding is null. No arguments or environment variables can enable it. The frozen reference records prospective review hashes only. It is neither a public release nor trusted deployment evidence.

## Local checks

From the repository root, use Node 24 with no external packages.

```sh
node --test scripts/review/champion-offline/validate.test.mjs scripts/review/champion-offline/close.test.mjs
node scripts/review/champion-offline/source.mjs base
```

The tests use synthetic in-memory parser samples with deliberately invalid Git identities. They do not call a database, exchange, GitHub or runner. The separate base check reads only the already-present Git objects at #601 (`04a254aa65987613e1c33f09a9622ef3406a4859`). It refuses missing objects and disables network retrieval. It checks twelve baseline files and reports absent prerequisites. A successful parser test or base read supplies no execution authority.

## Review boundary

1. Require independent review of the actual candidate and all Champion differences against the protected main baseline. Existing checks and recorded digests remain unchanged. Verify source, parents, tree, patch hashes, guard bytes, exact Linux artifact and manifest digests in a future protected review. Never transfer this binding by user input. The immutable reference has no grant.
2. Preserve protected main, the two-parent introduction review, immutable harness scope, first-parent and PR head proof, canonical workflow digest and reviewed manifest. Keep manual first-attempt only, isolated GitHub-hosted Linux, read-only contents, no secrets or context inputs. Existing #586 fixtures are pinned to an earlier source. This proposal cannot substitute a later head.
3. Keep network acquisition separate from all application code with clean public source, the frozen lockfile and no lifecycle scripts. Verify the detached source before and after build. There is no acquisition or dispatch operation in this proposal. Preserve the older independent session-pool, pre-deploy and dual-engine tests. Refuse missing files or an empty filtered test set.
4. A review of the future host must retain network none, uid 1000, no mounts, no capabilities, no new privileges, seccomp, loopback-only route checks, native IPv4 and IPv6 denial in parent and child, private Unix socket checks and cleanup. Preserve the single paired reader race, exact-ticker cold, rollover, gap and stale tests, BRTI, both fee modes, ambiguity, duplicate and no-order checks. No tests or hooks are added to the production application.
5. The disabled launch hook describes seven closed cases. It uses the already completed feature-off check, committed recross, 2,001 and 2,503 cent checks, expired evidence, lost commit acknowledgment and the daily limit. Exact case counts are requirements for the future test suite. They are not results. The close hook requires one exact digest and ordered, distinct outputs in addition to the original host checks. A component receipt remains blocked for trading.

This proposal neither changes production policy nor operates trading controls.

## Restricted issuer checks

The direct review service on the base branch has no Flex database connection module. Its private build allows only reviewed imports. This draft leaves that boundary intact. There is no new handler, production import, workflow, grant installer or account setting.

The registry SELECT and the scope projection are the same bytes used in the isolated issuer review. The earlier service experiment found that validating a session role alone could incorrectly report readiness without a registry. All catalog outcomes in this draft deny authority. A matching second scope read can only compare the digest. Even that result must have false permission and execution flags.

The optional PostgreSQL test requires Node 24, the repository's frozen dependencies, Git and PostgreSQL 17 binaries. Use a non-root, network-isolated process with a private writable temporary directory. Run from the repository root. No credentials, database URL, existing database or provider session are needed.

```sh
d=scripts/review/champion-offline
node --test "$d/issuer/catalog.test.mjs" "$d/validate.test.mjs" "$d/close.test.mjs"
node "$d/source.mjs" base
env -i PATH="$PATH" TMPDIR=/tmp TZ=UTC NODE_ENV=test \
  STRATA_OFFLINE_ORDERS_DISABLED=true LIVE_EXECUTION_ENABLED=false \
  V13_PRODUCTION_EXECUTION_ENABLED=false FORWARD_TEST_PRODUCTION_WORKER_ENABLED=false \
  node "$d/issuer/check-pg17.mjs"
```

Expect 36 Node checks. The database program creates its own 0700 Unix socket directory and fresh PG17 cluster with TCP listening disabled. It refuses caller input or an unexpected environment before importing the database driver. The standalone function body has no function registration. The test creates a restricted login and isolated model tables only inside that cluster. The schema fixture is unsuitable for installation. All role probes roll back. The program stops the cluster before emitting the success receipt.

Expect four catalog cases, 30 scope checks, no stored permission and zero orders. The four expiry races must first observe a real blocking PID. They cover cash reconciliation, custody, authenticated session and ready request while waiting for a row lock. Preserve the five-second evidence deadline. Tests also require refusals on another identity, STOP, a pending reserve, changed credentials, a different revision with identical cents, fee change, revocation, duplicate run and changed lease. A synthetic scope match for 2,001 or 2,503 cents does not modify the existing production limit.

## Evidence and review checklist

- Base commit `04a254aa65987613e1c33f09a9622ef3406a4859`, tree `63eb29a490fad2caeca5d5e7a36b54c10f749c36`. The base probe verifies the twelve tracked source comparisons and pinned checks. It reports five missing prerequisite files and four missing test groups on this base. Missing prerequisites block full qualification.
- The earlier local reference was `1ea5d0693e5f70b7efbba45c88cead5dc2e3640c`, tree `1569f0c7ce733e3dd53a8c88ca8cb8bcb49a0af5`. The reference JSON records the three individual build digests and source lineage. The review supplement SHA-256 was `3428543bb73ec1db325517d29a5e9640d266604493790f6be25b1b629a0ffcdb`. Its isolated service and authenticated-route results belong to the earlier local overlays only. This draft does not publish those artifacts, register those hashes for trading, or claim that their build ran here.
- Keep the earlier inert review on #600 scoped to its own head. That review does not resolve its failed protected equality check. The relative comparison to #599 involves the planner and executor. A comparison to this base also includes the supervisor. Review the exact three deltas independently and preserve the existing reference files and checks. The diagnostic in #598 remains separate.
- Run normal full CI on this draft. Confirm only files under this review directory changed. No hosted dispatch is requested. The synthetic command set is a future specification, not evidence of completed hosted tests. The missing release binding intentionally stops launch and receipt validation.

## Separate production design requiring independent review

The previous inactive registry requires false execution authority while the proposed issuer body would insert true. Those two pieces cannot serve as a production issuer. Keep the inert registry unchanged. A separate versioned contract would require a restricted service login with only the reviewed function call, an independent owner/session decision, and one-use transactional consumption. Validate the exact saved revision and all-in cents, release, epoch, credentials, custody, policy and original fee and cash evidence under the same lock order. Recheck deadlines after locking and preserve revocation and STOP across worker claim, preparation and final dispatch. A lost commit response must remain unresolved until independently read back. No automatic retry or restart follows a preview. Prove cross-owner isolation, rollback, duplicate and stale-worker refusal, both fee modes, a new qualifying recross after terminal zero, and reader recovery on the actual reviewed successor before production consideration. This draft supplies no such authorization.
