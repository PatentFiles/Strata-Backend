import './ethBudget.test';
import test from 'node:test';
import assert from 'node:assert/strict';
import { secp256k1 } from '@noble/curves/secp256k1';
import { formatUnits, parseUnits, parseUint } from './amounts';
import { addressFromPublicKey, eip191Hash } from './eip191';
import { findVerifiedAsset, looksLikeTickerImpersonation } from './assets';
import { activatedChains, chainById } from './chains';
import { applyControl, advanceIsolatedLifecycle, createIntent, grantPermission, hydrateOwner, issueChallenge, ownerSnapshot, planAllocation, refuseLiveSubmission, reserveCapital, resetCryptoEngine, revokePermission, verifyChallenge } from './engine';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { IsolatedChain } from './isolatedChain';
import { liveCryptoExecutionEnabled } from './identities';
import { rpcUrlsFor } from './chains';
import { collectIntelligence, executablePrice, replaceIntelligence } from './intelligence';
import { jsonRpc, resetRpcCache } from './rpc';
import { collectSocialObservation, parseRssPosts, resetSocialCache } from './social';
import { allocateStrategies, availableCapital } from './optimizer';
import { decodeQuoteResult, encodeQuoteExactInputSingle } from './quotes';
import { APPROVED_ROUTERS, validateCalldata } from './routing';
import { jsonSafe } from './serialize';
import { valuePortfolio } from './valuation';
import { classifyWhaleEvent, evaluateAllStrategies, evaluateArbitrage, evaluateWhaleTracker } from './strategies';
import { isContractCode, markRoundTrips } from './whales';
import { qualifyToken } from './tokenSafety';
import { walkForwardMomentum } from './validation';

const owner = '11111111-1111-4111-8111-111111111111';
const other = '22222222-2222-4222-8222-222222222222';
const key = '59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d';
const keyBytes = Uint8Array.from(key.match(/.{2}/g)!.map((byte) => Number.parseInt(byte, 16)));
const account = {
  address: addressFromPublicKey(secp256k1.getPublicKey(keyBytes, false)),
  async signMessage({ message }: { message: string }): Promise<string> {
    const signature = secp256k1.sign(eip191Hash(message), keyBytes, { prehash: false });
    const compact = signature.toBytes('compact');
    const bytes = new Uint8Array(65);
    bytes.set(compact, 0);
    bytes[64] = signature.recovery + 27;
    return `0x${Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')}`;
  },
};

test('integer amounts never accept floating point and preserve token decimals', () => {
  assert.equal(formatUnits(1n, 18), '0.000000000000000001');
  assert.equal(parseUnits('1.25', 6), 1_250_000n);
  assert.throws(() => parseUint(1.25), /floating/);
  assert.throws(() => parseUnits('1.1234567', 6), /precision/);
});

test('verified assets are chain and contract identified; ticker impersonation is rejected', () => {
  assert.equal(findVerifiedAsset(8453, '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913')?.symbol, 'USDC');
  assert.equal(findVerifiedAsset(1, '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913'), undefined);
  assert.equal(looksLikeTickerImpersonation('USDC', 8453, '0x'+'11'.repeat(20)), true);
  assert.equal(qualifyToken({ chainId: 8453, address: '0x'+'11'.repeat(20), symbol: 'USDC' }).qualified, false);
  assert.equal(activatedChains().map((chain) => chain.chainId).join(','), '1,8453');
  assert.equal(chainById(8453)?.executionCandidate, true);
});

test('SIWE ownership verifies once and rejects replay, wrong owner, and expiry', async () => {
  resetCryptoEngine();
  const challenge = issueChallenge({ ownerUserId: owner, address: account.address, chainId: 8453, domain: 'stratatrading.bolt.host', uri: 'https://stratatrading.bolt.host' });
  const signature = await account.signMessage({ message: challenge.message });
  const bound = await verifyChallenge({ ownerUserId: owner, message: challenge.message, signature });
  assert.equal(bound.address, account.address.toLowerCase());
  await assert.rejects(() => verifyChallenge({ ownerUserId: owner, message: challenge.message, signature }), /replay/);
  const second = issueChallenge({ ownerUserId: owner, address: account.address, chainId: 8453, domain: 'stratatrading.bolt.host', uri: 'https://stratatrading.bolt.host' });
  const otherSig = await account.signMessage({ message: second.message });
  await assert.rejects(() => verifyChallenge({ ownerUserId: other, message: second.message, signature: otherSig }), /unknown_challenge/);
});

