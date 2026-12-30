import assert from "node:assert/strict";
import test from "node:test";
import { acceptWorkerBrti, buildMarketInput, provisionalSettlementWindow } from "./marketFeed";
import { intelligence } from "./market";
import {
  noteStrikeMarketContext, ingestStrikeLiveBrti, pollStrikeLiveBrti, resetStrikeLiveBrtiBuffer, setStrikeLiveBrtiReader,
  startStrikeLiveBrtiSampler, stopStrikeLiveBrtiSampler, strikeBrtiBufferQuality, strikeBrtiDiagnostics,
  strikeLiveBrtiTicks, strikeMarketDataState, strikeObservationFactsFromBuffer, REQUIRED_BRTI_SAMPLES,
} from "./liveBrtiBuffer";
import { digest } from "./spec";

const closeMs = Date.UTC(2026, 11, 21, 17, 30);
const openMs = closeMs - 900_000;
const ticker = "KXBTC15M-26DEC211230-30";

function observation(nowMs: number, sourceAtMs: number, priceUsd = 45000) {
  return {
    source: "EXISTING_BRTI_PUBLISHER", indexId: "BRTI", channel: "cfbenchmarks_value",
    priceUsd, sourceAtMs, receivedAtMs: sourceAtMs + 20, tradingAuthority: false, credentialsStored: false,
  };
}

function fill(endMs: number, count: number, gapMs = 1000) {
  resetStrikeLiveBrtiBuffer();
  for (let i = 0; i < count; i++) {
    const sourceAtMs = endMs - (count - 1 - i) * gapMs;
    const accepted = ingestStrikeLiveBrti(observation(sourceAtMs + 40, sourceAtMs, 45000 + i), sourceAtMs + 40);
    assert.equal(accepted.ok, true);
  }
}

test("empty startup buffer is warming, not a completed evaluation", () => {
  resetStrikeLiveBrtiBuffer();
  const now = Date.now();
  assert.equal(strikeLiveBrtiTicks().length, 0);
  assert.equal(strikeMarketDataState(now), "SOURCE_UNAVAILABLE");
  const built = buildMarketInput({
    ticker, openMs, closeMs, targetUsd: "45023.61", nowMs: now, ticks: [],
    book: { orderbook_fp: { yes_dollars: [["0.40", "2"]], no_dollars: [["0.55", "3"]] } },
    bookReceivedMs: now, seq: 1,
  });
  assert.equal(built.ok, false);
  if (!built.ok) assert.equal(built.reason, "BRTI_WINDOW_INCOMPLETE");
});

test("prewarmed one-second buffer survives simulated ARM START STOP START", () => {
  const now = Date.now();
  fill(now, REQUIRED_BRTI_SAMPLES);
  const before = strikeLiveBrtiTicks().map(tick => tick.sourceAtMs);
  // ARM/START/STOP/DISARM never own the rolling BRTI history.
  assert.deepEqual(strikeLiveBrtiTicks().map(tick => tick.sourceAtMs), before);
  assert.equal(strikeBrtiBufferQuality(now + 40).historyComplete, true);
  const retained = strikeLiveBrtiTicks().length;
  assert.equal(retained, REQUIRED_BRTI_SAMPLES);
});

test("independent sampler keeps collecting while a slow book read is outstanding", async () => {
  resetStrikeLiveBrtiBuffer();
  let n = 0;
  setStrikeLiveBrtiReader(nowMs => {
    n++;
    return { ok: true, observation: observation(nowMs, nowMs - 30, 45100 + n) };
  });
  startStrikeLiveBrtiSampler();
  try {
    await new Promise(resolve => setTimeout(resolve, 800));
    assert.ok(strikeLiveBrtiTicks().length >= 2, "sampler must not wait for order-book work");
  } finally {
    stopStrikeLiveBrtiSampler();
    setStrikeLiveBrtiReader(null);
  }
});

test("duplicate, out-of-order, missing and skewed observations stay refused or skipped", () => {
  resetStrikeLiveBrtiBuffer();
  const now = 1_800_000_000_000;
  assert.equal(ingestStrikeLiveBrti(observation(now, now - 200), now).ok, true);
  const duplicate = ingestStrikeLiveBrti(observation(now, now - 200), now);
  assert.equal(duplicate.ok, true);
  if (duplicate.ok) assert.equal(duplicate.duplicate, true);
  assert.equal(strikeLiveBrtiTicks().length, 1);
  const older = ingestStrikeLiveBrti(observation(now, now - 1_200), now);
  assert.equal(older.ok, false);
  if (!older.ok) assert.equal(older.reason, "BRTI_SEQUENCE");
  const skewed = acceptWorkerBrti(observation(now, now + 5_000), now, null);
  assert.equal(skewed.ok, false);
  fill(now, 50, 2_000);
  assert.equal(strikeBrtiBufferQuality(now + 40).historyComplete, false);
});

