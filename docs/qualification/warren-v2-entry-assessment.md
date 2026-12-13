# Warren V2 entry assessment

This release connects the existing, uncalibrated settlement valuation to a counterfactual HOLD candidate at the normal Warren V1 entry PREPARE boundary.

- The worker seals the published BRTI-based valuation into the existing authenticated direct source. No additional exchange calls or client-supplied valuation are accepted.
- A candidate uses the selected and verified fee/rounding envelope, actual visible depth, locked owner HOLD policy, and existing cash, capital and loss budgets.
- Candidate sizing uses the existing V2 probability haircut, edge threshold, fractional Kelly calculation and maximum fraction. The conservative gross-plus-fee rounding bound is treated as cost; no rebate is assumed. A full-dollar worst-case debit cannot establish a positive conservative edge.
- Candidate quantity is capped at the independently approved V1 plan; candidate reserve is recomputed with the existing cash-proof function.
- The assessment is stored separately in the existing immutable intent decision, under its digest. It cannot grant order authority, change the actual V1 request/reservation, bypass a guard, or authorize a retry. Missing, stale, inconsistent, and active-exit evidence yields an explicit non-authoritative refusal.
- This is a counterfactual for existing qualified V1 opportunities, not a separate V2 signal engine. It neither calibrates the probabilities against settled markets nor claims a validated live edge.

Before separate V2 trading authorization, collect matched timestamped valuation/quote/cost/settlement evidence including unavailable candidates and no-trade observations; perform out-of-sample and calibration tests; qualify a distinct approved strategy identity and exact release; and obtain the owner's explicit financial authorization. Neither C52/C53 classification nor the existing Warren V1 order rules are changed here.

Brady's native recross and Direct owner-review code are integrated separately. Keep new native registration disabled until the exact release, database registration, current owner-issued authority, and restricted-runtime qualification are verified. No production SQL is executed by this qualification.
