import { VERIFIED_ASSETS } from './assets';
import { parseUint } from './amounts';
import { activatedChains } from './chains';
import { jsonRpc } from './rpc';
import { APPROVED_QUOTERS } from './routing';

export const QUOTE_EXACT_INPUT_SINGLE = '0xc6a5026a';
const FEE_TIERS = [500, 3000] as const;
const QUOTE_ETH_WEI = 10n ** 16n;
const QUOTE_USDC = 100_000_000n;

export interface ExecutableQuote {
  chainId: number;
  tokenIn: string;
  tokenOut: string;
  amountIn: string;
  amountOut: string | null;
  fee: number;
  gasEstimate: string | null;
  source: string;
  observedAt: number;
  stale: boolean;
  executable: boolean;
  reason: string | null;
}

function pad32(value: string): string {
  return value.replace(/^0x/, '').toLowerCase().padStart(64, '0');
}

export function encodeQuoteExactInputSingle(tokenIn: string, tokenOut: string, amountIn: bigint, fee: number): string {
  return QUOTE_EXACT_INPUT_SINGLE + pad32(tokenIn) + pad32(tokenOut) + pad32(amountIn.toString(16)) + pad32(fee.toString(16)) + pad32('0');
}

export function decodeQuoteResult(result: string): { amountOut: bigint; gasEstimate: bigint | null } {
  if (typeof result !== 'string' || !/^0x[0-9a-fA-F]+$/.test(result) || result.length < 66) throw new Error('invalid_quote');
  const amountOut = parseUint(`0x${result.slice(2, 66)}`);
  const gasEstimate = result.length >= 2 + 64 * 4 ? parseUint(`0x${result.slice(2 + 64 * 3, 2 + 64 * 4)}`) : null;
  return { amountOut, gasEstimate };
}

function verified(chainId: number, symbol: string): string | null {
  return VERIFIED_ASSETS.find((asset) => asset.chainId === chainId && asset.symbol === symbol)?.address ?? null;
}

async function quoteOne(chainId: number, tokenIn: string, tokenOut: string, amountIn: bigint, fee: number, now: number): Promise<ExecutableQuote> {
  const quoter = APPROVED_QUOTERS[chainId];
  if (!quoter) {
    return { chainId, tokenIn, tokenOut, amountIn: amountIn.toString(), amountOut: null, fee, gasEstimate: null, source: 'uniswap-quoter-v2', observedAt: now, stale: true, executable: false, reason: 'quoter_unavailable' };
  }
  const data = encodeQuoteExactInputSingle(tokenIn, tokenOut, amountIn, fee);
  const result = await jsonRpc<string>(chainId, 'eth_call', [{ to: quoter, data }, 'latest'], { now, maxAgeMs: 4000 });
  if (!result.ok || !result.value) {
    return { chainId, tokenIn, tokenOut, amountIn: amountIn.toString(), amountOut: null, fee, gasEstimate: null, source: result.source, observedAt: now, stale: true, executable: false, reason: result.error ?? 'quote_failed' };
  }
  try {
    const decoded = decodeQuoteResult(result.value);
    return {
      chainId,
      tokenIn,
      tokenOut,
      amountIn: amountIn.toString(),
      amountOut: decoded.amountOut.toString(),
      fee,
      gasEstimate: decoded.gasEstimate?.toString() ?? null,
      source: result.source,
      observedAt: now,
      stale: false,
      executable: decoded.amountOut > 0n,
      reason: decoded.amountOut > 0n ? null : 'zero_output',
    };
  } catch {
    return { chainId, tokenIn, tokenOut, amountIn: amountIn.toString(), amountOut: null, fee, gasEstimate: null, source: result.source, observedAt: now, stale: true, executable: false, reason: 'invalid_quote' };
  }
}

export async function collectExecutableQuotes(now = Date.now()): Promise<ExecutableQuote[]> {
  const quotes: ExecutableQuote[] = [];
  for (const chain of activatedChains()) {
    const weth = verified(chain.chainId, 'WETH');
    const usdc = verified(chain.chainId, 'USDC');
    if (!weth || !usdc) continue;
    const batch = await Promise.all(FEE_TIERS.flatMap((fee) => [
      quoteOne(chain.chainId, weth, usdc, QUOTE_ETH_WEI, fee, now),
      quoteOne(chain.chainId, usdc, weth, QUOTE_USDC, fee, now),
    ]));
    quotes.push(...batch);
  }
  return quotes;
}

export function bestQuote(quotes: ExecutableQuote[], chainId: number, tokenIn: string, tokenOut: string): ExecutableQuote | null {
  const live = quotes.filter((quote) => quote.chainId === chainId && quote.tokenIn === tokenIn && quote.tokenOut === tokenOut && quote.executable && !quote.stale && quote.amountOut);
  if (live.length === 0) return null;
  return live.reduce((best, quote) => (BigInt(quote.amountOut!) > BigInt(best.amountOut!) ? quote : best));
}

export async function quoteExact(chainId: number, tokenIn: string, tokenOut: string, amountIn: bigint, now = Date.now()): Promise<ExecutableQuote | null> {
  const quotes = await Promise.all(FEE_TIERS.map((fee) => quoteOne(chainId, tokenIn, tokenOut, amountIn, fee, now)));
  return bestQuote(quotes, chainId, tokenIn, tokenOut);
}
