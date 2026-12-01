import {economicExitNotDischarged} from './economicExitDischargeScope';

/**
 * Owner-scoped, database-only explanation of variable top-up preparation gates.
 * No Kalshi API calls, decrypted credentials, financial writes, approvals, or
 * transfers. Passing this check never grants authority: Prepare re-checks the
 * signed provider balances, exposure inventory and all account state.
 */
export const TOPUP_PREPARE_BLOCKERS = [
  'topup_feature_not_enabled',
  'topup_account_not_commissioned',
  'topup_execution_must_be_disabled',
  'topup_kill_switch_required',
  'topup_cash_precision_unverified',
  'topup_account_risk_hold_requires_resolution',
  'topup_reserved_cash_present',
  'topup_open_positions_present',
  'topup_unresolved_order_intents',
  'topup_worker_lease_active',
  'topup_setup_credentials_unavailable',
  'topup_exposure_state_unverified',
] as const;

export type TopupPrepareBlocker = typeof TOPUP_PREPARE_BLOCKERS[number];
export type TopupPrepareReadiness = {
  ok: boolean; reason: string; locallyEligible: boolean;
  blockers: TopupPrepareBlocker[];
  providerCashVerified: false; exchangeExposureVerified: false;
  transferAttempted: false;
};

type Row=Record<string,unknown>;
type Query={query(sql:string,params?:unknown[]):Promise<{rows:Row[]}>};
const UUID=/^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;

/**
 * This SQL intentionally mirrors the durable Prepare gate, including the
 * economically undischarged intent predicate (not simply an order's label).
 * A verified key link is not signing proof; actual secrets are never queried
 * here, and the money-moving handler revalidates signing authority.
 */
export const OWNER_TOPUP_PREPARE_SQL=`
SELECT a.commissioned,a.execution_enabled,a.kill_switch,a.cash_precision_verified,
  a.blocked_reason,a.reserved_micros::text,
  (SELECT count(*)::int FROM public.v13_production_position p
    WHERE p.account_id=a.id AND p.quantity_hundredths>0) AS positions,
  (SELECT count(*)::int FROM public.v13_production_intent i
    WHERE i.account_id=a.id AND i.state NOT IN ('TERMINAL','BLOCKED')${economicExitNotDischarged('i.account_id','i.client_order_id')}) AS intents,
  (SELECT count(*)::int FROM private.kalshi_account_worker_lease l
    WHERE l.execution_account_id=a.id AND l.state='owned') AS workers,
  EXISTS(SELECT 1 FROM public.financial_accounts fa
    JOIN private.provider_connections pc ON pc.financial_account_id=fa.id
    JOIN private.kalshi_connection_credentials c
      ON c.owner_user_id=a.owner_user_id
      AND c.financial_account_id=fa.id AND c.provider_connection_id=pc.id
    WHERE fa.id=a.kalshi_connection_id AND fa.user_id=a.owner_user_id
      AND c.role='account_setup_execution'
      AND c.revoked_at IS NULL AND c.verified_at IS NOT NULL
      AND c.verification_reason='credential_verified'
      AND c.vault_secret_id IS NOT NULL) AS credential_linked
FROM public.v13_production_account a
WHERE a.owner_user_id=$1::uuid AND a.subaccount=1 AND a.exchange_index=2
`;

const unavailable=(reason:string):TopupPrepareReadiness=>({
 ok:false,reason,locallyEligible:false,blockers:[],
 providerCashVerified:false,exchangeExposureVerified:false,transferAttempted:false,
});
const count=(v:unknown):number|null=>{
 const n=typeof v==='number'||typeof v==='string'&&v!==''?Number(v):NaN;
 return Number.isSafeInteger(n)&&n>=0?n:null;
};
export async function readOwnerTopupPrepareReadiness(
 db:Query,ownerId:string,
 env:Partial<Pick<NodeJS.ProcessEnv,'STRATA_OWNER_CASH_TRANSFERS_V1_ENABLED'|
  'STRATA_OWNER_VARIABLE_TOPUP_POST_ENABLED'|'KALSHI_API_ENVIRONMENT'>>=process.env,
):Promise<TopupPrepareReadiness>{
 if(!UUID.test(ownerId))return unavailable('topup_owner_identity_invalid');
 let rows:Row[];
 try{rows=(await db.query(OWNER_TOPUP_PREPARE_SQL,[ownerId])).rows;}
 catch{return unavailable('topup_preflight_read_unavailable');}
 if(rows.length!==1)return unavailable('topup_owner_account_missing_or_ambiguous');
 const a=rows[0]!,blockers:TopupPrepareBlocker[]=[];
 if(env.STRATA_OWNER_CASH_TRANSFERS_V1_ENABLED!=='true'||
    env.STRATA_OWNER_VARIABLE_TOPUP_POST_ENABLED!=='true'||
    env.KALSHI_API_ENVIRONMENT!=='production')blockers.push('topup_feature_not_enabled');
 if(a.commissioned!==true)blockers.push('topup_account_not_commissioned');
 if(a.execution_enabled!==false)blockers.push('topup_execution_must_be_disabled');
 if(a.kill_switch!==true)blockers.push('topup_kill_switch_required');
 if(a.cash_precision_verified!==true)blockers.push('topup_cash_precision_unverified');
 if(a.blocked_reason!==null&&a.blocked_reason!==undefined&&
    a.blocked_reason!=='awaiting_account_commissioning')
  blockers.push('topup_account_risk_hold_requires_resolution');
 if(a.reserved_micros!=='0')blockers.push('topup_reserved_cash_present');
 const positions=count(a.positions),intents=count(a.intents),workers=count(a.workers);
 if(positions===null||intents===null||workers===null)
  blockers.push('topup_exposure_state_unverified');
 else{
  if(positions>0)blockers.push('topup_open_positions_present');
  if(intents>0)blockers.push('topup_unresolved_order_intents');
  if(workers>0)blockers.push('topup_worker_lease_active');
 }
 if(a.credential_linked!==true)blockers.push('topup_setup_credentials_unavailable');
 return {ok:true,reason:blockers.length?'topup_local_preflight_blocked':'topup_local_preflight_passed',
   locallyEligible:blockers.length===0,blockers,
   providerCashVerified:false,exchangeExposureVerified:false,transferAttempted:false};
}
