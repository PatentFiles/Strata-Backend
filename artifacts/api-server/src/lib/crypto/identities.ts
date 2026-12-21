/** Independent cryptocurrency strategy identities. These never share Kalshi
 * C52/C53, Warren, or STRIKE V4 routing, accounting, or worker leases. */
export const CRYPTO_PLATFORM_VERSION = 'strata-crypto-v1' as const;

export const CRYPTO_STRATEGY_IDS = Object.freeze({
  smartSwing: 'crypto-smart-swing-v1',
  whaleTracker: 'crypto-whale-tracker-v1',
  socialMomentum: 'crypto-social-momentum-v1',
  arbitrage: 'crypto-arbitrage-v1',
} as const);

export type CryptoStrategyId = typeof CRYPTO_STRATEGY_IDS[keyof typeof CRYPTO_STRATEGY_IDS];

export const CRYPTO_STRATEGY_LABELS: Record<CryptoStrategyId, string> = {
  [CRYPTO_STRATEGY_IDS.smartSwing]: 'Smart Swing',
  [CRYPTO_STRATEGY_IDS.whaleTracker]: 'Whale Tracker',
  [CRYPTO_STRATEGY_IDS.socialMomentum]: 'Social Momentum',
  [CRYPTO_STRATEGY_IDS.arbitrage]: 'Arbitrage',
};

export function isCryptoStrategyId(value: unknown): value is CryptoStrategyId {
  return typeof value === 'string' && Object.values(CRYPTO_STRATEGY_IDS).includes(value as CryptoStrategyId);
}

export const CRYPTO_OWNER_CONTROLS = Object.freeze(['ARM', 'START', 'STOP', 'DISARM', 'KILL'] as const);
export type CryptoOwnerControl = typeof CRYPTO_OWNER_CONTROLS[number];

export function liveCryptoExecutionEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  // Production remains disabled unless a later, separate owner authorization
  // sets both switches. Software completion is not live trading authority.
  return env.STRATA_CRYPTO_LIVE_EXECUTION_ENABLED === 'true'
    && env.STRATA_CRYPTO_OWNER_ACTIVATION === 'authorized';
}
