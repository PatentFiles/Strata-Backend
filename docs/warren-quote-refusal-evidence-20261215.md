# Warren quote-refusal evidence — December 15, 2026

The owner CSV 6aa07a2b20012778ca3aaeaabbf33a9138d07064d8f5060358071f2a3091b120 contains 616 records on release 9835c50: one filled 16-contract YES entry, one fully filled protective exit, net +1216200 microdollars, no blocked exits, and one generic quote/source refusal. That refused 73-cent YES quote also exceeded the existing 53-cent confirm ceiling. Its exact failed clock/crossing predicate is absent from the historical export and is not reconstructed.

This patch adds a fixed refusal category and original source/read/crossing timing facts for FUTURE Warren observations only. Every previous predicate, freshness budget, price ceiling, candidate consumption and retry fence is unchanged. Champion code and all cash/history records are unchanged. Fields are allowlisted only for the exact Warren OBSERVATION/ERROR event. Raw evidence JSON already exports them without a schema or frontend migration.

Validation: 576 boundary combinations compare the old predicate to the new diagnostic classifier. Native tests verify allowed categories and rejection of foreign-bot, wrong-stage, nonfinite or arbitrary text. Existing Warren strategy, graph-integrity and routing tests remain mandatory. No new opportunity or profit is inferred from the existing refusal; no strategy threshold is relaxed.

Deploy only after full exact-head CI and the normal stopped-account/release procedure. A revert restores the prior diagnostic surface without changing accounting. No live orders, transfers, grants or extra venue reads are part of this patch.