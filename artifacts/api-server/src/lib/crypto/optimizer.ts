import { minBig } from './amounts';

export interface AllocationInput {
  walletNativeWei: bigint;
  pendingWei: bigint;
  reservedWei: bigint;
  gasReserveWei: bigint;
  ownerCapWei: bigint;
  strategyWeightsBps: Record<string, number>;
}

export interface AllocationPlan {
  availableWei: bigint;
  reservedWei: bigint;
  strategyWei: Record<string, bigint>;
}

export function availableCapital(input: AllocationInput): bigint {
  const locked = input.pendingWei + input.reservedWei + input.gasReserveWei;
  const free = input.walletNativeWei > locked ? input.walletNativeWei - locked : 0n;
  return minBig(free, input.ownerCapWei);
}

export function allocateStrategies(input: AllocationInput): AllocationPlan {
  const available = availableCapital(input);
  const entries = Object.entries(input.strategyWeightsBps);
  const total = entries.reduce((sum, [, weight]) => sum + weight, 0);
  if (total <= 0) return { availableWei: available, reservedWei: input.reservedWei, strategyWei: {} };
  const strategyWei: Record<string, bigint> = {};
  let assigned = 0n;
  entries.forEach(([id, weight], index) => {
    const share = index === entries.length - 1 ? available - assigned : (available * BigInt(weight)) / BigInt(total);
    strategyWei[id] = share;
    assigned += share;
  });
  return { availableWei: available, reservedWei: input.reservedWei, strategyWei };
}

export function volatilityTargetSize(available: bigint, realizedVolBps: number, targetVolBps: number): bigint {
  if (realizedVolBps <= 0) return 0n;
  const sized = (available * BigInt(targetVolBps)) / BigInt(realizedVolBps);
  return minBig(sized, available / 4n);
}
