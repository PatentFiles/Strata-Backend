import { keccak_256 } from '@noble/hashes/sha3';
import { VERIFIED_ASSETS } from './assets';
import { parseUint } from './amounts';
import { activatedChains } from './chains';
import { jsonRpc } from './rpc';
import { classifyWhaleEvent, type WhaleEvent } from './strategies';

const TRANSFER_TOPIC = `0x${Buffer.from(keccak_256(new TextEncoder().encode('Transfer(address,address,uint256)'))).toString('hex')}`;
function lookbackBlocks(chainId: number): bigint {
  // Cover roughly five minutes of canonical blocks without exceeding public getLogs windows.
  return chainId === 8453 ? 300n : 25n;
}
const MIN_WETH = 50n * 10n ** 18n;
const MIN_USDC = 100_000n * 10n ** 6n;
const ZERO = '0x0000000000000000000000000000000000000000';

export interface WhaleObservation extends WhaleEvent {
  txHash: string;
  blockNumber: string;
  observedAt: number;
  source: string;
}

function topicAddress(topic: string | undefined): string | null {
  if (!topic || !/^0x[0-9a-fA-F]{64}$/.test(topic)) return null;
  return `0x${topic.slice(26).toLowerCase()}`;
}

export function isContractCode(code: string | null | undefined): boolean {
  if (typeof code !== 'string' || !/^0x[0-9a-fA-F]*$/.test(code)) return true;
  const normalized = code.toLowerCase();
  return normalized !== '0x' && normalized !== '0x0';
}

export function markRoundTrips<T extends { txHash: string; token: string; from: string; to: string }>(events: T[]): Array<T & { roundTrip: boolean }> {
  const pairs = new Set(events.map((event) => `${event.txHash}:${event.token}:${event.from}:${event.to}`));
  return events.map((event) => ({
    ...event,
    roundTrip: pairs.has(`${event.txHash}:${event.token}:${event.to}:${event.from}`),
  }));
}

async function contractFlags(chainId: number, addresses: string[], now: number): Promise<Map<string, boolean>> {
  const flags = new Map<string, boolean>();
  await Promise.all(addresses.slice(0,16).map(async address=>{
    if (address === ZERO) {
      flags.set(address, true);
      return;
    }
    const code = await jsonRpc<string>(chainId, 'eth_getCode', [address, 'latest'], { now, maxAgeMs: 60_000, timeoutMs: 2000 });
    flags.set(address, !code.ok || isContractCode(code.value));
  }));
  for(const a of addresses)if(!flags.has(a))flags.set(a,true);
  return flags;
}

export async function collectWhaleEvents(now = Date.now()): Promise<{ events: WhaleObservation[]; missing: string[] }> {
  const events: WhaleObservation[] = [];
  const missing: string[] = [];
  for (const chain of activatedChains()) {
    const latest = await jsonRpc<string>(chain.chainId, 'eth_blockNumber', [], { now, maxAgeMs: 4000 });
    if (!latest.ok || !latest.value) {
      missing.push(`whales:${chain.chainId}`);
      continue;
    }
    const head = parseUint(latest.value);
    const lookback = lookbackBlocks(chain.chainId);
    const from = head > lookback ? head - lookback : 0n;
    const tokens = VERIFIED_ASSETS.filter((asset) => asset.chainId === chain.chainId && asset.address && (asset.symbol === 'WETH' || asset.symbol === 'USDC'));
    const pending: Array<Omit<WhaleObservation, keyof WhaleEvent> & Omit<WhaleEvent, 'kind'> & { labeledExchange: false; sameOwner: boolean }> = [];
    for (const token of tokens) {
      const logs = await jsonRpc<Array<{ address?: string; topics?: string[]; data?: string; transactionHash?: string; blockNumber?: string }>>(
        chain.chainId,
        'eth_getLogs',
        [{
          fromBlock: `0x${from.toString(16)}`,
          toBlock: `0x${head.toString(16)}`,
          address: token.address,
          topics: [TRANSFER_TOPIC],
        }],
        { now, maxAgeMs: 8000, timeoutMs: 10_000 },
      );
      if (!logs.ok || !Array.isArray(logs.value)) {
        missing.push(`whales:${chain.chainId}:${token.symbol}`);
        continue;
      }
      const floor = token.symbol === 'USDC' ? MIN_USDC : MIN_WETH;
      for (const log of logs.value) {
        try {
          const amount = log.data ? parseUint(log.data) : 0n;
          if (amount < floor || pending.length>=100 || !log.transactionHash || !/^0x[0-9a-f]{64}$/i.test(log.transactionHash) || log.address?.toLowerCase()!==token.address || (log as {removed?:boolean}).removed) continue;
          const fromAddr = topicAddress(log.topics?.[1]);
          const toAddr = topicAddress(log.topics?.[2]);
          if (!fromAddr || !toAddr) continue;
          pending.push({
            chainId: chain.chainId,
            token: token.address!,
            from: fromAddr,
            to: toAddr,
            amount,
            labeledExchange: false,
            sameOwner: fromAddr === toAddr,
            txHash: typeof log.transactionHash === 'string' ? log.transactionHash : '',
            blockNumber: log.blockNumber ? parseUint(log.blockNumber).toString() : head.toString(),
            observedAt: now,
            source: 'public-rpc',
          });
        } catch {
          // Drop malformed logs. Missing evidence is not fabricated.
        }
      }
    }
    const unique = [...new Set(pending.flatMap((event) => [event.from, event.to]))];
    const flags = await contractFlags(chain.chainId, unique, now);
    const classified = markRoundTrips(pending).map((event) => {
      const contractInvolved = Boolean(flags.get(event.from) || flags.get(event.to));
      return {
        // A transfer between two ordinary wallets is not evidence of a purchase.
        ...classifyWhaleEvent({ ...event, contractInvolved: contractInvolved || undefined }),
        txHash: event.txHash,
        blockNumber: event.blockNumber,
        observedAt: event.observedAt,
        source: event.source,
      };
    });
    events.push(...classified);
  }
  return { events: events.slice(0, 50), missing };
}
