import type { Pool, PoolClient } from "pg";
import { MaintenanceRefusal } from "./ownerMaintenanceScope";

type InventoryBinding = {
  bridge: string; target: string; bridgeTree: string; targetTree: string;
  project: string; environment: string; service: string;
  deployment: string; replica: string; boot: string;
};

// Transport only. Always pass these exact bytes through the collector's
// Ed25519, boot, clock and locked scope checks. No caching or file fallback.
export async function readSignedEnvelope(
  observer: Pool | PoolClient, binding: InventoryBinding,
): Promise<string> {
  try {
    const { bridge, target, bridgeTree, targetTree, project, environment,
      service, deployment, replica, boot } = binding;
    const result = await observer.query<{ document: string | null }>(
      `SELECT private.strata_read_inventory_v1($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) AS document`,
      [bridge, target, bridgeTree, targetTree, project, environment, service, deployment, replica, boot],
    );
    const document = result.rows[0]?.document;
    if (result.rowCount === 1 && typeof document === "string" &&
        document.length > 0 && Buffer.byteLength(document, "utf8") <= 4096) return document;
  } catch {
    // Suppress raw request, provider and connection details.
  }
  throw new MaintenanceRefusal("drain_inventory_unavailable");
}
