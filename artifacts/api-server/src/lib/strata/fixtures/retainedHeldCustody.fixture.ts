import assert from "node:assert/strict";
import {setTimeout as pause} from "node:timers/promises";
import {installDecisionBrtiFixture} from "./decisionBrti.fixture";

// Install after the signed setup fill and before starting the successful claim.
// The fourth delivered BRTI read requires the previous held cycles to return.
export async function observeClaimedCustody(readState: () => Promise<Record<string, unknown>>) {
  const before = await readState();
  const prices = ["100100", "99950", "99960", "99970"];
  let reads = 0;
  installDecisionBrtiFixture(async () => ({
    price: prices[Math.min(reads, prices.length - 1)]!,
    observed: () => { reads++; },
  }));
  return async (exchange: {summary(): {quantity: number; posts: number}}) => {
    const deadline = Date.now() + 20_000;
    while (reads < 4 && Date.now() < deadline) await pause(25);
    assert(reads >= 4, "expected four BRTI deliveries in the held worker");
    const state = await readState();
    assert.deepEqual(state.positions, before.positions);
    assert.deepEqual(state.intents, before.intents);
    assert.deepEqual(state.events, before.events);
    assert.equal(state.exit_reservations, null);
    const account = state.account as {cash_micros: number; reserved_micros: number; blocked_reason: unknown};
    assert.deepEqual([account.cash_micros, account.reserved_micros, account.blocked_reason], [23_720_000, 3_000_000, null]);
    const forbidden = ["DIRECT_HELD_LIVE_V1", "DIRECT_ENTRY_LIVE_V1", "COOPERATIVE_HELD_RETIRED"];
    assert(!(state.observations as {kind: string}[]).some(row => forbidden.includes(row.kind)));
    assert.equal(exchange.summary().quantity, 300);
    assert.equal(exchange.summary().posts, 0);
    return state;
  };
}
