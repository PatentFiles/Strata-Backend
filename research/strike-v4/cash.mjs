// Monetary inputs are decimal, not binary floating-point approximations.
// 1 cent = 10,000 microdollars; one centicontract at 0.01 cent costs one micro.
function decimal(text) {
  const [base, exponent = '0'] = text.toLowerCase().split('e');
  const [whole, fraction = ''] = base.split('.');
  const scale = fraction.length - Number(exponent);
  if (text.length > 128 || !Number.isInteger(scale) || Math.abs(scale) > 500) {
    throw new Error('invalid financial precision');
  }
  return [BigInt(whole + fraction) * 10n ** BigInt(Math.max(0, -scale)), 10n ** BigInt(Math.max(0, scale))];
}

// Detect input digits silently discarded by JSON.parse before the library sees them.
const money = new Set(['bankrollCents', 'quantity', 'entryCents', 'filled', 'feesCents',
  'fillCents', 'exitCents', 'entryCostMicros', 'exitProceedsMicros']);
export function checkJsonPrecision(key, value, context) {
  if (money.has(key) && typeof value === 'number') {
    if (!Number.isFinite(value)) throw new Error('invalid financial precision');
    const [a, b] = decimal(context.source);
    const [c, d] = decimal(String(value));
    if (a * d !== b * c) throw new Error(`lost financial precision: ${key}`);
  }
  return value;
}

export function integer(value) {
  const n = Number(value);
  if (!Number.isSafeInteger(n)) throw new Error('unsafe integer micros or quantity');
  return n;
}

function scaled(value, scale, field) {
  if (!Number.isFinite(value)) throw new Error(`invalid ${field}`);
  const [a, b] = decimal(String(value));
  if ((a * scale) % b !== 0n) throw new Error(`unrepresentable financial precision: ${field}`);
  const units = (a * scale) / b;
  integer(units);
  return units;
}

export const micros = cents => scaled(cents, 10_000n, 'cash');
export const centicontracts = quantity => scaled(quantity, 100n, 'quantity');
export const quoteTicks = cents => scaled(cents, 100n, 'entry quote');
export const cents = value => integer(value) / 10_000;

function consideration(qty, vwap, aggregate, field) {
  if (vwap === null && Number.isSafeInteger(aggregate)) {
    const amount = BigInt(aggregate);
    if (amount >= qty && amount <= 9999n * qty) return amount;
  } else if (aggregate === undefined && Number.isFinite(vwap) && vwap >= 0.01 && vwap <= 99.99) {
    return scaled(vwap, qty * 100n, field);
  }
  throw new Error(`invalid or ambiguous ${field} VWAP/aggregate`);
}

// Validate even warmup or unlabeled executions. A repeating VWAP must be supplied
// as the actual total consideration, never rounded to a made-up per-unit price.
export function executionAmounts(e, o) {
  const qty = centicontracts(e.filled);
  const cost = e.exit === 'NO_FILL' ? 0n :
    consideration(qty, e.fillCents, e.entryCostMicros, 'entry');
  const sale = e.exit === 'EARLY' ?
    consideration(qty, e.exitCents, e.exitProceedsMicros, 'exit') : null;
  return { cost, sale, fees: micros(e.feesCents), slippage: cost - qty * quoteTicks(o.entryCents),
    payout: qty * 10_000n };
}
