import {randomUUID} from 'node:crypto';

// Captured once at cold start, before any owner request or scheduled work.
// A running worker cannot be relabeled as a drain-only process. An invalid
// setting blocks startup rather than selecting normal trading.
const enabled=process.env.STRATA_SHARED_DRAIN_ENABLED;
if(enabled!==undefined&&enabled!=="false"&&enabled!=="true")throw Error("drain_mode_invalid");
export const sharedDrainOnly=enabled==="true";
export const sharedDrainBoot=sharedDrainOnly?randomUUID():null;
