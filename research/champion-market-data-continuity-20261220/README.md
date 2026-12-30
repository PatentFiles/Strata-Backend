# Champion market-data continuity, qualification draft

This folder is offline-only. Nothing imports it from the application. It receives normalized fixtures, has no provider credentials and cannot send orders. Run `node --test research/champion-market-data-continuity-20261220/marketDataContinuity.test.mjs`.

Tests cover a usable sequenced book and exact active lifecycle together, global sequence before ticker filtering, reconnect invalidation, exact-market rollover, quote clock checks, provider backoff and cancellation without starting parallel REST reads.

Before hosted qualification: bind the measured lifecycle and depth frames to actual subscription/session identity, apply the existing book parser and completeness proof, pin the exact active strike including its field provenance, and exercise paired recovery through the real read entry point. A lifecycle event is not a periodic fresh quote; never refresh its evidence timestamp from a socket heartbeat or from unrelated messages. Keep BRTI and independent signed fee, cash, depth and final order checks unchanged. Validate in a genuinely isolated Railway environment with orders disabled. If no fresh stream or bounded REST data is proven, skip evaluation rather than guess. No production defaults, runtime wiring, build manifests, or releases are changed here.

## Release checks still required

- **Partial outage:** independently fresh market status plus a complete sequenced stream book can recover when the REST book read specifically fails. A newer contradictory status latches refusal until the observer resets and obtains fresh evidence.
- **Shared outage:** fresh book updates do not extend quiet or expired lifecycle evidence. The 120- and 240-second read-failure tests deliberately refuse rather than evaluate with stale status. An authenticated independently resilient current-market status source, or a working exact REST fallback, is still required to cover that scenario.
- **Hosted proof:** the exact release must use the actual read entry point, preserve the existing freshness and sequence gates, and return zero order authority. Prove recovery and explicit refusal in an isolated orders-disabled deployment before any production promotion. Shared portfolio balance throttling is a separate dependency; passing these book tests does not qualify signed account reconciliation.
