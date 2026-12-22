import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import * as schema from "./schema";
import {installPoolCheckoutTiming} from "./poolCheckoutTiming";
export {PoolCheckoutTimingCapture,installPoolCheckoutTiming} from "./poolCheckoutTiming";
export type {PoolCheckoutTiming} from "./poolCheckoutTiming";
import { observeIdlePoolErrors } from "./poolErrors";

const { Pool } = pg;

if (!process.env.DATABASE_URL) {
  throw new Error(
    "DATABASE_URL must be set. Did you forget to provision a database?",
  );
}

import {poolConfig} from './poolConfig';
export {poolConfig} from './poolConfig';

import {sharedRuntimeConfig,monitorSharedPool} from './sharedSessionBudget';

// The default uses the original pool constructor with no budget monitor.
// An unrecognized profile must go through validation and fail before checkout.
const profile = process.env.STRATA_SHARED_SESSION_BUDGET;
const useDefaultPool = profile === undefined || profile === 'off';
export const pool = useDefaultPool
  ? new Pool(poolConfig(process.env.DATABASE_URL))
  : new Pool(sharedRuntimeConfig(poolConfig(process.env.DATABASE_URL), process.env, process.argv[1]));
if (!useDefaultPool) monitorSharedPool(pool, process.env, process.argv[1]);
installPoolCheckoutTiming(pool);
observeIdlePoolErrors(pool);
export const db = drizzle(pool, { schema });
export type { Pool, PoolClient } from "pg";

export * from "./schema";
