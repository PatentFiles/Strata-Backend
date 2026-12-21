import { Router, type IRouter, type RequestHandler } from 'express';
import { pool } from '@workspace/db';
import { activatedChains, CRYPTO_CHAINS } from '../lib/crypto/chains';
import { VERIFIED_ASSETS } from '../lib/crypto/assets';
import { applyControl, grantPermission, issueChallenge, ownerSnapshot, planAllocation, refuseLiveSubmission, revokePermission, setAllocatedCap, verifyChallenge } from '../lib/crypto/engine';
import { CRYPTO_STRATEGY_LABELS, liveCryptoExecutionEnabled } from '../lib/crypto/identities';
import { collectIntelligence, currentIntelligence } from '../lib/crypto/intelligence';
import { loadPersistedOwner, persistAudit, persistControl, persistWallet } from '../lib/crypto/persistence';
import { readPortfolio } from '../lib/crypto/portfolio';
import { evaluateAllStrategies } from '../lib/crypto/strategies';
import { qualifyToken } from '../lib/crypto/tokenSafety';
import { cryptoWorkerStatus, startCryptoIntelligenceWorker } from '../lib/crypto/worker';
import { walkForwardMomentum } from '../lib/crypto/validation';

function ownerOf(res: { locals: { strata?: { subject?: string } } }): string {
  const subject = res.locals.strata?.subject;
  if (!subject) throw new Error('unauthorized');
  return subject;
}

function originFrom(req: { headers: { origin?: string; host?: string } }): { domain: string; uri: string } {
  const origin = typeof req.headers.origin === 'string' ? req.headers.origin : 'https://stratatrading.bolt.host';
  try {
    const url = new URL(origin);
    return { domain: url.host, uri: url.origin };
  } catch {
    return { domain: 'stratatrading.bolt.host', uri: 'https://stratatrading.bolt.host' };
  }
}

export function createCryptoPublicRouter(): IRouter {
  const router = Router();
  router.get('/health', (_req, res) => {
    startCryptoIntelligenceWorker();
    res.setHeader('Cache-Control', 'no-store');
    res.json({
      ok: true,
      platform: 'strata-crypto-v1',
      liveExecutionEnabled: liveCryptoExecutionEnabled(),
      worker: cryptoWorkerStatus(),
      intelligence: currentIntelligence(),
      kalshiIsolated: true,
    });
  });
  router.get('/markets', async (_req, res) => {
    const snapshot = currentIntelligence().observedAt === 0 ? await collectIntelligence() : currentIntelligence();
    res.setHeader('Cache-Control', 'no-store');
    res.json({ snapshot, networks: activatedChains(), assets: VERIFIED_ASSETS, execution: 'disabled' });
  });
  router.get('/strategies', (_req, res) => {
    const snapshot = currentIntelligence();
    const signals = evaluateAllStrategies({
      history: snapshot.prices.filter((row) => row.asset === 'ETH-USD' && row.priceUsdMicros).map((row) => row.priceUsdMicros!),
      whales: [],
      social: { mentions: 0, priorMentions: 0, uniqueAuthors: 0, promotionalRepeats: 0, liquidityUsdMicros: null, verifiedContract: true },
      arb: null,
      snapshot,
    });
    res.json({ modeled: true, executed: false, labels: CRYPTO_STRATEGY_LABELS, signals, profitabilityClaimed: false });
  });
  return router;
}

