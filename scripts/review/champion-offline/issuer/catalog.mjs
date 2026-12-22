// This describes an observed schema for offline review. It never certifies
// authority, even when all four names exist and the inert guard is gone.
export function classify(rows) {
  const denied = { issuerReady: false, permissionRecorded: false, executionAuthority: 'NONE' };
  if (!Array.isArray(rows) || rows.length !== 1) return { ...denied, reason: 'unverified' };
  const row = rows[0];
  if (row?.present === false && row?.inert === false) return { ...denied, reason: 'missing_or_partial' };
  if (row?.present === true && row?.inert === true) return { ...denied, reason: 'inert' };
  return { ...denied, reason: 'unverified' };
}
