import type { Pool } from '@workspace/db';
import { logger } from '../logger';
import { hydrateOwner, ownerSnapshot, type ControlState, type PermissionGrant, type Reservation, type TxIntent, type WalletBinding } from './engine';
import { jsonSafe } from './serialize';
import type { CryptoStrategyId } from './identities';

function persistFailed(kind: string, error: unknown): void {
  logger.warn({ kind, reason: error instanceof Error ? error.message : 'persist_failed' }, 'Cryptocurrency persistence failed');
}

export async function persistAudit(db: Pool | undefined, event: { ownerUserId: string | null; kind: string; payload: unknown }): Promise<void> {
  if (!db) return;
  try {
    await db.query(
      `INSERT INTO private.strata_crypto_audit_v1 (owner_user_id, kind, payload) VALUES ($1::uuid, $2, $3::jsonb)`,
      [event.ownerUserId, event.kind, JSON.stringify(event.payload)],
    );
  } catch (error) {
    persistFailed('audit', error);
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
  } catch (error) {
    persistFailed('wallet', error);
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
  } catch (error) {
    persistFailed('control', error);
  }
}

export async function persistPermission(db: Pool | undefined, grant: PermissionGrant): Promise<void> {
  if (!db) return;
  try {
    await db.query(
      `INSERT INTO private.strata_crypto_permission_v1 (id, owner_user_id, address, chain_ids, max_value_wei, max_exposure_wei, expires_at, revoked_at)
       VALUES ($1, $2::uuid, $3, $4::integer[], $5::numeric, $6::numeric, to_timestamp($7 / 1000.0), CASE WHEN $8::bigint IS NULL THEN NULL ELSE to_timestamp($8 / 1000.0) END)
       ON CONFLICT (id) DO UPDATE SET revoked_at = EXCLUDED.revoked_at`,
      [grant.id, grant.ownerUserId, grant.address, grant.chainIds, grant.maxValueWei.toString(), grant.maxExposureWei.toString(), grant.expiresAt, grant.revokedAt],
    );
  } catch (error) {
    persistFailed('permission', error);
  }
}

export async function persistAllocation(db: Pool | undefined, ownerUserId: string, capWei: bigint): Promise<void> {
  if (!db) return;
  try {
    await db.query(
      `INSERT INTO private.strata_crypto_allocation_v1 (owner_user_id, allocated_cap_wei, updated_at)
       VALUES ($1::uuid, $2::numeric, now())
       ON CONFLICT (owner_user_id) DO UPDATE SET allocated_cap_wei = EXCLUDED.allocated_cap_wei, updated_at = now()`,
      [ownerUserId, capWei.toString()],
    );
  } catch (error) {
    persistFailed('allocation', error);
  }
}

export async function persistReservation(db: Pool | undefined, reservation: Reservation): Promise<void> {
  if (!db) return;
  try {
    await db.query(
      `INSERT INTO private.strata_crypto_reservation_v1 (id, owner_user_id, strategy_id, amount_wei, released_at)
       VALUES ($1, $2::uuid, $3, $4::numeric, CASE WHEN $5 THEN now() ELSE NULL END)
       ON CONFLICT (id) DO UPDATE SET released_at = EXCLUDED.released_at`,
      [reservation.id, reservation.ownerUserId, reservation.strategyId, reservation.amountWei.toString(), reservation.released],
    );
  } catch (error) {
    persistFailed('reservation', error);
  }
}

export async function persistIntent(db: Pool | undefined, intent: TxIntent): Promise<void> {
  if (!db) return;
  try {
    await db.query(
      `INSERT INTO private.strata_crypto_intent_v1 (id, owner_user_id, strategy_id, chain_id, state, tx_hash, isolated)
       VALUES ($1, $2::uuid, $3, $4, $5, $6, $7)
       ON CONFLICT (id) DO UPDATE SET state = EXCLUDED.state, tx_hash = EXCLUDED.tx_hash`,
      [intent.id, intent.ownerUserId, intent.strategyId, intent.chainId, intent.state, intent.hash, intent.isolated],
    );
  } catch (error) {
    persistFailed('intent', error);
  }
}

