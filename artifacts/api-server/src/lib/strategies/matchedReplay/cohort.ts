/** Economic comparison of the *same* holdout windows. The intermediate control
 * is essential: it distinguishes a change in PREPARE timing from a retry effect. */
type Row = {
  market: string;
  openMs: number;
  split: string;
  eligible: boolean;
  netCashDeltaMicros: string | null;
  entryHundredths: number;
  lane: string | null;
  grossTradingFeesMicros: string;
  zeroFillAttempts: number;
  partialFillAttempts: number;
};
type InputLane = {
  id: string;
  variant: string;
  preparePolicy: string;
  feeMode: string;
  latencyMs: number;
  markets: readonly Row[];
};
export function compareStudyCohort(
  input: readonly InputLane[],
  mode: string,
  lag: number,
  primary: string,
  split: string,
) {
  const eligible = input.filter(
    (l) => l.feeMode === mode && l.latencyMs === lag,
  );
  const cases = [
    ["CHAMPION", "CHAMPION", "BASELINE"],
    ["CHAMPION_PLUS_WARREN", primary, "BASELINE"],
    ["PREPARE_CONTROL", primary, "CONTROL"],
    ["ONE_RECONSIDERATION", primary, "RECONSIDER"],
  ] as const;
  const columns = cases.map(([name, variant, policy]) => {
    const matches = eligible.filter(
      (l) => l.variant === variant && l.preparePolicy === policy,
    );
    if (matches.length !== 1) throw Error("STUDY_LANE_IDENTITY_INVALID");
    return {
      name,
      rows: new Map(
        matches[0]!.markets
          .filter((r) => r.split === split)
          .map((r) => [r.market, r]),
      ),
    };
  });
  const universe = [...new Set(columns.flatMap((c) => [...c.rows.keys()]))];
  const cohort = universe
    .filter((k) =>
      columns.every((c) => {
        const r = c.rows.get(k);
        return r?.eligible && r.netCashDeltaMicros !== null;
      }),
    )
    .sort(
      (a, b) =>
        columns[0]!.rows.get(a)!.openMs - columns[0]!.rows.get(b)!.openMs ||
        a.localeCompare(b),
    );
  return {
    feeMode: mode,
    latencyMs: lag,
    split,
    primary,
    observedMarkets: universe.length,
    commonEligibleMarkets: cohort.length,
    excludedMarkets: universe.filter((k) => !cohort.includes(k)),
    markets: cohort,
    lanes: columns.map((c) => {
      let net = 0n,
        peak = 0n,
        drawdown = 0n,
        fees = 0n,
        added = 0,
        displaced = 0,
        displacedAfterNoFill = 0,
        zero = 0,
        partial = 0,
        losers = 0,
        filledMarkets = 0;
      for (const market of cohort) {
        const r = c.rows.get(market)!,
          b = columns[0]!.rows.get(market)!,
          delta = BigInt(r.netCashDeltaMicros!);
        net += delta;
        fees += BigInt(r.grossTradingFeesMicros);
        if (delta < 0n) losers++;
        if (r.entryHundredths > 0) filledMarkets++;
        if (net > peak) peak = net;
        if (peak - net > drawdown) drawdown = peak - net;
        if (r.lane === "WARREN_DELAYED") {
          if (r.entryHundredths > 0 && !b.entryHundredths) added++;
          if (b.entryHundredths > 0) {
            displaced++;
            if (!r.entryHundredths) displacedAfterNoFill++;
          }
        }
        zero += r.zeroFillAttempts;
        partial += r.partialFillAttempts;
      }
      return {
        name: c.name,
        netMicros: cohort.length ? String(net) : null,
        closedMarketMaxDrawdownMicros: cohort.length ? String(drawdown) : null,
        feesMicros: cohort.length ? String(fees) : null,
        losingMarkets: losers,
        filledMarkets,
        added,
        displaced,
        displacedAfterNoFill,
        zeroFillAttempts: zero,
        partialFillAttempts: partial,
      };
    }),
  };
}
