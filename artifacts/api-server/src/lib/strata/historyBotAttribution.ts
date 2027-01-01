import {V13_CHAMPION_PARAMETER_SET} from '@workspace/v13-strategy';
import {isEntryRefusalAuditCode} from '../v13-production/entryRefusalAudit';
import {WARREN_BOT} from '../strategies/warrenBotIdentity';
import {FIXED_ID,V5_TRIAL_ID,WARREN_V5_BOT_ID,WARREN_V5_DATA_BOT_ID} from '../strike/v5/spec';
import {STRIKE_WARREN_BOT} from '../strategies/warrenStrikeIdentity';

/** Export evidence, never execution authority. Historical attribution is
 * explicitly labelled as inferred unless the immutable event records a bot. */
export type HistoryBotSource =
  'RECORDED_OBSERVATION'|'RECORDED_INTENT'|'SELECTION_HISTORY_INFERRED'|
  'WARREN_REASON_INFERRED'|'UNATTRIBUTED';
type HistoryRow={row_id:string;observed_at:string;account_id:string;record_type:string;
  reason_code:string|null;details:Record<string,unknown>;[key:string]:unknown};
type Selection={execution_account_id:string;to_bot_id:string;approved_at:string;release_sha:string};
type Reader={query(sql:string,args?:unknown[]):Promise<{rows:Record<string,unknown>[]}>};
const CHAMPION=V13_CHAMPION_PARAMETER_SET.id;
import {GTB_ID} from '../gtb/identity';
const isBot=(value:unknown):value is string=>value===GTB_ID||value===CHAMPION||value===WARREN_BOT||value===STRIKE_WARREN_BOT||value===FIXED_ID||value===V5_TRIAL_ID||value===WARREN_V5_BOT_ID||value===WARREN_V5_DATA_BOT_ID;
const object=(v:unknown):v is Record<string,unknown>=>v!==null&&typeof v==='object'&&!Array.isArray(v);
const clean=(value:unknown)=>isBot(value)?value:null;
const label=(bot:string|null)=>bot===GTB_ID?'GTB · Get the Bag':bot===FIXED_ID?'STRIKE One-Second Reversal':bot===V5_TRIAL_ID?'STRIKE V5 Live Trial':bot===WARREN_V5_BOT_ID?'STRIKE V5 Reversal':
 bot===WARREN_V5_DATA_BOT_ID?'Warren V5 Data Collection (No Orders)':bot===STRIKE_WARREN_BOT?'Warren Buffett — STRIKE V4':bot===WARREN_BOT?'Warren Buffett (legacy delayed-cross)':bot===CHAMPION?'C52/C53':null;

// Report only the recorded check. A later diagnostic sample cannot establish the guard clock.
function finalRefusalDetail(code:unknown):string|undefined{
 if(!isEntryRefusalAuditCode(code))return;
 switch(code){
  case 'final_ask_above_sealed_limit':return 'The final ask exceeded the approved price limit.';
  case 'fee_comparison_refused':return 'The final fee comparison failed.';
  case 'quote_stale_or_invalid':return 'The final quote failed its freshness check.';
  case 'fee_evidence_stale_or_invalid':return 'The final fee evidence failed its freshness check.';
  default:return;
 }
}

/** Prefer an immutable execution source over a mutable current selection.
 * If the source lacks bot identity, a same-release historical selection can
 * help with research, but its result is never called a recorded fact. */
export function attributeBot(row:HistoryRow,selections:Selection[]):HistoryRow{
 const details=object(row.details)?row.details:{};
 const facts=object(details.facts)?details.facts:{};
 const recorded=row.record_type==='LIVE_DECISION'?clean(facts.botId):clean(details.botId);
 let bot=recorded;
 let source:HistoryBotSource=recorded?
  (row.record_type==='LIVE_DECISION'?'RECORDED_OBSERVATION':'RECORDED_INTENT'):'UNATTRIBUTED';
 if(!bot&&row.record_type==='LIVE_DECISION'&&typeof row.reason_code==='string'&&
   row.reason_code.startsWith('warren_')){
  bot=WARREN_BOT;source='WARREN_REASON_INFERRED';
 }
 if(!bot){
  const observed=Date.parse(row.observed_at),release=details.releaseSha;
  if(Number.isFinite(observed)&&typeof release==='string'){
   const candidates=selections.filter(s=>s.execution_account_id===row.account_id&&
      Number.isFinite(Date.parse(s.approved_at))&&Date.parse(s.approved_at)<observed);
   const latest=candidates.at(-1);
   if(latest&&latest.release_sha===release&&isBot(latest.to_bot_id)){
    bot=latest.to_bot_id;source='SELECTION_HISTORY_INFERRED';
   }
  }
 }
 // This callback is advisory: the immutable ledger, not this decision
 // row, is the source of truth for submission, fills, and reconciliation.
 const explanation=row.record_type==='LIVE_DECISION'&&details.stage==='DISPATCH'&&
  row.reason_code==='direct_entry_observed_dispatch_returned'&&!row.reason_detail
  ?{reason_detail:'Dispatcher finished evaluating this signal. This is not a separate order or fill; see the linked ledger intent for the exchange outcome.'}:{};
 const refusal=recorded===CHAMPION&&row.record_type==='LIVE_DECISION'&&details.stage==='DISPATCH'&&
  row.status==='BLOCKED'&&row.reason_code==='production_final_fee_or_quote_changed'&&row.reason_detail==null
  ?finalRefusalDetail(facts.entryRefusalAudit):undefined;
 return {...row,...explanation,...(refusal?{reason_detail:refusal}:{}),bot_id:bot,bot_name:label(bot),bot_source:source};
}

/** History selects only the already owner-scoped result page (<= 1000 rows).
 * This read does not discover other accounts, change money, or enrich an
 * immutable event with the current bot. If history is excessive, mark unknown
 * rather than accidentally assigning the wrong strategy. */
export async function attributeHistoryPage<T extends HistoryRow>(db:Reader,rows:T[]):Promise<
 (T&{bot_id:string|null;bot_name:string|null;bot_source:HistoryBotSource})[]>{
 if(!rows.length)return [];
 const needsHistory=rows.some(r=>{
  const d=r.details,f=object(d.facts)?d.facts:{};
  return !isBot(r.record_type==='LIVE_DECISION'?f.botId:d.botId)&&
   !(r.record_type==='LIVE_DECISION'&&r.reason_code?.startsWith('warren_'));
 });
 let selections:Selection[]=[];
 if(needsHistory){
  const ids=[...new Set(rows.map(r=>r.account_id))];
  const high=rows.reduce((m,r)=>Date.parse(r.observed_at)>Date.parse(m)?r.observed_at:m,rows[0].observed_at);
  const data=await db.query(`SELECT h.execution_account_id,h.to_bot_id,h.approved_at::text AS approved_at,h.release_sha
    FROM private.strata_owner_bot_selection_history h
    JOIN public.v13_production_account a ON a.id=h.execution_account_id AND a.owner_user_id=h.owner_user_id
    WHERE h.execution_account_id=ANY($1::text[]) AND h.approved_at<=$2::timestamptz
    ORDER BY h.approved_at ASC,h.revision ASC LIMIT 10001`,[ids,high]);
  if(data.rows.length<=10000)selections=data.rows as Selection[];
 }
 return rows.map(r=>attributeBot(r,selections) as T&{bot_id:string|null;bot_name:string|null;bot_source:HistoryBotSource});
}
