import {FreshHeldExitNoLongerQualifies,ExactPreparedExitPending} from './executor';
/** These classes originate only at trusted pre-send boundaries. A string with
 * the same text is not evidence of no send. Unknown financial errors, stale
 * leases and KILL continue through the original fail-closed handling. */
export function isRecoverableHeldObservation(error:unknown):error is FreshHeldExitNoLongerQualifies|ExactPreparedExitPending{
 return error instanceof FreshHeldExitNoLongerQualifies||error instanceof ExactPreparedExitPending;
}
