import { createHash, randomBytes } from 'node:crypto';
import { normalizeAddress } from './assets';

export interface IsolatedTx {
  hash: string;
  from: string;
  to: string;
  data: string;
  value: bigint;
  nonce: number;
  chainId: number;
  status: 'pending' | 'confirmed' | 'reverted' | 'dropped' | 'replaced';
  gasUsed: bigint;
}

/** In-process chain used only by engineering tests. Never holds real funds. */
export class IsolatedChain {
  readonly chainId: number;
  private balances = new Map<string, bigint>();
  private nonces = new Map<string, number>();
  private pending = new Map<string, IsolatedTx>();
  private confirmed = new Map<string, IsolatedTx>();
  private block = 1;
  private reorged = false;

  constructor(chainId = 8453) {
    this.chainId = chainId;
  }

  credit(address: string, amount: bigint): void {
    const key = normalizeAddress(address);
    this.balances.set(key, (this.balances.get(key) ?? 0n) + amount);
  }

  balance(address: string): bigint {
    return this.balances.get(normalizeAddress(address)) ?? 0n;
  }

  nonce(address: string): number {
    return this.nonces.get(normalizeAddress(address)) ?? 0;
  }

  submit(tx: { from: string; to: string; data: string; value: bigint; nonce: number; chainId: number }): IsolatedTx {
    if (tx.chainId !== this.chainId) throw new Error('wrong_chain');
    const from = normalizeAddress(tx.from);
    if (tx.nonce !== this.nonce(from)) throw new Error('nonce_conflict');
    if (this.balance(from) < tx.value + 21_000n) throw new Error('insufficient_native_for_gas');
    const hash = '0x' + createHash('sha256').update(randomBytes(16)).update(from).update(String(tx.nonce)).digest('hex');
    const record: IsolatedTx = { hash, from, to: normalizeAddress(tx.to), data: tx.data, value: tx.value, nonce: tx.nonce, chainId: tx.chainId, status: 'pending', gasUsed: 0n };
    this.pending.set(hash, record);
    this.nonces.set(from, tx.nonce + 1);
    return record;
  }

  confirm(hash: string, opts?: { revert?: boolean; gasUsed?: bigint }): IsolatedTx {
    const tx = this.pending.get(hash);
    if (!tx) throw new Error('unknown_pending_tx');
    const gasUsed = opts?.gasUsed ?? 21_000n;
    if (opts?.revert) {
      tx.status = 'reverted';
      tx.gasUsed = gasUsed;
      this.balances.set(tx.from, this.balance(tx.from) - gasUsed);
    } else {
      tx.status = 'confirmed';
      tx.gasUsed = gasUsed;
      this.balances.set(tx.from, this.balance(tx.from) - tx.value - gasUsed);
      this.balances.set(tx.to, this.balance(tx.to) + tx.value);
    }
    this.pending.delete(hash);
    this.confirmed.set(hash, tx);
    this.block += 1;
    return tx;
  }

  drop(hash: string): IsolatedTx {
    const tx = this.pending.get(hash);
    if (!tx) throw new Error('unknown_pending_tx');
    tx.status = 'dropped';
    this.pending.delete(hash);
    this.nonces.set(tx.from, tx.nonce);
    return tx;
  }

  reorgLast(): void {
    this.reorged = true;
    this.block = Math.max(1, this.block - 1);
  }

  receipt(hash: string): IsolatedTx | undefined {
    return this.confirmed.get(hash) ?? this.pending.get(hash);
  }

  head(): { block: number; reorged: boolean } {
    return { block: this.block, reorged: this.reorged };
  }
}
