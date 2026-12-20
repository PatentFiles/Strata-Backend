import { writeFileSync } from 'node:fs';

const secret = /(?:api[_-]?key|private[_-]?key|authorization|password|secret|credential)/i;

/** Redacted export of an observation the existing publisher already holds.
 * This module never opens a socket, signs a request or stores credentials. */
export function writePublisherSnapshot(path, snapshot, now = Date.now()) {
  if (!path) throw new Error('brti_export_path_required');
  if (!snapshot || snapshot.source !== 'EXISTING_BRTI_PUBLISHER') throw new Error('brti_snapshot_invalid');
  if (!Number.isFinite(snapshot.priceUsd) || !Number.isFinite(snapshot.sourceAtMs)) throw new Error('brti_snapshot_invalid');
  if (now - snapshot.sourceAtMs > 3_000 || snapshot.sourceAtMs > now + 2_000) throw new Error('brti_snapshot_stale');
  const body = {
    source: 'EXISTING_BRTI_PUBLISHER',
    priceUsd: snapshot.priceUsd,
    sourceAtMs: snapshot.sourceAtMs,
    tradingAuthority: false,
    credentialsStored: false,
  };
  for (const key of Object.keys(body)) {
    if (key !== 'credentialsStored' && secret.test(key)) throw new Error('credential_material_rejected');
  }
  writeFileSync(path, JSON.stringify(body), { mode: 0o600 });
  return body;
}
