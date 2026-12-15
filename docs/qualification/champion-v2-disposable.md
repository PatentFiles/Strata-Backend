# Champion pricing and HOLD in isolated staging

The pinned V2 worker uses the standard authenticated order adapter. The private policy issuer has no execution transport. No selector authorizes a customer or changes the signed reference policy by itself. Keep any rehearsal under an external egress block. Keep the latency-only candidate independent.

## Installation and rollback

1. Start a new loopback disposable PG17 database with the existing restricted runtime, 0052 HOLD guard, custody schema, restricted reviewer login, controlled-run V2 gate and a synthetic technical binding. Keep all exchange transport externally blocked. Require zero unresolved intents, reserve, positions, active control attempts and leases across the shared service. A dashboard STOP indicator alone is insufficient.
2. Apply `champion-v2-install.sql` once as the disposable schema owner. It validates both predecessor function bodies and the stopped state under transaction locks. A second installation is an error. Restart with read-only preflight. The worker reads immutable decisions and a current-eligibility view. Only the existing service may invoke the policy gate. Its separate non-login writer can change only the precise HOLD reference and predecessor state, append the successor and record decision history. Credential, custody and stake lock columns cannot be used to change their contents.
3. Before any policy decision, `champion-v2-preconsent-down.sql` reverses the patch under the same drain requirements. Verify the original 0052 body, constraint and account binding. Once a receipt exists, rollback refuses. Keep both records and HOLD. Explicit owner revocation prevents future selection and preserves unresolved exposure. Do not restore a superseded decision. A successor release or return to reference-only semantics requires separate migration review and fresh authority.
4. Use a clean offline build of the same revision for both standalone issuer targets and the worker. Check the source hash in the synthetic binding, exact run and class pins, disabled execution and role inventory before opening the loopback page. The preflight binary cannot listen. The private client requires authenticated AAL2 on the commissioned account. Only the test harness may substitute the diagnostic and Auth responses.

## Owner decision

Before a new run, choose **Preview Champion pricing** while stopped and flat. Check the exact SHA, account, current policy hash, Champion parameters, fees and limits, acknowledge the change and choose **Approve Champion pricing** within two minutes. The server accepts no identity, ceiling, fee, key or policy claims from the browser. The preview is single-use, tied to this issuer instance and bounded by the session and evidence windows. A restart discards unconfirmed previews. An uncertain commit requires readback before further action.

The original observed offer still qualifies the signal. An approved class ceiling can exceed that offer. One immediate-or-cancel order can pay up to 52¢ for SCOUT or 53¢ for CONFIRM. Reserve the worst-case mixed-price cost including fees under $15 per entry and $45 capital. A later attempt requires another distinct fresh BRTI crossing, the same class and run, and signed terminal zero fill. A missed price or an uncertain outcome does not qualify.

The private service uses the ordinary Auth verifier and its own restricted database login. A READ COMMITTED transaction locks the account first, rereads owner, custody, policy, epoch, stake and verified key incarnations, and compares the exact preview commitment. One atomic write appends the decision, retires the old policy, copies risk and fee terms and binds the new hash to HOLD. A late failure leaves the predecessor intact. **Revoke Champion pricing** uses the same identity and serialization boundary. Revocation does not release reserves, cancel exposure or reactivate the old approval. STOP independently invalidates the run. Changing the release, policy or verified key invalidates selection. Eligibility to revoke through the private page requires valid custody and matching identity. No automatic renewal or cross-release carryover is implemented.

Pricing approval alone cannot grant a release, fee authority, Direct run or trading permission. Both fee modes need current evidence and separate policy-bound authorization. The harness seeds synthetic fee dependencies for the new hash. After an independently prepared READY attempt, **Preview evidence** and **Approve Direct rounding for this run** remain separate owner actions. No one should activate these controls on the basis of the staging result.

## Isolated execution

Use the included external launcher with PG 17 and installed workspace dependencies. It checks the exact HEAD, tree and clean checkout, removes the environment, and installs a second socket and fetch fence. The native test runner entry point is `artifacts/api-server/scripts/run-v13-disposable-postgres.mjs`. Arguments start with `src/lib/strata/directNativeCombined.postgres.test.ts MODE SHA controlled-run`. Only the disposable harness accepts these test options.

