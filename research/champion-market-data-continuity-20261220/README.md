# Champion market-data continuity, qualification draft

This folder is offline-only. Nothing imports it from the application. It receives normalized fixtures, has no provider credentials and cannot send orders. Run `node --test research/champion-market-data-continuity-20261220/marketDataContinuity.test.mjs`.

Tests cover a usable sequenced book and exact active lifecycle together, global sequence before ticker filtering, reconnect invalidation, exact-market rollover, quote clock checks, provider backoff and cancellation without starting parallel REST reads.

Before hosted qualification: bind the measured lifecycle and depth frames to actual subscription/session identity, apply the existing book parser and completeness proof, pin the exact active strike including its field provenance, and exercise paired recovery through the real read entry point. A lifecycle event is not a periodic fresh quote; never refresh its evidence timestamp from a socket heartbeat or from unrelated messages. Keep BRTI and independent signed fee, cash, depth and final order checks unchanged. Validate in a genuinely isolated Railway environment with orders disabled. If no fresh stream or bounded REST data is proven, skip evaluation rather than guess. No production defaults, runtime wiring, build manifests, or releases are changed here.
