import type { Snapshot } from "../../v13-production/types";
import type { OrderIntent } from "./lifecycle";
import { STRIKE } from "./spec";

export type StrikeCycleResult = {
  authorized: boolean;
  evaluated: boolean;
  reserved: boolean;
  dispatched: boolean;
  submitted: boolean;
  reconciled: boolean;
  intentId: string | null;
  reason: string;
  ordersSubmitted: number;
  reconciliationReason?: string;
};

export function strikeRuntimeIdentity() {
  return { strategyId: STRIKE.id, version: STRIKE.version, executionAuthority: "NONE" as const };
}

export type { OrderIntent, Snapshot };
