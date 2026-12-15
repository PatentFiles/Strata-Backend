import {WARREN_BOT} from '../strategies/warrenBotIdentity';

/** Optimization only. The final provider sample is independent of RESERVE and
 * MARK. Start its read-only verification alongside MARK, not after it. The
 * original observation clocks and the locked final authority/freshness checks
 * still decide whether anything may be sent. No result here grants authority.
 * Other strategies keep their existing serial ordering. */
export type ProtectiveReadResult<T> = {ok:true;value:T}|{ok:false;error:unknown};
export function startWarrenProtectiveRead<T>(botId:string|undefined,
 independentFinalSample:boolean,read:()=>Promise<T>):Promise<ProtectiveReadResult<T>>|undefined{
 if(botId!==WARREN_BOT||!independentFinalSample)return undefined;
 return Promise.resolve().then(read).then(value=>({ok:true as const,value}),error=>({ok:false as const,error}));
}

/** One real progress heartbeat from the already-owned Warren worker. This
 * cannot resurrect a stale lease, change its fencing token, undo STOP/KILL,
 * extend any price observation, or authorize entries. Final dispatch retains
 * its separate locked account/lease/source checks. DB time avoids host skew. */
export const WARREN_PROTECTIVE_PROGRESS_SQL=`
 UPDATE private.kalshi_account_worker_lease w SET heartbeat_at=clock_timestamp()
 FROM public.v13_production_account a,public.live_execution_config g
 WHERE w.execution_account_id=$1 AND w.owner_user_id=$2::uuid
  AND w.holder_id=$3 AND w.fencing_token=$4::bigint AND w.credential_fingerprint=$5
  AND w.state='owned' AND NOT w.account_kill
  AND w.heartbeat_at>clock_timestamp()-interval '5 seconds' AND w.heartbeat_at<=clock_timestamp()
  AND a.id=w.execution_account_id AND a.owner_user_id=w.owner_user_id
  AND a.key_fingerprint=w.credential_fingerprint AND a.commissioned
  AND a.execution_enabled AND NOT a.kill_switch AND a.subaccount=1 AND a.exchange_index=2
  AND g.id='singleton' AND g.live_execution_enabled AND NOT g.manual_kill_switch
 RETURNING w.arm_requested`;
export async function refreshWarrenProtectiveProgress(
 db:{query(sql:string,args:unknown[]):Promise<{rows:Record<string,unknown>[]}>},
 scope:{accountId:string;ownerId:string;holderId:string;fencingToken:number;fingerprint:string},
):Promise<{ok:true;armRequested:boolean}|{ok:false}>{
 try{
  const r=await db.query(WARREN_PROTECTIVE_PROGRESS_SQL,
   [scope.accountId,scope.ownerId,scope.holderId,scope.fencingToken,scope.fingerprint]);
  if(r.rows.length!==1||typeof r.rows[0]?.arm_requested!=='boolean')return {ok:false};
  return {ok:true,armRequested:r.rows[0].arm_requested};
 }catch{return {ok:false};}
}
const REFUSALS=new Set([
 'protective_exit_orderbook_changed_after_financial_preparation',
 'protective_exit_post_commit_evidence_expired',
 'protective_exit_unknown_marker_unverified',
 'warren_protective_progress_fence_changed',
 'emergency_exit_unknown_position_or_fence_unavailable',
 'emergency_exit_unknown_persistence_unverified',
 'emergency_exit_exact_fee_evidence_unverified',
]);
/** Record the original refusal after the failed attempt, outside the send
 * path. This is a diagnostic, NOT a no-send or fill receipt. It never changes
 * an order, cash, approval, or retry eligibility. No arbitrary error text. */
export async function recordWarrenExitRefusal(db:{query(sql:string,args:unknown[]):Promise<unknown>},
 scope:{ownerId:string;accountId:string;intentId:string},reason:unknown):Promise<void>{
 if(typeof reason!=='string'||!REFUSALS.has(reason))return;
 try{await db.query(`INSERT INTO public.v13_production_observation(id,account_id,kind,payload,digest)
  SELECT 'warren-exit-refusal:'||i.id,i.account_id,'PROTECTIVE_EXIT_REFUSAL',
    jsonb_build_object('id',i.id,'reason',$4::text,'diagnosticOnly',true),
    encode(sha256(convert_to(i.id||':'||$4::text,'UTF8')),'hex')
  FROM public.v13_production_intent i JOIN public.v13_production_account a ON a.id=i.account_id
  WHERE i.id=$1 AND i.account_id=$2 AND a.owner_user_id=$3::uuid AND i.kind='EXIT'
   AND i.exchange_order_id IS NULL AND i.filled_hundredths=0
  ON CONFLICT DO NOTHING`,[scope.intentId,scope.accountId,scope.ownerId,reason]);}catch{/* Cannot alter recovery or order outcome. */}
}