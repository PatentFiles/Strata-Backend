/** Trusted database routing only. The browser cannot choose an execution engine. */
// This zero-dependency scope is also loaded directly by Node for recovery.
export const GTB_ID='gtb-get-the-bag-v1' as const;
export const CHAMPION_RUNTIME_BOT='v13-champion-2-c52-confirm53' as const;
export const WARREN_RUNTIME_BOT='warren-buffett-delayed-cross-v1' as const;
export const STRIKE_RUNTIME_BOT='strike-quantitative-v4' as const;
export const FIXED_RUNTIME_BOT='strike-fixed-reversal-ten' as const;
export const TRIAL_RUNTIME_BOT='strike-quantitative-v5-trial' as const;
export const V5_RUNTIME_BOT='strike-quantitative-v5' as const;
export const V5_DATA_RUNTIME_BOT='strike-quantitative-v5-data' as const;
export type RuntimeBotId=typeof GTB_ID|typeof CHAMPION_RUNTIME_BOT|typeof WARREN_RUNTIME_BOT|typeof STRIKE_RUNTIME_BOT|typeof V5_DATA_RUNTIME_BOT|typeof V5_RUNTIME_BOT|typeof TRIAL_RUNTIME_BOT|typeof FIXED_RUNTIME_BOT;
export type RuntimeScopeDb={query(sql:string,values?:unknown[]):Promise<{rows:Record<string,unknown>[]}>};
export function warrenServiceRuntime(bot:unknown):boolean{
 return bot===GTB_ID||bot===WARREN_RUNTIME_BOT||bot===STRIKE_RUNTIME_BOT||bot===V5_DATA_RUNTIME_BOT||bot===V5_RUNTIME_BOT||bot===TRIAL_RUNTIME_BOT||bot===FIXED_RUNTIME_BOT;
}
export async function ownedRuntimeBot(db:RuntimeScopeDb,owner:string,account:string):Promise<RuntimeBotId>{
 if(!/^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(owner)||
  !/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/.test(account))throw Error('bot_runtime_owner_scope_invalid');
 const result=await db.query(`SELECT a.id,s.bot_id,
  COALESCE((SELECT jsonb_agg(DISTINCT COALESCE(i.decision->'source'->>'bot_strategy_id',
    CASE WHEN i.id IS NOT NULL AND i.direct_source_id IS NULL THEN 'v13-champion-2-c52-confirm53' END))
   FROM public.v13_production_position pos LEFT JOIN public.v13_production_intent i ON i.id=pos.id
    AND i.account_id=pos.account_id AND i.kind='ENTRY' AND i.market=pos.market AND i.side=pos.side
   WHERE pos.account_id=a.id AND pos.quantity_hundredths<>0),'[]'::jsonb) AS position_bots
  FROM public.v13_production_account a
  LEFT JOIN private.strata_owner_bot_selection s ON s.execution_account_id=a.id AND s.owner_user_id=a.owner_user_id
  WHERE a.id=$1 AND a.owner_user_id=$2::uuid LIMIT 2`,[account,owner]);
 if(result.rows.length!==1||result.rows[0].id!==account)throw Error('bot_runtime_owner_scope_unverified');
 const row=result.rows[0],bot=row.bot_id===null?CHAMPION_RUNTIME_BOT:row.bot_id;
 if(bot!==GTB_ID&&bot!==CHAMPION_RUNTIME_BOT&&bot!==WARREN_RUNTIME_BOT&&bot!==STRIKE_RUNTIME_BOT&&bot!==V5_DATA_RUNTIME_BOT&&bot!==V5_RUNTIME_BOT&&bot!==TRIAL_RUNTIME_BOT&&bot!==FIXED_RUNTIME_BOT)throw Error('bot_runtime_selection_unrecognized');
 if(!Array.isArray(row.position_bots)||row.position_bots.some(value=>value!==bot))
  throw Error('bot_runtime_open_position_origin_mismatch');
 return bot;
}