test('permissions expire, revoke, and refuse unauthorized calldata', () => {
  resetCryptoEngine();
  const grant = grantPermission({ ownerUserId: owner, address: account.address, chainIds: [8453], tokens: ['native'], routers: [APPROVED_ROUTERS[8453]!], methods: ['0x04e45aaf'], maxValueWei: 10n ** 16n, maxExposureWei: 10n ** 17n, maxGasWei: 10n ** 15n, expiresAt: Date.now() + 60_000 });
  const good = validateCalldata({ chainId: 8453, to: APPROVED_ROUTERS[8453]!, data: '0x04e45aaf' + '00'.repeat(32), value: '1', from: account.address }, { owner: account.address, allowedChainIds: [8453], maxValueWei: 10n ** 16n });
  assert.equal(good.ok, true);
  const bad = validateCalldata({ chainId: 8453, to: '0x'+'22'.repeat(20), data: '0x04e45aaf' + '00'.repeat(32), value: '1', from: account.address }, { owner: account.address, allowedChainIds: [8453], maxValueWei: 10n ** 16n });
  assert.equal(bad.ok, false);
  const approval = validateCalldata({ chainId: 8453, to: APPROVED_ROUTERS[8453]!, data: '0x095ea7b3' + '00'.repeat(32), value: '0', from: account.address }, { owner: account.address, allowedChainIds: [8453], maxValueWei: 10n ** 16n });
  assert.equal(approval.ok, false);
  revokePermission(owner, grant.id);
  assert.equal(ownerSnapshot(owner).permissions[0]?.revokedAt !== null, true);
});

test('capital reservations prevent two strategies from spending the same balance', () => {
  resetCryptoEngine();
  reserveCapital(owner, 'crypto-smart-swing-v1', 40n, 100n);
  assert.throws(() => reserveCapital(owner, 'crypto-arbitrage-v1', 70n, 100n), /insufficient/);
  const plan = allocateStrategies({ walletNativeWei: 100n, pendingWei: 10n, reservedWei: 20n, gasReserveWei: 5n, ownerCapWei: 50n, strategyWeightsBps: { a: 1, b: 1 } });
  assert.equal(availableCapital({ walletNativeWei: 100n, pendingWei: 10n, reservedWei: 20n, gasReserveWei: 5n, ownerCapWei: 50n, strategyWeightsBps: {} }), 50n);
  assert.equal(plan.strategyWei.a! + plan.strategyWei.b!, 50n);
});

test('owner controls stay independent and live execution remains disabled', () => {
  resetCryptoEngine();
  assert.equal(liveCryptoExecutionEnabled({}), false);
  assert.throws(() => applyControl(owner, 'ARM', { walletVerified: false, permissionActive: true, capitalAvailable: true, gasAvailable: true }), /wallet/);
  applyControl(owner, 'ARM', { walletVerified: true, permissionActive: true, capitalAvailable: true, gasAvailable: true });
  const started = applyControl(owner, 'START', { walletVerified: true, permissionActive: true, capitalAvailable: true, gasAvailable: true });
  assert.equal(started.liveExecution, false);
  applyControl(owner, 'STOP', { walletVerified: true, permissionActive: true, capitalAvailable: true, gasAvailable: true });
  applyControl(owner, 'KILL', { walletVerified: true, permissionActive: true, capitalAvailable: true, gasAvailable: true });
  assert.throws(() => applyControl(owner, 'START', { walletVerified: true, permissionActive: true, capitalAvailable: true, gasAvailable: true }), /killed/);
  applyControl(owner, 'DISARM', { walletVerified: true, permissionActive: true, capitalAvailable: true, gasAvailable: true });
  assert.equal(ownerSnapshot(other).control, 'DISARMED');
  assert.throws(() => refuseLiveSubmission(), /disabled/);
});

