import { createHash, randomBytes } from 'node:crypto';
import { normalizeAddress } from './assets';
import { activatedChains } from './chains';
import { CRYPTO_STRATEGY_IDS, liveCryptoExecutionEnabled, type CryptoOwnerControl, type CryptoStrategyId } from './identities';
import { IsolatedChain } from './isolatedChain';
import { allocateStrategies } from './optimizer';
import { validateCalldata, type UnsignedTx } from './routing';
import { assertSiweBinding, buildSiweMessage, parseSiweMessage, recoverSiweAddress, type SiweFields } from './siwe';

export type ControlState = 'DISARMED' | 'ARMED' | 'STARTED' | 'STOPPED' | 'KILLED';
export type IntentState = 'DECIDED' | 'QUOTED' | 'SIMULATED' | 'RESERVED' | 'AUTHORIZED' | 'SIGNED' | 'SUBMITTED' | 'PENDING' | 'CONFIRMED' | 'REVERTED' | 'FAILED' | 'DROPPED' | 'REORGED';

export interface WalletBinding {
  ownerUserId: string;
  address: string;
  chainId: number;
  verifiedAt: number;
  kind: string;
}

export interface PermissionGrant {
  id: string;
  ownerUserId: string;
  address: string;
  chainIds: number[];
  tokens: string[];
  routers: string[];
  methods: string[];
  maxValueWei: bigint;
  maxExposureWei: bigint;
  maxGasWei: bigint;
  expiresAt: number;
  revokedAt: number | null;
}

export interface Reservation {
  id: string;
  ownerUserId: string;
  strategyId: CryptoStrategyId;
  amountWei: bigint;
  released: boolean;
}

export interface TxIntent {
  id: string;
  ownerUserId: string;
  strategyId: CryptoStrategyId;
  chainId: number;
  state: IntentState;
  tx: UnsignedTx | null;
  hash: string | null;
  isolated: boolean;
  reason: string | null;
}

interface Challenge {
  ownerUserId: string;
  nonce: string;
  domain: string;
  uri: string;
  chainId: number;
  address: string;
  expiresAt: number;
  used: boolean;
  message: string;
}

interface OwnerRecord {
  control: ControlState;
  wallets: WalletBinding[];
  permissions: PermissionGrant[];
  reservations: Reservation[];
  intents: TxIntent[];
  allocatedCapWei: bigint;
}

const owners = new Map<string, OwnerRecord>();
const challenges = new Map<string, Challenge>();

function record(owner: string): OwnerRecord {
  const existing = owners.get(owner);
  if (existing) return existing;
  const created: OwnerRecord = { control: 'DISARMED', wallets: [], permissions: [], reservations: [], intents: [], allocatedCapWei: 0n };
  owners.set(owner, created);
  return created;
}

export function resetCryptoEngine(): void {
  owners.clear();
  challenges.clear();
}

export function hydrateOwner(ownerUserId: string, data: {
  control?: ControlState;
  wallets?: WalletBinding[];
  permissions?: PermissionGrant[];
  reservations?: Reservation[];
  intents?: TxIntent[];
  allocatedCapWei?: bigint;
}): void {
  const owner = record(ownerUserId);
  if (data.wallets) {
    for (const wallet of data.wallets) {
      if (!owner.wallets.some((entry) => entry.address === wallet.address && entry.chainId === wallet.chainId)) {
        owner.wallets.push({ ...wallet, address: normalizeAddress(wallet.address) });
      }
    }
  }
  if (data.permissions) {
    for (const grant of data.permissions) {
      if (!owner.permissions.some((entry) => entry.id === grant.id)) owner.permissions.push(grant);
    }
  }
  if (data.reservations) {
    for (const reservation of data.reservations) {
      if (!owner.reservations.some((entry) => entry.id === reservation.id)) owner.reservations.push(reservation);
    }
  }
  if (data.intents) {
    for (const intent of data.intents) {
      if (!owner.intents.some((entry) => entry.id === intent.id)) owner.intents.push(intent);
    }
  }
  if (data.allocatedCapWei !== undefined && owner.allocatedCapWei === 0n) owner.allocatedCapWei = data.allocatedCapWei;
  if (data.control && owner.control === 'DISARMED' && data.control !== 'DISARMED') owner.control = data.control;
}

export function issueChallenge(input: { ownerUserId: string; address: string; chainId: number; domain: string; uri: string; now?: number }): { message: string; nonce: string; expiresAt: number } {
  const now = input.now ?? Date.now();
  const nonce = randomBytes(16).toString('hex');
  const address = input.address;
  const fields: SiweFields = {
    domain: input.domain,
    address,
    statement: 'Sign in to Strata cryptocurrency. This proves wallet ownership and does not authorize spending.',
    uri: input.uri,
    version: '1',
    chainId: input.chainId,
    nonce,
    issuedAt: new Date(now).toISOString(),
    expirationTime: new Date(now + 5 * 60_000).toISOString(),
  };
  const message = buildSiweMessage(fields);
  challenges.set(nonce, { ownerUserId: input.ownerUserId, nonce, domain: input.domain, uri: input.uri, chainId: input.chainId, address: normalizeAddress(address), expiresAt: now + 5 * 60_000, used: false, message });
  return { message, nonce, expiresAt: now + 5 * 60_000 };
}

