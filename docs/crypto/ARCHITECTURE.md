# Strata cryptocurrency platform v1

This module is independent of Kalshi C52/C53 Champion and Warren/STRIKE V4.

## Selected technologies

- EIP-6963 / EIP-1193 browser wallets already present in TradingApp. MetaMask (`io.metamask`) and Coinbase Wallet (`com.coinbase.wallet`) remain distinct from Coinbase Exchange.
- EIP-4361 Sign-In with Ethereum for ownership. `personal_sign` proves control of an address. It does not authorize spending.
- `@noble/curves` and `@noble/hashes` for EIP-191 recovery. No seed phrases, no frontend private keys.
- Official Uniswap v3 SwapRouter02 / QuoterV2 addresses from Uniswap documentation.
- Circle USDC addresses from Circle documentation.
- Base chain ID 8453 from Base documentation. `mainnet.base.org` is the official public RPC but currently refuses `eth_getLogs`; intelligence falls back to PublicNode `https://base-rpc.publicnode.com`. Production may override with `STRATA_CRYPTO_RPC_BASE`.
- Coinbase public spot prices for reference marks. Those marks are not executable DEX quotes.
- Uniswap QuoterV2 `eth_call` quotes on Ethereum and Base for executable WETH/USDC amounts. Midpoint gaps are not treated as arbitrage.
- Public ERC-20 `Transfer` logs for large WETH/USDC movements. Exchange identity is not claimed without a verified label. Contract, vault, pool, router, mint/burn and same-transaction round-trip hops stay unclassified rather than being treated as whale accumulation. Whale Tracker records remaining EOA transfers as evidence and holds until historical signal reliability is measured; it does not copy large transfers.
- Public Reddit `r/ethereum` listings for attention metrics, with CoinDesk and Ethereum Foundation RSS as legally public fallbacks when Reddit refuses unauthenticated reads. Social evidence is probabilistic and never sufficient by itself.

## Initial networks

Activated for reads and intelligence: Ethereum (1) and Base (8453). Base is the preferred low-cost execution candidate. Arbitrum, Optimism, Polygon, and BNB remain registered and inactive.

## Execution architecture

Browser connectivity is not unattended authority. The production worker never signs or submits live transactions. Scoped permissions are recorded, limited, expiring, and revocable. Isolated-chain tests prove a complete simulated lifecycle without real funds.

Live switches `STRATA_CRYPTO_LIVE_EXECUTION_ENABLED` and `STRATA_CRYPTO_OWNER_ACTIVATION` remain unset.

## Isolation

Crypto strategy IDs use the `crypto-*-v1` prefix. Router serves `/api/strata/crypto` and `/api/strata/me/crypto` locally so Kalshi bot selection cannot route cryptocurrency requests to Champion or Warren.

The Crypto Railway service builds `docker/crypto.Dockerfile`. A root `Dockerfile` is intentionally absent so Kalshi Router, Champion, Warren, Strike, recorder, review and qualification services remain on Railpack.

Cryptocurrency tables stay in `private` with RLS enabled. `anon` and `authenticated` have no grants. The trusted `strata_api_runtime` role receives least-privilege table access and matching RLS policies so wallet, permission, allocation, evidence and audit records can persist. Evidence older than seven days is deleted by the backend.
