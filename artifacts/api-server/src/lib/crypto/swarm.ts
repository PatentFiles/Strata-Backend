import type { IntelligenceSnapshot } from './intelligence';
import type { StrategySignal } from './strategies';

export type MarketRegime = 'uptrend' | 'downtrend' | 'range' | 'volatile' | 'unavailable';

/** Descriptive deterministic regime, not a forecast or order authorization. */
export function marketRegime(history: bigint[]): MarketRegime {
  const h = history.slice(-16);
  if (h.length < 16 || h.some(p => p <= 0n)) return 'unavailable';
  const change = (h[h.length-1]! - h[0]!) * 10_000n / h[0]!;
  let movement = 0n;
  for (let i=1;i<h.length;i++) {
    const d = (h[i]! - h[i-1]!) * 10_000n / h[i-1]!;
    movement += d < 0n ? -d : d;
  }
  if (movement / BigInt(h.length-1) >= 80n) return 'volatile';
  if (change >= 50n) return 'uptrend';
  if (change <= -50n) return 'downtrend';
  return 'range';
}

/** Public polling never calls a paid model. Astra requires a separate
 * server-side adapter and cost budget; models cannot authorize execution. */
export function quantSwarmReport(snapshot: IntelligenceSnapshot, signals: StrategySignal[], now=Date.now()) {
  const fresh = snapshot.observedAt > 0 && now >= snapshot.observedAt &&
    now - snapshot.observedAt <= 30_000 && snapshot.health !== 'unavailable';
  const eth = snapshot.prices.find(p=>p.asset==='ETH-USD' && !p.stale && p.priceUsdMicros !== null && p.priceUsdMicros > 0n);
  const history = snapshot.history.filter(v=>/^[1-9][0-9]*$/.test(v)).map(BigInt);
  const regime = fresh && eth && history.length === snapshot.history.length ? marketRegime(history) : 'unavailable';
  const candidates = signals.filter(s => fresh && s.modeled && !s.executed && s.side !== 'hold' &&
    s.blockers.length===0 && s.expectedNetEdgeBps !== null && Number.isFinite(s.expectedNetEdgeBps) && s.expectedNetEdgeBps>0)
    .map(s=>({strategyId:s.strategyId, side:s.side, modeledEdgeBps:s.expectedNetEdgeBps}));
  return {
    version:'crypto-quant-swarm-v1', observedAt:snapshot.observedAt, regime,
    modeled:true as const, executed:false as const, executionAuthorized:false as const,
    profitabilityClaimed:false as const,
    paidRequests:0 as const, modelPolicy:{paidProvider:'GPT Astra', status:'not_configured', liveOrderAuthority:false},
    candidates: regime==='unavailable' ? [] : candidates,
    modules:[
      {name:'Trend Engine', status:regime==='unavailable'?'waiting_for_fresh_history':'descriptive_regime'},
      {name:'Meme Coin Scanner', status:'discovery_only_unverified_tokens_blocked'},
      {name:'AI News Intelligence', status:'public_news_evidence_only'},
      {name:'Quant Swarm', status:'deterministic_evidence_aggregation'},
      {name:'Trade Memory', status:'existing_crypto_evidence_store_only'},
      {name:'Portfolio Manager', status:'existing_crypto_wallet_read_and_cap_model'},
    ],
  };
}