export function createCryptoOwnerRouter(requireUser: RequestHandler): IRouter {
  const router = Router();
  router.use(requireUser);
  router.get('/status', async (_req, res) => {
    const owner = ownerOf(res);
    res.json({ ...(await loadPersistedOwner(pool, owner)), liveExecutionEnabled: liveCryptoExecutionEnabled(), note: 'Wallet connection is not autonomous execution authority.' });
  });
  router.post('/challenge', (req, res) => {
    try {
      const owner = ownerOf(res);
      const address = String(req.body?.address ?? '');
      const chainId = Number(req.body?.chainId);
      const origin = originFrom(req);
      const challenge = issueChallenge({ ownerUserId: owner, address, chainId, domain: origin.domain, uri: origin.uri });
      void persistAudit(pool, { ownerUserId: owner, kind: 'SIWE_CHALLENGE', payload: { chainId, address } });
      res.json(challenge);
    } catch (error) {
      res.status(400).json({ ok: false, reason: error instanceof Error ? error.message : 'challenge_failed' });
    }
  });
  router.post('/verify', async (req, res) => {
    try {
      const owner = ownerOf(res);
      const binding = await verifyChallenge({ ownerUserId: owner, message: String(req.body?.message ?? ''), signature: String(req.body?.signature ?? '') });
      await persistWallet(pool, binding);
      await persistAudit(pool, { ownerUserId: owner, kind: 'WALLET_VERIFIED', payload: { address: binding.address, chainId: binding.chainId } });
      res.json({ ok: true, binding, spendingAuthorized: false });
    } catch (error) {
      res.status(400).json({ ok: false, reason: error instanceof Error ? error.message : 'verify_failed' });
    }
  });
  router.get('/portfolio', async (req, res) => {
    try {
      const owner = ownerOf(res);
      const snapshot = ownerSnapshot(owner);
      const wallet = snapshot.wallets[0];
      if (!wallet) return void res.json({ ok: true, lines: [], status: 'unavailable', reason: 'verified_wallet_required' });
      const chainId = Number(req.query.chainId ?? wallet.chainId);
      const lines = await readPortfolio(chainId, wallet.address);
      const allocation = planAllocation(owner, 0n, 0n, 0n);
      res.json({ ok: true, chainId, address: wallet.address, lines, allocation: { availableWei: allocation.availableWei.toString(), reservedWei: allocation.reservedWei.toString() }, confirmedOnly: true });
    } catch (error) {
      res.status(503).json({ ok: false, reason: error instanceof Error ? error.message : 'portfolio_unavailable' });
    }
  });
  router.post('/permissions', (req, res) => {
    try {
      const owner = ownerOf(res);
      const snapshot = ownerSnapshot(owner);
      const wallet = snapshot.wallets[0];
      if (!wallet) throw new Error('verified_wallet_required');
      const grant = grantPermission({
        ownerUserId: owner,
        address: wallet.address,
        chainIds: [8453, 1],
        tokens: ['native'],
        routers: ['0x68b3465833fb72a70ecdf485e0e4c7bd8665fc45', '0x2626664c2603336e57b271c5c0b26f421741e481'],
        methods: ['0x04e45aaf'],
        maxValueWei: 10n ** 16n,
        maxExposureWei: 5n * 10n ** 16n,
        maxGasWei: 10n ** 15n,
        expiresAt: Date.now() + 24 * 60 * 60_000,
      });
      void persistAudit(pool, { ownerUserId: owner, kind: 'PERMISSION_GRANT_RECORDED', payload: { id: grant.id, live: false } });
      res.json({ ok: true, grant: { ...grant, maxValueWei: grant.maxValueWei.toString(), maxExposureWei: grant.maxExposureWei.toString(), maxGasWei: grant.maxGasWei.toString() }, liveExecutionEnabled: false, note: 'This records a scoped policy. It does not grant token allowances or live signing authority.' });
    } catch (error) {
      res.status(400).json({ ok: false, reason: error instanceof Error ? error.message : 'permission_failed' });
    }
  });
  router.post('/permissions/revoke', (req, res) => {
    try {
      const owner = ownerOf(res);
      const grant = revokePermission(owner, String(req.body?.permissionId ?? ''));
      res.json({ ok: true, grant: { id: grant.id, revokedAt: grant.revokedAt } });
    } catch (error) {
      res.status(400).json({ ok: false, reason: error instanceof Error ? error.message : 'revoke_failed' });
    }
  });
  router.post('/allocation', (req, res) => {
    try {
      const owner = ownerOf(res);
      const cap = BigInt(String(req.body?.allocatedCapWei ?? '0'));
      setAllocatedCap(owner, cap);
      res.json({ ok: true, allocatedCapWei: cap.toString() });
    } catch (error) {
      res.status(400).json({ ok: false, reason: error instanceof Error ? error.message : 'allocation_failed' });
    }
  });
  router.post('/control', (req, res) => {
    try {
      const owner = ownerOf(res);
      const action = String(req.body?.action ?? '');
      if (!['ARM', 'START', 'STOP', 'DISARM', 'KILL'].includes(action)) throw new Error('unknown_control');
      const snapshot = ownerSnapshot(owner);
      const result = applyControl(owner, action as 'ARM' | 'START' | 'STOP' | 'DISARM' | 'KILL', {
        walletVerified: snapshot.wallets.length > 0,
        permissionActive: snapshot.permissions.some((grant) => grant.revokedAt === null && grant.expiresAt > Date.now()),
        capitalAvailable: BigInt(snapshot.allocatedCapWei) > 0n,
        gasAvailable: currentIntelligence().gas.some((row) => !row.stale),
      });
      void persistControl(pool, owner, result.control);
      void persistAudit(pool, { ownerUserId: owner, kind: 'CRYPTO_CONTROL', payload: { action, control: result.control, live: result.liveExecution } });
      res.json({ ok: true, ...result, kalshiIndependent: true });
    } catch (error) {
      res.status(409).json({ ok: false, reason: error instanceof Error ? error.message : 'control_failed', liveExecutionEnabled: false });
    }
  });
  router.post('/execute', (_req, res) => {
    try { refuseLiveSubmission(); } catch (error) {
      res.status(403).json({ ok: false, reason: error instanceof Error ? error.message : 'live_crypto_execution_disabled', submitted: false });
    }
  });
  router.get('/history', (_req, res) => {
    const owner = ownerOf(res);
    res.json({ modeled: false, intents: ownerSnapshot(owner).intents, note: 'Modeled opportunities are not executed transactions.' });
  });
  router.get('/qualification', (req, res) => {
    const chainId = Number(req.query.chainId ?? 8453);
    const address = typeof req.query.address === 'string' ? req.query.address : null;
    res.json(qualifyToken({ chainId, address }));
  });
  router.get('/research', (_req, res) => {
    res.json({ walkForward: walkForwardMomentum([]), profitabilityClaimed: false, isolatedFromProductionLedger: true });
  });
  router.get('/networks', (_req, res) => {
    res.json({ registered: CRYPTO_CHAINS, activated: activatedChains() });
  });
  return router;
}