export async function verifyChallenge(input: { ownerUserId: string; message: string; signature: string; now?: number }): Promise<WalletBinding> {
  const now = input.now ?? Date.now();
  const fields = parseSiweMessage(input.message);
  const challenge = challenges.get(fields.nonce);
  if (!challenge || challenge.ownerUserId !== input.ownerUserId) throw new Error('unknown_challenge');
  if (challenge.used) throw new Error('nonce_replay');
  if (now > challenge.expiresAt) throw new Error('challenge_expired');
  if (challenge.message !== input.message) throw new Error('message_mismatch');
  assertSiweBinding(fields, { domain: challenge.domain, uri: challenge.uri, nonce: challenge.nonce, address: challenge.address, chainId: challenge.chainId, now });
  const recovered = await recoverSiweAddress(input.message, input.signature);
  if (recovered !== challenge.address) throw new Error('signature_mismatch');
  challenge.used = true;
  const binding: WalletBinding = { ownerUserId: input.ownerUserId, address: recovered, chainId: fields.chainId, verifiedAt: now, kind: 'siwe' };
  const owner = record(input.ownerUserId);
  owner.wallets = owner.wallets.filter((wallet) => wallet.address !== recovered).concat(binding);
  return binding;
}

export function grantPermission(input: Omit<PermissionGrant, 'id' | 'revokedAt'>): PermissionGrant {
  if (input.expiresAt <= Date.now()) throw new Error('permission_already_expired');
  if (input.maxValueWei <= 0n) throw new Error('permission_value_required');
  const grant: PermissionGrant = { ...input, id: randomBytes(12).toString('hex'), revokedAt: null, address: normalizeAddress(input.address) };
  record(input.ownerUserId).permissions.push(grant);
  return grant;
}

export function revokePermission(ownerUserId: string, permissionId: string, now = Date.now()): PermissionGrant {
  const grant = record(ownerUserId).permissions.find((entry) => entry.id === permissionId);
  if (!grant) throw new Error('permission_not_found');
  grant.revokedAt = now;
  return grant;
}

export function activePermission(ownerUserId: string, now = Date.now()): PermissionGrant | null {
  return record(ownerUserId).permissions.find((grant) => grant.revokedAt === null && grant.expiresAt > now) ?? null;
}

export function reserveCapital(ownerUserId: string, strategyId: CryptoStrategyId, amountWei: bigint, availableWei: bigint): Reservation {
  const owner = record(ownerUserId);
  const reserved = owner.reservations.filter((entry) => !entry.released).reduce((sum, entry) => sum + entry.amountWei, 0n);
  if (amountWei <= 0n || reserved + amountWei > availableWei) throw new Error('insufficient_unreserved_capital');
  const reservation: Reservation = { id: randomBytes(8).toString('hex'), ownerUserId, strategyId, amountWei, released: false };
  owner.reservations.push(reservation);
  return reservation;
}

export function applyControl(ownerUserId: string, action: CryptoOwnerControl, readiness: { walletVerified: boolean; permissionActive: boolean; capitalAvailable: boolean; gasAvailable: boolean }): { control: ControlState; liveExecution: boolean; note: string } {
  const owner = record(ownerUserId);
  if (action === 'KILL') {
    owner.control = 'KILLED';
    return { control: owner.control, liveExecution: false, note: 'KILL blocks new cryptocurrency execution. Submitted chain transactions may already be irreversible.' };
  }
  if (owner.control === 'KILLED' && action !== 'DISARM') throw new Error('killed_requires_explicit_disarm_then_rearm');
  if (action === 'DISARM') {
    owner.control = 'DISARMED';
    return { control: owner.control, liveExecution: false, note: 'Cryptocurrency execution is disarmed independently of Kalshi.' };
  }
  if (action === 'STOP') {
    if (owner.control === 'STARTED' || owner.control === 'ARMED') owner.control = 'STOPPED';
    return { control: owner.control, liveExecution: false, note: 'STOP prevents new trading transactions. Pending chain transactions continue to reconcile.' };
  }
  if (action === 'ARM') {
    if (!readiness.walletVerified) throw new Error('wallet_ownership_required');
    if (!readiness.permissionActive) throw new Error('scoped_permission_required');
    if (!readiness.capitalAvailable) throw new Error('allocated_capital_required');
    if (!readiness.gasAvailable) throw new Error('gas_unavailable');
    owner.control = 'ARMED';
    return { control: owner.control, liveExecution: false, note: 'ARM verifies readiness only. Live execution remains disabled without separate authorization.' };
  }
  if (action === 'START') {
    if (owner.control !== 'ARMED' && owner.control !== 'STOPPED') throw new Error('arm_required');
    owner.control = 'STARTED';
    const live = liveCryptoExecutionEnabled();
    return { control: owner.control, liveExecution: live, note: live ? 'Owner START recorded with live execution switch enabled.' : 'START recorded. Autonomous live execution remains disabled pending separate owner authorization.' };
  }
  throw new Error('unknown_control');
}

