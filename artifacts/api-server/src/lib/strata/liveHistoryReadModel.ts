import {pool,type Pool} from "@workspace/db";
import {GTB_ID} from '../gtb/identity';
import {attributeHistoryPage} from './historyBotAttribution';
import {resolveHistorySession} from './historySessions';
import {V13_CHAMPION_PARAMETER_HASH,V13_CHAMPION_PARAMETER_SET} from '@workspace/v13-strategy';

// Legacy Champion sources omit bot_strategy_id but seal their exact parameter
// identity. Explicit bot identity always wins, including unknown identities.
// These are internal SQL expressions, never caller-supplied SQL or current bot
// selections. Warren records must not inherit Champion attribution from base rules.
const recordedBotSql=(source:string)=>`CASE WHEN ${source} ? 'bot_strategy_id'
 THEN ${source}->>'bot_strategy_id'
 WHEN ${source}->>'strategy_parameter_set_id'='${V13_CHAMPION_PARAMETER_SET.id}'
  AND ${source}->>'strategy_parameter_hash'='${V13_CHAMPION_PARAMETER_HASH}'
 THEN '${V13_CHAMPION_PARAMETER_SET.id}' END`;


// V4.1's original monitor mislabeled two ordinary abstentions as BLOCKED.
// Project only that exact recorded strategy/configuration and observation shape.
// Keep the immutable journal outcome in details; never recast execution errors,
// real budget/data failures, or Champion records. The narrow cohort uses scalar
// columns so history pagination does not read every row's wide facts payload.
export const recordedDecisionOutcomeSql=(d:string)=>`CASE WHEN ${d}.outcome='BLOCKED'
 AND ${d}.stage='OBSERVATION' AND ${d}.signal='PASS' AND ${d}.direction='NONE'
 AND ${d}.strategy_version='4.1.0'
 AND ${d}.strategy_parameter_hash='bec882bd6b9f3858d55fa8fff022f5f0b5de5e68331352017001e54f5269fbc6'
 AND ${d}.reason_code IN ('win_probability_below_target','close_guard')
 THEN 'PASS' ELSE ${d}.outcome END`;

const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DAY=86400000;
const STATUSES=new Set(["PASS","QUALIFIED","BLOCKED","ERROR","PREPARED","SUBMISSION_UNCERTAIN","ORDER_SUBMITTED","PARTIALLY_FILLED","FILLED_OPEN","FILLED_EXIT","CANCELED_UNFILLED","SETTLED_WIN","SETTLED_LOSS","BREAKEVEN","CLOSED_WIN","CLOSED_LOSS"]);
export class LiveHistoryRequestError extends Error {
 constructor(readonly status:400|403,reason:string){super(reason);}
}
type Actor={subject:string;role:string|null};
type Query={period:"range"|"all"|"session";sessionId:string|null;scope:"own"|"all";account:string|null;from:string;to:string;status:string|null;direction:string|null;market:string|null;strategy:string|null;reason:string|null;recordType:"LIVE_DECISION"|"LEDGER_INTENT"|null;beforeAt:string|null;beforeId:string|null;limit:number};
function invalid():never{throw new LiveHistoryRequestError(400,"invalid_live_history_filters");}
export function parseLiveHistoryQuery(raw:Record<string,unknown>,actor:Actor,now=Date.now(),mode:"screen"|"export"="screen"):Query {
 if(!UUID.test(actor.subject))throw new LiveHistoryRequestError(403,"live_history_owner_required");
 const keys=["period","sessionId","scope","account","from","to","status","direction","market","strategy","reason","recordType","cursor","limit"];
 if(Object.keys(raw).some(k=>!keys.includes(k)))invalid();
 const get=(k:string,max=200):string|null=>{
  const x=raw[k];
  if(x===undefined)return null;
  if(typeof x!=="string"||x.length===0||x.length>max||/[\u0000-\u001f]/.test(x))invalid();
  return x as string;
 };
 const scope=get("scope")??"own";
 if(scope!=="own"&&scope!=="all")invalid();
 if(scope==="all"&&actor.role!=="ADMIN")throw new LiveHistoryRequestError(403,"administrator_scope_required");
 const period=get("period")??"range",sessionId=get("sessionId");
 if(!["range","all","session"].includes(period)||(period==="session"?(!sessionId||!UUID.test(sessionId)):sessionId!==null))invalid();
 const to=get("to")??new Date(now).toISOString();
 if(!Number.isFinite(Date.parse(to)))invalid();
 const from=get("from")??new Date(period==="range"?Date.parse(to)-30*DAY:0).toISOString();
 const start=Date.parse(from),end=Date.parse(to);
 if(!Number.isFinite(start)||!Number.isFinite(end)||end<start||(mode==="screen"&&period==="range"&&end-start>90*DAY)||start<0||end>now+60000)invalid();
 const status=get("status"),direction=get("direction"),account=get("account");
 const recordType=get('recordType');
 if(recordType!==null&&!['LIVE_DECISION','LEDGER_INTENT'].includes(recordType))invalid();
 if(status&&!STATUSES.has(status))invalid();
 if(direction&&!["UP","DOWN","NONE"].includes(direction))invalid();
 const rawLimit=get("limit"),limit=rawLimit===null?50:Number(rawLimit);
 if(rawLimit!==null&&!/^\d+$/.test(rawLimit)||!Number.isSafeInteger(limit)||limit<1||limit>(mode==="export"?1000:100))invalid();
 let beforeAt:string|null=null,beforeId:string|null=null;
 const cursor=get("cursor",1024);
 if(cursor){
  try{
   const v:unknown=JSON.parse(Buffer.from(cursor,"base64url").toString("utf8"));
   if(!Array.isArray(v)||v.length!==2||typeof v[0]!=="string"||!Number.isFinite(Date.parse(v[0]))||
    typeof v[1]!=="string"||!/^(?:decision|intent):[A-Za-z0-9._:-]{1,200}$/.test(v[1]))invalid();
   beforeAt=v[0];beforeId=v[1];
  }catch{invalid();}
 }
 return {period:period as Query["period"],sessionId,scope:scope as Query["scope"],recordType:recordType as Query["recordType"],account,from:new Date(start).toISOString(),to:new Date(end).toISOString(),
  status,direction,market:get("market",128),strategy:get("strategy",80),reason:get("reason",128),beforeAt,beforeId,limit};
}