export async function persistEvidence(db: Pool | undefined, kind: string, payload: unknown): Promise<void> {
  if (!db) return;
  try {
    await db.query(
      `INSERT INTO private.strata_crypto_evidence_v1 (kind, payload) VALUES ($1, $2::jsonb)`,
      [kind, JSON.stringify(jsonSafe(payload))],
    );
    await db.query(
      `DELETE FROM private.strata_crypto_evidence_v1 WHERE observed_at < now() - interval '7 days'`,
    );
  } catch (error) {
    persistFailed('evidence', error);
  }
}

export async function loadPersistedOwner(db: Pool | undefined, ownerUserId: string) {
  if (db) {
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
      const permissions = await db.query(
        `SELECT id, address, chain_ids AS "chainIds", max_value_wei AS "maxValueWei", max_exposure_wei AS "maxExposureWei",
                extract(epoch from expires_at) * 1000 AS "expiresAt",
                CASE WHEN revoked_at IS NULL THEN NULL ELSE extract(epoch from revoked_at) * 1000 END AS "revokedAt"
           FROM private.strata_crypto_permission_v1
           WHERE owner_user_id = $1::uuid`,
        [ownerUserId],
      );
      const allocation = await db.query(
        `SELECT allocated_cap_wei AS "allocatedCapWei" FROM private.strata_crypto_allocation_v1 WHERE owner_user_id = $1::uuid`,
        [ownerUserId],
      );
      const reservations = await db.query(
        `SELECT id, strategy_id AS "strategyId", amount_wei AS "amountWei", released_at IS NOT NULL AS released
           FROM private.strata_crypto_reservation_v1
          WHERE owner_user_id = $1::uuid`,
        [ownerUserId],
      );
      const intents = await db.query(
        `SELECT id, strategy_id AS "strategyId", chain_id AS "chainId", state, tx_hash AS hash, isolated
           FROM private.strata_crypto_intent_v1
          WHERE owner_user_id = $1::uuid
          ORDER BY created_at DESC`,
        [ownerUserId],
      );
      hydrateOwner(ownerUserId, {
        control: (control.rows[0]?.state as ControlState | undefined) ?? undefined,
        wallets: wallets.rows.map((row) => ({
          ownerUserId,
          address: row.address,
          chainId: Number(row.chainId),
          verifiedAt: new Date(row.verifiedAt).getTime(),
          kind: 'siwe',
        })) as WalletBinding[],
        permissions: permissions.rows.map((row) => ({
          id: row.id,
          ownerUserId,
          address: row.address,
          chainIds: row.chainIds ?? [8453, 1],
          tokens: ['native'],
          routers: [],
          methods: ['0x04e45aaf'],
          maxValueWei: BigInt(String(row.maxValueWei).split('.')[0] ?? '0'),
          maxExposureWei: BigInt(String(row.maxExposureWei).split('.')[0] ?? '0'),
          maxGasWei: 10n ** 15n,
          expiresAt: Number(row.expiresAt),
          revokedAt: row.revokedAt === null ? null : Number(row.revokedAt),
        })),
        reservations: reservations.rows.map((row) => ({
          id: row.id,
          ownerUserId,
          strategyId: row.strategyId as CryptoStrategyId,
          amountWei: BigInt(String(row.amountWei).split('.')[0] ?? '0'),
          released: Boolean(row.released),
        })) as Reservation[],
        intents: intents.rows.map((row) => ({
          id: row.id,
          ownerUserId,
          strategyId: row.strategyId as CryptoStrategyId,
          chainId: Number(row.chainId),
          state: row.state,
          tx: null,
          hash: row.hash,
          isolated: Boolean(row.isolated),
          reason: null,
        })) as TxIntent[],
        allocatedCapWei: allocation.rows[0] ? BigInt(String(allocation.rows[0].allocatedCapWei).split('.')[0] ?? '0') : undefined,
      });
    } catch (error) {
      persistFailed('load', error);
    }
  }
  return ownerSnapshot(ownerUserId);
}
