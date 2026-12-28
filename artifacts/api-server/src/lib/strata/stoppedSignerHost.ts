// A disabled-by-default, one-attempt reader inside the existing API process.
// No listening HTTP port, inbound owner selection, secret transfer or retry.
import {createHash, generateKeyPairSync} from 'node:crypto';
import type {Pool,PoolClient} from 'pg';
import {BUILD_PROVENANCE} from '../buildProvenance';
import {prepareStoppedEvidence, type SignerPreparation, type SignerChallenge} from './stoppedSignerEvidence';

const prepChannel='strata_stopped_prepare_v1';
const channel='strata_stopped_signer_v1';
const ttl=30*60_000;
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
function check(ok:unknown): asserts ok { if(ok!==true)throw Error('stopped_signer_refused'); }

function authority(){
 const e=process.env,b=BUILD_PROVENANCE;
 check(e.NODE_ENV==='production'&&e.STRATA_EXECUTION_RUNTIME_ROLE==='CHAMPION'&&
   e.RAILWAY_PROJECT_ID==='e254aec8-5b93-4938-b344-1020d5f854b4'&&
   e.RAILWAY_ENVIRONMENT_ID==='76dec66a-693b-41b3-9a28-70278bad6a8f'&&
   e.RAILWAY_SERVICE_ID==='9a58fc83-23bb-470a-9b1d-4be1f7931348'&&
   e.RAILWAY_GIT_REPO_OWNER==='PatentFiles'&&e.RAILWAY_GIT_REPO_NAME==='Strata-Backend'&&
   e.RAILWAY_GIT_BRANCH==='main'&&b?.dirty===false&&b.provenance==='git-at-build'&&
   b.executionAuthority==='NONE'&&/^[a-f0-9]{40}$/.test(b.revision??'')&&
   b.revision===e.RAILWAY_GIT_COMMIT_SHA&&e.STRATA_STOPPED_SIGNER_SHA===b.revision&&
   uuid.test(e.RAILWAY_DEPLOYMENT_ID??'')&&
   ['LIVE_EXECUTION_ENABLED','V13_PRODUCTION_EXECUTION_ENABLED','FORWARD_TEST_PRODUCTION_WORKER_ENABLED']
     .every(k=>e[k]==='false'));
 return {revision:b!.revision!,deployment:e.RAILWAY_DEPLOYMENT_ID!};
}

const readPreparation=`SELECT plan,revision,deployment::text,account,owner_id::text AS owner,
 epoch::text,policy,stake_revision::text AS "stakeRevision",stake_cents::text AS "stakeCents",
 scope,created_ms::text AS "createdMs" FROM private.stopped_prepare_v1
 WHERE deployment=$1::uuid AND revision=$2 AND spki=$3
 AND floor(extract(epoch FROM clock_timestamp())*1000)-created_ms BETWEEN 0 AND 19999 LIMIT 2`;

const readRequest=`SELECT nonce::text,plan,revision,deployment::text,account,owner_id::text AS owner,
 epoch::text,policy,stake_revision::text AS "stakeRevision",stake_cents::text AS "stakeCents",
 scope,created_ms::text AS "createdMs" FROM private.stopped_signer_request_v1
 WHERE deployment=$1::uuid AND revision=$2 AND spki=$3
 AND floor(extract(epoch FROM clock_timestamp())*1000)-created_ms BETWEEN 0 AND 5000 LIMIT 2`;

