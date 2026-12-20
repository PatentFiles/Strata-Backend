# STRIKE V4 release governance

Authenticated identity: `PatentFiles` (`207473065`). Repository permission on `PatentFiles/Strata-Backend` and `PatentFiles/TradingApp`: admin.

## Original configuration

Backend ruleset `29742901` (`Strata code-owner review`) required a code-owner review and an extra approval for unattributed changes on `main`. The only bypass actor was `carrolldbrady-hub` (`335246212`) in `pull_request` mode. `PatentFiles` could not bypass. `CODEOWNERS` assigns `* @PatentFiles`, and the pull-request author cannot approve their own change, so an owner-authored release could not merge.

Backend ruleset `29402573` (`Strata production merge access`) restricts updates, deletion and non-fast-forward on `main`. Bypass actors were already `PatentFiles` and `carrolldbrady-hub`, both `pull_request` only.

Backend classic protection requires the checks `Backend release gate`, `native-owner-arm`, `No deployment-maintenance workflow` and `Retired maintenance database safety`, conversation resolution, and administrator enforcement. Required approving reviews are 0.

Frontend ruleset `29402575` (`Strata production merge access`) restricts updates, deletion and non-fast-forward on `main`. Bypass actors were already `PatentFiles` and `carrolldbrady-hub`, both `pull_request` only.

Frontend classic protection requires `frontend`, `owner-authorization`, `read-only-checks`, `browser`, the four integration checks and `No deployment-maintenance workflow`, conversation resolution, up-to-date branches, and administrator enforcement. Required approving reviews are 0. There is no frontend code-owner ruleset.

## Change

On 2026-12-20, ruleset `29742901` kept every review rule and added `PatentFiles` as a `pull_request` bypass actor. Direct pushes, force pushes and branch deletion remain blocked. Ordinary contributors still need the code-owner review. The owner can merge an authorized pull request without a second person's approval.

Frontend ruleset `29402575` was not widened. `PatentFiles` already had pull-request bypass there. Required checks remain in force.

## Resulting owner permission

`PatentFiles` `current_user_can_bypass` on backend ruleset `29742901` is `pull_requests_only`. The same mode already applied to both production merge-access rulesets. This is not an unrestricted bypass and does not permit a direct push to `main`.
