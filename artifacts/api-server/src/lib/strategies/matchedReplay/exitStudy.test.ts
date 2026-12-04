import test from "node:test";
import assert from "node:assert/strict";
import { digest } from "./schema";
import { Fixture, MARKET, OPEN } from "./fixtures.test-support";
import { ExitStudy } from "./exitStudy";
import { MatchedReplay } from "./engine";
import {
  RecrossPolicy,
  EXIT_RULE,
  parseExitPlan,
  parseEntryManifest,
} from "./exitStudyPolicy";
const planFor = (f: Fixture) =>
  parseExitPlan(
    {
      schemaVersion: 1,
      rule: EXIT_RULE,
      registeredAtMs: OPEN - 4000,
      experimentDigest: digest(f.exp),
      baselineEntryPolicyDigest: "1".repeat(64),
      regressionOnlyMarkets: ["KXBTC15M-EXCLUDED-FIXTURE"],
    },
    f.exp,
  );
function scenario(
  options: {
    gap?: boolean;
    stop?: boolean;
    settle?: boolean;
    lateFill?: boolean;
  } = {},
) {
  const f = new Fixture(),
    plan = planFor(f);
  const entry = {
    id: "one",
    market: MARKET,
    side: "yes",
    filledAtMs: OPEN + 1000,
    availableAtMs: OPEN + (options.lateFill ? 7001 : 1000),
    quantityHundredths: 200,
    grossMicros: "1040000",
    feeMicros: "35000",
    cashDebitMicros: "1075000",
    minimumExitPriceTick: 1,
    evidenceDigest: "2".repeat(64),
    protectivePolicyDigest: "3".repeat(64),
    provenance: "SYNTHETIC",
  };
  const core = {
    schemaVersion: 1,
    studyDigest: digest(plan),
    captureFileSha256: "4".repeat(64),
    entries: [entry],
    controls: options.stop
      ? [
          {
            market: MARKET,
            atMs: OPEN + 2100,
            reason: "STOP",
            evidenceDigest: "9".repeat(64),
          },
        ]
      : [],
  };
  const manifest = parseEntryManifest(
    { ...core, manifestDigest: digest(core) },
    plan,
    f.exp,
  );
  const study = new ExitStudy(f.exp, plan, manifest),
    audit = new MatchedReplay(f.exp);
  f.head();
  for (let i = 0; i < 900; i++) {
    if (options.gap && i === 8)
      f.add("GAP", OPEN + i * 1000, { market: MARKET, reason: "TEST_GAP" });
    f.cycle(i, i < 2 ? -30 : i < 7 ? -10 : 20);
  }
  if (options.settle !== false) {
    f.fees(OPEN + 900000);
    f.market(OPEN + 900001, {
      status: "finalized",
      result: "yes",
      settlement_ts: new Date(OPEN + 900000).toISOString(),
    });
  }
  f.end(OPEN + 900002);
  for (const e of f.events) {
    audit.push(e);
    study.push(e);
  }
  return study.finish(
    audit.finish({ journalIntegrityVerified: true }).coverage,
  );
}
test("one causal recross rule, no early exit on a single favorable later quote", () => {
  const p = new RecrossPolicy();
  const input = {
    lane: "CONFIRMED_RECROSS" as const,
    side: "yes" as const,
    buffer: -9,
    velocity: 1,
    fresh: true,
  };
  const at = (n: number) =>
    p.observe({ ...input, atMs: n, providerAtMs: n }).reason;
  assert.equal(at(100), null);
  assert.equal(at(2099), null);
  assert.equal(at(2100), "RECROSS");
  p.reset();
  assert.equal(at(4000), null);
  assert.equal(
    p.observe({ ...input, atMs: 6000, providerAtMs: 4000 }).reason,
    null,
  );
  assert.equal(
    p.observe({ ...input, velocity: 0, atMs: 6100, providerAtMs: 6100 }).reason,
    "MOMENTUM",
  );
});
test("causal paired lanes use identical frozen fill and cash; true hold benchmark; incident is always excluded from selection", () => {
  const f = new Fixture();
  assert.ok(
    planFor(f).regressionOnlyMarkets.includes("KXBTC15M-EXCLUDED-FIXTURE"),
  );
  const r = scenario(),
    row = r.rows[0]!;
  assert.deepEqual(row.excluded, []);
  const lanes = row.lanes.filter((l) => l.mode === "REVIEWED");
  assert.equal(lanes.length, 3);
  assert.ok(lanes[0]!.attempts.length);
  assert.ok(lanes[1]!.attempts.length);
  assert.equal(lanes[2]!.attempts.length, 0);
  assert.equal(lanes[2]!.netMicros, "925000");
  assert.ok(lanes.every((l) => l.remaining === 0));
  assert.ok(r.comparisons.every((x) => x.commonEligibleTrades === 1));
  assert.equal(r.liveRolloutEnabled, false);
});
for (const [name, opts] of [
  ["journal gap", { gap: true }],
  ["STOP", { stop: true }],
  ["absent official settlement", { settle: false }],
] as const)
  test(
    name +
      " excludes the whole comparison, unknown net and drawdown are not zero",
    () => {
      const r = scenario(opts);
      assert.ok(
        r.comparisons.every(
          (x) =>
            x.commonEligibleTrades === 0 &&
            x.lanes.every(
              (l) =>
                l.netMicros === null && l.maxClosedTradeDrawdownMicros === null,
            ),
        ),
      );
    },
  );