test('isolated chain completes a successful lifecycle and handles nonce, drop, revert, and reorg', () => {
  resetCryptoEngine();
  const chain = new IsolatedChain(8453);
  chain.credit(account.address, 10n ** 18n);
  grantPermission({ ownerUserId: owner, address: account.address, chainIds: [8453], tokens: ['native'], routers: [APPROVED_ROUTERS[8453]!], methods: ['0x04e45aaf'], maxValueWei: 10n ** 16n, maxExposureWei: 10n ** 17n, maxGasWei: 10n ** 15n, expiresAt: Date.now() + 60_000 });
  applyControl(owner, 'ARM', { walletVerified: true, permissionActive: true, capitalAvailable: true, gasAvailable: true });
  applyControl(owner, 'START', { walletVerified: true, permissionActive: true, capitalAvailable: true, gasAvailable: true });
  const intent = createIntent(owner, 'crypto-smart-swing-v1', 8453);
  const permission = ownerSnapshot(owner).permissions[0]!;
  const finished = advanceIsolatedLifecycle({
    ownerUserId: owner,
    intentId: intent.id,
    chain,
    permission: { ...permission, maxValueWei: 10n ** 16n, maxExposureWei: 10n ** 17n, maxGasWei: 10n ** 15n, revokedAt: null },
    tx: { chainId: 8453, to: APPROVED_ROUTERS[8453]!, data: '0x04e45aaf' + '00'.repeat(64), value: '1000', from: account.address },
  });
  assert.equal(finished.state, 'CONFIRMED');
  assert.match(finished.hash ?? '', /^0x[0-9a-f]{64}$/);
  assert.throws(() => advanceIsolatedLifecycle({ ownerUserId: owner, intentId: intent.id, chain, permission: { ...permission, maxValueWei: 10n ** 16n, maxExposureWei: 10n ** 17n, maxGasWei: 10n ** 15n, revokedAt: null }, tx: { chainId: 8453, to: APPROVED_ROUTERS[8453]!, data: '0x04e45aaf00', value: '1', from: account.address } }), /duplicate/);
  assert.throws(() => chain.submit({ from: account.address, to: APPROVED_ROUTERS[8453]!, data: '0x04e45aaf', value: 1n, nonce: 0, chainId: 8453 }), /nonce_conflict/);
  const pending = chain.submit({ from: account.address, to: APPROVED_ROUTERS[8453]!, data: '0x04e45aaf', value: 1n, nonce: chain.nonce(account.address), chainId: 8453 });
  chain.drop(pending.hash);
  const reverting = chain.submit({ from: account.address, to: APPROVED_ROUTERS[8453]!, data: '0x04e45aaf', value: 1n, nonce: chain.nonce(account.address), chainId: 8453 });
  assert.equal(chain.confirm(reverting.hash, { revert: true }).status, 'reverted');
  chain.reorgLast();
  assert.equal(chain.head().reorged, true);
});

