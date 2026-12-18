/** Only failures returned by the completed, GET-only signed snapshot collector
 * qualify. Do not classify arbitrary error strings in the worker catch block:
 * a matching string from a writer is not proof that retrying is safe. */
const reasons=new Set(['kalshi_read_network_unavailable','kalshi_read_rate_limited','kalshi_read_provider_unavailable']);
const admitted=new WeakMap<Error,string>();
export function transientSignedSnapshotRead(reason:string):Error|null{
 if(!reasons.has(reason))return null;
 const error=new Error(reason);error.name='TransientSignedSnapshotRead';admitted.set(error,reason);return error;
}
export function transientSnapshotRetry(error:unknown,consecutiveFailures:number):{reason:string;delayMs:number}|null{
 if(!(error instanceof Error))return null;const reason=admitted.get(error);if(!reason)return null;
 // Keep the delay below the owning session's lease refresh cadence. The GET
 // client also enforces the venue's actual rate-limit cooldown. Never resubmit
 // an order, replay an uncertain COMMIT, change a reserve or rearm a lease.
 const n=Number.isSafeInteger(consecutiveFailures)&&consecutiveFailures>0?consecutiveFailures:1;
 return {reason,delayMs:1000*2**Math.min(2,n-1)};
}
