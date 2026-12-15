import { Router, type IRouter } from 'express';
import { armTransaction, UUID, type ArmDatabase } from '../lib/strata/ownerArmStore';
import { readStopExposure } from '../lib/strata/stopExposure';

type Ticket = {requestId: string; expectedEpoch: string};
type Scheduled = (owner: string, account: string) => boolean;
const declined = {ok: false, reason: 'expired_ready_not_current_or_not_stopped'} as const;

function confirmed(body: unknown): body is Ticket & {confirm: 'CANCEL_EXPIRED_READY'} {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return false;
  const b = body as Record<string, unknown>;
  return Object.keys(b).sort().join(',') === 'confirm,expectedEpoch,requestId' &&
    b.confirm === 'CANCEL_EXPIRED_READY' && typeof b.requestId === 'string' && UUID.test(b.requestId) &&
    typeof b.expectedEpoch === 'string' && /^[1-9][0-9]{0,18}$/.test(b.expectedEpoch);
}

// Match beginPreparedStart and STOP. The review carries no authority. Confirmation
// takes the account lock before the attempt and lease, then reads fresh exposure.
async function check(db: ArmDatabase, scheduled: Scheduled, owner: string, ticket?: Ticket) {
  return armTransaction(db, async tx => {
    await tx.query(ticket ? 'SET TRANSACTION ISOLATION LEVEL READ COMMITTED' :
      'SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const lock = ticket ? ' FOR UPDATE' : '';
    const accounts = await tx.query(`SELECT id,owner_control_epoch::text AS epoch,
        reserved_micros=0 AND NOT kill_switch AS stopped_ok
      FROM public.v13_production_account
      WHERE owner_user_id=$1::uuid AND subaccount=1 AND exchange_index=2${lock}`, [owner]);
    const account = accounts.rows[0];
    if (accounts.rows.length !== 1 || !account || account.stopped_ok !== true ||
        typeof account.id !== 'string' || typeof account.epoch !== 'string' ||
        (ticket && account.epoch !== ticket.expectedEpoch)) return declined;
    const {id, epoch} = account;
    const scope = [owner, id, epoch];
    // A current epoch is unique per account. Reject unexpected later rows too.
    const attempts = await tx.query(`SELECT request_id::text,
        control_epoch=$3::bigint AND state='READY' AND expires_at<=clock_timestamp() AS eligible,
        expires_at
      FROM private.strata_owner_arm_attempt
      WHERE owner_user_id=$1::uuid AND execution_account_id=$2 AND control_epoch >= $3::bigint
      ORDER BY control_epoch LIMIT 2${lock}`, scope);
    const row = attempts.rows[0];
    if (attempts.rows.length !== 1 || !row || row.eligible !== true ||
        typeof row.request_id !== 'string' || !(row.expires_at instanceof Date) ||
        (ticket && row.request_id !== ticket.requestId)) return declined;
    const requestId = row.request_id;
    const lease = await tx.query(`SELECT state='released' AND NOT account_kill
        AND NOT arm_requested AS idle FROM private.kalshi_account_worker_lease
      WHERE owner_user_id=$1::uuid AND execution_account_id=$2${lock}`, [owner, id]);
    if (lease.rows.length !== 1 || lease.rows[0]?.idle !== true) return declined;
    const claim = await tx.query(`SELECT 1 FROM public.v13_production_observation
      WHERE account_id=$1 AND id='direct-run-claim:'||$2::text`, [id, requestId]);
    if (claim.rows.length || await readStopExposure(tx, id) || scheduled(owner, id) !== false) return declined;
    if (!ticket) return {ok: true, state: 'EXPIRED_READY', requestId, expectedEpoch: epoch,
      expiresAt: row.expires_at.toISOString()};

    // Preserve the immutable receipt. Existing outcome reads project an old
    // epoch as INTERRUPTED. No lease write, account-wide DISARM or worker call.
    const advanced = await tx.query(`UPDATE public.v13_production_account a
      SET owner_control_epoch=owner_control_epoch+1
      WHERE owner_user_id=$1::uuid AND id=$2 AND owner_control_epoch=$3::bigint
        AND EXISTS (SELECT 1 FROM private.strata_owner_arm_attempt r
          WHERE r.request_id=$4::uuid AND r.owner_user_id=a.owner_user_id AND r.execution_account_id=a.id
            AND r.control_epoch=a.owner_control_epoch AND r.state='READY' AND r.expires_at<=clock_timestamp())
      RETURNING owner_control_epoch::text AS epoch`, [...scope, requestId]);
    if (advanced.rows.length !== 1 || advanced.rows[0]?.epoch !== String(BigInt(epoch) + 1n))
      throw Error('expired_ready_epoch_unverified');
    const remaining = await tx.query(`SELECT 1 FROM private.strata_owner_arm_attempt
      WHERE execution_account_id=$1 AND control_epoch >= $2::bigint LIMIT 1`, [id, advanced.rows[0].epoch]);
    if (remaining.rows.length || scheduled(owner, id) !== false) throw Error('expired_ready_scope_changed');
    return {ok: true, state: 'INTERRUPTED', requestId, epoch: advanced.rows[0].epoch, pending: 0};
  });
}

// Mounted only after the same verified AAL2 middleware as /arm/current.
// The session subject is authoritative for every role, including administrators.
export function expiredReadyRouter(db: ArmDatabase, scheduled: Scheduled): IRouter {
  const router: IRouter = Router();
  router.route('/').get(handle).post(handle);
  async function handle(req: import('express').Request, res: import('express').Response) {
    res.set('Cache-Control', 'private, no-store');
    const owner = res.locals.strata?.subject;
    if (typeof owner !== 'string' || !UUID.test(owner)) return void res.status(401).json({ok:false});
    const write = req.method === 'POST';
    if (Object.keys(req.query).length || (write ? !confirmed(req.body) : req.body != null && Object.keys(req.body).length))
      return void res.status(400).json({ok:false, reason:'expired_ready_invalid_request'});
    try {
      const result = await check(db, scheduled, owner, write ? req.body : undefined);
      res.status(result.ok ? 200 : 409).json(result);
    } catch {
      // An interrupted commit is ambiguous. Do not auto-replay.
      res.status(503).json({ok:false, reason:'expired_ready_check_outcome'});
    }
  }
  return router;
}
