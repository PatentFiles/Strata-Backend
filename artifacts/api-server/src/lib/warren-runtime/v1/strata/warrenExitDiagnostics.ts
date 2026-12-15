const REFUSALS=new Set([
 'protective_exit_orderbook_changed_after_financial_preparation',
 'protective_exit_post_commit_evidence_expired',
 'protective_exit_unknown_marker_unverified',
 'protective_exit_final_fence_closed',
 'protective_exit_final_evidence_expired',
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