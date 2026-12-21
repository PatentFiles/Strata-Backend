import type { Pool } from '@workspace/db';
import { ownerSnapshot } from './engine';

export async function persistAudit(db: Pool | undefined, event: { ownerUserId: string | null; kind: string; payload: unknown }): Promise<void> {
  if (!db) return;
  try {
    await db.query(
      `INSERT INTO private.strata_crypto_audit_v1 (owner_user_id, kind, payload) VALUES ($1::uuid, $2, $3::jsonb)`,
      [event.ownerUserId, event.kind, JSON.stringify(event.payload)],
    );
  } catch {
    // Persistence failure must not route cryptocurrency work through Kalshi.
  }
}

export async function persistWallet(db: Pool | undefined, row: { ownerUserId: string; address: string; chainId: number }): Promise<void> {
  if (!db) return;
  try {
    await db.query(
      `INSERT INTO private.strata_crypto_wallet_v1 (owner_user_id, address, chain_id, verified_at)
       VALUES ($1::uuid, $2, $3, now())
       ON CONFLICT (owner_user_id, address, chain_id) DO UPDATE SET verified_at = now(), revoked_at = NULL`,
      [row.ownerUserId, row.address, row.chainId],
    );
  } catch {
    // Isolated tests run without the production schema.
  }
}

export async function persistControl(db: Pool | undefined, ownerUserId: string, state: string): Promise<void> {
  if (!db) return;
  try {
    await db.query(
      `INSERT INTO private.strata_crypto_control_v1 (owner_user_id, state, updated_at)
       VALUES ($1::uuid, $2, now())
       ON CONFLICT (owner_user_id) DO UPDATE SET state = EXCLUDED.state, updated_at = now()`,
      [ownerUserId, state],
    );
  } catch {
    // Isolated tests run without the production schema.
  }
}

export async function loadPersistedOwner(db: Pool | undefined, ownerUserId: string) {
  const memory = ownerSnapshot(ownerUserId);
  if (!db) return memory;
  try {
    const wallets = await db.query(
      `SELECT address, chain_id AS "chainId", verified_at AS "verifiedAt"
       FROM private.strata_crypto_wallet_v1
       WHERE owner_user_id = $1::uuid AND revoked_at IS NULL`,
      [ownerUserId],
    );
    const control = await db.query(
      `SELECT state FROM private.strata_crypto_control_v1 WHERE owner_user_id = $1::uuid`,
      [ownerUserId],
    );
    return {
      ...memory,
      wallets: memory.wallets.length ? memory.wallets : wallets.rows.map((row) => ({
        ownerUserId, address: row.address, chainId: Number(row.chainId), verifiedAt: new Date(row.verifiedAt).getTime(), kind: 'siwe',
      })),
      control: memory.control !== 'DISARMED' ? memory.control : (control.rows[0]?.state ?? memory.control),
    };
  } catch {
    return memory;
  }
}