// All rows derive from the owner-bound production ledger or the new
// independent-observation journal. Historical source facts are projected
// only from an actual retained intent, never from the paper evaluations table.
// Realized event amounts are counted ONCE, separately from closed-trade totals.
// Evaluate only the specific STRIKE rows. A terminal order on the same
// account, market and two identifiers is required before resolving a past
// receipt alert. The outcome recorded at the time remains in the audit log.
export const strikeActivitySql = `CASE
 WHEN d.outcome='ERROR' AND d.stage='DISPATCH' AND d.reason_code='ack_unknown'
 THEN CASE WHEN d.facts->>'strategyId'='strike-quantitative-v4' AND EXISTS (
   SELECT 1 FROM public.v13_production_intent receipt
   WHERE receipt.id=d.facts->>'intentId' AND receipt.account_id=d.execution_account_id
    AND receipt.exchange_order_id=NULLIF(d.facts->>'orderId','') AND receipt.market=d.market_ticker
    AND receipt.decision->>'strategyId'='strike-quantitative-v4'
    AND receipt.decision->>'version'=d.strategy_version AND receipt.dispatch_at<=d.observed_at
    AND receipt.terminal AND receipt.state='TERMINAL'
 ) THEN 'VERIFIED_RECEIPT' END
 WHEN d.outcome='BLOCKED' AND d.stage='OBSERVATION' AND d.signal='PASS' AND d.direction='NONE'
  AND d.reason_code IN ('book_liquidity_unavailable','market_rollover_pending','stop','stop_completed','settlement_pending')
 THEN CASE WHEN d.facts->>'strategyId'='strike-quantitative-v4' AND d.facts->>'orderId' IS NULL
   THEN CASE WHEN d.reason_code IN ('stop','stop_completed') THEN 'STOP'
             WHEN d.reason_code='settlement_pending' THEN 'SETTLEMENT'
             ELSE 'QUOTE_WAIT' END END
 END`;

