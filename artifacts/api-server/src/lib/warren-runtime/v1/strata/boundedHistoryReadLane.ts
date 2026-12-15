// One global/credential concurrency ceiling for the actual venue member.
// Separate strategy processes must not multiply its allowed requests. No
// history, price, balance, order state or strategy policy crosses this bridge.
export * from '../../../strata/boundedHistoryReadLane';
