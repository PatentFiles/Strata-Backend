import { mulDiv } from './amounts';
import type { PriceObservation } from './intelligence';
import type { PortfolioLine } from './portfolio';

export interface ValuedLine extends PortfolioLine {
  valueUsdMicros: string | null;
  valueStatus: 'confirmed' | 'estimated' | 'unavailable';
}

function priceMicros(prices: PriceObservation[], asset: string): bigint | null {
  const row = prices.find((entry) => entry.asset === asset && entry.priceUsdMicros !== null && !entry.stale);
  return row?.priceUsdMicros ?? null;
}

export function valuePortfolio(lines: PortfolioLine[], prices: PriceObservation[]): { lines: ValuedLine[]; totalUsdMicros: string | null; status: 'confirmed' | 'estimated' | 'unavailable' } {
  const eth = priceMicros(prices, 'ETH-USD');
  const usdc = priceMicros(prices, 'USDC-USD') ?? 1_000_000n;
  const valued = lines.map((line) => {
    if (line.status !== 'confirmed') return { ...line, valueUsdMicros: null, valueStatus: 'unavailable' as const };
    const raw = BigInt(line.raw);
    if (line.symbol === 'ETH' || line.symbol === 'WETH') {
      if (eth === null) return { ...line, valueUsdMicros: null, valueStatus: 'unavailable' as const };
      return { ...line, valueUsdMicros: mulDiv(raw, eth, 10n ** 18n).toString(), valueStatus: 'estimated' as const };
    }
    if (line.symbol === 'USDC' || line.symbol === 'USDT') {
      const px = line.symbol === 'USDC' ? usdc : 1_000_000n;
      return { ...line, valueUsdMicros: mulDiv(raw, px, 10n ** BigInt(line.decimals)).toString(), valueStatus: 'estimated' as const };
    }
    return { ...line, valueUsdMicros: null, valueStatus: 'unavailable' as const };
  });
  if (valued.some((line) => line.valueStatus === 'unavailable' && line.status === 'confirmed')) {
    return { lines: valued, totalUsdMicros: null, status: 'unavailable' };
  }
  const total = valued.reduce((sum, line) => sum + (line.valueUsdMicros ? BigInt(line.valueUsdMicros) : 0n), 0n);
  return { lines: valued, totalUsdMicros: total.toString(), status: valued.every((line) => line.status === 'confirmed') ? 'estimated' : 'unavailable' };
}
