import { Router, type IRouter, type RequestHandler } from 'express';
import { pool } from '@workspace/db';
import { activatedChains, CRYPTO_CHAINS } from '../lib/crypto/chains';
import { findVerifiedAsset, VERIFIED_ASSETS } from '../lib/crypto/assets';
import { applyControl, grantPermission, issueChallenge, ownerSnapshot, planAllocation, refuseLiveSubmission, revokePermission, setAllocatedCap, verifyChallenge } from '../lib/crypto/engine';
import { CRYPTO_STRATEGY_LABELS, liveCryptoExecutionEnabled } from '../lib/crypto/identities';
import { collectIntelligence, currentIntelligence, ethPriceHistory } from '../lib/crypto/intelligence';
import { loadPersistedOwner, persistAllocation, persistAudit, persistControl, persistEvidence, persistPermission, persistWallet } from '../lib/crypto/persistence';
import { readPortfolio } from '../lib/crypto/portfolio';
import { bestQuote, quoteExact } from '../lib/crypto/quotes';
import { jsonSafe } from '../lib/crypto/serialize';
import { evaluateAllStrategies, type ArbQuote } from '../lib/crypto/strategies';
import { qualifyToken } from '../lib/crypto/tokenSafety';
import { valuePortfolio } from '../lib/crypto/valuation';
import { cryptoWorkerStatus, startCryptoIntelligenceWorker } from '../lib/crypto/worker';
import { walkForwardMomentum } from '../lib/crypto/validation';
import { quantSwarmReport } from '../lib/crypto/swarm';

import {discover,security} from '../lib/crypto/catalog';
import {advisoryStatus} from '../lib/crypto/advisory';
import {spreads} from '../lib/crypto/venues';
import {addressOf,check} from '../lib/crypto/mandate';
import {planFor,walletScope} from '../lib/crypto/planStore';
import {basketFor} from '../lib/crypto/ethBasket';
import {lens,roundTrip} from '../lib/crypto/marketLens';

const attempts = new Map<string,{start:number;calls:number}>();
const feature = (work:(request:import('express').Request,owner:string)=>Promise<unknown>):RequestHandler=>async(req,res)=>{
  res.setHeader('Cache-Control','private, no-store');
  try{
    const owner=ownerOf(res),now=Date.now();
    const count=attempts.get(owner)??{start:now,calls:0};
    if(now-count.start>=60000){count.start=now;count.calls=0;}
    if(attempts.size>=5000&&!attempts.has(owner))attempts.delete(attempts.keys().next().value!);
    attempts.set(owner,count);
    if(++count.calls>36){res.status(429).json({reason:'rate_limited'});return;}
    res.json(jsonSafe(await work(req,owner)));
  }catch(e){
    const allowed=['invalid_list','verify_wallet','revision_conflict','over_budget','unsettled_activity','balance_unavailable','invalid_rule','invalid_budget','invalid_percent','invalid_usdc','invalid_address','missing_contract','excluded_contract','quotes_unsupported','no_buy_quote','no_verified_pool','no_fresh_sell_quote','stale_books','insufficient_ask_depth','insufficient_bid_depth','invalid_filter','costs_required','bad_amount','bad_route','chain_not_supported_for_usdc','save_first','invalid_size','book_cooldown','bad_cost'];
    const reason=e instanceof Error&&allowed.includes(e.message)?e.message:'crypto_data_unavailable';
    res.status(reason==='crypto_data_unavailable'?503:reason==='revision_conflict'?409:400).json({reason,executionEnabled:false});
  }
};

async function modeledArb(): Promise<ArbQuote | null> {
  const snapshot = currentIntelligence();
  for (const chainId of [8453, 1]) {
    const weth = findVerifiedAsset(chainId, VERIFIED_ASSETS.find((asset) => asset.chainId === chainId && asset.symbol === 'WETH')?.address ?? null)?.address;
    const usdc = findVerifiedAsset(chainId, VERIFIED_ASSETS.find((asset) => asset.chainId === chainId && asset.symbol === 'USDC')?.address ?? null)?.address;
    if (!weth || !usdc) continue;
    const buy = bestQuote(snapshot.quotes, chainId, usdc, weth);
    if (!buy?.amountOut || buy.stale || !buy.executable) continue;
    const sell = await quoteExact(chainId, weth, usdc, BigInt(buy.amountOut));
    if (!sell?.amountOut || sell.stale || !sell.executable || !buy.gasEstimate || !sell.gasEstimate || Date.now()-snapshot.observedAt>30000) continue;
    const gas = snapshot.gas.find(row=>row.chainId===chainId&&!row.stale);
    const eth=snapshot.prices.find(p=>p.asset==='ETH-USD'&&!p.stale)?.priceUsdMicros;
    const stable=snapshot.prices.find(p=>p.asset==='USDC-USD'&&!p.stale)?.priceUsdMicros;
    if(!gas?.baseFeeWei||gas.priorityFeeWei===null||!eth||!stable)continue;
    const units=BigInt(buy.gasEstimate)+BigInt(sell.gasEstimate);
    if(units<=0n)continue;
    const denominator=10n**18n*stable;
    const gasUsdc=(units*(gas.baseFeeWei+gas.priorityFeeWei)*eth*1000000n+denominator-1n)/denominator;
    return {
      chainId,
      buyCost: BigInt(buy.amountIn),
      sellProceeds: BigInt(sell.amountOut),
      gasCost: gasUsdc,
      fees: 0n,
      atomic: false,
      inventoryRequired: true,
    };
  }
  return null;
}