| Additional arguments | Purpose |
|---|---|
| `brti-incident class-50-52` | Qualifying 50¢ SCOUT YES, final ask 52¢, sealed 27, maximum $14.58 |
| `brti-price class-50R-52` | Old policy with technical pin still refuses price and cash |
| `brti-incident class-49-47` | SCOUT NO and moving ask, original timing model |
| `brti-incident class-49-47-tail` | Reviewed only. Hold the full fee interval to at least 448 ms |
| `brti-late class-49-47-double` | Reviewed only. Also hold fee start to at least 2,833 ms and require expiry |
| `brti-fast class-49-47-guards` | Eight reviewed SQL scope mutations. Exclude this test from latency statistics |
| `class-recross` | Native first attempt, signed synthetic terminal zero, fresh crossing, UNKNOWN and duplicate denial |

The first-entry reviewed wire path locks history, eligibility and the exact account in a dependent statement. It requires one eligible standing grant for this account and policy. The borrowed transaction retains the locks while the distinct reviewed fee read and technical renewal execute. This only removes one round trip. Never cache permission, skip a fee decision, reset a timestamp or infer that a combined delay beyond three seconds can pass.

## Release limits

Class selection requires exact SHA pins for Champion IOC V2, first-read batching, Direct precision, native recross and controlled owner runs, matching routing and a current policy decision. The signing adapter consumes the original wire permit. In the disposable suite only, the endpoint is a loopback recorder verifying each RSA-PSS signature, payload and client ID. Acknowledgement alone retains UNKNOWN and reserve until separately signed reconciliation. A dropped acknowledgement does not authorize a new order.

The incident tests use the isolated browser and issuer source digest from a clean build. Never transplant fixtures, run the disposable installer on a real database or use the old reference approval for class prices. Require both fee dependencies, private custody, reconciliation, exact-head CI, shared service drain and a stopped rollback plan. Withdrawal of the batch pin also removes an additional late check for the legacy lane and disables class eligibility. Requalify while stopped before any such configuration change.

## Shared managed PG17 candidate

The installer and pre-consent reversal also recognize a managed PG17 database named `postgres`, its non-superuser `postgres` creator, the Supabase bootstrap role, and the existing service identity in custody history. That last check identifies the target. Only a current, unrevoked exact service binding can support an owner decision. Installation does not issue or renew one.

Freeze new starts across the shared service for the entire change window. Verify the project, actual session identity, serving releases, outstanding platform changes, independent approvals and backup first. Confirm released and disarmed leases, disabled execution, kill switches on, no active ARM attempts, no open basis or quantities, no reserve or freeze, and no unresolved obligations. Use the dedicated controlled migration route for one complete file in a fresh session. Keep the two-second lock timeout and twelve-second statement timeout. On error, roll back and disconnect. Never replace a refusal with a manual UPDATE. The transaction fails if RLS would filter the installer's reads. No role receives BYPASSRLS.

A historical EXIT can remain DISPATCHED or UNKNOWN with a corresponding UNKNOWN reservation. The transaction requires the existing economic-discharge predicate plus an exact match among the booking, discharge, reservation, account, lease fences, original request, terminal parent, flat position and settlement event. Conflicts, cancellations, independent reservations and orphan evidence block the change. The private barrier exposes only qualifying account IDs to the non-login policy writer. The issuer checks the PG17 view fingerprint, trigger functions, membership edges and privileges, then the policy gate rechecks the positive result under the account lock for approval. The runtime receives no policy issuance authority.

A process restart cannot claim a stale owned lease or replay an attempted EXIT. It can read status and collect signed history. With incomplete evidence leave the obligation, HOLD and reserve intact. When supported by fresh matching evidence, the authenticated owner can book economic settlement and separately confirm discharge. Booking alone leaves the fence and reserve in place. If a commit acknowledgement is lost, use exact owner and request outcome readback. Never repeat an order. Neither accounting step authorizes trading or changes the historical transport outcome.

After installation, verify receipt inventory, role membership, control epoch and ledger digests, then run read-only issuer and restricted worker checks against the exact paired build. If the managed catalog differs or a check fails, keep activation blocked. Use the full pre-consent reversal only when no decision exists. After any decision, retain the immutable history, keep HOLD, and use revocation and a separately reviewed forward release. Returning an old worker to a superseded policy is unsafe. Rehearse these steps on isolated systems before production review.

Run `node --test docs/qualification/champion-v2-evidence.test.mjs` for static parity checks. The private release archive includes the process-loss and managed-role fixture for disposable PG17. Use only its loopback cluster, synthetic roles and external transport fence. No shared database is a test target.
