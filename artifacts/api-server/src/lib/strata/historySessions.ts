import {pool,type Pool} from "@workspace/db";
import {LiveHistoryRequestError} from "./liveHistoryReadModel";
type Actor={subject:string;role:string|null};
type Tx=Pick<Pool,"query">;
const UUID=/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
export type HistorySession={id:string;accountId:string;name:string;startedAt:string;endedAt:string|null};
const iso=(v:unknown)=>new Date(String(v)).toISOString();
const project=(r:Record<string,unknown>):HistorySession=>({
 id:String(r.id),accountId:String(r.execution_account_id),name:String(r.name),
 startedAt:iso(r.started_at),endedAt:r.ended_at===null?null:iso(r.ended_at),
});
const columns="id::text,execution_account_id,name,started_at::text,ended_at::text,reset_request_id::text";
function denied():never{throw new LiveHistoryRequestError(403,"history_session_scope_unavailable");}
function invalid():never{throw new LiveHistoryRequestError(400,"invalid_history_session_request");}
export async function historySessionContext(c:Tx,actor:Actor,all=false){
 if(!UUID.test(actor.subject))denied();
 if(all){
  if(actor.role!=="ADMIN")denied();
  const r=await c.query("SELECT role FROM public.profiles WHERE id=$1::uuid",[actor.subject]);
  if(r.rows.length!==1||r.rows[0].role!=="ADMIN")denied();
 }
 await c.query("SELECT set_config('strata.history_owner',$1,true),set_config('strata.history_admin',$2,true)",
  [actor.subject,all?"true":"false"]);
}
async function selectedAccount(c:Tx,actor:Actor,scope:string,account:unknown){
 if(account!==undefined&&account!==null&&(typeof account!=="string"||!account.length||account.length>200||/[\u0000-\u001f]/.test(account)))invalid();
 if(scope==="all"&&!account)return null;
 const r=await c.query(`SELECT id,owner_user_id::text FROM public.v13_production_account
 WHERE subaccount=1 AND exchange_index=2 AND ($2::boolean OR owner_user_id=$1::uuid)
 AND ($3::text IS NULL OR id=$3) ORDER BY id LIMIT 2`,[actor.subject,scope==="all",account??null]);
 if(r.rows.length!==1){if(account)denied();return null;}
 return r.rows[0] as {id:string;owner_user_id:string};
}
// Resolve a fresh time range on demand. A testing-session reset, failed
// preparation or service restart does not establish a live-run boundary.
// Select only one authorized account. Keep the STOP recovery tail until the
// cutoff, including decisions that arrive after the release transaction.
async function latestLiveRange(c:Tx,account:{id:string;owner_user_id:string}){
 const row=(await c.query(`SELECT date_trunc('milliseconds',arm.created_at)::text AS started_at,
    date_trunc('milliseconds',statement_timestamp())::text AS cutoff,
    (w.state='owned' AND w.released_at IS NULL) AS recovering
   FROM private.strata_owner_arm_attempt arm
   JOIN private.kalshi_account_worker_lease w ON w.execution_account_id=arm.execution_account_id
     AND w.owner_user_id=arm.owner_user_id
   WHERE arm.execution_account_id=$1 AND arm.owner_user_id=$2::uuid
     AND arm.state='STARTED' AND w.arm_requested=false
     AND (w.state='owned' OR (w.state='released' AND w.released_at>=arm.created_at))
     AND arm.created_at<=statement_timestamp()
   ORDER BY arm.created_at DESC,arm.control_epoch DESC LIMIT 1`,[account.id,account.owner_user_id])).rows[0];
 return row?{accountId:account.id,from:iso(row.started_at),to:iso(row.cutoff),recovering:row.recovering===true}:null;
}

export async function readHistorySessions(actor:Actor,raw:Record<string,unknown>,db:Pick<Pool,"connect">=pool){
 if(Object.keys(raw).some(k=>!["scope","account","latestLive"].includes(k)))invalid();
 if(raw.latestLive!==undefined&&raw.latestLive!=="1")invalid();
 const scope=raw.scope??"own";if(scope!=="own"&&scope!=="all")invalid();
 const c=await db.connect();let discard:Error|undefined;
 try{
  await c.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
  await c.query("SET LOCAL statement_timeout='4s';SET LOCAL lock_timeout='500ms'");
  await historySessionContext(c,actor,scope==="all");
  const account=await selectedAccount(c,actor,scope,raw.account);
  const rows=account?(await c.query(`SELECT ${columns} FROM private.strata_history_session_v1
   WHERE execution_account_id=$1 ORDER BY started_at DESC,id LIMIT 1001`,[account.id])).rows:[];
  if(rows.length>1000)throw new Error("history_session_directory_capacity_exceeded");
  const latestLive=raw.latestLive==="1"&&account?await latestLiveRange(c,account):null;
  await c.query("COMMIT");
  const sessions=rows.map(project);
  return {version:"HISTORY_SESSIONS_V1" as const,scope,accountId:account?.id??null,...(raw.latestLive==="1"?{latestLive}:{}),
   canReset:account?.owner_user_id===actor.subject,currentSessionId:sessions.find(s=>s.endedAt===null)?.id??null,sessions};
 }catch(e){try{await c.query("ROLLBACK");}catch{discard=Error("history_session_rollback_failed");}throw e;}
 finally{c.release(discard);}
}
/** One metadata transaction. Replaying a reset request cannot create another
 * boundary. The first reset archives all prior history; nothing is deleted. */