async function currentSignals() {
  if(!currentIntelligence().observedAt)await collectIntelligence();
  const before=currentIntelligence();
  const arb=await modeledArb();
  const snapshot=currentIntelligence();
  const social = snapshot.social ?? { mentions: 0, priorMentions: 0, uniqueAuthors: 0, promotionalRepeats: 0, liquidityUsdMicros: null, verifiedContract: true, source: null, available: false };
  return evaluateAllStrategies({
    history: ethPriceHistory(),
    whales: snapshot.whales,
    social,
    arb:snapshot.observedAt===before.observedAt?arb:null,
    snapshot,
  });
}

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
    res.json(jsonSafe({
      ok: true,
      platform: 'strata-crypto-v1',
      liveExecutionEnabled: liveCryptoExecutionEnabled(),
      worker: cryptoWorkerStatus(),
      intelligence: currentIntelligence(),
      kalshiIsolated: true,
    }));
  });
  router.get('/markets', async (_req, res) => {
    const snapshot = currentIntelligence().observedAt === 0 ? await collectIntelligence() : currentIntelligence();
    // Evidence persistence belongs to the collector, never to a browser refresh.
    res.setHeader('Cache-Control', 'no-store');
    res.json(jsonSafe({ snapshot:currentIntelligence(), networks: activatedChains().map(({chainId,name,nativeSymbol})=>({chainId,name,nativeSymbol})), assets: VERIFIED_ASSETS, execution: 'disabled' }));
  });
  router.get('/strategies', async (_req, res) => {
    const signals = await currentSignals();
    res.setHeader('Cache-Control', 'no-store');
    res.json({ modeled: true, executed: false, labels: CRYPTO_STRATEGY_LABELS, signals, swarm: quantSwarmReport(currentIntelligence(), signals), advisory: advisoryStatus(), profitabilityClaimed: false });
  });
  return router;
}

