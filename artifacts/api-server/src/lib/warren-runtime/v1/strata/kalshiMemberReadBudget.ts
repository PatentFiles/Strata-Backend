// Venue-member quota and one-use read tickets are platform custody, not a bot
// strategy. The shared Kalshi signer must consume the exact capability issued
// here; copying the AsyncLocalStorage/WeakMap would double-charge or lose it.
// The pinned manifest requires both engines to qualify changes to this bridge.
export * from '../../../strata/kalshiMemberReadBudget';
