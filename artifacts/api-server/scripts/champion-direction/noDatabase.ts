/** Test bundle only. No client, connection configuration or credentials. */
export * from "../../../../lib/db/src/schema";
export {
  PoolCheckoutTimingCapture,
  installPoolCheckoutTiming,
} from "../../../../lib/db/src/poolCheckoutTiming";
export const pool = new Proxy(
  {},
  {
    get() {
      throw Error("OFFLINE_DATABASE_UNAVAILABLE");
    },
  },
);
export const db = pool;
