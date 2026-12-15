import type {Pool, PoolClient} from "@workspace/db";
import {MEMBER_READ_ADMISSION_SQL,type MemberBudgetQuery} from "./kalshiMemberReadBudget";

/** Bounds read-only pre-intent work, never the independent five-second send gate. */
export const PROTECTIVE_PREPARATION_TIMEOUT_MS=4200;
export class ProtectivePreparationInterrupted extends Error {
 constructor(readonly stage:"deadline"|"stop"|"kill"){
  super("protective_pre_intent_"+stage);
  this.name="ProtectivePreparationInterrupted";
 }
}
export function protectivePreparationDeadline(control?:AbortSignal){
 const expires=performance.now()+PROTECTIVE_PREPARATION_TIMEOUT_MS;
 const timer=AbortSignal.timeout(PROTECTIVE_PREPARATION_TIMEOUT_MS);
 const signal=control?AbortSignal.any([control,timer]):timer;
 const check=()=>{
  if(control?.aborted)throw control.reason;
  if(signal.aborted||performance.now()>=expires)throw new ProtectivePreparationInterrupted("deadline");
 };
 return {signal,check,remaining:()=>Math.max(1,Math.floor(expires-performance.now()))};
}
export type ProtectivePreparationDeadline=ReturnType<typeof protectivePreparationDeadline>;
type Deadline=ProtectivePreparationDeadline;

/** Native I/O receives this same cancellation signal. This join guard also
 * discards an eventual success or rejection from a non-cooperative READ
 * adapter. Never use it for financial work, a write, or a quota debit. */
export function joinAbortableProtectiveRead<T>(signal:AbortSignal,read:()=>Promise<T>):Promise<T>{
 return new Promise<T>((resolve,reject)=>{
  let complete=false;
  const finish=(settle:()=>void)=>{
   if(complete)return;complete=true;
   signal.removeEventListener("abort",aborted);
   settle();
  };
  const aborted=()=>finish(()=>reject(signal.reason));
  if(signal.aborted){aborted();return;}
  signal.addEventListener("abort",aborted,{once:true});
  void Promise.resolve().then(()=>{signal.throwIfAborted();return read();})
   .then(value=>finish(()=>resolve(value)),error=>finish(()=>reject(error)));
 });
}

/** Only for independent read-only fee authority. Never borrow, commit, or
 * destroy a caller's financial transaction. A canceled checkout is disposed
 * on arrival; a canceled active query destroys its dedicated connection, with
 * server statement and idle-in-transaction timeouts bound both active lock
 * waits and an idle backend whose transport broke before ROLLBACK. */
export function boundedProtectiveFeeReadDatabase(deadline:Deadline,db:Pool){
 return boundedProtectiveIndependentQuery(deadline,db,"ROLLBACK");
}

/** The quota function is not a fee read: its read-token debit must COMMIT
 * before a ticket can authorize a signed GET. Ambiguous COMMIT may spend one
 * debit, but must never mint a ticket, send, refund, or retry. */
export function boundedProtectiveMemberBudgetQuery(deadline:Deadline,db:Pool):MemberBudgetQuery{
 const port=boundedProtectiveIndependentQuery(deadline,db,"COMMIT");
 return async (sql,args)=>{
  if(sql!==MEMBER_READ_ADMISSION_SQL)throw Error("protective_member_budget_scope_unverified");
  return port.query(sql,args);
 };
}

/** The held-observation adapter can commit only the immutable audit row.
 * This is not order/intent/reservation authority. Its readback never runs on
 * a canceled scope and an indeterminate audit COMMIT grants no capability. */
export function boundedProtectiveHeldObservationDatabase(deadline:Deadline,db:Pool){
 const read=boundedProtectiveIndependentQuery(deadline,db,"ROLLBACK");
 const standalone=boundedProtectiveStandaloneSelect(deadline,db);
 const audit=boundedProtectiveIndependentQuery(deadline,db,"COMMIT");
 return {query:(sql:string,args?:unknown[])=>{
  // These observations were already separate transactions. An ordinary MVCC
  // SELECT needs no BEGIN/config/ROLLBACK round trips; its dedicated connection
  // is still destroyed on cancellation. Locking reads keep the bounded lease.
  if(/^\s*SELECT\s/i.test(sql))return /\bFOR\s+(?:UPDATE|SHARE|KEY|NO\s+KEY)\b/i.test(sql)
    ?read.query(sql,args):standalone.query(sql,args);
  if(sql==="INSERT INTO public.v13_production_observation(id,account_id,kind,payload,digest) VALUES($1,$2,$3,$4,$5)"&&args?.length===5&&args[2]==="DIRECT_HELD_LIVE_V1")
   return audit.query(sql,args);
  throw Error("protective_held_observation_sql_scope_unverified");
 }};
}

