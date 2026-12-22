import { V13_CHAMPION_PARAMETER_HASH, V13_CHAMPION_PARAMETER_SET } from '@workspace/v13-strategy';

type Terms = {
  signal_class: string | null;
  parameter_hash: string | null;
  open_ms: string | null;
  close_ms: string | null;
  strike: number | null;
  side: 'YES' | 'NO' | null;
  limit_ticks: number | null;
  contracts: number | null;
  exchange_index: number;
};

// These are comparison terms from a reviewed database record. This does
// not evaluate a signal or authorize an entry. The provider must still
// independently corroborate the live status, strike, sequence and depth.
export function observationAllowed(r: Terms, now: number) {
  const params = V13_CHAMPION_PARAMETER_SET.parameters;
  const cap = r.signal_class === 'SCOUT' ? params.scoutMaxOffer :
    r.signal_class === 'CONFIRM' ? params.confirmMaxOffer : 0;
  const open = Number(r.open_ms), close = Number(r.close_ms);
  return V13_CHAMPION_PARAMETER_SET.id === 'v13-champion-2-c52-confirm53' &&
    params.scoutMaxOffer === 0.52 && params.confirmMaxOffer === 0.53 &&
    r.parameter_hash === V13_CHAMPION_PARAMETER_HASH &&
    r.exchange_index === 2 &&
    Number.isSafeInteger(now) && Number.isSafeInteger(open) && Number.isSafeInteger(close) &&
    String(open) === r.open_ms && String(close) === r.close_ms &&
    open > 0 && open % 1000 === 0 && close - open === 900000 && close <= 8640000000000000 &&
    open <= now && now < close &&
    r.strike !== null && Number.isFinite(r.strike) && r.strike > 0 &&
    (r.side === 'YES' || r.side === 'NO') &&
    r.limit_ticks !== null && Number.isSafeInteger(r.limit_ticks) && r.limit_ticks >= 1 &&
    r.limit_ticks <= Math.round(cap * 10000) &&
    r.contracts !== null && Number.isSafeInteger(r.contracts) && r.contracts >= 1 && r.contracts <= 1000000;
}