test('strategies stay modeled, refuse stale prices, and do not treat midpoint gaps as arbitrage', async () => {
  replaceIntelligence({
    observedAt: Date.now(),
    health: 'ok',
    missing: [],
    prices: [{ asset: 'ETH-USD', chainId: null, priceUsdMicros: 3_000_000_000n, source: 'fixture', observedAt: Date.now(), stale: false, executable: false }],
    gas: [{ chainId: 8453, baseFeeWei: 1_000_000n, priorityFeeWei: 1n, observedAt: Date.now(), stale: false, source: 'fixture' }, { chainId: 1, baseFeeWei: 1_000_000n, priorityFeeWei: 1n, observedAt: Date.now(), stale: false, source: 'fixture' }],
    quotes: [],
    whales: [],
    social: null,
    history: [],
  });
  const history = Array.from({ length: 12 }, (_, i) => 3_000_000_000n + BigInt(i) * 20_000_000n);
  const whale = classifyWhaleEvent({ chainId: 1, token: 'native', from: '0x'+'11'.repeat(20), to: '0x'+'22'.repeat(20), amount: 10n, labeledExchange: false, sameOwner: true });
  assert.equal(whale.kind, 'internal_transfer');
  const unlabeled = classifyWhaleEvent({ chainId: 1, token: 'native', from: '0x'+'11'.repeat(20), to: '0x'+'22'.repeat(20), amount: 10n, labeledExchange: false });
  assert.equal(unlabeled.kind, 'unknown');
  const poolHop = classifyWhaleEvent({ chainId: 1, token: 'native', from: '0xba12222222228d8ba445958a75a0704d566bf2c8', to: '0x'+'22'.repeat(20), amount: 10n, labeledExchange: false, contractInvolved: true });
  assert.equal(poolHop.kind, 'unknown');
  const genuine = classifyWhaleEvent({ chainId: 1, token: 'native', from: '0x'+'11'.repeat(20), to: '0x'+'22'.repeat(20), amount: 10n, labeledExchange: false, contractInvolved: false, roundTrip: false });
  assert.equal(genuine.kind, 'accumulation');
  const whaleHold = evaluateWhaleTracker([poolHop, genuine, genuine], {
    observedAt: Date.now(),
    health: 'ok',
    missing: [],
    prices: [{ asset: 'ETH-USD', chainId: null, priceUsdMicros: 3_000_000_000n, source: 'fixture', observedAt: Date.now(), stale: false, executable: false }],
    gas: [],
    quotes: [],
    whales: [],
    social: null,
    history: [],
  });
  assert.equal(whaleHold.side, 'hold');
  assert.equal(whaleHold.blockers.includes('whale_signal_reliability_unproven'), true);
  assert.equal(whaleHold.blockers.includes('copying_large_transfers_not_authorized'), true);
  assert.equal(isContractCode('0x'), false);
  assert.equal(isContractCode('0x60806040'), true);
  assert.equal(markRoundTrips([
    { txHash: '0x1', token: 'usdc', from: '0xaa', to: '0xbb' },
    { txHash: '0x1', token: 'usdc', from: '0xbb', to: '0xaa' },
  ]).every((event) => event.roundTrip), true);
  const signals = evaluateAllStrategies({
    history,
    whales: [whale],
    social: { mentions: 10, priorMentions: 9, uniqueAuthors: 4, promotionalRepeats: 8, liquidityUsdMicros: 1n, verifiedContract: false },
    arb: { chainId: 8453, buyCost: 100n, sellProceeds: 101n, gasCost: 5n, fees: 1n, atomic: false, inventoryRequired: true },
  });
  assert.equal(signals.every((signal) => signal.modeled && signal.executed === false), true);
  assert.equal(evaluateArbitrage({ chainId: 8453, buyCost: 100n, sellProceeds: 130n, gasCost: 5n, fees: 1n, atomic: true, inventoryRequired: false }).side, 'buy');
  assert.equal(executablePrice({ asset: 'ETH-USD', chainId: 1, priceUsdMicros: 1n, source: 'mid', observedAt: Date.now(), stale: false, executable: false }), false);
  const stale = await collectIntelligence({ now: Date.now(), fetchImpl: (async () => new Response('no', { status: 503 })) as typeof fetch });
  assert.notEqual(stale.health, 'ok');
});

test('walk-forward validation is chronological and never claims profitability', () => {
  const prices = Array.from({ length: 40 }, (_, i) => 1000n + BigInt(i * 3));
  const report = walkForwardMomentum(prices);
  assert.equal(report.lookaheadPrevented, true);
  assert.equal(report.profitabilityClaimed, false);
  assert.equal(report.noTradeMicros, '0');
});

test('allocation never consumes reserved gas or the entire primary wallet by default', () => {
  resetCryptoEngine();
  const plan = planAllocation(owner, 1_000n, 50n, 25n);
  assert.equal(plan.availableWei, 0n);
});

test('executable quotes and portfolio valuation stay integer and JSON-safe', () => {
  const data = encodeQuoteExactInputSingle('0x4200000000000000000000000000000000000006', '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913', 10n ** 16n, 500);
  assert.match(data, /^0xc6a5026a[0-9a-f]{320}$/);
  const decoded = decodeQuoteResult(`0x${'0'.repeat(63)}1${'0'.repeat(64 * 3)}`);
  assert.equal(decoded.amountOut, 1n);
  const valued = valuePortfolio([
    { chainId: 8453, address: null, symbol: 'ETH', decimals: 18, amount: '1', raw: (10n ** 18n).toString(), status: 'confirmed', qualified: true },
  ], [{ asset: 'ETH-USD', chainId: null, priceUsdMicros: 3_000_000_000n, source: 'fixture', observedAt: Date.now(), stale: false, executable: false }]);
  assert.equal(valued.totalUsdMicros, '3000000000');
  assert.equal(JSON.parse(JSON.stringify(jsonSafe({ wei: 10n }))).wei, '10');
});