// Notifications contain no data. Only the managed request, read over the
// authenticated session, supplies a challenge. Every checkout is destroyed.
async function serve(pool:Pool,onReady?:(ready:boolean)=>void){
 const {revision,deployment}=authority();
 const db:PoolClient=await pool.connect();
 let timer:ReturnType<typeof setTimeout>|undefined,failed=false,signal:()=>void=()=>{};
 const failure=()=>{failed=true;onReady?.(false);signal()};
 let waiting=prepChannel;
 const wake=(m:{channel:string})=>{if(m.channel===waiting)signal()};
 db.on('error',failure);
 try{
   const label='strata-api:'+deployment;
   const ready=await db.query(`SELECT session_user=current_user AND current_setting('role')='none'
     AND session_user='strata_api_login_20261125' AND session_user::regrole::oid=35527
     AND current_database()='postgres' AND current_setting('row_security')='on'
     AND current_setting('session_replication_role')='origin' AND NOT pg_is_in_recovery()
     AND EXISTS(SELECT FROM pg_stat_ssl WHERE pid=pg_backend_pid() AND ssl)
     AND pg_has_role(session_user,'strata_api_runtime','USAGE')
     AND NOT has_any_column_privilege(session_user,'private.strata_direct_review_custody_v1','INSERT,UPDATE')
     AND NOT has_any_column_privilege(session_user,'private.stopped_signer_request_v1','INSERT,UPDATE')
     AND NOT has_any_column_privilege(session_user,'private.stopped_signer_claim_v1','INSERT,UPDATE')
     AND NOT has_any_column_privilege(session_user,'private.stopped_signer_consumed_v1','INSERT,UPDATE')
     AND NOT has_any_column_privilege(session_user,'private.stopped_prepare_v1','INSERT,UPDATE')
     AND has_column_privilege(session_user,'private.stopped_prepare_ready_v1','plan','INSERT')
     AND NOT has_any_column_privilege(session_user,'private.stopped_prepare_ready_v1','UPDATE')
     AS ready`);
   check(ready.rowCount===1&&ready.rows[0]?.ready===true);
   // A connection label scopes wakeups. It is never an authentication factor.
   await db.query("SELECT set_config('application_name',$1,false)",[label]);
   const key=generateKeyPairSync('ed25519');
   const spki=key.publicKey.export({format:'der',type:'spki'}).toString('hex');
   const publicDigest=createHash('sha256').update(spki,'hex').digest('hex');
   const notified=new Promise<void>(resolve=>{signal=resolve;timer=setTimeout(failure,ttl);timer.unref()});
   db.on('notification',wake);
   await db.query('LISTEN strata_stopped_prepare_v1');
   await db.query('LISTEN strata_stopped_signer_v1');
   const boot=await db.query(`INSERT INTO private.stopped_signer_boot_v1(deployment,revision,spki)
     VALUES($1::uuid,$2,$3)`,[deployment,revision,spki]);
   check(boot.rowCount===1&&!failed);
   console.info(JSON.stringify({event:'stopped_signer_ready',deployment,revision,publicDigest,execution:'NONE'}));
   onReady?.(true);
   await notified;
   check(!failed);
   authority();
   const pre=await db.query<SignerPreparation>(readPreparation,[deployment,revision,spki]);
   const p=pre.rows[0];
   check(pre.rowCount===1&&p?.deployment===deployment&&p.revision===revision&&!failed);
   const finish=await prepareStoppedEvidence(p,db);
   authority();
   check(!failed&&db.getTransactionStatus()==='I');
   waiting=channel;
   const issued=new Promise<void>(resolve=>{signal=resolve});
   const expires=setTimeout(failure,Math.max(1,Number(p.createdMs)+20000-Date.now()));
   expires.unref();
   try{
     const marked=await db.query(`INSERT INTO private.stopped_prepare_ready_v1(deployment,plan,scope)
       SELECT deployment,plan,scope FROM private.stopped_prepare_v1
        WHERE deployment=$1::uuid AND revision=$2 AND spki=$3 AND plan=$4 AND scope=$5
        AND floor(extract(epoch FROM clock_timestamp())*1000)-created_ms BETWEEN 0 AND 19999`,
        [deployment,revision,spki,p.plan,p.scope]);
     check(marked.rowCount===1&&!failed);
     console.info(JSON.stringify({event:'stopped_signer_prepared',revision,deployment,execution:'NONE'}));
     await issued;
     check(!failed);
   }finally{clearTimeout(expires)}
   authority();
   const request=await db.query<SignerChallenge>(readRequest,[deployment,revision,spki]);
   check(request.rowCount===1&&request.rows[0]?.revision===revision&&request.rows[0].deployment===deployment);
   const c=request.rows[0]!;
   const evidence=await finish(c,key.privateKey);
   authority();
   check(!failed&&db.getTransactionStatus()==='I');
   const saved=await db.query(`INSERT INTO private.stopped_signer_observation_v1(nonce,observed_ms,history,snapshot,signature)
       SELECT nonce,$4::bigint,$5,$6,$7 FROM private.stopped_signer_request_v1
        WHERE nonce=$1 AND deployment=$2 AND plan=$3 AND spki=$8 AND scope=$9
        AND $4::bigint>=created_ms AND floor(extract(epoch FROM clock_timestamp())*1000)-created_ms BETWEEN 0 AND 5000`,
       [c.nonce,deployment,c.plan,evidence.observed,evidence.history,evidence.snapshot,evidence.signature,spki,c.scope]);
   check(saved.rowCount===1);
   console.info(JSON.stringify({event:'stopped_signer_answered',revision,deployment,execution:'NONE'}));
 }finally{
   onReady?.(false);
   if(timer)clearTimeout(timer);
   db.off('notification',wake);
   db.off('error',failure);
   db.release(true);
 }
}

export async function runStoppedSignerOnce(open:()=>Pool,onReady?:(ready:boolean)=>void){
 authority();
 const pool=open();
 try{await serve(pool,onReady)}finally{await pool.end()}
}
export function startStoppedSigner(open:()=>Pool){
 if(!process.env.STRATA_STOPPED_SIGNER_SHA)return;
 void runStoppedSignerOnce(open).catch(()=>console.error(JSON.stringify({event:'stopped_signer_unavailable',execution:'NONE'})));
}