export function createIntent(ownerUserId: string, strategyId: CryptoStrategyId, chainId: number): TxIntent {
  const owner = record(ownerUserId);
  if (owner.control === 'KILLED' || owner.control === 'DISARMED' || owner.control === 'STOPPED') throw new Error('execution_not_armed');
  const id = createHash('sha256').update(`${ownerUserId}:${strategyId}:${chainId}:${randomBytes(8).toString('hex')}`).digest('hex');
  const intent: TxIntent = { id, ownerUserId, strategyId, chainId, state: 'DECIDED', tx: null, hash: null, isolated: true, reason: null };
  owner.intents.push(intent);
  return intent;
}

export function advanceIsolatedLifecycle(input: {
  ownerUserId: string;
  intentId: string;
  tx: UnsignedTx;
  chain: IsolatedChain;
  permission: PermissionGrant;
}): TxIntent {
  const owner = record(input.ownerUserId);
  const intent = owner.intents.find((entry) => entry.id === input.intentId);
  if (!intent) throw new Error('intent_not_found');
  if (intent.hash) throw new Error('duplicate_submission_refused');
  const validated = validateCalldata(input.tx, { owner: input.permission.address, allowedChainIds: input.permission.chainIds, maxValueWei: input.permission.maxValueWei });
  if (!validated.ok) {
    intent.state = 'FAILED';
    intent.reason = validated.reason;
    throw new Error(validated.reason);
  }
  intent.tx = input.tx;
  intent.state = 'SIMULATED';
  intent.state = 'AUTHORIZED';
  const submitted = input.chain.submit({ from: input.tx.from, to: input.tx.to, data: input.tx.data, value: BigInt(input.tx.value), nonce: input.chain.nonce(input.tx.from), chainId: input.tx.chainId });
  intent.hash = submitted.hash;
  intent.state = 'PENDING';
  const confirmed = input.chain.confirm(submitted.hash);
  intent.state = confirmed.status === 'confirmed' ? 'CONFIRMED' : 'REVERTED';
  return intent;
}

export function ownerSnapshot(ownerUserId: string) {
  const owner = record(ownerUserId);
  const reserved = owner.reservations.filter((entry) => !entry.released).reduce((sum, entry) => sum + entry.amountWei, 0n);
  return {
    control: owner.control,
    liveExecutionEnabled: liveCryptoExecutionEnabled(),
    wallets: owner.wallets,
    permissions: owner.permissions.map((grant) => ({ ...grant, maxValueWei: grant.maxValueWei.toString(), maxExposureWei: grant.maxExposureWei.toString(), maxGasWei: grant.maxGasWei.toString() })),
    reservations: owner.reservations.map((entry) => ({ ...entry, amountWei: entry.amountWei.toString() })),
    reservedWei: reserved.toString(),
    allocatedCapWei: owner.allocatedCapWei.toString(),
    intents: owner.intents,
    strategies: Object.values(CRYPTO_STRATEGY_IDS),
    networks: activatedChains().map((chain) => ({ chainId: chain.chainId, name: chain.name, activated: chain.activated })),
  };
}

export function setAllocatedCap(ownerUserId: string, capWei: bigint): void {
  if (capWei < 0n) throw new Error('invalid_cap');
  record(ownerUserId).allocatedCapWei = capWei;
}

export function planAllocation(ownerUserId: string, walletNativeWei: bigint, pendingWei: bigint, gasReserveWei: bigint) {
  const owner = record(ownerUserId);
  const reserved = owner.reservations.filter((entry) => !entry.released).reduce((sum, entry) => sum + entry.amountWei, 0n);
  return allocateStrategies({
    walletNativeWei,
    pendingWei,
    reservedWei: reserved,
    gasReserveWei,
    ownerCapWei: owner.allocatedCapWei,
    strategyWeightsBps: {
      [CRYPTO_STRATEGY_IDS.smartSwing]: 4000,
      [CRYPTO_STRATEGY_IDS.whaleTracker]: 2000,
      [CRYPTO_STRATEGY_IDS.socialMomentum]: 1500,
      [CRYPTO_STRATEGY_IDS.arbitrage]: 2500,
    },
  });
}

export function refuseLiveSubmission(): never {
  throw new Error('live_crypto_execution_disabled');
}