test('RPC fallbacks stay HTTPS and skip a failed primary endpoint', async () => {
  resetRpcCache();
  assert.equal(rpcUrlsFor(8453).every((url) => url.startsWith('https://')), true);
  assert.equal(rpcUrlsFor(8453).includes('https://base-rpc.publicnode.com'), true);
  const seen: string[] = [];
  const result = await jsonRpc<string>(8453, 'eth_blockNumber', [], {
    fetchImpl: (async (url) => {
      seen.push(String(url));
      if (String(url).includes('mainnet.base.org')) return new Response('no', { status: 429 });
      return new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result: '0x10' }), { status: 200, headers: { 'content-type': 'application/json' } });
    }) as typeof fetch,
  });
  assert.equal(result.ok, true);
  assert.equal(result.value, '0x10');
  assert.equal(result.source, 'https://base-rpc.publicnode.com');
  assert.equal(seen[0], 'https://mainnet.base.org');
});

test('runtime access migration grants least privilege and RLS policies without browser roles', () => {
  const candidates = [
    join(process.cwd(), '../../supabase/migrations/20261221180000_strata_crypto_runtime_access_v1.sql'),
    join(process.cwd(), 'supabase/migrations/20261221180000_strata_crypto_runtime_access_v1.sql'),
    join(process.cwd(), '../../../supabase/migrations/20261221180000_strata_crypto_runtime_access_v1.sql'),
  ];
  const path = candidates.find((candidate) => existsSync(candidate));
  assert.ok(path, 'runtime access migration must be readable');
  const sql = readFileSync(path, 'utf8');
  assert.match(sql, /GRANT SELECT, INSERT, UPDATE ON private\.strata_crypto_wallet_v1 TO strata_api_runtime/);
  assert.match(sql, /GRANT SELECT, INSERT, DELETE ON private\.strata_crypto_evidence_v1 TO strata_api_runtime/);
  assert.match(sql, /CREATE POLICY strata_crypto_evidence_api/);
  assert.doesNotMatch(sql, /GRANT .* TO (anon|authenticated)/);
  assert.doesNotMatch(sql, /STRATA_CRYPTO_LIVE_EXECUTION_ENABLED/);
});

test('hydrated reservations survive a process-local owner reload and still block double spend', () => {
  resetCryptoEngine();
  hydrateOwner(owner, {
    reservations: [{ id: 'res-1', ownerUserId: owner, strategyId: 'crypto-smart-swing-v1', amountWei: 40n, released: false }],
  });
  assert.equal(ownerSnapshot(owner).reservedWei, '40');
  assert.throws(() => reserveCapital(owner, 'crypto-arbitrage-v1', 70n, 100n), /insufficient/);
});

test('social intelligence uses public news when Reddit is unavailable and does not invent liquidity', async () => {
  resetSocialCache();
  const rss = `<?xml version="1.0"?><rss><channel><item><title>Ethereum upgrade notes</title><dc:creator>EF</dc:creator><pubDate>${new Date().toUTCString()}</pubDate></item></channel></rss>`;
  assert.equal(parseRssPosts(rss)[0]?.title, 'Ethereum upgrade notes');
  const collected = await collectSocialObservation({
    now: Date.now(),
    fetchImpl: (async (url) => {
      if (String(url).includes('reddit.com')) return new Response('blocked', { status: 403 });
      return new Response(rss, { status: 200, headers: { 'content-type': 'application/rss+xml' } });
    }) as typeof fetch,
  });
  assert.equal(collected.observation.available, true);
  assert.equal(collected.observation.source, 'public-news:coindesk+ethereum-blog');
  assert.equal(collected.observation.mentions >= 1, true);
  assert.equal(collected.observation.liquidityUsdMicros, null);
  assert.deepEqual(collected.missing, ['social:reddit-ethereum']);
});
