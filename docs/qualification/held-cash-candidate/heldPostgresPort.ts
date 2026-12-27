// Private service only. This adapter never opens a listener, supplies a login,
// issues a grant or authorizes a run. Gate functions and the independently
// checked pool are provided by the private host, never by the wallet request.
import type {Pool,PoolClient} from 'pg';
import type {Session,State,Port,Transaction} from './heldStakeIssue.ts';

type Proposal=Parameters<Transaction['record']>[0];
type Receipt=Awaited<ReturnType<Transaction['record']>>;
export type Gate=Readonly<{
 // Private signed reader with independent authentication. No client or
 // issuer database connection may be used to sign the exchange request.
 refresh:Port['refresh'];
 // Verify database, actual release, role ACLs, gate digests and valid custody.
 preflight:(client:PoolClient,session:Session)=>Promise<boolean>;
 // In write mode take the account lock first, re-read and lock the inputs.
 inspect:(client:PoolClient,session:Session,lock:boolean)=>Promise<State>;
 // Both calls reconstruct the decision in PostgreSQL. Never submit a browser
 // supplied model, credential, proof or policy as the authoritative receipt.
 prepare:(client:PoolClient,session:Session,fields:Readonly<Record<string,unknown>>)=>Promise<string>;
 record:(client:PoolClient,session:Session,proposal:Proposal)=>Promise<Receipt>;
}>;
function requireValid(ok:unknown):asserts ok {
 if(ok!==true)throw Error('held_stake_refused');
}
async function privateSession(c:PoolClient,s:Session,write:boolean,gate:Gate){
 const r=await c.query(`SELECT session_user='strata_direct_review_service'
   AND current_user=session_user AND current_setting('row_security')='on'
   AND current_setting('transaction_isolation')='serializable'
   AND current_setting('transaction_read_only')=$1
   AND current_setting('session_replication_role')='origin'
   AND NOT pg_is_in_recovery() AS valid`,[write?'off':'on']);
 requireValid(r.rows.length===1&&r.rows[0].valid===true&&s.aal==='aal2'&&
     Number.isSafeInteger(s.expiresMs)&&s.expiresMs>Date.now()&&await gate.preflight(c,s));
}

// COMMIT is attempted once, only after a complete and reverified readback.
// A lost reply must prompt an independent authenticated read, never a replay.
export function heldPostgresPort(pool:Pick<Pool,'connect'>,gate:Gate):Port {
 async function run<T>(s:Session,write:boolean,work:(c:PoolClient,deadline:(until:number)=>void)=>Promise<T>):Promise<T>{
  let c:PoolClient|undefined,open=false,committing=false,discard=false,publication=false,until=0;
  try{
   c=await pool.connect();
   // Pin the publication BEFORE the first serializable snapshot. Acquiring
   // this lock after BEGIN could allow a concurrent withdrawal to commit
   // while the save continues reading a pre-withdrawal snapshot.
   if(write){
    const locked=await c.query(`SELECT CASE WHEN session_user='strata_direct_review_service'
     AND current_user=session_user THEN pg_try_advisory_lock_shared(1958371201,1)
     ELSE false END AS acquired`);
    requireValid(locked.rows.length===1&&locked.rows[0].acquired===true);
    publication=true;
   }
   await c.query('BEGIN ISOLATION LEVEL SERIALIZABLE '+(write?'READ WRITE':'READ ONLY'));
   open=true;
   // No values in this fixed transaction setup. Keep both timeouts and
   // save a round trip from the five-second signed-cash window.
   await c.query("SET LOCAL lock_timeout='1500ms'; SET LOCAL statement_timeout='4s'");
   await privateSession(c,s,write,gate);
   const result=await work(c,expires=>{
    requireValid(until===0&&Number.isSafeInteger(expires)&&expires<=s.expiresMs&&expires>Date.now());
    until=expires;
   });
   if(!write){
    await c.query('ROLLBACK');open=false;
    return result;
   }
   await privateSession(c,s,true,gate);
   requireValid(until>Date.now());
   committing=true;
   const reply=await c.query('COMMIT');
   requireValid(reply.command==='COMMIT');
   open=false;
   return result;
  }catch{
   discard=true;
   if(committing)throw Error('held_commit_unknown_read_back_before_retry');
   throw Error('held_stake_refused');
  }finally{
   if(c){
    if(open&&!committing)try{await c.query('ROLLBACK')}catch{discard=true}
    // Never return a pooled session with a retained or uncertain lock.
    if(publication&&!discard)try{
     const unlocked=await c.query('SELECT pg_advisory_unlock_shared(1958371201,1) AS released');
     if(unlocked.rows.length!==1||unlocked.rows[0].released!==true)discard=true;
    }catch{discard=true}
    c.release(discard);
   }
  }
 }
 return Object.freeze({
  refresh:(s:Session,request:Parameters<Port['refresh']>[1])=>gate.refresh(s,request),
  snapshot:(s:Session)=>run(s,false,c=>gate.inspect(c,s,false)),
  serializable:<T>(s:Session,cb:(tx:Transaction)=>Promise<T>)=>run(s,true,async(c,deadline)=>{
   let prior:State|undefined,proof:string|undefined,done=false;
   const tx:Transaction={
    inspect:async()=>{
     requireValid(!prior&&!done);
     prior=await gate.inspect(c,s,true);
     return prior;
    },
    prepare:async fields=>{
     requireValid(!!prior&&proof===undefined&&!done);
     proof=await gate.prepare(c,s,fields);
     requireValid(typeof proof==='string'&&proof.length>0);
     return proof;
    },
    record:async x=>{
     requireValid(!!prior&&!done&&x.prior===prior&&x.owner===s.subject&&x.account===s.account&&
       x.sessionDigest===s.sessionDigest&&!!proof&&proof===x.proofText&&
       x.expires<=Math.min(prior.signedAt+5000,prior.custodyExpires,prior.evidenceValidUntilMs));
     deadline(x.expires);
     const result=await gate.record(c,s,x);
     done=true;
     return result;
    }
   };
   const out=await cb(Object.freeze(tx));
   requireValid(done);
   return out;
  }),
 });
}
