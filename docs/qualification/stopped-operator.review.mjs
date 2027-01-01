// Private review module for the stopped signer. No public route, login,
// credential loader, issuer, account state override or transport fallback.
import {fstatSync,constants as flags,openSync,closeSync,fsyncSync,lstatSync,readFileSync,realpathSync,writeFileSync} from 'node:fs';
import {checkServerIdentity} from 'node:tls';
import {host} from './renewal-host.mjs';
import {join} from 'node:path';
import {previewSql,redemption,confirmReadback} from './stopped-signer-operator.mjs';
import {prepareSql,timedIssueSql,prepareReadbackSql,timedIssueReadbackSql} from './stopped-prepare-operator.mjs';
import {planSql} from './stopped-signer-plan.mjs';
const must=(b,msg='renewal_refused')=>{if(b!==true)throw Error(msg)};
const valid=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const enrollmentKeys=['account','revision','source','deployment','issuerDeployment','backendDeployment','backendRevision',
 'issuerRevision','issuerSource','old','previous','expired','next','until','spki','publicDigest'];
function copyFields(value,fields){
 must(value&&Object.getPrototypeOf(value)===Object.prototype&&Reflect.ownKeys(value).length===fields.length,'unexpected_fields');
 const result={};
 for(const key of fields){
  const field=Object.getOwnPropertyDescriptor(value,key);
  must(typeof field?.value==='string','unexpected_fields');
  result[key]=field.value;
 }
 return Object.freeze(result);
}
function directory(path){
 const initial=lstatSync(path);
 must(realpathSync(path)===path&&initial.isDirectory()&&initial.uid===process.getuid()&&
  (initial.mode&0o7777)===0o700&&flags.O_NOFOLLOW>0&&flags.O_DIRECTORY>0,'journal_unavailable');
 return Object.freeze({path,dev:initial.dev,ino:initial.ino});
}
function checkDir(d) {
 const a=directory(d.path);
 must(a.ino===d.ino&&a.dev===d.dev,'journal_directory_changed');
}
function access(d,plan,phase,data) {
 must(valid(plan)&&['decision','issued','claim','confirmed'].includes(phase));
 const path=join(d.path,plan+'.'+phase);
 checkDir(d);
 const writing=data!==undefined;
 const df=openSync(d.path,flags.O_NOFOLLOW|flags.O_DIRECTORY|flags.O_RDONLY);
 try{
  const same=fstatSync(df);
  must(same.dev===d.dev&&same.ino===d.ino);
  const mode=writing?flags.O_WRONLY|flags.O_CREAT|flags.O_EXCL:flags.O_RDONLY;
  const fd=openSync(path,mode|flags.O_NOFOLLOW|flags.O_NONBLOCK,0o600);
  try{
   const s=fstatSync(fd);
   must(s.isFile()&&s.uid===process.getuid()&&s.nlink===1&&(s.mode&0o7777)===0o600&&s.size<262144);
   checkDir(d);
   if(writing){
    const bytes=JSON.stringify(data);
    must(Buffer.byteLength(bytes)<262144);
    writeFileSync(fd,bytes);fsyncSync(fd);fsyncSync(df);
   }else{
    return JSON.parse(readFileSync(fd,'utf8'));
   }
  }finally{closeSync(fd);checkDir(d)}
 }finally{closeSync(df)}
}
function keep(d,plan,phase,data) {
 access(d,plan,phase,data);
 must(JSON.stringify(data)===JSON.stringify(access(d,plan,phase)));
}
function stopped(){
 must(process.env.STRATA_OFFLINE_ORDERS_DISABLED==='true'&&
 ['LIVE_EXECUTION_ENABLED','V13_PRODUCTION_EXECUTION_ENABLED','FORWARD_TEST_PRODUCTION_WORKER_ENABLED'].every(k=>process.env[k]==='false'),'orders_off_required');
}
async function idle(db) {
 stopped();
 must(db.getTransactionStatus()==='I');
 const s=db.connection.stream;
 if(process.env.NODE_ENV==='production'){
  must(db.host===host&&db.port===5432&&s.encrypted===true&&s.authorized===true&&!s.destroyed&&
   checkServerIdentity(host,s.getPeerCertificate())===undefined,'operator_tls_required');
 }else{
  must(process.env.NODE_ENV==='test'&&/^\/private\/tmp\/reconcile-synthetic\.[a-zA-Z0-9]{8}$/.test(db.host)&&
    db.host===process.cwd()&&db.port===48659&&s.remoteAddress===undefined,'isolated_only');
  must((await db.query("SELECT current_setting('cluster_name')='isolated_scoped_renewal' AND inet_server_addr() IS NULL AND current_setting('listen_addresses')='' ok")).rows[0].ok);
 }
 const {rows}=await db.query(`SELECT pg_backend_pid() AS pid, current_user=session_user AND session_user='postgres'
 AND current_database()='postgres' AND current_setting('role')='none' AND current_setting('session_replication_role')='origin'
 AND NOT pg_is_in_recovery() AND current_setting('server_version_num')::int/10000=17
 AND current_setting('transaction_isolation')='read committed'
 AND EXISTS(SELECT FROM pg_roles WHERE rolname=session_user AND rolcreaterole AND NOT rolsuper)
 AND EXISTS(SELECT FROM pg_roles WHERE oid=10 AND rolname='supabase_admin' AND rolsuper)
 AS ok`);
 must(rows.length===1&&rows[0].ok===true&&rows[0].pid===db.processID&&db.getTransactionStatus()==='I','operator_required');
 return rows[0].pid;
}
async function one(db,sql){
 stopped();must(db.getTransactionStatus()==='I');
 const results=await db.query(sql);
 must(Array.isArray(results)&&db.getTransactionStatus()==='I'&&results.at(-1).command==='ROLLBACK','unconfirmed_batch');
 const last=results.at(-2);
 must(last.command==='SELECT'&&last.rowCount===1&&last.rows.length===1,'one_row_required');
 return Object.freeze(last.rows[0]);
}
const eq=(a,b,keys)=>keys.every(k=>typeof a[k]==='string'&&a[k]===b[k]);
const keys=['account','revision','deployment','plan','scope','epoch','policy','stakeRevision','stakeCents','validUntil'];
const shared=['revision','deployment','plan','scope'];
const stamp=x=>typeof x==='string'&&/^[1-9][0-9]{12}$/.test(x);
export async function preview(db,enrollment) {
 const p=copyFields(enrollment,enrollmentKeys);
 await idle(db);
 const row=await one(db,previewSql(p));
 must(eq(p,row,['account','revision','deployment'])&&row.validUntil===p.until&&
 valid(row.plan)&&valid(row.scope)&&valid(row.policy)&&['stakeCents','stakeRevision','epoch'].every(k=>/^[1-9][0-9]*$/.test(row[k])),'invalid_preview');
 return Object.freeze({...row,issuerDeployment:p.issuerDeployment,issuerSource:p.issuerSource,publicDigest:p.publicDigest});
}
export async function inspect(reader,path,input) {
 const d=directory(path),p=copyFields(input,[...enrollmentKeys,'plan','scope','confirmation']);
 const pid=await idle(reader);
 const decision=access(d,p.plan,'decision');
 must(Number.isSafeInteger(decision.writerPid)&&decision.writerPid!==pid,'independent_reader_required');
 previewSql(p);
 must(decision.p.confirmation==='RENEW STOPPED '+p.plan&&JSON.stringify(p)===JSON.stringify(decision.p));
 // Every write is preceded by its own exclusive, durable marker. An earlier
 // phase can report presence only. It must never continue the operation.
 checkDir(d);
 if(!lstatSync(join(d.path,p.plan+'.claim'),{throwIfNoEntry:false})){
  const beforeIssue=lstatSync(join(d.path,p.plan+'.issued'),{throwIfNoEntry:false});
  const inactive={execution:'NONE',ownerApprovalIssued:false,ordersSubmitted:false};
  if(!beforeIssue){
   const r=await one(reader,prepareReadbackSql(p));
   must(eq(r,p,shared)&&stamp(r.createdMs)&&
    ['READY','EXPIRED','PENDING','CHANGED','INVALID','ISSUED'].includes(r.kind));
   return Object.freeze({...inactive,status:'PREPARATION_UNCONFIRMED',phase:r.kind});
  }
  const issued=access(d,p.plan,'issued');
  must(issued.phase==='before_issue'&&issued.ready.kind==='READY'&&eq(issued.ready,p,shared));
  const r=await one(reader,timedIssueReadbackSql(p));
  must(eq(r,p,shared)&&stamp(r.createdMs)&&stamp(r.observed));
  // No signature acceptance, claim construction or renewal on this path.
  return Object.freeze({...inactive,status:'OBSERVATION_RECORDED_UNVERIFIED'});
 }
 const saved=access(d,p.plan,'claim');
 must(saved.writerPid===decision.writerPid,'independent_reader_required');
 const {observed:r,claimant,inspect:stored}=saved;
 must(valid(claimant)&&eq(p,r,shared));
 // Never execute SQL read from the journal. Rebuild and compare it first.
 const sql=planSql({...p,action:'readback',nonce:r.nonce,signature:r.signature,claimant});
 must(sql===stored);
 const row=await one(reader,sql);
 must(eq(row,r,[...shared,'nonce','createdMs','observed','history','snapshot','signature']));
 return confirmReadback(p,row,claimant);
}
export async function once(writer,reader,path,input,review,confirmation) {
 const d=directory(path),enrollment=copyFields(input,enrollmentKeys);
 const checkedKeys=[...keys,'issuerDeployment','issuerSource','publicDigest'];
 const reviewed=copyFields(review,checkedKeys);
 must(writer!==reader,'independent_reader_required');
 const a=await idle(writer),b=await idle(reader);
 must(a!==b,'independent_reader_required');
 const current=await preview(writer,enrollment);
 must(eq(current,reviewed,checkedKeys),'preview_changed');
 must(confirmation==='RENEW STOPPED '+current.plan,'specific_confirmation_required');
 const p=Object.freeze({...enrollment,plan:current.plan,scope:current.scope,confirmation});
 const prepare=prepareSql(p),challenge=timedIssueSql(p);
 keep(d,p.plan,'decision',{p,current,writerPid:a});
 const ready=await one(writer,prepare);
 must(ready.kind==='READY'&&eq(ready,p,shared)&&stamp(ready.readyMs)&&stamp(ready.createdMs)
 &&Number(ready.readyMs)>=Number(ready.createdMs)&&Number(ready.readyMs)-Number(ready.createdMs)<20000,'preparation_unconfirmed');
 keep(d,p.plan,'issued',{ready,phase:'before_issue'});
 const tick=performance.now();
 let received,rendered,journaled,submitted,replied,elapsed;
 try{
  const observed=await one(writer,challenge);
  must(stamp(observed.createdMs)&&Number(observed.createdMs)>=Number(ready.readyMs)&&Number(observed.createdMs)-Number(ready.createdMs)<=20000,'observation_outside_preparation');
  received=performance.now();
  const {write,claimant,inspect:query}=redemption(p,observed);
  rendered=performance.now();
  keep(d,p.plan,'claim',{observed,claimant,inspect:query,writerPid:a});
  journaled=performance.now();
  stopped();must(writer.getTransactionStatus()==='I'&&performance.now()-tick<5000,'late_refused_before_write');
  // Unchanged reviewed batch commits the claim before the locked operation.
  // Never resubmit after an exception. Only independent inspection is safe.
  submitted=performance.now();
  const results=await writer.query(write);
  replied=performance.now();
  must(Array.isArray(results)&&results.filter(q=>q.command==='COMMIT').length===2&&
  results.at(-1).command==='COMMIT'&&writer.getTransactionStatus()==='I','inspect_only');
  elapsed=performance.now()-tick;
  must(elapsed<5000,'late_reply_inspect_only');
 }catch(error){
  // Fixed stage names and monotonic milliseconds only. A failed call may
  // already have committed. Never infer a retry or log the exception, SQL,
  // plan, journal, identity, amounts or receipt. Keep the original refusal.
  const ms=(to,from)=>to===undefined?null:Math.max(0,Math.round(to-from));
  const stage=submitted===undefined?'pre_submission':replied===undefined?'ack_unknown':'reply_received';
  try{console.error('stopped_operator_timing',JSON.stringify({stage,
   challengeMs:ms(received,tick),renderMs:ms(rendered,received),journalMs:ms(journaled,rendered),
   replyMs:ms(replied,submitted),totalMs:ms(performance.now(),tick)}))}catch{}
  throw error;
 }
 checkDir(d);
 const result=await inspect(reader,d.path,p);
 must(result.status==='CONFIRMED_STOPPED'&&result.execution==='NONE'&&!result.ownerApprovalIssued&&!result.ordersSubmitted);
 keep(d,p.plan,'confirmed',{result,elapsed});
 return {result,elapsed};
}