export async function startHistorySession(actor:Actor,body:unknown,db:Pick<Pool,"connect">=pool){
 if(!body||typeof body!=="object"||Array.isArray(body))invalid();
 const b=body as Record<string,unknown>;
 if(Object.keys(b).some(k=>!["account","name","requestId"].includes(k))||
  typeof b.requestId!=="string"||!UUID.test(b.requestId)||
  typeof b.name!=="string"||b.name.trim().length<1||b.name.trim().length>80||/[\u0000-\u001f\u007f]/.test(b.name))invalid();
 const name=b.name.trim(),c=await db.connect();let discard:Error|undefined;
 try{
  await c.query("BEGIN");
  await c.query("SET LOCAL statement_timeout='4s';SET LOCAL lock_timeout='500ms'");
  await historySessionContext(c,actor);
  const account=await selectedAccount(c,actor,"own",b.account);if(!account)denied();
  await c.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))",["history-session:"+account.id]);
  const previous=(await c.query(`SELECT ${columns} FROM private.strata_history_session_v1
    WHERE execution_account_id=$1 AND reset_request_id=$2::uuid`,[account.id,b.requestId])).rows[0];
  if(previous){
   if(previous.name!==name)invalid();
   await c.query("COMMIT");return {version:"HISTORY_SESSION_CREATED_V1" as const,session:project(previous),replayed:true};
  }
  const current=(await c.query(`SELECT ${columns} FROM private.strata_history_session_v1
   WHERE execution_account_id=$1 AND ended_at IS NULL FOR UPDATE`,[account.id])).rows[0];
  const boundary=(await c.query(`SELECT greatest(date_trunc('milliseconds',clock_timestamp()),
    coalesce($1::timestamptz + interval '1 millisecond','1970-01-01 UTC'))::text AS at`,
    [current?.started_at??null])).rows[0].at;
  if(current)await c.query("UPDATE private.strata_history_session_v1 SET ended_at=$1::timestamptz WHERE id=$2::uuid",[boundary,current.id]);
  else await c.query(`INSERT INTO private.strata_history_session_v1(execution_account_id,owner_user_id,name,started_at,ended_at)
    VALUES($1,$2::uuid,'Before first reset','1970-01-01 UTC',$3::timestamptz)`,[account.id,actor.subject,boundary]);
  const created=(await c.query(`INSERT INTO private.strata_history_session_v1
   (execution_account_id,owner_user_id,name,started_at,reset_request_id)
   VALUES($1,$2::uuid,$3,$4::timestamptz,$5::uuid) RETURNING ${columns}`,
   [account.id,actor.subject,name,boundary,b.requestId])).rows[0];
  await c.query("COMMIT");
  return {version:"HISTORY_SESSION_CREATED_V1" as const,session:project(created),replayed:false};
 }catch(e){try{await c.query("ROLLBACK");}catch{discard=Error("history_session_rollback_failed");}throw e;}
 finally{c.release(discard);}
}
export async function resolveHistorySession(c:Tx,actor:Actor,q:{scope:"own"|"all";account:string|null;period:string;sessionId:string|null;from:string;to:string}){
 if(q.period!=="session")return {session:null as HistorySession|null,sessionEnd:null as string|null};
 if(!q.sessionId||!UUID.test(q.sessionId))invalid();
 await historySessionContext(c,actor,q.scope==="all");
 const row=(await c.query(`SELECT ${columns} FROM private.strata_history_session_v1
  WHERE id=$1::uuid AND ($2::boolean OR owner_user_id=$3::uuid)
  AND ($4::text IS NULL OR execution_account_id=$4)`,
  [q.sessionId,q.scope==="all",actor.subject,q.account])).rows[0];
 if(!row)denied();
 const session=project(row);
 q.account=session.accountId;
 q.from=new Date(Math.max(Date.parse(q.from),Date.parse(session.startedAt))).toISOString();
 q.to=new Date(Math.min(Date.parse(q.to),session.endedAt?Date.parse(session.endedAt):Infinity)).toISOString();
 if(Date.parse(q.to)<Date.parse(q.from))invalid();
 return {session,sessionEnd:session.endedAt};
}
