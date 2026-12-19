import type {RecoveryHoldScope} from './unknownEntryRecoveryHold';
import {readAcknowledgedEntry,type FillOrderGap} from './acknowledgedEntryHistoryGap';

type Query={query(sql:string,args:unknown[]):Promise<{rows:Record<string,unknown>[]}>};
/** Read-only admission for retrying GET visibility in the *currently armed*
 * owning session. A stopped lease is never rearmed by this helper. */
export async function readChampionAcknowledgedSnapshotScope(db:Query,scope:Omit<RecoveryHoldScope,'intentId'>,
 gap:FillOrderGap,signal:AbortSignal){
 signal.throwIfAborted();
 const result=await db.query(`SELECT i.id FROM public.v13_production_account a
  JOIN private.kalshi_account_worker_lease w ON w.execution_account_id=a.id AND w.owner_user_id=a.owner_user_id
  JOIN public.v13_live_money_policy p ON p.id=a.policy_id AND p.execution_account_id=a.id
  JOIN private.kalshi_connection_credentials c ON c.owner_user_id=a.owner_user_id AND c.financial_account_id=a.kalshi_connection_id
  JOIN public.live_execution_config g ON g.id='singleton'
  JOIN public.v13_production_intent i ON i.account_id=a.id
  WHERE a.id=$1 AND a.owner_user_id=$2::uuid AND a.key_fingerprint=$3 AND a.commissioned
   AND a.execution_enabled AND NOT a.kill_switch AND a.blocked_reason IS NULL
   AND w.state='owned' AND w.arm_requested AND NOT w.account_kill
   AND w.holder_id=$4 AND w.fencing_token=$5::bigint AND w.credential_fingerprint=$3
   AND w.financial_account_id=$6::uuid AND w.provider_connection_id=$7::uuid AND w.vault_secret_id=$8::uuid
   AND w.heartbeat_at BETWEEN clock_timestamp()-interval '15 seconds' AND clock_timestamp()
   AND c.key_fingerprint=$3 AND c.financial_account_id=$6::uuid AND c.provider_connection_id=$7::uuid
   AND c.vault_secret_id=$8::uuid AND c.role='restricted_execution' AND c.revoked_at IS NULL
   AND c.verified_at IS NOT NULL AND c.verification_reason='credential_verified'
   AND a.subaccount=1 AND a.exchange_index=2
   AND p.policy_hash=$9 AND p.state='APPROVED' AND g.live_execution_enabled AND NOT g.manual_kill_switch
   AND i.kind='ENTRY' AND i.state='UNKNOWN' AND NOT i.terminal AND i.dispatch_at IS NOT NULL
   AND i.market=$10 AND i.filled_hundredths=0
   AND i.dispatch_at BETWEEN clock_timestamp()-interval '15 seconds' AND clock_timestamp()
  ORDER BY i.created_at,i.id LIMIT 2`,[scope.accountId,scope.ownerId,scope.keyFingerprint,scope.holderId,scope.fencingToken,
   scope.financialAccountId,scope.providerConnectionId,scope.vaultSecretId,scope.policyHash,gap.market]);
 signal.throwIfAborted();
 if(result.rows.length!==1||typeof result.rows[0]!.id!=='string')return null;
 const ack=await readAcknowledgedEntry(db,{...scope,intentId:result.rows[0]!.id},gap);
 signal.throwIfAborted();return ack;
}
