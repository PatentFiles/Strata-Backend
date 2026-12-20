import { STRIKE } from "./spec";

/** Production binding stays closed. This module never signs, submits, reserves
 * cash in the ledger, or schedules a worker. */
export const STRIKE_PRODUCTION = Object.freeze({
  strategyId: STRIKE.id,
  version: STRIKE.version,
  selectionEnabled: false,
  liveActivationReady: false,
  executionAuthority: "NONE" as const,
  reason: "STRIKE_LIVE_QUALIFICATION_INCOMPLETE",
});

export function refuseStrikeSelection(botId: string) {
  if (botId !== STRIKE.id) return null;
  return {
    ok: false as const,
    reason: STRIKE_PRODUCTION.reason,
    selectionChanged: false as const,
    workerStarted: false as const,
    ordersSubmitted: false as const,
  };
}

export function productionDispatch() {
  return {
    ...STRIKE_PRODUCTION,
    ordersSubmitted: 0,
    financialWrites: 0,
    workerStarted: false,
  };
}
