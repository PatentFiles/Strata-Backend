import { normalizeAddress } from './assets';
import { chainById } from './chains';

/** Official Uniswap v3 SwapRouter02 deployments from Uniswap documentation. */
export const APPROVED_ROUTERS: Record<number, string> = {
  1: '0x68b3465833fb72a70ecdf485e0e4c7bd8665fc45',
  8453: '0x2626664c2603336e57b271c5c0b26f421741e481',
};

export const APPROVED_QUOTERS: Record<number, string> = {
  1: '0x61ffe014ba17989e743c5f6cb21bf9697530b21e',
  8453: '0x3d4e44eb1374240ce5f1b871ab261cd16335b76a',
};

const SWAP_SELECTORS = new Set([
  '0x414bf389', // exactInputSingle
  '0xc04b8d59', // exactInput
  '0xdb3e2198', // exactOutputSingle
  '0xf28c0498', // exactOutput
  '0x04e45aaf', // exactInputSingle SwapRouter02
  '0xb858183f', // exactInput SwapRouter02
]);

export interface UnsignedTx {
  chainId: number;
  to: string;
  data: string;
  value: string;
  from: string;
}

export function validateCalldata(tx: UnsignedTx, policy: {
  owner: string;
  allowedChainIds: number[];
  maxValueWei: bigint;
}): { ok: true } | { ok: false; reason: string } {
  if (!chainById(tx.chainId) || !policy.allowedChainIds.includes(tx.chainId)) return { ok: false, reason: 'chain_not_allowed' };
  if (normalizeAddress(tx.from) !== normalizeAddress(policy.owner)) return { ok: false, reason: 'sender_mismatch' };
  const router = APPROVED_ROUTERS[tx.chainId];
  if (!router || normalizeAddress(tx.to) !== router) return { ok: false, reason: 'unauthorized_recipient_or_contract' };
  if (typeof tx.data !== 'string' || !/^0x[0-9a-fA-F]*$/.test(tx.data) || tx.data.length < 10) return { ok: false, reason: 'malformed_calldata' };
  const selector = tx.data.slice(0, 10).toLowerCase();
  if (!SWAP_SELECTORS.has(selector)) return { ok: false, reason: 'unauthorized_method' };
  let value: bigint;
  try { value = BigInt(tx.value); } catch { return { ok: false, reason: 'invalid_value' }; }
  if (value < 0n || value > policy.maxValueWei) return { ok: false, reason: 'value_exceeds_permission' };
  if (selector === '0x095ea7b3') return { ok: false, reason: 'unlimited_or_approval_forbidden' };
  return { ok: true };
}

export function rejectUntrustedApiCalldata(tx: UnsignedTx, policy: Parameters<typeof validateCalldata>[1]) {
  return validateCalldata(tx, policy);
}
