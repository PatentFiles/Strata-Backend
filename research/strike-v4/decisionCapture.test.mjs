import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { evaluateRecordedMarket, loadBrtiTicks } from './decisionCapture.mjs';
import { loadDecisionCore } from './decisionCore.mjs';

const closeMs = Date.UTC(2026, 11, 19, 19, 30);
const openMs = closeMs - 900_000;
const ticker = 'KXBTC15M-26DEC191930-30';

function writeTicks(root, nowMs, count = 121, spot = 100100) {
  mkdirSync(join(root, 'brti', '2026-12-19'), { recursive: true });
  const lines = [];
  for (let i = count; i >= 1; i--) {
    const observedMs = nowMs - i * 1000;
    lines.push(JSON.stringify({
      source: 'EXISTING_BRTI_PUBLISHER', indexId: 'BRTI', priceUsd: spot,
      observedMs, receivedMs: observedMs,
    }));
  }
  writeFileSync(join(root, 'brti', '2026-12-19', 'samples.jsonl'), `${lines.join('\n')}\n`);
}

test('core identity matches the frozen STRIKE V4 hashes', () => {
  const core = loadDecisionCore();
  assert.equal(core.strategyId, 'strike-quantitative-v4');
  assert.equal(core.version, '4.0.0');
  assert.equal(core.PARAMETER_HASH, '052de6269548d1cd4f041da469ca3c74f76997dcbeef22456018eb7222f0443e');
  assert.equal(core.implementationHash, 'c1cb4c69f0dad0c3e862a7414a9b9e1b33c6eb6738ee00a6a00d491427a61f01');
});

test('recorded books and BRTI produce a core decision without orders or financial writes', t => {
  const root = mkdtempSync(join(tmpdir(), 'strike-decision-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const nowMs = closeMs - 90_000;
  writeTicks(root, nowMs);
  const decision = evaluateRecordedMarket({
    root,
    market: { ticker, openTime: new Date(openMs).toISOString(), closeTime: new Date(closeMs).toISOString(), floorStrike: 100000 },
    book: { orderbook_fp: { yes_dollars: [['0.5900', '20']], no_dollars: [['0.4000', '8.5'], ['0.0100', '10']] } },
    bookReceivedMs: nowMs,
    nowMs,
    seq: 1,
  });
  assert.equal(decision.missing, false, decision.reason);
  assert.equal(decision.ordersSubmitted, 0);
  assert.equal(decision.financialWrites, 0);
  assert.equal(decision.implementationHash, 'c1cb4c69f0dad0c3e862a7414a9b9e1b33c6eb6738ee00a6a00d491427a61f01');
  assert.equal(Number.isFinite(decision.yesProbability), true);
  assert.equal(decision.candidateModels.A_SETTLEMENT, decision.yesProbability);
  assert.equal(Number.isFinite(decision.candidateModels.G_SETTLEMENT_WINDOW), true);
  assert.equal(decision.yesBid, 0.59);
  assert.equal(decision.yesAsk, 0.6);
  assert.equal(decision.marketImplied, 0.595);
  assert.equal(decision.capitalClass, 'RESEARCH_OBSERVATION_NOT_ACCOUNT');
  assert.equal(typeof decision.rejectionClass, 'string');
  assert.equal(loadBrtiTicks(root, nowMs).length, 121);
});

test('a two-second BRTI gap stays a rejected core decision', t => {
  const root = mkdtempSync(join(tmpdir(), 'strike-decision-gap-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const nowMs = closeMs - 90_000;
  mkdirSync(join(root, 'brti', '2026-12-19'), { recursive: true });
  const lines = [];
  for (let i = 122; i >= 1; i--) {
    if (i === 40) continue;
    const observedMs = nowMs - i * 1000;
    lines.push(JSON.stringify({
      source: 'EXISTING_BRTI_PUBLISHER', indexId: 'BRTI', priceUsd: 100100,
      observedMs, receivedMs: observedMs,
    }));
  }
  writeFileSync(join(root, 'brti', '2026-12-19', 'samples.jsonl'), `${lines.join('\n')}\n`);
  const decision = evaluateRecordedMarket({
    root,
    market: { ticker, openTime: new Date(openMs).toISOString(), closeTime: new Date(closeMs).toISOString(), floorStrike: 100000 },
    book: { orderbook_fp: { yes_dollars: [['0.5900', '20']], no_dollars: [['0.4000', '8.5']] } },
    bookReceivedMs: nowMs,
    nowMs,
    seq: 1,
  });
  assert.equal(decision.missing, true);
  assert.match(String(decision.reason), /volatility_history_gap/);
  assert.equal(decision.yesProbability, undefined);
});

test('missing BRTI stays a rejected decision rather than a simplified probability', t => {
  const root = mkdtempSync(join(tmpdir(), 'strike-decision-missing-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const nowMs = closeMs - 90_000;
  const decision = evaluateRecordedMarket({
    root,
    market: { ticker, openTime: new Date(openMs).toISOString(), closeTime: new Date(closeMs).toISOString(), floorStrike: 100000 },
    book: { orderbook_fp: { yes_dollars: [['0.40', '2']], no_dollars: [['0.55', '3']] } },
    bookReceivedMs: nowMs,
    nowMs,
  });
  assert.equal(decision.missing, true);
  assert.equal(decision.yesProbability, undefined);
  assert.equal(decision.reason, 'BRTI_WINDOW_INCOMPLETE');
});
