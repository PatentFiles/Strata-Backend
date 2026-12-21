/** Verified asset universe. Tokens are identified by chain ID and contract
 * address, never by ticker alone. Unknown contracts are not tradeable. */

export interface VerifiedAsset {
  chainId: number;
  address: string | null;
  symbol: string;
  name: string;
  decimals: number;
  native: boolean;
  verified: true;
}

const ZERO = '0x0000000000000000000000000000000000000000';

export const VERIFIED_ASSETS: readonly VerifiedAsset[] = Object.freeze([
  { chainId: 1, address: null, symbol: 'ETH', name: 'Ether', decimals: 18, native: true, verified: true },
  { chainId: 1, address: '0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2', symbol: 'WETH', name: 'Wrapped Ether', decimals: 18, native: false, verified: true },
  { chainId: 1, address: '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48', symbol: 'USDC', name: 'USD Coin', decimals: 6, native: false, verified: true },
  { chainId: 1, address: '0xdac17f958d2ee523a2206206994597c13d831ec7', symbol: 'USDT', name: 'Tether USD', decimals: 6, native: false, verified: true },
  { chainId: 8453, address: null, symbol: 'ETH', name: 'Ether', decimals: 18, native: true, verified: true },
  { chainId: 8453, address: '0x4200000000000000000000000000000000000006', symbol: 'WETH', name: 'Wrapped Ether', decimals: 18, native: false, verified: true },
  { chainId: 8453, address: '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913', symbol: 'USDC', name: 'USD Coin', decimals: 6, native: false, verified: true },
]);

export function normalizeAddress(value: unknown): string {
  if (typeof value !== 'string' || !/^0x[0-9a-fA-F]{40}$/.test(value)) throw new Error('invalid_address');
  return value.toLowerCase();
}

export function assetKey(chainId: number, address: string | null): string {
  return `${chainId}:${address ? normalizeAddress(address) : 'native'}`;
}

export function findVerifiedAsset(chainId: number, address: string | null): VerifiedAsset | undefined {
  if (address === null || address === ZERO) {
    return VERIFIED_ASSETS.find((asset) => asset.chainId === chainId && asset.native);
  }
  const normalized = normalizeAddress(address);
  return VERIFIED_ASSETS.find((asset) => asset.chainId === chainId && asset.address === normalized);
}

export function isVerifiedAsset(chainId: number, address: string | null): boolean {
  return Boolean(findVerifiedAsset(chainId, address));
}

/** Symbols that impersonate verified tickers on unverified contracts. */
export function looksLikeTickerImpersonation(symbol: string, chainId: number, address: string): boolean {
  const verified = VERIFIED_ASSETS.filter((asset) => asset.chainId === chainId && !asset.native);
  return verified.some((asset) => asset.symbol.toLowerCase() === symbol.toLowerCase() && asset.address !== normalizeAddress(address));
}
