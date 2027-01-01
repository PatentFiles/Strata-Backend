/** Modular EVM adapter registry. Architecture is chain-id keyed so non-EVM
 * networks can be added later without rewriting strategy identities. */

export type ChainFamily = 'evm';

export interface CryptoChain {
  chainId: number;
  name: string;
  family: ChainFamily;
  nativeSymbol: string;
  nativeDecimals: 18;
  activated: boolean;
  executionCandidate: boolean;
  publicRpc: string;
  publicRpcFallbacks: readonly string[];
  explorer: string;
  finality: 'ethereum-pos' | 'op-stack' | 'avalanche';
}

/** Initially activated read/intelligence networks. Other EVM chains remain
 * registered for observation only until liquidity, fees, RPC, and execution
 * feasibility are qualified. Base is the preferred low-cost execution candidate. */
export const CRYPTO_CHAINS: readonly CryptoChain[] = Object.freeze([
  { chainId: 1, name: 'Ethereum', family: 'evm', nativeSymbol: 'ETH', nativeDecimals: 18, activated: true, executionCandidate: true, publicRpc: 'https://ethereum.publicnode.com', publicRpcFallbacks: ['https://ethereum-rpc.publicnode.com', 'https://1rpc.io/eth'], explorer: 'https://etherscan.io', finality: 'ethereum-pos' },
  { chainId: 8453, name: 'Base', family: 'evm', nativeSymbol: 'ETH', nativeDecimals: 18, activated: true, executionCandidate: true, publicRpc: 'https://mainnet.base.org', publicRpcFallbacks: ['https://base-rpc.publicnode.com', 'https://base.publicnode.com', 'https://1rpc.io/base'], explorer: 'https://basescan.org', finality: 'op-stack' },
  { chainId: 43114, name: 'Avalanche C-Chain', family: 'evm', nativeSymbol: 'AVAX', nativeDecimals: 18, activated: false, executionCandidate: false, publicRpc: 'https://api.avax.network/ext/bc/C/rpc', publicRpcFallbacks: [], explorer: 'https://snowtrace.io', finality: 'avalanche' },
  { chainId: 42161, name: 'Arbitrum One', family: 'evm', nativeSymbol: 'ETH', nativeDecimals: 18, activated: false, executionCandidate: false, publicRpc: 'https://arb1.arbitrum.io/rpc', publicRpcFallbacks: [], explorer: 'https://arbiscan.io', finality: 'ethereum-pos' },
  { chainId: 10, name: 'Optimism', family: 'evm', nativeSymbol: 'ETH', nativeDecimals: 18, activated: false, executionCandidate: false, publicRpc: 'https://mainnet.optimism.io', publicRpcFallbacks: [], explorer: 'https://optimistic.etherscan.io', finality: 'op-stack' },
  { chainId: 137, name: 'Polygon', family: 'evm', nativeSymbol: 'POL', nativeDecimals: 18, activated: false, executionCandidate: false, publicRpc: 'https://polygon-bor-rpc.publicnode.com', publicRpcFallbacks: ['https://polygon.drpc.org'], explorer: 'https://polygonscan.com', finality: 'ethereum-pos' },
  { chainId: 56, name: 'BNB Chain', family: 'evm', nativeSymbol: 'BNB', nativeDecimals: 18, activated: false, executionCandidate: false, publicRpc: 'https://bsc-dataseed.binance.org', publicRpcFallbacks: [], explorer: 'https://bscscan.com', finality: 'ethereum-pos' },
]);

export function chainById(chainId: number): CryptoChain | undefined {
  return CRYPTO_CHAINS.find((chain) => chain.chainId === chainId);
}

export function activatedChains(): CryptoChain[] {
  return CRYPTO_CHAINS.filter((chain) => chain.activated);
}

export function rpcUrlFor(chainId: number, env: NodeJS.ProcessEnv = process.env): string {
  return rpcUrlsFor(chainId, env)[0]!;
}

export function rpcUrlsFor(chainId: number, env: NodeJS.ProcessEnv = process.env): string[] {
  const chain = chainById(chainId);
  if (!chain) throw new Error('unsupported_chain');
  const override = chainId === 1 ? env.STRATA_CRYPTO_RPC_ETHEREUM
    : chainId === 8453 ? env.STRATA_CRYPTO_RPC_BASE
    : undefined;
  const urls = [
    override && /^https:\/\//.test(override) ? override : null,
    chain.publicRpc,
    ...chain.publicRpcFallbacks,
  ].filter((url): url is string => Boolean(url && /^https:\/\//.test(url)));
  return [...new Set(urls)];
}