function historySql(intentIdsOnly=false){return `
WITH accounts AS MATERIALIZED (
 SELECT a.id,p.display_name AS display_name,a.owner_user_id
 FROM public.v13_production_account a
 LEFT JOIN public.profiles p ON p.id=a.owner_user_id
 WHERE a.owner_user_id IS NOT NULL AND a.subaccount=1 AND a.exchange_index=2
 AND ($2::boolean OR a.owner_user_id=$1::uuid)
 AND ($3::text IS NULL OR a.id=$3)
), intents AS MATERIALIZED (
 SELECT i.*,a.display_name,a.owner_user_id,
  (i.kind='ENTRY' AND i.decision->>'strategyId'='${GTB_ID}'
    AND i.decision#>>'{source,bot_strategy_id}'='${GTB_ID}') IS TRUE AS gtb_entry,
  CASE WHEN i.kind='EXIT' THEN i.decision->'ownedEvaluation'->'source'
    ELSE i.decision->'source' END AS history_source
 FROM public.v13_production_intent i JOIN accounts a ON a.id=i.account_id
 LEFT JOIN public.v13_production_intent parent_entry ON $16::boolean AND i.kind='EXIT'
   AND parent_entry.id=i.parent_id AND parent_entry.account_id=i.account_id AND parent_entry.kind='ENTRY'
 -- Session ownership follows the opening trade, including exits after a reset.
 WHERE coalesce(parent_entry.created_at,i.created_at) BETWEEN $4::timestamptz AND $5::timestamptz
 AND ($17::timestamptz IS NULL OR coalesce(parent_entry.created_at,i.created_at)<$17::timestamptz)
 AND ($15::text IS DISTINCT FROM 'LIVE_DECISION')
 AND ($14::text[] IS NULL OR i.id=ANY($14::text[]))
), exit_refusals AS MATERIALIZED (
 -- Resolve the first recorded refusal once for the filtered intent cohort.
 -- A correlated lateral scan here previously scanned the entire observation
 -- journal once per EXIT, timing out even when the requested page was small.
 SELECT DISTINCT ON (o.account_id,o.payload->>'id') o.account_id,
   o.payload->>'id' AS intent_id,o.payload->>'reason' AS reason,o.observed_at
 FROM public.v13_production_observation o JOIN intents i
   ON i.kind='EXIT' AND i.account_id=o.account_id AND i.id=o.payload->>'id'
 WHERE o.kind='PROTECTIVE_EXIT_REFUSAL' AND o.payload->>'diagnosticOnly'='true'
   AND o.payload->>'reason' ~ '^[a-z][a-z0-9_]{0,127}$'
 ORDER BY o.account_id,o.payload->>'id',o.observed_at,o.id
), ledger_rows AS MATERIALIZED (
 SELECT 'intent:'||i.id AS row_id,i.created_at AS observed_at,
   i.account_id,COALESCE(NULLIF(btrim(i.display_name),''),'Unnamed account') AS account_name,
   i.market AS market,CASE i.side WHEN 'YES' THEN 'UP' WHEN 'NO' THEN 'DOWN' END AS direction,
   i.decision->'source'->>'signal' AS signal,
   CASE
    WHEN i.state='BLOCKED' THEN 'BLOCKED'
    WHEN i.state='UNKNOWN' OR (i.state='DISPATCHED' AND i.exchange_order_id IS NULL) THEN 'SUBMISSION_UNCERTAIN'
    -- A buy used entirely to offset a GTB position is a closing fill.
    -- The original position already carries the pair's win, loss or flat.
    WHEN offset_buy.complete THEN 'FILLED_EXIT'
    WHEN i.kind='ENTRY' AND i.filled_hundredths>0 AND i.terminal AND pos.id IS NOT NULL AND pos.quantity_hundredths=0
      THEN CASE WHEN pos.realized_pnl_micros=0 THEN 'BREAKEVEN'
        WHEN EXISTS (SELECT 1 FROM public.v13_production_event s WHERE s.account_id=i.account_id AND s.intent_id=i.id AND s.kind='SETTLEMENT')
          THEN CASE WHEN pos.realized_pnl_micros>0 THEN 'SETTLED_WIN' ELSE 'SETTLED_LOSS' END
        ELSE CASE WHEN pos.realized_pnl_micros>0 THEN 'CLOSED_WIN' ELSE 'CLOSED_LOSS' END END
    WHEN i.filled_hundredths>0 AND NOT i.terminal THEN 'PARTIALLY_FILLED'
    WHEN i.filled_hundredths>0 AND i.kind='EXIT' THEN 'FILLED_EXIT'
    WHEN i.filled_hundredths>0 THEN 'FILLED_OPEN'
    WHEN i.exchange_order_id IS NOT NULL AND i.terminal THEN 'CANCELED_UNFILLED'
    WHEN i.exchange_order_id IS NOT NULL THEN 'ORDER_SUBMITTED'
    WHEN i.terminal THEN 'BLOCKED'
    ELSE 'PREPARED'
   END AS status,
   CASE WHEN obs.reason ~ '^[a-z][a-z0-9_]{0,127}$' THEN obs.reason
    WHEN no_send.reason IS NOT NULL THEN 'protective_exit_'||no_send.reason
    WHEN i.state='BLOCKED' THEN 'ledger_blocked_reason_unrecorded' ELSE NULL END AS reason_code,
   CASE WHEN offset_buy.complete THEN 'GTB bought the opposite side to close existing contracts. Net event P&L includes the matched pair once.'
     WHEN no_send.reason IS NOT NULL THEN
     'Exit was not sent. '||CASE no_send.reason
       WHEN 'final_evidence_expired' THEN 'Required evidence expired before transmission; a new observation is required.'
       WHEN 'final_fence_no_exact_row_before_commit' THEN 'The final locked account/order checks no longer matched. The original order was not transmitted.'
       WHEN 'final_fee_rejected' THEN 'Fresh fee evidence failed verification before transmission.'
       WHEN 'final_fee_unavailable' THEN 'Fresh fee evidence was unavailable before transmission.' END
     -- Explain only a unique no-send receipt bound to this recorded Champion
     -- intent. No inference from a later price sample or the selected bot.
     WHEN i.kind='ENTRY' AND i.state='BLOCKED' AND i.terminal AND i.filled_hundredths=0
       AND i.exchange_order_id IS NULL AND ${recordedBotSql("(i.decision->'source')")}='${V13_CHAMPION_PARAMETER_SET.id}'
       AND receipt.kind='PROVEN_NOT_POSTED' AND receipt.id=obs.id AND receipt.observed_at>=i.created_at
       AND obs.reason='production_final_fee_or_quote_changed' THEN
       COALESCE(CASE receipt.payload->>'entryRefusalAudit'
        WHEN 'fee_comparison_refused' THEN 'The final fee comparison failed.'
        WHEN 'quote_stale_or_invalid' THEN 'The final quote failed its freshness check.'
        WHEN 'fee_evidence_stale_or_invalid' THEN 'The final fee evidence failed its freshness check.'
        WHEN 'final_ask_above_sealed_limit' THEN CASE
          WHEN receipt.payload#>>'{diagnostic,code}'='final_ask_above_sealed_limit'
           AND jsonb_typeof(i.request->'limitMicros')='number'
           AND i.request->>'limitMicros' ~ '^[1-9][0-9]{0,5}$'
           AND receipt.payload#>'{diagnostic,pinnedLimitMicros}'=i.request->'limitMicros'
           AND jsonb_typeof(receipt.payload#>'{diagnostic,finalAskMicros}')='number'
           AND receipt.payload#>>'{diagnostic,finalAskMicros}' ~ '^[1-9][0-9]{0,5}$'
           AND receipt.payload#>'{diagnostic,finalAskMicros}'>i.request->'limitMicros'
          THEN 'Final ask '||trim_scale((receipt.payload#>>'{diagnostic,finalAskMicros}')::numeric/10000)||
            '¢ exceeded the sealed limit of '||trim_scale((i.request->>'limitMicros')::numeric/10000)||'¢. No order was sent.'
         END END,i.decision->'source'->>'reason',i.decision->'ownedEvaluation'->'decision'->>'reason')
     WHEN i.kind='ENTRY' AND i.state='BLOCKED' AND i.terminal AND i.filled_hundredths=0
       AND i.exchange_order_id IS NULL AND ${recordedBotSql("(i.decision->'source')")}='${V13_CHAMPION_PARAMETER_SET.id}'
       AND receipt.kind='PROVEN_NOT_POSTED' AND receipt.id=obs.id AND receipt.observed_at>=i.created_at
       AND obs.reason='production_final_source_changed_or_expired'
       AND receipt.payload->>'entryRefusalAudit'='source_changed' THEN 'The final source comparison failed.'
     -- An acknowledged, terminal zero is different from a local refusal.
     -- Only use the vetted transport projection, without inferring a venue cause.
     WHEN i.kind='ENTRY' AND i.state='TERMINAL' AND i.terminal AND i.filled_hundredths=0
       AND i.exchange_order_id IS NOT NULL AND coalesce(ev.fill_count,0)=0
       AND ${recordedBotSql("(i.decision->'source')")}='${V13_CHAMPION_PARAMETER_SET.id}'
       AND i.history_source->>'reason' IS NULL
       AND jsonb_typeof(i.request->'limitMicros')='number'
       AND i.request->>'limitMicros' ~ '^[1-9][0-9]{0,5}$'
       AND post.diagnostic#>>'{wireEvidenceTiming,preSendBestAskMicros}' ~ '^[1-9][0-9]{0,5}$'
       AND post.diagnostic#>'{wireEvidenceTiming,preSendBestAskMicros}'<=i.request->'limitMicros'
       AND post.diagnostic#>>'{wireEvidenceTiming,localWireAdmissionAtMs}' ~ '^[1-9][0-9]{12}$'
       AND post.diagnostic#>>'{wireEvidenceTiming,finalBookAgeMs}' IS NOT NULL
     THEN 'Zero filled. Last pre-send ask '||
       trim_scale((post.diagnostic#>>'{wireEvidenceTiming,preSendBestAskMicros}')::numeric/10000)||'¢ '||
       CASE WHEN post.diagnostic#>'{wireEvidenceTiming,preSendBestAskMicros}'=i.request->'limitMicros' THEN 'at' ELSE 'below' END||
       ' the '||trim_scale((i.request->>'limitMicros')::numeric/10000)||'¢ limit. Book age at admission was '||
       (post.diagnostic#>>'{wireEvidenceTiming,finalBookAgeMs}')||' ms. Matching depth is unknown.'
     WHEN obs.reason='production_prepared_exit_expired' THEN
       'Prepared exit was never submitted and its original market evidence expired. '||
       CASE refusal.reason WHEN 'protective_exit_orderbook_changed_after_financial_preparation' THEN
         'Original refusal: the order book moved below the sealed sell limit or lacked sufficient depth. '
       WHEN 'protective_exit_unknown_marker_unverified' THEN
         'Original refusal: the pre-send account/position marker could not be verified. '
       ELSE '' END||'The position remains open until a verified exit fill or settlement.'
     ELSE COALESCE(i.decision->'source'->>'reason',i.decision->'ownedEvaluation'->'decision'->>'reason') END AS reason_detail,
   CASE WHEN i.gtb_entry OR i.decision->>'strategyId'='strike-quantitative-v4' THEN i.decision->>'version'
     ELSE COALESCE(i.decision->'policy'->>'strategyVersion',pol.strategy_version) END AS strategy_version,
   'LEDGER_INTENT'::text AS record_type,
   CASE WHEN i.exchange_order_id IS NOT NULL THEN 1 ELSE 0 END AS submitted_orders,
   COALESCE(ev.fill_count,0) AS fill_count,ev.net_pnl AS net_pnl,ev.fees AS fees,
   jsonb_build_object(
    'intentId',i.id,'parentIntentId',i.parent_id,'intentKind',i.kind,'intentState',i.state,
    'warrenExperiment',CASE WHEN i.decision->'source'->>'bot_strategy_id'='warren-buffett-delayed-cross-v1' THEN i.decision->'warrenExperiment' ELSE parent.decision->'warrenExperiment' END,
    'exchangeOrderId',i.exchange_order_id,'evaluationId',i.evaluation_id,'directSourceId',COALESCE(i.direct_source_id,strike_source.id::text),
    'dispatchAt',i.dispatch_at,'postAcknowledgment',post.diagnostic,
    'sourceProvenance',CASE WHEN strike_source.id IS NOT NULL THEN 'STRIKE_LIVE_SOURCE'
      WHEN i.direct_source_id IS NOT NULL THEN 'INDEPENDENT_LIVE_SOURCE' ELSE 'HISTORICAL_LEDGER_INTENT' END,
    'side',i.side,'configuredStakeCents',CASE WHEN strike_source.original_evidence#>>'{snapshot,risk,stakeLimit}' ~ '^[0-9]{1,20}$'
      THEN trunc((strike_source.original_evidence#>>'{snapshot,risk,stakeLimit}')::numeric/10000)::text ELSE i.decision->>'configuredStakeCents' END,
    'botId',COALESCE(${recordedBotSql("(i.decision->'source')")},${recordedBotSql("(parent.decision->'source')")}),
    'botIdentityOrigin',CASE WHEN i.decision->'source'->>'bot_strategy_id' IS NOT NULL THEN 'intent'
      WHEN ${recordedBotSql("(i.decision->'source')")} IS NOT NULL THEN 'intent_parameters'
      WHEN parent.decision->'source'->>'bot_strategy_id' IS NOT NULL THEN 'parent_entry'
      WHEN ${recordedBotSql("(parent.decision->'source')")} IS NOT NULL THEN 'parent_entry_parameters' END,
    'policyHash',i.policy_hash,'policyRevision',pol.version,
    'strategyParameterHash',CASE WHEN i.gtb_entry OR i.decision->>'strategyId'='strike-quantitative-v4'
      THEN i.decision->>'parameterHash' ELSE pol.strategy_parameter_hash END,
    'quotedEntryOffer',i.decision->'source'->>'entry_offer','orderLimitMicros',i.request->>'limitMicros',
    'evaluationAt',i.history_source->>'evaluated_at',
    'btcPrice',COALESCE(strike_source.original_evidence#>>'{snapshot,market,settlement,ticks,-1,priceUsd}',i.history_source->>'btc_price'),
    'target',COALESCE(strike_source.original_evidence#>>'{snapshot,market,settlement,targetUsd}',i.history_source->>'target'),
    'distance',i.history_source->>'signed_buffer','velocity',i.history_source->>'velocity',
    'upOffer',i.history_source->>'up_offer','downOffer',i.history_source->>'down_offer',
    'marketOpenMs',COALESCE(strike_source.original_evidence#>>'{snapshot,market,settlement,openMs}',i.history_source->>'market_open_ms'),
    'marketCloseMs',COALESCE(strike_source.original_evidence#>>'{snapshot,market,settlement,closeMs}',i.history_source->>'market_close_ms'),
    'facts',CASE WHEN strike_source.id IS NOT NULL THEN jsonb_build_object(
      'btcPrice',strike_source.original_evidence#>>'{snapshot,market,settlement,ticks,-1,priceUsd}',
      'target',strike_source.original_evidence#>>'{snapshot,market,settlement,targetUsd}',
      'implementationHash',strike_source.original_evidence->>'implementationHash') ELSE NULL END,
    'releaseSha',i.history_source->'worker_pin'->>'releaseSha',
    'filledHundredths',i.filled_hundredths::text,'executedEntryGrossMicros',ev.buy_gross::text,
    'entryFillPriceMicros',ev.buy_price::text,'exitFillPriceMicros',CASE WHEN i.kind='ENTRY' THEN linked.sell_price::text ELSE ev.sell_price::text END,
    'entryAt',ev.first_buy,'exitAt',CASE WHEN i.kind='ENTRY' THEN linked.last_exit ELSE ev.last_exit END,'settledAt',ev.last_settlement,
    'entryFeesMicros',ev.buy_fees::text,'exitFeesMicros',CASE WHEN i.kind='ENTRY' THEN linked.exit_fees::text ELSE ev.exit_fees::text END,
    'closedTradeNetPnlMicros',CASE WHEN i.kind='ENTRY' AND NOT offset_buy.complete AND pos.quantity_hundredths=0 AND i.filled_hundredths>0 AND i.terminal THEN pos.realized_pnl_micros::text ELSE NULL END,
    'closedTradeGrossPnlMicros',CASE WHEN i.kind='ENTRY' AND NOT offset_buy.complete AND pos.quantity_hundredths=0 AND i.filled_hundredths>0 AND i.terminal
     AND linked.net_pnl=pos.realized_pnl_micros AND linked.fees IS NOT NULL THEN (pos.realized_pnl_micros+linked.fees)::text ELSE NULL END,
    'closedTradeTotalFeesMicros',CASE WHEN i.kind='ENTRY' AND NOT offset_buy.complete AND pos.quantity_hundredths=0 AND i.filled_hundredths>0 AND i.terminal
     AND linked.net_pnl=pos.realized_pnl_micros THEN linked.fees::text ELSE NULL END,
    'linkedExitEvents',COALESCE(linked.exit_events,'[]'::jsonb),
    'financialEvents',COALESCE(ev.events,'[]'::jsonb),'reasonObservationId',obs.id
   ) || jsonb_build_object('originalRefusal',refusal.reason,'refusalObservedAt',refusal.observed_at,'exitTrigger',i.decision->'ownedEvaluation'->'decision'->>'positionExitReason',
      'noSendReservationId',no_send.reservation_id,'noSendReason',no_send.reason) AS details
 FROM intents i
 -- Attribution comes from the immutable opening intent for THIS position,
 -- not the current selected bot or another account's same-market trade.
 LEFT JOIN public.v13_production_intent parent ON i.kind='EXIT' AND parent.id=i.parent_id
  AND parent.account_id=i.account_id AND parent.kind='ENTRY'
  AND parent.market=i.market AND parent.side=i.side AND parent.created_at<=i.created_at
 LEFT JOIN private.strata_strike_v4_live_source strike_source
   ON i.kind='ENTRY' AND i.decision->>'strategyId'='strike-quantitative-v4'
   -- Keep the UUID primary-key lookup indexed. Old or malformed journal text
   -- must leave evidence unavailable rather than abort the entire history page.
   AND strike_source.id=CASE
     WHEN i.decision->'source'->>'strike_source_id' ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
     THEN (i.decision->'source'->>'strike_source_id')::uuid END
   AND strike_source.execution_account_id=i.account_id AND strike_source.owner_user_id=i.owner_user_id
   AND strike_source.market_ticker=i.market
   AND strike_source.original_evidence->>'strategyId'=i.decision->>'strategyId'
   AND strike_source.original_evidence->>'version'=i.decision->>'version'
   AND strike_source.original_evidence->>'parameterHash'=i.decision->>'parameterHash'
 LEFT JOIN exit_refusals refusal ON refusal.account_id=i.account_id AND refusal.intent_id=i.id
 LEFT JOIN private.strata_protective_exit_local_no_send no_send ON i.kind='EXIT'
  AND i.state='BLOCKED' AND i.terminal AND i.exchange_order_id IS NULL AND i.filled_hundredths=0
  AND no_send.execution_account_id=i.account_id AND no_send.owner_user_id=i.owner_user_id AND no_send.client_order_id=i.client_order_id
  AND no_send.market_ticker=i.market AND no_send.reducing_side=i.side
  AND no_send.reason IN ('final_evidence_expired','final_fence_no_exact_row_before_commit','final_fee_rejected','final_fee_unavailable')
 LEFT JOIN public.v13_production_position pos ON pos.id=i.id AND pos.account_id=i.account_id
 LEFT JOIN LATERAL (
  SELECT p.version,p.strategy_version,p.strategy_parameter_hash FROM public.v13_live_money_policy p
  WHERE p.execution_account_id=i.account_id AND p.policy_hash=i.policy_hash ORDER BY p.version DESC LIMIT 1
 ) pol ON true
 LEFT JOIN LATERAL (
  SELECT o.id,o.payload->>'reason' AS reason FROM public.v13_production_observation o
  WHERE i.state='BLOCKED' AND o.account_id=i.account_id AND o.kind='PROVEN_NOT_POSTED' AND o.payload->>'id'=i.id
  ORDER BY o.observed_at DESC,o.id DESC LIMIT 1
 ) obs ON true
 LEFT JOIN LATERAL (
  -- At most two rows suffice to reject ambiguity for both diagnostics.
  SELECT p.*
  FROM (
   SELECT evidence.*,count(*) OVER () AS candidate_count
   FROM (
    SELECT o.id,o.observed_at,o.kind,o.payload FROM public.v13_production_observation o
    WHERE o.account_id=i.account_id AND o.kind IN ('POST_ATTEMPT','POST_UNCERTAIN','PROVEN_NOT_POSTED')
     AND o.payload->>'id'=i.id LIMIT 2
   ) evidence
  ) p
  WHERE p.candidate_count=1
 ) receipt ON true
 LEFT JOIN LATERAL (
  -- A transport acknowledgment is not a signed order, fill, or balance receipt.
  -- Examine all candidate rows (up to two) before validating the single candidate;
  -- a wrong client ID, duplicate, or contradictory no-send proof cannot be hidden
  -- by filtering it out first.
  SELECT jsonb_build_object(
   'observationId',p.id,'observedAt',p.observed_at,'clientOrderId',i.client_order_id,
   'acknowledgedOrderId',p.payload->>'acknowledgedOrderId',
   'outcome','GET_RECONCILIATION_REQUIRED',
   'wireEvidenceTiming',jsonb_build_object(
    'originalEvidenceAgeMs',CASE WHEN jsonb_typeof(p.payload->'wireEvidenceTiming'->'originalEvidenceAgeMs')='number'
     AND p.payload->'wireEvidenceTiming'->>'originalEvidenceAgeMs' ~ '^[0-9]{1,9}$'
     THEN p.payload->'wireEvidenceTiming'->'originalEvidenceAgeMs' END,
    'finalBookAgeMs',CASE WHEN jsonb_typeof(p.payload->'wireEvidenceTiming'->'finalBookAgeMs')='number'
     AND p.payload->'wireEvidenceTiming'->>'finalBookAgeMs' ~ '^[0-9]{1,9}$'
     THEN p.payload->'wireEvidenceTiming'->'finalBookAgeMs' END
   ) || jsonb_strip_nulls(jsonb_build_object(
    'preSendBestAskMicros',CASE WHEN jsonb_typeof(p.payload->'wireEvidenceTiming'->'preSendBestAskMicros')='number'
     AND p.payload->'wireEvidenceTiming'->>'preSendBestAskMicros' ~ '^[0-9]{1,6}$'
     THEN p.payload->'wireEvidenceTiming'->'preSendBestAskMicros' END,
    'localWireAdmissionAtMs',CASE WHEN jsonb_typeof(p.payload->'wireEvidenceTiming'->'localWireAdmissionAtMs')='number'
     AND p.payload->'wireEvidenceTiming'->>'localWireAdmissionAtMs' ~ '^[0-9]{1,13}$'
     THEN p.payload->'wireEvidenceTiming'->'localWireAdmissionAtMs' END,
    'finalAdmissionToAckElapsedMs',CASE WHEN jsonb_typeof(p.payload->'wireEvidenceTiming'->'finalAdmissionToAckElapsedMs')='number'
     AND p.payload->'wireEvidenceTiming'->>'finalAdmissionToAckElapsedMs' ~ '^[0-9]{1,9}$'
     THEN p.payload->'wireEvidenceTiming'->'finalAdmissionToAckElapsedMs' END,
    'venueAckTimestampMs',CASE WHEN jsonb_typeof(p.payload->'wireEvidenceTiming'->'venueAckTimestampMs')='number'
     AND p.payload->'wireEvidenceTiming'->>'venueAckTimestampMs' ~ '^[1-9][0-9]{12}$'
     THEN p.payload->'wireEvidenceTiming'->'venueAckTimestampMs' END
   ))
  ) AS diagnostic
  FROM (SELECT receipt.*) p
  WHERE p.kind='POST_ATTEMPT'
   AND p.observed_at>=i.created_at AND i.client_order_id IS NOT NULL
   AND p.payload->>'clientOrderId'=i.client_order_id
   AND p.payload->>'outcome'='GET_RECONCILIATION_REQUIRED'
   AND jsonb_typeof(p.payload->'acknowledgedOrderId')='string'
   AND p.payload->>'acknowledgedOrderId' ~ '^[A-Za-z0-9._:-]{1,128}$'
   AND (i.exchange_order_id IS NULL OR i.exchange_order_id=p.payload->>'acknowledgedOrderId')
 ) post ON true
 LEFT JOIN LATERAL (
  SELECT count(*) FILTER(WHERE e.kind='FILL') AS fill_count,
   -- GTB books realized P&L on the matching BUY. A plain opening BUY
   -- has no realized event. Keep genuine zero-profit matches visible.
   sum(e.pnl_micros) FILTER(WHERE e.kind='SETTLEMENT' OR (e.kind='FILL' AND e.payload->>'action'='SELL')
     OR (i.gtb_entry AND e.kind='FILL' AND e.payload->>'action'='BUY'
       AND (e.pnl_micros<>0 OR matched.released>0))) AS net_pnl,
   sum(matched.released) AS matched_micros,
   CASE WHEN bool_and(COALESCE(e.payload->>'feeMicros','') ~ '^\\d+$') THEN sum((e.payload->>'feeMicros')::numeric) END AS fees,
   sum(CASE WHEN e.payload->>'grossMicros' ~ '^\\d+$' THEN (e.payload->>'grossMicros')::numeric END) FILTER(WHERE e.kind='FILL' AND e.payload->>'action'='BUY') AS buy_gross,
   sum(CASE WHEN e.payload->>'priceMicros' ~ '^\\d+$' AND e.payload->>'quantityHundredths' ~ '^\\d+$' THEN (e.payload->>'priceMicros')::numeric*(e.payload->>'quantityHundredths')::numeric END) FILTER(WHERE e.kind='FILL' AND e.payload->>'action'='BUY')/
     NULLIF(sum(CASE WHEN e.payload->>'quantityHundredths' ~ '^\\d+$' THEN (e.payload->>'quantityHundredths')::numeric END) FILTER(WHERE e.kind='FILL' AND e.payload->>'action'='BUY'),0) AS buy_price,
   sum(CASE WHEN e.payload->>'priceMicros' ~ '^\\d+$' AND e.payload->>'quantityHundredths' ~ '^\\d+$' THEN (e.payload->>'priceMicros')::numeric*(e.payload->>'quantityHundredths')::numeric END) FILTER(WHERE e.kind='FILL' AND e.payload->>'action'='SELL')/
     NULLIF(sum(CASE WHEN e.payload->>'quantityHundredths' ~ '^\\d+$' THEN (e.payload->>'quantityHundredths')::numeric END) FILTER(WHERE e.kind='FILL' AND e.payload->>'action'='SELL'),0) AS sell_price,
   sum(CASE WHEN e.payload->>'feeMicros' ~ '^\\d+$' THEN (e.payload->>'feeMicros')::numeric END) FILTER(WHERE e.kind='FILL' AND e.payload->>'action'='BUY') AS buy_fees,
   sum(CASE WHEN e.payload->>'feeMicros' ~ '^\\d+$' THEN (e.payload->>'feeMicros')::numeric END) FILTER(WHERE e.kind='SETTLEMENT' OR (e.kind='FILL' AND e.payload->>'action'='SELL')) AS exit_fees,
   min(e.occurred_at) FILTER(WHERE e.kind='FILL' AND e.payload->>'action'='BUY') AS first_buy,
   max(e.occurred_at) FILTER(WHERE e.kind='SETTLEMENT' OR (e.kind='FILL' AND e.payload->>'action'='SELL')) AS last_exit,
   max(e.occurred_at) FILTER(WHERE e.kind='SETTLEMENT') AS last_settlement,
   jsonb_agg(jsonb_build_object('eventId',e.event_id,'kind',e.kind,'at',e.occurred_at,'action',e.payload->>'action',
    'priceMicros',e.payload->>'priceMicros','quantityHundredths',e.payload->>'quantityHundredths',
    'grossMicros',e.payload->>'grossMicros','feeMicros',e.payload->>'feeMicros','payoutMicros',e.payload->>'payoutMicros',
    'cashDeltaMicros',e.cash_delta_micros::text,'pnlMicros',e.pnl_micros::text)
    ORDER BY e.occurred_at,e.event_id) AS events
  FROM public.v13_production_event e
  CROSS JOIN LATERAL (
   -- netGtbFill credits exactly $1 per matched contract. Add back the
   -- recorded gross debit and fee to recover that credit, including fractions.
   SELECT CASE WHEN i.gtb_entry AND e.kind='FILL' AND e.payload->>'action'='BUY'
     AND e.payload->>'grossMicros' ~ '^[0-9]{1,20}$' AND e.payload->>'feeMicros' ~ '^[0-9]{1,20}$'
     THEN e.cash_delta_micros+(e.payload->>'grossMicros')::numeric+(e.payload->>'feeMicros')::numeric END AS released
  ) matched
  WHERE e.account_id=i.account_id AND e.intent_id=i.id
 ) ev ON true
 CROSS JOIN LATERAL (
  SELECT (i.gtb_entry AND i.terminal AND i.filled_hundredths>0 AND pos.quantity_hundredths=0
    AND pos.realized_pnl_micros=0 AND ev.last_settlement IS NULL
    AND ev.matched_micros=i.filled_hundredths::numeric*10000) IS TRUE AS complete
 ) offset_buy
 LEFT JOIN LATERAL (
  -- Position P&L includes child exit fills and settlement on the parent.
  -- Aggregate linked fees for display only. The summary above counts each
  -- actual event on its own intent exactly once.
  SELECT sum(e.pnl_micros) AS net_pnl,
   CASE WHEN bool_and(COALESCE(e.payload->>'feeMicros','') ~ '^[0-9]+$')
    THEN sum((e.payload->>'feeMicros')::numeric) END AS fees,
   CASE WHEN bool_and(COALESCE(e.payload->>'feeMicros','') ~ '^[0-9]+$')
     FILTER(WHERE e.kind='SETTLEMENT' OR e.payload->>'action'='SELL')
    THEN sum(CASE WHEN e.payload->>'feeMicros' ~ '^[0-9]+$' THEN (e.payload->>'feeMicros')::numeric END)
     FILTER(WHERE e.kind='SETTLEMENT' OR e.payload->>'action'='SELL') END AS exit_fees,
   sum(CASE WHEN e.payload->>'priceMicros' ~ '^[0-9]+$' AND e.payload->>'quantityHundredths' ~ '^[0-9]+$'
      THEN (e.payload->>'priceMicros')::numeric*(e.payload->>'quantityHundredths')::numeric END)
     FILTER(WHERE e.kind='FILL' AND e.payload->>'action'='SELL')/
    NULLIF(sum(CASE WHEN e.payload->>'quantityHundredths' ~ '^[0-9]+$' THEN (e.payload->>'quantityHundredths')::numeric END)
      FILTER(WHERE e.kind='FILL' AND e.payload->>'action'='SELL'),0) AS sell_price,
   max(e.occurred_at) FILTER(WHERE e.kind='SETTLEMENT' OR e.payload->>'action'='SELL') AS last_exit,
   jsonb_agg(jsonb_build_object('intentId',child.id,'eventId',e.event_id,'kind',e.kind,'at',e.occurred_at,
    'exchangeOrderId',child.exchange_order_id,'priceMicros',e.payload->>'priceMicros',
    'quantityHundredths',e.payload->>'quantityHundredths','feeMicros',e.payload->>'feeMicros',
    'cashDeltaMicros',e.cash_delta_micros::text,'pnlMicros',e.pnl_micros::text)
    ORDER BY e.occurred_at,e.event_id) FILTER(WHERE child.parent_id=i.id) AS exit_events
  FROM public.v13_production_intent child JOIN public.v13_production_event e
   ON e.account_id=child.account_id AND e.intent_id=child.id
  WHERE i.kind='ENTRY' AND i.filled_hundredths>0 AND child.account_id=i.account_id
    AND (child.id=i.id OR (child.parent_id=i.id AND child.kind='EXIT'))
 ) linked ON true
), candidates AS (
 -- Keep the summary and sort independent of wide JSON payloads. Hydrate
 -- observations only after the account, filters and stable cursor have won.
 SELECT row_id,observed_at,status,reason_code,record_type,submitted_orders,fill_count,net_pnl,fees,
   NULL::text AS decision_stage,NULL::uuid AS decision_key,direction,market,strategy_version,reason_detail,NULL::text AS strike_activity
 FROM ledger_rows
 UNION ALL
 SELECT 'decision:'||d.id::text,d.observed_at,${recordedDecisionOutcomeSql('d')},d.reason_code,'LIVE_DECISION',0,0::bigint,NULL::numeric,NULL::numeric,
   d.stage,d.id,d.direction,d.market_ticker,d.strategy_version,d.reason_detail,${strikeActivitySql}
 FROM private.strata_live_decision_log_v1 d JOIN accounts a ON a.id=d.execution_account_id AND a.owner_user_id=d.owner_user_id
 WHERE d.observed_at BETWEEN $4::timestamptz AND $5::timestamptz AND ($17::timestamptz IS NULL OR d.observed_at<$17::timestamptz)
 ${intentIdsOnly?"AND false":""}
), filtered AS NOT MATERIALIZED (
 -- Let PostgreSQL push page limits and narrow aggregate projections through
 -- the UNION. Spooling the entire cohort for every refresh spills to disk.
 SELECT row_id,observed_at,status,reason_code,record_type,submitted_orders,fill_count,net_pnl,fees,decision_stage,decision_key,strategy_version,strike_activity
 FROM candidates
 WHERE ($15::text IS NULL OR record_type=$15)
 AND ($6::text IS NULL OR status=$6) AND ($7::text IS NULL OR direction=$7)
 AND ($8::text IS NULL OR position(upper($8) in upper(market))>0)
 AND ($9::text IS NULL OR strategy_version=$9)
 AND ($10::text IS NULL OR position(lower($10) in lower(coalesce(reason_code,'')||' '||coalesce(reason_detail,'')))>0)
), grouped AS MATERIALIZED (
 -- Aggregate the narrow cohort once. Summary and reason counts then read a
 -- handful of groups, not hundreds of thousands of spooled observation rows.
 SELECT record_type,status,decision_stage,reason_code,count(*) AS n,
  sum(submitted_orders) AS submitted_orders,sum(fill_count) AS fill_count,
  sum(net_pnl) AS net_pnl,sum(fees) AS fees,
  count(*) FILTER(WHERE strike_activity='QUOTE_WAIT') AS quote_waits,
  count(*) FILTER(WHERE strike_activity='SETTLEMENT') AS settlement_waits,
  count(*) FILTER(WHERE strike_activity='STOP') AS stop_events,
  count(*) FILTER(WHERE strike_activity='VERIFIED_RECEIPT') AS verified_receipts,
  count(*) FILTER(WHERE record_type='LEDGER_INTENT' AND fill_count>0 AND fees IS NULL) AS missing_fees
 FROM filtered
 -- Keep post-refusal book samples in the audit page and exports. They
 -- describe an existing observation and are never new evaluation attempts.
 WHERE (record_type='LIVE_DECISION' AND decision_stage='OBSERVATION' AND status='PASS'
   AND reason_code IN ('champion_ask_in_range_observed','champion_ask_return_unmeasured')) IS NOT TRUE
 -- V5 DATA records real market measurements every two seconds, not order
 -- evaluation attempts or qualified execution. Keep them in the paginated
 -- audit history and CSV, but NEVER inflate funded-bot win/PASS/error KPIs.
 AND (record_type='LIVE_DECISION' AND strategy_version='5.0.0-data') IS NOT TRUE
 GROUP BY record_type,status,decision_stage,reason_code
), page_keys AS MATERIALIZED (
 SELECT row_id,observed_at,decision_key FROM (
  (SELECT row_id,observed_at,decision_key FROM filtered WHERE record_type='LEDGER_INTENT'
   AND ($11::timestamptz IS NULL OR (observed_at,row_id)<($11::timestamptz,$12::text))
   ORDER BY observed_at DESC,row_id DESC LIMIT $13)
  UNION ALL
  (SELECT 'decision:'||d.id::text AS row_id,d.observed_at,d.id AS decision_key
   FROM accounts a CROSS JOIN LATERAL (
    -- Bound each authorized account before merging pages. The account/time
    -- index can stop at one page instead of sorting every account's history.
    SELECT d.id,d.observed_at FROM private.strata_live_decision_log_v1 d
    WHERE d.execution_account_id=a.id AND d.owner_user_id=a.owner_user_id
     AND d.observed_at BETWEEN $4::timestamptz AND $5::timestamptz AND ($17::timestamptz IS NULL OR d.observed_at<$17::timestamptz)
     AND ($15::text IS NULL OR $15='LIVE_DECISION')
     AND ($6::text IS NULL OR ${recordedDecisionOutcomeSql('d')}=$6)
     AND ($7::text IS NULL OR d.direction=$7)
     AND ($8::text IS NULL OR position(upper($8) in upper(d.market_ticker))>0)
     AND ($9::text IS NULL OR d.strategy_version=$9)
     AND ($10::text IS NULL OR position(lower($10) in lower(coalesce(d.reason_code,'')||' '||coalesce(d.reason_detail,'')))>0)
     AND ($11::timestamptz IS NULL OR d.observed_at<=$11::timestamptz)
     AND ($11::timestamptz IS NULL OR (d.observed_at,'decision:'||d.id::text)<($11::timestamptz,$12::text))
     ${intentIdsOnly?"AND false":""}
    ORDER BY d.observed_at DESC,d.id DESC LIMIT $13
   ) d ORDER BY d.observed_at DESC,d.id DESC LIMIT $13)
 ) bounded_pages ORDER BY observed_at DESC,row_id DESC LIMIT $13
), page AS (
 SELECT l.row_id,l.observed_at::text AS observed_at,l.account_id,l.account_name,l.market,l.direction,l.signal,l.status,
   l.reason_code,l.reason_detail,l.strategy_version,l.record_type,l.submitted_orders,l.fill_count::text,
   l.net_pnl::text AS net_pnl_micros,l.fees::text AS fee_micros,l.details
 FROM page_keys k JOIN ledger_rows l ON l.row_id=k.row_id WHERE k.decision_key IS NULL
 UNION ALL
 SELECT k.row_id,k.observed_at::text,d.execution_account_id,COALESCE(NULLIF(btrim(a.display_name),''),'Unnamed account'),
   d.market_ticker,d.direction,d.signal,${recordedDecisionOutcomeSql('d')},d.reason_code,d.reason_detail,d.strategy_version,
   'LIVE_DECISION',0,'0'::text,NULL::text,NULL::text,
   jsonb_build_object('decisionId',d.id,'stage',d.stage,'directSourceId',d.direct_source_id,
    'releaseSha',d.release_commit_sha,'policyHash',d.policy_hash,'policyRevision',d.policy_revision,
    'configuredStakeCents',d.configured_stake_cents,'allocationPreset',d.allocation_preset,
    'strategyParameterHash',d.strategy_parameter_hash,'facts',d.facts,'recordedAt',d.recorded_at,'recordedOutcome',d.outcome,
    'strikeActivity',${strikeActivitySql})
 FROM page_keys k JOIN private.strata_live_decision_log_v1 d ON d.id=k.decision_key
 JOIN accounts a ON a.id=d.execution_account_id AND a.owner_user_id=d.owner_user_id
), reasons AS (
 SELECT reason_code,sum(n) AS count FROM grouped WHERE reason_code IS NOT NULL AND status IN ('PASS','BLOCKED','ERROR')
 GROUP BY reason_code ORDER BY count DESC,reason_code LIMIT 10
)
SELECT
 COALESCE((SELECT jsonb_agg(to_jsonb(page) ORDER BY observed_at::timestamptz DESC,row_id DESC) FROM page),'[]'::jsonb) AS rows,
 (SELECT jsonb_build_object('evaluations',coalesce(sum(n) FILTER(WHERE record_type='LIVE_DECISION' AND decision_stage='OBSERVATION'),0),
  'passes',coalesce(sum(n) FILTER(WHERE record_type='LIVE_DECISION' AND status='PASS'),0),
  'blockedRecords',coalesce(sum(n) FILTER(WHERE status='BLOCKED'),0),
  'errors',coalesce(sum(n) FILTER(WHERE status='ERROR'),0),
  'quoteWaits',coalesce(sum(quote_waits),0),'settlementWaits',coalesce(sum(settlement_waits),0),
  'stopEvents',coalesce(sum(stop_events),0),'verifiedReceipts',coalesce(sum(verified_receipts),0),
  'submittedOrders',coalesce(sum(submitted_orders),0),'fills',coalesce(sum(fill_count),0),
  'wins',coalesce(sum(n) FILTER(WHERE status IN ('SETTLED_WIN','CLOSED_WIN')),0),
  'losses',coalesce(sum(n) FILTER(WHERE status IN ('SETTLED_LOSS','CLOSED_LOSS')),0),
  'breakeven',coalesce(sum(n) FILTER(WHERE status='BREAKEVEN'),0),
  'netPnlMicros',sum(net_pnl)::text,'feeMicros',sum(fees)::text,
  'intentsWithUnavailableFees',coalesce(sum(missing_fees),0))
 FROM grouped) AS summary,
 COALESCE((SELECT jsonb_agg(jsonb_build_object('reason',reason_code,'count',count) ORDER BY count DESC,reason_code) FROM reasons),'[]'::jsonb) AS reasons,
 (SELECT min(first_at)::text FROM accounts a CROSS JOIN LATERAL (
    SELECT d.observed_at AS first_at FROM private.strata_live_decision_log_v1 d
    WHERE d.execution_account_id=a.id AND d.owner_user_id=a.owner_user_id ORDER BY d.observed_at LIMIT 1
  ) first_seen) AS earliest_recorded_live_decision
`;}
type HistoryPageRow={row_id:string;observed_at:string;[key:string]:unknown};
export async function readLiveHistory(actor:Actor,raw:Record<string,unknown>,db:Pick<Pool,"connect">=pool){
 const q=parseLiveHistoryQuery(raw,actor);
 const c=await db.connect();
 let discard:Error|undefined;
 try{
  await c.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
  await c.query("SET LOCAL statement_timeout='4s'; SET LOCAL lock_timeout='500ms'");
  // Recheck current database role in this read transaction for all-account reads.
  if(q.scope==="all"){
   const role=await c.query("SELECT role FROM public.profiles WHERE id=$1::uuid",[actor.subject]);
   if(role.rows.length!==1||role.rows[0]?.role!=="ADMIN")throw new LiveHistoryRequestError(403,"administrator_scope_required");
  }
  const reporting=await resolveHistorySession(c,actor,q);
  const accounts=await c.query(`SELECT a.id,COALESCE(NULLIF(btrim(p.display_name),''),'Unnamed account') AS name
   FROM public.v13_production_account a LEFT JOIN public.profiles p ON p.id=a.owner_user_id
   WHERE a.owner_user_id IS NOT NULL AND a.subaccount=1 AND a.exchange_index=2
   AND ($2::boolean OR a.owner_user_id=$1::uuid) ORDER BY name,a.id LIMIT 1000`,[actor.subject,q.scope==="all"]);
  const r=await c.query(historySql(),[actor.subject,q.scope==="all",q.account,q.from,q.to,q.status,q.direction,q.market,q.strategy,q.reason,q.beforeAt,q.beforeId,q.limit+1,null,q.recordType,q.period==="session",reporting.sessionEnd]);
  const row=r.rows[0];
  if(!row||!Array.isArray(row.rows))throw Error("live_history_projection_unavailable");
  const rows=(row.rows as HistoryPageRow[]).slice(0,q.limit),last=rows.at(-1);
  const attributed=await attributeHistoryPage(c,rows as (HistoryPageRow&{
    account_id:string;record_type:string;reason_code:string|null;details:Record<string,unknown>})[]);
  await c.query("COMMIT");
  return {version:"LIVE_HISTORY_V1",period:q.period,session:reporting.session,scope:q.scope,recordType:q.recordType,accounts:accounts.rows,rows:attributed,summary:row.summary,reasons:row.reasons,
   from:q.from,to:q.to,nextCursor:last&&row.rows.length>q.limit?Buffer.from(JSON.stringify([last.observed_at,last.row_id])).toString("base64url"):null,
   coverage:{firstRecordedLiveDecisionAt:row.earliest_recorded_live_decision??null,
    historicalPassesBackfilled:false,complete:false,recordingMode:"bounded_retried_async_live_observation",
    note:"Live observations are recorded prospectively. Historical rows are retained production intents. Missing past live PASS decisions are not reconstructed. Delivery gaps can occur during process or database outages."}};
 }catch(e){
  try{await c.query("ROLLBACK");}catch{discard=new Error("live_history_rollback_failed");}
  throw e;
 }finally{c.release(discard);}
}

