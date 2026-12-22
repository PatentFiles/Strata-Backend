import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

// Extracted from reviewed migration text during the standalone build only.
export function reviewedHostBodies(directory) {
  const gates = {};
  for (const script of [
    'restrictedEnrollAndPostGates',
    'restrictedProviderReadGuard',
    'restrictedReaderProbeGate',
    'restrictedHostEvidence',
  ]) {
    const sql = readFileSync(join(directory, script + '.review-only.sql'), 'utf8').replaceAll('\r\n', '\n');
    for (const match of sql.matchAll(
      /^CREATE FUNCTION private\.(\w+)\([\s\S]+?\bAS (\$\w+\$)([\s\S]*?)\2;/gm,
    )) {
      if (gates[match[1]]) throw Error('duplicate_reader_gate');
      gates[match[1]] = createHash('sha256').update(match[3]).digest('hex');
    }
  }
  if (
    Object.keys(gates).length !== 10 ||
    !gates.guard_reader_host_claim_v1 ||
    !gates.guard_reader_host_consumption_v1 ||
    !gates.reject_reader_host_rewrite_v1
  )
    throw Error('reader_catalog_contract_incomplete');
  return gates;
}