function boundedProtectiveIndependentQuery(deadline:Deadline,db:Pool,completion:"ROLLBACK"|"COMMIT"){
 return {query:async(sql:string,args?:unknown[])=>{
  deadline.check();
  const {signal}=deadline;
  return new Promise<{rows:Record<string,unknown>[]}>((resolve,reject)=>{
   let client:PoolClient|undefined; // assigned by checkout
   let complete=false;
   const done=(error?:unknown,value?:{rows:Record<string,unknown>[]})=>{
    if(complete)return;
    complete=true;
    signal.removeEventListener("abort",cancel);
    if(client){
     client.removeListener('error',clientError);
     client.release(error?true:undefined);
    }
    if(error)reject(error);else resolve(value!);
   };
   const clientError=(error:Error)=>done(error);
   const cancel=()=>{try{deadline.check();}catch(error){done(error);}};
   signal.addEventListener("abort",cancel,{once:true});
   void (async()=>{
    const checked=await db.connect();
    if(complete){checked.release();return;}
    client=checked;
    client.on("error",clientError);
    deadline.check();
    // Fee SELECTs may use FOR SHARE (forbidden in PG READ ONLY), and only
    // the exact member quota statement in the separate port may commit.
    const remaining=deadline.remaining();
    if(!Number.isSafeInteger(remaining)||remaining<1||remaining>PROTECTIVE_PREPARATION_TIMEOUT_MS)
      throw Error("protective_read_deadline_invalid");
    // Fixed commands and a validated integer, not caller-supplied SQL. Keep
    // both server timeouts and verify every command tag before the actual read.
    const setup:unknown=await checked.query(`BEGIN; SET LOCAL statement_timeout='${remaining}ms'; SET LOCAL idle_in_transaction_session_timeout='${remaining}ms'`);
    if(!Array.isArray(setup)||setup.length!==3||setup[0]?.command!=="BEGIN"||
      setup[1]?.command!=="SET"||setup[2]?.command!=="SET")throw Error("protective_read_setup_unverified");
    deadline.check();
    const rows=await checked.query(sql,args);
    deadline.check();
    await checked.query(completion);
    deadline.check();
    done(undefined,rows);
   })().catch(error=>done(error));
  });
 }};
}

/** Only for standalone MVCC SELECTs with no transaction and no pool-client
 * reuse after cancellation. A canceled query destroys its connection;
 * unlike the generic helper, an ordinary SELECT needs no BEGIN/config/rollback.
 * Never use this port for a lock-holding read, write, or a quota debit. */
export function boundedProtectiveStandaloneSelect(deadline:Deadline,db:Pool){
 return {query:(sql:string,args?:unknown[])=>{
  if(!/^\s*SELECT\s/i.test(sql)||/\bFOR\s+(?:UPDATE|SHARE|KEY|NO\s+KEY)\b/i.test(sql))
   return Promise.reject(Error("protective_standalone_select_scope_unverified"));
  deadline.check();
  return new Promise<{rows:Record<string,unknown>[]}>((resolve,reject)=>{
   let client:PoolClient|undefined, complete=false;
   const done=(error?:unknown,value?:{rows:Record<string,unknown>[]})=>{
    if(complete)return;
    complete=true; deadline.signal.removeEventListener("abort",abort);
    if(client){client.removeListener("error",abortWithError); client.release(error?true:undefined);}
    if(error)reject(error);else resolve(value!);
   };
   const abortWithError=(error:Error)=>done(error);
   const abort=()=>{try{deadline.check();}catch(error){done(error);}};
   deadline.signal.addEventListener("abort",abort,{once:true});
   void (async()=>{
    const acquired=await db.connect();
    if(complete){acquired.release();return;}
    client=acquired; client.on("error",abortWithError); deadline.check();
    const rows=await client.query(sql,args);
    deadline.check();
    done(undefined,rows);
   })().catch(error=>done(error));
  });
 }};
}