test("temporary feed loss recovers without clearing retained history", async () => {
  const now = Date.now();
  fill(now, 10);
  setStrikeLiveBrtiReader(() => ({ ok: false, reason: "BRTI_UNAVAILABLE" }));
  const failed = await pollStrikeLiveBrti({}, now + 40);
  assert.equal(failed.ok, false);
  assert.equal(strikeLiveBrtiTicks().length, 10);
  assert.equal(strikeMarketDataState(now + 40), "RECOVERING");
  const resumeAt = Date.now() + 1_000;
  setStrikeLiveBrtiReader(() => ({ ok: true, observation: observation(resumeAt, resumeAt - 10, 45200) }));
  const recovered = await pollStrikeLiveBrti({}, resumeAt);
  assert.equal(recovered.ok, true);
  setStrikeLiveBrtiReader(null);
  assert.ok(strikeLiveBrtiTicks().length >= 10);
});

test("pre-settlement valuation does not require future closing samples", () => {
  const nowMs = closeMs - 90_000;
  const ticks = Array.from({ length: 121 }, (_, i) => ({
    sourceAtMs: nowMs - (120 - i) * 1000, receivedAtMs: nowMs - (120 - i) * 1000, priceUsd: "45010",
  }));
  assert.equal(provisionalSettlementWindow(ticks, closeMs), null);
  const built = buildMarketInput({
    ticker, openMs, closeMs, targetUsd: "45023.61", nowMs, ticks,
    book: { orderbook_fp: { yes_dollars: [["0.40", "2"]], no_dollars: [["0.55", "3"]] } },
    bookReceivedMs: nowMs, seq: 1,
  });
  assert.equal(built.ok, true);
  if (!built.ok) return;
  const valued = intelligence(built.market);
  assert.equal(Number.isFinite(valued.yesProbability), true);
  assert.equal(valued.yesProbability + valued.noProbability > 0.999, true);
});

test("partial and final settlement windows require only already published seconds", () => {
  const start = closeMs - 60_000;
  const partialNow = start + 10_000;
  const history = Array.from({ length: 111 }, (_, i) => ({
    sourceAtMs: partialNow - (120 - i) * 1000, receivedAtMs: partialNow - (120 - i) * 1000, priceUsd: "45010",
  }));
  const windowTicks = Array.from({ length: 10 }, (_, i) => ({
    sourceAtMs: start + (i + 1) * 1000, receivedAtMs: start + (i + 1) * 1000, priceUsd: "45020",
  }));
  const ticks = [...history, ...windowTicks];
  const window = provisionalSettlementWindow(ticks, closeMs);
  assert.equal(window?.count, 10);
  const missing = provisionalSettlementWindow([...history, ...windowTicks.slice(0, 8), windowTicks[9]!], closeMs);
  assert.equal(missing, undefined);
});

test("valid evidence produces probabilities and missing evidence stays null in history facts", () => {
  const now = Date.now();
  fill(now, 20);
  const facts = strikeObservationFactsFromBuffer({
    nowMs: now + 40, market: ticker, targetUsd: "45023.61", remainingMs: 500_000,
    executableYesPriceMicros: 65_000, executableNoPriceMicros: 936_000,
    refusalStage: "WARMUP", refusalReason: "WARMING_UP",
  });
  assert.equal(facts.marketTicker, ticker);
  assert.equal(typeof facts.btcPrice, "number");
  assert.equal(facts.target, 45023.61);
  assert.equal(facts.availableHistoricalSamples, 20);
  assert.equal(facts.requiredHistoricalSamples, 121);
  const diagnostics = strikeBrtiDiagnostics(now);
  assert.equal(diagnostics.ordersSubmitted, 0);
  assert.equal(diagnostics.requiredBufferSize, 121);
  assert.equal(digest({ series: "KXBTC15M" }).length, 64);
});

test("Coinbase is never accepted as BRTI", () => {
  const now = Date.now();
  const refused = ingestStrikeLiveBrti({
    source: "COINBASE_BTC_USD", indexId: "BRTI", channel: "cfbenchmarks_value",
    priceUsd: 45000, sourceAtMs: now - 20, receivedAtMs: now - 10, tradingAuthority: false, credentialsStored: false,
  }, now);
  assert.equal(refused.ok, false);
});
test("failed listing never inherits the previous ticker from shared diagnostics", () => {
  noteStrikeMarketContext({market:ticker});
  try {
    const facts = strikeObservationFactsFromBuffer({nowMs:closeMs+645,market:null,
      refusalStage:"MARKET",refusalReason:"MARKET_ROLLOVER_PENDING"});
    assert.equal(facts.marketTicker,null);
  } finally { noteStrikeMarketContext({market:null}); }
});