export function createCryptoOwnerRouter(requireUser: RequestHandler): IRouter {
  const router = Router();
  router.use(requireUser);
  router.post('/eth-basket',feature(async(req,owner)=>basketFor(pool,walletScope(owner,req.body),req.body)));
  router.get('/discover',feature(async req=>discover(String(req.query.network??'all'),String(req.query.q??'').trim(),String(req.query.sector??'all'))));
  router.get('/screen',feature(async req=>security(String(req.query.network),String(req.query.token))));
  router.get('/depth',feature(async req=>spreads(req.query)));
  router.get('/round-trip',feature(async req=>roundTrip(String(req.query.network),addressOf(req.query.token),String(req.query.amount))));
  router.get('/plan',feature(async (req,owner)=>planFor(pool,walletScope(owner,req.query))));
  router.post('/plan',feature(async (req,owner)=>planFor(pool,walletScope(owner,req.body),{plan:req.body.plan,revision:req.body.revision})));
  router.get('/lens',feature(async(req,owner)=>{
    const scope=walletScope(owner,req.query);
    const saved=await planFor(pool,scope);
    check(saved.plan,'save_first');
    return {...await lens(scope.chainId,saved.plan),revision:saved.revision};
  }));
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
      const snapshot = await loadPersistedOwner(pool, owner);
      const wallet = req.query.address ? snapshot.wallets.find(w=>w.address===addressOf(req.query.address)&&w.chainId===Number(req.query.chainId)) : snapshot.wallets[0];
      if (!wallet) return void res.json({ ok: true, lines: [], status: 'unavailable', reason: 'verified_wallet_required' });
      const chainId = Number(req.query.chainId ?? wallet.chainId);
      const lines = await readPortfolio(chainId, wallet.address);
      const native = lines.find((line) => line.address === null && line.status === 'confirmed');
      const allocation = planAllocation(owner, native ? BigInt(native.raw) : 0n, 0n, 10n ** 15n);
      const valued = valuePortfolio(lines, currentIntelligence().prices);
      res.json(jsonSafe({
        ok: true,
        chainId,
        address: wallet.address,
        lines: valued.lines,
        totalUsdMicros: valued.totalUsdMicros,
        valuationStatus: valued.status,
        allocation: {
          availableWei: allocation.availableWei.toString(),
          reservedWei: allocation.reservedWei.toString(),
          allocatedCapWei: ownerSnapshot(owner).allocatedCapWei,
          strategyWei: allocation.strategyWei,
        },
        realizedPnlUsdMicros: null,
        unrealizedPnlUsdMicros: null,
        pnlStatus: 'unavailable',
        confirmedOnly: true,
        note: 'Cost basis and P&L remain unavailable until blockchain-confirmed fills exist. Modeled marks are not executed results.',
      }));
    } catch (error) {
      res.status(503).json({ ok: false, reason: error instanceof Error ? error.message : 'portfolio_unavailable' });
    }
  });
  router.post('/permissions', async (req, res) => {
    try {
      const owner = ownerOf(res);
      await loadPersistedOwner(pool, owner);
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
      void persistPermission(pool, grant);
      void persistAudit(pool, { ownerUserId: owner, kind: 'PERMISSION_GRANT_RECORDED', payload: { id: grant.id, live: false } });
      res.json({ ok: true, grant: { ...grant, maxValueWei: grant.maxValueWei.toString(), maxExposureWei: grant.maxExposureWei.toString(), maxGasWei: grant.maxGasWei.toString() }, liveExecutionEnabled: false, note: 'This records a scoped policy. It does not grant token allowances or live signing authority.' });
    } catch (error) {
      res.status(400).json({ ok: false, reason: error instanceof Error ? error.message : 'permission_failed' });
    }
  });
  router.post('/permissions/revoke', async (req, res) => {
    try {
      const owner = ownerOf(res);
      await loadPersistedOwner(pool, owner);
      const grant = revokePermission(owner, String(req.body?.permissionId ?? ''));
      void persistPermission(pool, grant);
      void persistAudit(pool, { ownerUserId: owner, kind: 'PERMISSION_REVOKED', payload: { id: grant.id } });
      res.json({ ok: true, grant: { id: grant.id, revokedAt: grant.revokedAt } });
    } catch (error) {
      res.status(400).json({ ok: false, reason: error instanceof Error ? error.message : 'revoke_failed' });
    }
  });
  router.post('/allocation', async (req, res) => {
    try {
      const owner = ownerOf(res);
      await loadPersistedOwner(pool, owner);
      const cap = BigInt(String(req.body?.allocatedCapWei ?? '0'));
      setAllocatedCap(owner, cap);
      void persistAllocation(pool, owner, cap);
      void persistAudit(pool, { ownerUserId: owner, kind: 'ALLOCATION_SET', payload: { allocatedCapWei: cap.toString() } });
      res.json({ ok: true, allocatedCapWei: cap.toString() });
    } catch (error) {
      res.status(400).json({ ok: false, reason: error instanceof Error ? error.message : 'allocation_failed' });
    }
  });
  router.post('/control', async (req, res) => {
    try {
      const owner = ownerOf(res);
      const action = String(req.body?.action ?? '');
      if (!['ARM', 'START', 'STOP', 'DISARM', 'KILL'].includes(action)) throw new Error('unknown_control');
      await loadPersistedOwner(pool, owner);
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
  router.get('/history', async (_req, res) => {
    const owner = ownerOf(res);
    const snapshot = await loadPersistedOwner(pool, owner);
    res.json({ modeled: false, intents: snapshot.intents, note: 'Modeled opportunities are not executed transactions.' });
  });
  router.get('/qualification', (req, res) => {
    const chainId = Number(req.query.chainId ?? 8453);
    const address = typeof req.query.address === 'string' ? req.query.address : null;
    res.json(qualifyToken({ chainId, address }));
  });
  router.get('/research', (_req, res) => {
    res.json({ walkForward: walkForwardMomentum(ethPriceHistory()), profitabilityClaimed: false, isolatedFromProductionLedger: true });
  });
  router.get('/networks', (_req, res) => {
    res.json({ registered: CRYPTO_CHAINS, activated: activatedChains() });
  });
  return router;
}