export const projectHistoryIntentBatchSql=()=>historySql(true);

/** Lightweight directory independent of the much larger history/summary read.
 * Recheck administrator status in the same read-only transaction; JWT role
 * alone never authorizes access to other owners. No activity/name guessing. */
export async function readLiveHistoryAccounts(actor:Actor,raw:Record<string,unknown>,db:Pick<Pool,'connect'>=pool){
 if(Object.keys(raw).some(k=>k!=='scope'))throw new LiveHistoryRequestError(400,'invalid_history_account_filters');
 const q=parseLiveHistoryQuery(raw,actor),c=await db.connect();let discard:Error|undefined;
 try{
  await c.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
  await c.query("SET LOCAL statement_timeout='1s'; SET LOCAL lock_timeout='500ms'");
  if(q.scope==='all'){
   const role=await c.query('SELECT role FROM public.profiles WHERE id=$1::uuid',[actor.subject]);
   if(role.rows.length!==1||role.rows[0]?.role!=='ADMIN')throw new LiveHistoryRequestError(403,'administrator_scope_required');
  }
  const accounts=await c.query(`SELECT a.id,COALESCE(NULLIF(btrim(p.display_name),''),'Unnamed account') AS name
   FROM public.v13_production_account a LEFT JOIN public.profiles p ON p.id=a.owner_user_id
   WHERE a.owner_user_id IS NOT NULL AND a.subaccount=1 AND a.exchange_index=2
   AND ($2::boolean OR a.owner_user_id=$1::uuid) ORDER BY name,a.id LIMIT 1001`,[actor.subject,q.scope==='all']);
  if(accounts.rows.length>1000)throw Error('history_account_directory_capacity_exceeded');
  await c.query('COMMIT');return {version:'LIVE_HISTORY_ACCOUNTS_V1' as const,scope:q.scope,accounts:accounts.rows};
 }catch(e){try{await c.query('ROLLBACK');}catch{discard=new Error('history_accounts_rollback_failed');}throw e;}
 finally{c.release(discard);}
}
