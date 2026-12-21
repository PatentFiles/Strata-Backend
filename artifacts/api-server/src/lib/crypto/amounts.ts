/** Authoritative token and cash amounts use integer units only. */

const HEX = /^0x[0-9a-fA-F]+$/;
const DEC = /^(0|[1-9][0-9]*)$/;

export function parseUint(value: unknown): bigint {
  if (typeof value === 'bigint') {
    if (value < 0n) throw new Error('negative_amount');
    return value;
  }
  if (typeof value === 'number') throw new Error('floating_amount_forbidden');
  if (typeof value !== 'string' || value.length === 0 || value.length > 80) throw new Error('invalid_amount');
  if (HEX.test(value)) return BigInt(value);
  if (DEC.test(value)) return BigInt(value);
  throw new Error('invalid_amount');
}

export function formatUnits(amount: bigint, decimals: number): string {
  if (!Number.isInteger(decimals) || decimals < 0 || decimals > 36) throw new Error('invalid_decimals');
  if (amount < 0n) throw new Error('negative_amount');
  const base = 10n ** BigInt(decimals);
  const whole = amount / base;
  const fraction = (amount % base).toString().padStart(decimals, '0').replace(/0+$/, '');
  return fraction ? `${whole}.${fraction}` : whole.toString();
}

export function parseUnits(value: string, decimals: number): bigint {
  if (!Number.isInteger(decimals) || decimals < 0 || decimals > 36) throw new Error('invalid_decimals');
  if (typeof value !== 'string' || !/^(0|[1-9][0-9]*)(\.[0-9]+)?$/.test(value)) throw new Error('invalid_decimal_string');
  const [whole, fraction = ''] = value.split('.');
  if (fraction.length > decimals) throw new Error('excess_precision');
  return BigInt(whole) * (10n ** BigInt(decimals)) + BigInt((fraction + '0'.repeat(decimals)).slice(0, decimals) || '0');
}

export function mulDiv(a: bigint, b: bigint, d: bigint): bigint {
  if (d === 0n) throw new Error('division_by_zero');
  return (a * b) / d;
}

export function minBig(a: bigint, b: bigint): bigint {
  return a < b ? a : b;
}

export function maxBig(a: bigint, b: bigint): bigint {
  return a > b ? a : b;
}