test("exit cannot precede knowledge of the frozen fill", () => {
  const r = scenario({ lateFill: true });
  assert.ok(
    r.rows[0]!.lanes.every((l) =>
      l.attempts.every((a) => a.atMs >= OPEN + 7001),
    ),
  );
});
test("recross must restart after recovery; operational controls take precedence in each lane", () => {
  const p = new RecrossPolicy();
  const x = {
    lane: "CONFIRMED_RECROSS" as const,
    side: "no" as const,
    buffer: 10,
    velocity: -1,
    fresh: true,
  };
  const at = (t: number, b: number) =>
    p.observe({ ...x, buffer: b, atMs: t, providerAtMs: t }).reason;
  assert.equal(at(10, 10), null);
  assert.equal(at(1500, 0), null);
  assert.equal(at(2010, 12), null);
  assert.equal(at(4010, 12), "RECROSS");
  for (const lane of [
    "CURRENT",
    "CONFIRMED_RECROSS",
    "HOLD_BENCHMARK",
  ] as const)
    for (const hard of ["STOP", "KILL", "EXECUTION_INTEGRITY"] as const)
      assert.equal(
        p.observe({ ...x, lane, atMs: 5000, providerAtMs: 5000, hard }).reason,
        hard,
      );
});

import { compareStudyCohort } from "./cohort";
test("common cohort includes losers and no-fill displacement but not one-sided missing windows", () => {
  const row = (
    market: string,
    i: number,
    net: string,
    filled: number,
    lane: string,
    eligible = true,
  ) => ({
    market,
    openMs: i,
    split: "HOLDOUT",
    eligible,
    netCashDeltaMicros: net,
    entryHundredths: filled,
    lane,
    grossTradingFeesMicros: "1",
    zeroFillAttempts: +!filled,
    partialFillAttempts: 0,
  });
  const rows = (candidate: boolean, incomplete: boolean) => [
    row("a", 1, "100", 100, "C52_C53"),
    row("b", 2, "-80", 100, "C52_C53"),
    row(
      "c",
      3,
      candidate ? "0" : "40",
      candidate ? 0 : 100,
      candidate ? "WARREN_DELAYED" : "C52_C53",
    ),
    row("d", 4, "99999", 100, "C52_C53", !incomplete),
  ];
  const input = ["CHAMPION", "WARREN", "CONTROL", "RECONSIDER"].map(
    (id, i) => ({
      id,
      variant: i ? "CLEAR_CONFIRM_ONLY" : "CHAMPION",
      preparePolicy: i < 2 ? "BASELINE" : id,
      feeMode: "REVIEWED",
      latencyMs: 100,
      markets: rows(i === 3, i === 2),
    }),
  );
  const v = compareStudyCohort(
    input,
    "REVIEWED",
    100,
    "CLEAR_CONFIRM_ONLY",
    "HOLDOUT",
  );
  assert.deepEqual(v.markets, ["a", "b", "c"]);
  assert.deepEqual(v.excludedMarkets, ["d"]);
  assert.equal(v.lanes[0]!.netMicros, "60");
  assert.equal(v.lanes[3]!.netMicros, "20");
  assert.equal(v.lanes[3]!.closedMarketMaxDrawdownMicros, "80");
  assert.equal(v.lanes[3]!.displacedAfterNoFill, 1);
  assert.ok(v.lanes.every((l) => l.losingMarkets === 1));
  assert.ok(
    compareStudyCohort(
      input,
      "REVIEWED",
      100,
      "CLEAR_CONFIRM_ONLY",
      "DEVELOPMENT",
    ).lanes.every((l) => l.netMicros === null),
  );
});

test("late book resume cannot turn a silent interval into a complete study window", () => {
  const f = new Fixture().head();
  for (let i = 0; i < 900; i++) {
    const t = OPEN + i * 1000;
    f.market(t);
    f.fees(t);
    if (i < 11 || i > 19) f.book(t);
    f.btc(t + 1, 3);
  }
  f.end();
  const m = new MatchedReplay(f.exp);
  for (const e of f.events) m.push(e);
  const r = m.finish({ journalIntegrityVerified: true });
  assert.ok(r.coverage[0]!.reasons.includes("BOOK_FRESHNESS_GAP"));
  assert.ok(
    r.matchedStudyComparisons.every((s) => s.commonEligibleMarkets === 0),
  );
});
