import { CRYPTO_STRATEGY_IDS, type CryptoStrategyId } from './identities';
import { currentIntelligence, type IntelligenceSnapshot } from './intelligence';

export interface StrategySignal {
  strategyId: CryptoStrategyId;
  version: string;
  modeled: true;
  executed: false;
  side: 'buy' | 'sell' | 'hold';
  asset: string;
  chainId: number;
  confidenceBps: number;
  expectedNetEdgeBps: number | null;
  rationale: string;
  blockers: string[];
}

function ethPrice(snapshot: IntelligenceSnapshot): bigint | null {
  return snapshot.prices.find((row) => row.asset === 'ETH-USD' && row.priceUsdMicros !== null && row.priceUsdMicros > 0n && !row.stale)?.priceUsdMicros ?? null;
}

function gasOk(snapshot: IntelligenceSnapshot, chainId: number): boolean {
  const gas = snapshot.gas.find((row) => row.chainId === chainId);
  return Boolean(gas && !gas.stale && gas.baseFeeWei !== null);
}

/** Smart Swing v1: volatility-aware trend continuation on verified ETH.
 * Uses two contemporaneous ETH observations when history exists; otherwise holds.
 * This is modeled research, not a profitability claim. */
export function evaluateSmartSwing(history: bigint[], snapshot = currentIntelligence()): StrategySignal {
  const blockers: string[] = [];
  const price = ethPrice(snapshot);
  if (price === null) blockers.push('stale_or_missing_eth_price');
  if (!gasOk(snapshot, 8453)) blockers.push('gas_unavailable');
  if (history.length < 8) blockers.push('insufficient_history');
  if (history.slice(-8).some((value) => value <= 0n)) blockers.push('invalid_price_history');
  let side: StrategySignal['side'] = 'hold';
  let confidence = 0;
  let edge: number | null = null;
  if (blockers.length === 0) {
    const recent = history.slice(-8);
    const first = recent[0]!;
    const last = recent[recent.length - 1]!;
    const changeBps = Number(((last - first) * 10_000n) / first);
    const absMoves = recent.slice(1).map((value, index) => {
      const prev = recent[index]!;
      const delta = value > prev ? value - prev : prev - value;
      return Number((delta * 10_000n) / prev);
    });
    const realized = absMoves.reduce((sum, value) => sum + value, 0) / absMoves.length;
    // Require momentum larger than a conservative fee/gas hurdle and avoid
    // fading a high-volatility spike. No martingale, no fixed profit target.
    if (changeBps > 25 && realized < 80) { side = 'buy'; confidence = Math.min(7000, 2000 + changeBps * 20); edge = changeBps - 15; }
    else if (changeBps < -25 && realized < 80) { side = 'sell'; confidence = Math.min(7000, 2000 + Math.abs(changeBps) * 20); edge = Math.abs(changeBps) - 15; }
    else { side = 'hold'; confidence = 1500; edge = 0; }
  }
  return {
    strategyId: CRYPTO_STRATEGY_IDS.smartSwing,
    version: '1.0.0',
    modeled: true,
    executed: false,
    side,
    asset: 'ETH',
    chainId: 8453,
    confidenceBps: confidence,
    expectedNetEdgeBps: edge,
    rationale: side === 'hold'
      ? 'No cost-adjusted momentum continuation on verified ETH.'
      : 'Momentum continuation exceeded the fee and gas hurdle with contained realized volatility.',
    blockers,
  };
}

export interface WhaleEvent {
  chainId: number;
  token: string;
  from: string;
  to: string;
  amount: bigint;
  kind: 'accumulation' | 'distribution' | 'exchange_deposit' | 'exchange_withdrawal' | 'internal_transfer' | 'bridge' | 'unknown';
  labeledExchange: boolean;
}

export function classifyWhaleEvent(event: Omit<WhaleEvent, 'kind'> & {
  bridge?: boolean;
  sameOwner?: boolean;
  contractInvolved?: boolean;
  roundTrip?: boolean;
  exchangeSide?: 'deposit' | 'withdrawal';
}): WhaleEvent {
  let kind: WhaleEvent['kind'] = 'unknown';
  if (event.bridge) kind = 'bridge';
  else if (event.sameOwner) kind = 'internal_transfer';
  else if (event.contractInvolved || event.roundTrip) kind = 'unknown';
  else if (event.labeledExchange && event.exchangeSide === 'deposit') kind = 'exchange_deposit';
  else if (event.labeledExchange && event.exchangeSide === 'withdrawal') kind = 'exchange_withdrawal';
  else if (event.amount > 0n && event.contractInvolved === false && event.roundTrip === false) kind = 'accumulation';
  return { ...event, kind };
}

