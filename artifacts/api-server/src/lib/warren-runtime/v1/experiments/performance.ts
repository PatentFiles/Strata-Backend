import type {Pool} from '@workspace/db';
import {verifiedExperiment} from './profiles';
type ClosedTrade={id:string;closed_at:string;net_micros:string;fees_micros:string|null;experiment:unknown;holding_ms:string|null;};
/** Real closed positions only. Missing fee evidence is unknown, never zero. */
export function summarizeWarrenPerformance(rows:readonly ClosedTrade[]){
 const groups=new Map<string,{profileId:string;profileHash:string|null;calibrationDigest:string|null;trades:number;wins:number;losses:number;net:bigint;fees:bigint|null;missingFees:number;peak:bigint;drawdown:bigint;holdingMs:number;timed:number}>();
 const seen=new Set<string>();let previous=-Infinity;
 for(const row of rows){const at=Date.parse(row.closed_at);if(seen.has(row.id)||!Number.isFinite(at)||at<previous||!/^-?\d+$/.test(row.net_micros)||(row.fees_micros!==null&&!/^\d+$/.test(row.fees_micros)))throw Error('warren_performance_records_unverified');seen.add(row.id);previous=at;
  const e=row.experiment==null?null:verifiedExperiment(row.experiment);if(row.experiment!=null&&!e)throw Error('warren_performance_profile_unverified');
  const key=e?[e.profileHash,e.calibrationDigest??'none'].join(':'):'historical_unversioned';
  const g=groups.get(key)??{profileId:e?.profile.id??'historical_unversioned',profileHash:e?.profileHash??null,calibrationDigest:e?.calibrationDigest??null,trades:0,wins:0,losses:0,net:0n,fees:0n,missingFees:0,peak:0n,drawdown:0n,holdingMs:0,timed:0};
  const pnl=BigInt(row.net_micros);g.trades++;if(pnl>0)g.wins++;if(pnl<0)g.losses++;g.net+=pnl;
  if(row.fees_micros===null){g.fees=null;g.missingFees++;}else if(g.fees!==null)g.fees+=BigInt(row.fees_micros);
  g.peak=g.net>g.peak?g.net:g.peak;g.drawdown=g.peak-g.net>g.drawdown?g.peak-g.net:g.drawdown;
  if(row.holding_ms!==null){const n=Number(row.holding_ms);if(!Number.isFinite(n)||n<0)throw Error('warren_performance_clock_invalid');g.holdingMs+=n;g.timed++;}groups.set(key,g);
 }
 return [...groups.values()].map(g=>({profileId:g.profileId,profileHash:g.profileHash,calibrationDigest:g.calibrationDigest,trades:g.trades,wins:g.wins,losses:g.losses,
  netPnlMicros:String(g.net),feesMicros:g.fees===null?null:String(g.fees),tradesWithUnavailableFees:g.missingFees,closedTradeDrawdownMicros:String(g.drawdown),meanHoldingMs:g.timed?g.holdingMs/g.timed:null}));
}
export async function readWarrenPerformance(db:Pick<Pool,'query'>,owner:string,now=Date.now()){
 if(!/^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(owner))throw Error('warren_owner_unverified');
 const from=new Date(now-30*86400000).toISOString(),to=new Date(now).toISOString();
 const result=await db.query(`SELECT i.id,p.realized_pnl_micros::text AS net_micros,
   i.decision->'warrenExperiment' AS experiment,ev.closed_at::text,
   ev.fees::text AS fees_micros,round(EXTRACT(EPOCH FROM ev.closed_at-ev.opened_at)*1000)::text AS holding_ms
  FROM public.v13_production_account a JOIN public.v13_production_intent i ON i.account_id=a.id
  JOIN public.v13_production_position p ON p.account_id=i.account_id AND p.id=i.id
  CROSS JOIN LATERAL (SELECT max(e.occurred_at) AS closed_at,
    min(e.occurred_at) FILTER(WHERE e.kind='FILL' AND e.payload->>'action'='BUY') AS opened_at,
    CASE WHEN count(*) FILTER(WHERE e.kind='FILL' AND COALESCE(e.payload->>'feeMicros','')!~'^[0-9]+$')>0 THEN NULL
    ELSE sum(CASE WHEN e.kind='FILL' AND e.payload->>'feeMicros'~'^[0-9]+$' THEN (e.payload->>'feeMicros')::numeric ELSE 0 END) END AS fees
   FROM public.v13_production_event e JOIN public.v13_production_intent child ON child.account_id=e.account_id AND child.id=e.intent_id
   WHERE e.account_id=i.account_id AND (child.id=i.id OR child.parent_id=i.id)) ev
  WHERE a.owner_user_id=$1::uuid AND a.subaccount=1 AND a.exchange_index=2
   AND i.kind='ENTRY' AND i.terminal AND i.filled_hundredths>0 AND p.quantity_hundredths=0
   AND i.decision->'source'->>'bot_strategy_id'='warren-buffett-delayed-cross-v1'
   AND ev.closed_at BETWEEN $2::timestamptz AND $3::timestamptz
  ORDER BY ev.closed_at,i.id LIMIT 10001`,[owner,from,to]);
 if(result.rows.length>10000)throw Error('warren_performance_range_too_large');
 return {version:'WARREN_EXPERIMENT_PERFORMANCE_V1',from,to,closedTrades:result.rows.length,groups:summarizeWarrenPerformance(result.rows),
  netAfterRecordedTradingFees:true,includesUnrealizedPnl:false,drawdownBasis:'CLOSED_TRADE_EVENTS_ONLY',dailyProfitForecast:null};
}
