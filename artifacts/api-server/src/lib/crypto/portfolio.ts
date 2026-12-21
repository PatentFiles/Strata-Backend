import { formatUnits, parseUint } from './amounts';
import { findVerifiedAsset, VERIFIED_ASSETS } from './assets';
import { chainById } from './chains';
import { jsonRpc } from './rpc';
import { qualifyToken } from './tokenSafety';

const BALANCE_OF = '0x70a08231';

function padAddress(address: string): string {
  return address.toLowerCase().replace(/^0x/, '').padStart(64, '0');
}

export interface PortfolioLine {
  chainId: number;
  address: string | null;
  symbol: string;
  decimals: number;
  amount: string;
  raw: string;
  status: 'confirmed' | 'unavailable';
  qualified: boolean;
}

export async function readNativeBalance(chainId: number, address: string): Promise<PortfolioLine> {
  const chain = chainById(chainId);
  if (!chain) throw new Error('unsupported_chain');
  const result = await jsonRpc<string>(chainId, 'eth_getBalance', [address, 'latest']);
  if (!result.ok || !result.value) {
    return { chainId, address: null, symbol: chain.nativeSymbol, decimals: 18, amount: 'unavailable', raw: '0', status: 'unavailable', qualified: true };
  }
  const raw = parseUint(result.value);
  return { chainId, address: null, symbol: chain.nativeSymbol, decimals: 18, amount: formatUnits(raw, 18), raw: raw.toString(), status: 'confirmed', qualified: true };
}

export async function readTokenBalance(chainId: number, wallet: string, token: string): Promise<PortfolioLine> {
  const asset = findVerifiedAsset(chainId, token);
  const safety = qualifyToken({ chainId, address: token, symbol: asset?.symbol });
  if (!asset || !safety.qualified) {
    return { chainId, address: token, symbol: asset?.symbol ?? 'UNQUALIFIED', decimals: asset?.decimals ?? 0, amount: 'unavailable', raw: '0', status: 'unavailable', qualified: false };
  }
  const data = BALANCE_OF + padAddress(wallet);
  const result = await jsonRpc<string>(chainId, 'eth_call', [{ to: token, data }, 'latest']);
  if (!result.ok || !result.value) {
    return { chainId, address: token, symbol: asset.symbol, decimals: asset.decimals, amount: 'unavailable', raw: '0', status: 'unavailable', qualified: true };
  }
  const raw = parseUint(result.value);
  return { chainId, address: token, symbol: asset.symbol, decimals: asset.decimals, amount: formatUnits(raw, asset.decimals), raw: raw.toString(), status: 'confirmed', qualified: true };
}

export async function readPortfolio(chainId: number, wallet: string): Promise<PortfolioLine[]> {
  const tokens = VERIFIED_ASSETS.filter((asset) => asset.chainId === chainId && !asset.native && asset.address);
  const native = await readNativeBalance(chainId, wallet);
  const lines = await Promise.all(tokens.map((asset) => readTokenBalance(chainId, wallet, asset.address!)));
  return [native, ...lines];
}