export function evaluateWhaleTracker(events: WhaleEvent[], snapshot = currentIntelligence(), historicalReliabilityBps: number | null = null): StrategySignal {
  const blockers: string[] = [];
  if (ethPrice(snapshot) === null) blockers.push('stale_or_missing_eth_price');
  const genuine = events.filter((event) => event.kind === 'accumulation' || event.kind === 'exchange_withdrawal');
  if (genuine.length > 0) blockers.push('copying_large_transfers_not_authorized');
  if (historicalReliabilityBps === null || historicalReliabilityBps < 5500) blockers.push('whale_signal_reliability_unproven');
  const side: StrategySignal['side'] = 'hold';
  return {
    strategyId: CRYPTO_STRATEGY_IDS.whaleTracker,
    version: '1.0.0',
    modeled: true,
    executed: false,
    side,
    asset: 'ETH',
    chainId: 1,
    confidenceBps: genuine.length > 0 ? 1000 : 500,
    expectedNetEdgeBps: null,
    rationale: 'Large unlabeled transfers are recorded as evidence only. Whale Tracker does not buy because a wallet moved funds, and historical signal reliability is not yet established.',
    blockers,
  };
}

export interface SocialObservation {
  mentions: number;
  priorMentions: number;
  uniqueAuthors: number;
  promotionalRepeats: number;
  liquidityUsdMicros: bigint | null;
  verifiedContract: boolean;
  source?: string | null;
  available?: boolean;
}

export function evaluateSocialMomentum(observation: SocialObservation, snapshot = currentIntelligence()): StrategySignal {
  const blockers: string[] = [];
  if (ethPrice(snapshot) === null) blockers.push('stale_or_missing_eth_price');
  if (observation.available === false) blockers.push('social_unavailable');
  if (!observation.verifiedContract) blockers.push('unqualified_token');
  if (observation.liquidityUsdMicros === null || observation.liquidityUsdMicros < 250_000_000_000n) blockers.push('insufficient_liquidity');
  if (observation.promotionalRepeats > observation.uniqueAuthors) blockers.push('promotional_or_bot_pattern');
  const acceleration = observation.priorMentions === 0 ? observation.mentions : observation.mentions / observation.priorMentions;
  const side: StrategySignal['side'] = blockers.length === 0 && acceleration >= 2 && observation.uniqueAuthors >= 20 ? 'buy' : 'hold';
  return {
    strategyId: CRYPTO_STRATEGY_IDS.socialMomentum,
    version: '1.0.0',
    modeled: true,
    executed: false,
    side,
    asset: 'ETH',
    chainId: 8453,
    confidenceBps: side === 'buy' ? 2800 : 800,
    expectedNetEdgeBps: null,
    rationale: side === 'buy'
      ? 'Attention acceleration coincided with verified liquidity. Social data is probabilistic evidence only.'
      : 'Trending attention alone is not an executable opportunity.',
    blockers,
  };
}

export interface ArbQuote {
  chainId: number;
  buyCost: bigint;
  sellProceeds: bigint;
  gasCost: bigint;
  fees: bigint;
  atomic: boolean;
  inventoryRequired: boolean;
}

export function evaluateArbitrage(quote: ArbQuote | null, snapshot = currentIntelligence()): StrategySignal {
  const blockers: string[] = [];
  if (!quote) blockers.push('no_executable_quote');
  if (quote && !gasOk(snapshot, quote.chainId)) blockers.push('gas_unavailable');
  const net = quote ? quote.sellProceeds - quote.buyCost - quote.gasCost - quote.fees : null;
  const profitable = net !== null && net > 0n;
  if (quote && !quote.atomic) blockers.push('non_atomic_not_risk_free');
  if (quote && quote.inventoryRequired) blockers.push('inventory_required');
  const side: StrategySignal['side'] = blockers.length === 0 && profitable ? 'buy' : 'hold';
  return {
    strategyId: CRYPTO_STRATEGY_IDS.arbitrage,
    version: '1.0.0',
    modeled: true,
    executed: false,
    side,
    asset: 'ETH-USDC',
    chainId: quote?.chainId ?? 8453,
    confidenceBps: side === 'buy' ? 4000 : 500,
    expectedNetEdgeBps: net === null || quote === null || quote.buyCost === 0n ? null : Number((net * 10_000n) / quote.buyCost),
    rationale: profitable && quote?.atomic
      ? 'Same-chain executable proceeds exceed acquisition, gas, and fees after simulation inputs.'
      : 'Midpoint price gaps are not treated as executable arbitrage.',
    blockers,
  };
}

export function evaluateAllStrategies(input: {
  history: bigint[];
  whales: WhaleEvent[];
  social: SocialObservation;
  arb: ArbQuote | null;
  snapshot?: IntelligenceSnapshot;
}): StrategySignal[] {
  const snapshot = input.snapshot ?? currentIntelligence();
  return [
    evaluateSmartSwing(input.history, snapshot),
    evaluateWhaleTracker(input.whales, snapshot),
    evaluateSocialMomentum(input.social, snapshot),
    evaluateArbitrage(input.arb, snapshot),
  ];
}
