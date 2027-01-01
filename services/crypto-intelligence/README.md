# Strata Crypto Intelligence (research only)
Separate Node 24 process, no dependency on the prediction-market application, database, workers or order paths. This is an initial data service, NOT a trading bot.
 
## Run locally
Set CRYPTO_INTERNAL_TOKEN to a random 32+ character secret. Optional BIRDEYE_API_KEY, HELIUS_API_KEY and JUPITER_API_KEY are server-side only. Node 24: `node services/crypto-intelligence/server.mjs`. Default bind 127.0.0.1:8787. On a separate private service configure PORT and CRYPTO_BIND_HOST explicitly. Do not expose this service or its bearer secret to a browser. The future authenticated Strata gateway must enforce user identity, quotas and owner isolation before proxying requests.

## Endpoints
- GET /health (no secret): explicit research-only health
- GET /v1/market: promoted candidates with actual DEX pool metrics (paid boosts are not sentiment)
- GET /v1/top-traders?mint=...: Birdeye token-specific 7-day PnL ranking; no auto-copy and not wallet-level verified performance
- GET /v1/wallet-activity?wallet=...: one bounded Helius Parsed Events scan; partial history is labeled; no proof of beneficial trader
- GET /v1/social?mint=...: Bluesky exact-mint mentions, limited to sampled posts from past hour
- GET /v1/round-trip?mint=...&amount=...: Jupiter V2 indicative round-trip quote, amount in USDC atomic units (6 decimals), max 1000 USDC; not executable or net profit.

All endpoints except health require the internal bearer token. Missing credentials, invalid responses and provider errors fail closed. No signing, transaction submission, funded test, positions, simulated fills or portfolio ledger. Tests mock upstream payloads and exercise the actual local HTTP server; they do not prove live provider account entitlement or profitability.

## Provenance / upstream review
- [DEX Screener API](https://docs.dexscreener.com/api/reference)
- [Birdeye documented top traders](https://birdeye.so/data-api/blog/detail/smart-money-copy-trading-birdeye-data)
- [Helius Parsed Events Scan](https://www.helius.dev/blog/parsed-events-scan), successor to legacy enhanced transactions; [SDK v5.0.0](https://github.com/helius-labs/helius-sdk/releases/tag/v5.0.0)
- [Jupiter Swap V2 order](https://developers.jup.ag/docs/api-reference/swap/order) with no taker and no transaction
- [Bluesky HTTP API](https://docs.bsky.app/docs/api/app-bsky-feed-search-posts)
- Candidate later integrations: [Hummingbot v2.18.0](https://github.com/hummingbot/hummingbot/releases/tag/v2.18.0), [Gateway v2.18.0](https://github.com/hummingbot/gateway/releases/tag/v2.18.0), [Freqtrade 2026.11](https://github.com/freqtrade/freqtrade/releases/tag/2026.11). Releases verified, not installed or claimed integrated. These require compatibility and independent execution/replay validation.

Run tests: `node --test services/crypto-intelligence/*.test.mjs`.
