import {independentRuntimeStatus,loadIndependentQualification} from './runtimeStatus';
import type {QualifiedEvidence} from './qualification';import {requireThat} from './spec';
type Query={query(sql:string,values:unknown[]):Promise<{rows:Record<string,unknown>[]}>};
export function createIndependentWarrenStatus(deps:{db:Query;runtimeRole:()=>string;qualification?:()=>QualifiedEvidence|null}){
 return {async status(owner:string){
  requireThat(/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(owner),'owner_identity_invalid');
  requireThat(deps.runtimeRole()==='WARREN','isolated_runtime_required');
  const r=await deps.db.query(`SELECT a.id,s.bot_id FROM public.v13_production_account a
   JOIN private.strata_owner_bot_selection s ON s.execution_account_id=a.id AND s.owner_user_id=a.owner_user_id
   WHERE a.owner_user_id=$1::uuid AND s.bot_id='warren-buffett-delayed-cross-v1' AND a.subaccount=1 AND a.exchange_index=2
   ORDER BY a.id LIMIT 2`,[owner]);
  requireThat(r.rows.length===1&&typeof r.rows[0]!.id==='string','owned_warren_account_required');
  return {ok:true as const,accountId:r.rows[0]!.id as string,selectedLiveBotId:r.rows[0]!.bot_id,
   ...independentRuntimeStatus((deps.qualification??loadIndependentQualification)())};
 }};
}
export type IndependentWarrenStatusService=ReturnType<typeof createIndependentWarrenStatus>;
