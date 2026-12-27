// Shared release checks and transport. No decision, account access or service startup.
import {readFileSync,realpathSync,lstatSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {createRequire} from 'node:module';
import {checkServerIdentity} from 'node:tls';
import {createInterface} from 'node:readline';
import {once} from 'node:events';

export function check(test){if(test!==true)throw Error('stopped_renewal_refused')}
const pattern=re=>x=>typeof x==='string'&&re.test(x);
export const digest=pattern(/^[0-9a-f]{64}$/);
export const revision=pattern(/^[0-9a-f]{40}$/);
export const uuid=pattern(/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/);
export const spki=pattern(/^302a300506032b6570032100[a-f0-9]{64}$/);
export const host='db.wqsmfbzfbiilhtzpqbrb.supabase.co';
export const service='5bd6f94d-7c8e-4054-bed7-7ba9ca9c631c';
const hash=x=>createHash('sha256').update(x).digest('hex');
const require=createRequire(new URL('../../artifacts/api-server/package.json',import.meta.url));

export function stopped(env){
 check(env.NODE_ENV==='production'&&env.STRATA_OFFLINE_ORDERS_DISABLED==='true'&&
  ['LIVE_EXECUTION_ENABLED','V13_PRODUCTION_EXECUTION_ENABLED','FORWARD_TEST_PRODUCTION_WORKER_ENABLED']
   .every(k=>env[k]==='false')&&!Object.keys(env).some(k=>
   /^(PG(?!PASSFILE$)|DATABASE_URL|NODE_OPTIONS|NODE_EXTRA_CA_CERTS|NODE_TLS_REJECT_UNAUTHORIZED|KALSHI_|SUPABASE_SERVICE_ROLE_KEY)/.test(k)));
}
export function privateFile(path){
 check(typeof path==='string'&&path.startsWith('/')&&realpathSync(path)===path);
 const s=lstatSync(path);
 check(s.isFile()&&s.uid===process.getuid()&&s.nlink===1&&(s.mode&0o7777)===0o600&&s.size>0&&s.size<=131072);
 return path;
}
export function verifyManifest(bytes,sha,expected){
 check(revision(sha)&&digest(expected)&&hash(bytes)===expected);
 const m=JSON.parse(bytes);
 check(m.version==='STRATA_STOPPED_RENEWAL_BUILD_V2'&&m.revision===sha&&revision(m.tree)&&
   m.dirty===false&&m.provenance==='git-at-build'&&m.executionAuthority==='NONE'&&m.activated===false&&
   [m.source,m.observerBundle,m.operatorBundle,m.issuerBundle,m.schema].every(digest));
 return Object.freeze(m);
}
export function release(sha,expected,side){
 stopped(process.env);
 check(revision(sha)&&['managed','restricted'].includes(side));
 const dist=new URL('../../artifacts/api-server/dist/',import.meta.url);
 const dir=new URL('stopped-renewal/'+sha+'/',dist);
 const m=verifyManifest(readFileSync(new URL('release.json',dir)),sha,expected);
 for(const file of ['renewal-host.mjs',side==='managed'?'renewal-manage.mjs':'renewal-observe.mjs']){
   check(hash(readFileSync(new URL(file,import.meta.url)))===m.hosts?.[file]);
 }
 const managed=side==='managed';
 const entry=new URL(managed?'managed/docs/qualification/operator.mjs':'restricted/observer.mjs',dir);
 check(hash(readFileSync(entry))===(managed?m.operatorBundle:m.observerBundle)&&
   hash(readFileSync(new URL('direct-owner-private.cjs',dist)))===m.issuerBundle);
 return {m,entry};
}
export function scope(m,roles){
 const {proofLogin,proofOid,loginOid}=roles;
 check(typeof proofLogin==='string'&&/^strata_api_login_[0-9]{8}$/.test(proofLogin)&&
    [proofOid,loginOid].every(n=>Number.isSafeInteger(n)&&n>0&&n<=4294967295)&&proofOid!==loginOid);
 const {revision,tree,source,observerBundle,issuerBundle}=m;
 return Object.freeze({revision,tree,source,observerBundle,issuerBundle,host,login:'strata_renewal_delivery_v1',
  loginOid,proofLogin,proofOid});
}
export async function direct(user,ca,supply){
 check(typeof ca==='string'&&ca.includes('-----BEGIN CERTIFICATE-----')&&!ca.includes('PRIVATE KEY')&&ca.length<=131072);
 const managed=user==='postgres';
 check(managed?(!supply&&!!privateFile(process.env.PGPASSFILE)):
   (/^strata_api_login_[0-9]{8}$/.test(user)&&typeof supply==='function'&&!('PGPASSFILE' in process.env)));
 const {Client}=require('pg');
 let failed=false,asked=false;
 function peer(){
  const socket=db.connection.stream;
  check(!failed&&!socket.destroyed&&socket.encrypted===true&&socket.authorized===true&&
   checkServerIdentity(host,socket.getPeerCertificate())===undefined);
 }
 const db=new Client({host,port:5432,database:'postgres',user,application_name:'strata_stopped_'+(managed?'operator':'reader'),
   options:'-c search_path=pg_catalog -c row_security=on',enableChannelBinding:true,
   ssl:{ca,servername:host,minVersion:'TLSv1.2',rejectUnauthorized:true},connectionTimeoutMillis:5000,
   statement_timeout:managed?10000:3500,query_timeout:managed?15000:4000,
   ...(managed?{}:{password:async()=>{peer();check(!asked);asked=true;return supply()}})});
 db.on('error',()=>{failed=true});
 try{
   await db.connect();peer();
   check((managed||asked)&&db.getTransactionStatus()==='I');
   const v=await db.query("SELECT current_user=session_user AND session_user=$1::name AND current_setting('role')='none' AND current_setting('row_security')='on' AND current_setting('server_version_num')::int/10000=17 AND NOT pg_is_in_recovery() AND EXISTS(SELECT FROM pg_stat_ssl WHERE pid=pg_backend_pid() AND ssl) ok",[user]);
   check(v.rowCount===1&&v.rows[0].ok===true);
   return db;
 }catch{await db.end().catch(()=>{});throw Error('authenticated_renewal_link_required')}
}
// The provider SSH channel carries only an attestation, one reviewed command
// and fixed status lines. It never carries passwords, account IDs or nonces.
export function lines(input){
 const reader=createInterface({input,crlfDelay:Infinity});
 const it=reader[Symbol.asyncIterator]();
 return {close:()=>reader.close(),async read(ms){
   let timer;
   try{
     const item=await Promise.race([it.next(),new Promise((_,reject)=>{
       timer=setTimeout(()=>reject(Error('renewal_pipe_expired')),ms);
     })]);
     check(!item.done&&item.value.length>0&&item.value.length<1024);
     return item.value;
   }finally{clearTimeout(timer)}
 }};
}
export async function send(stream,line){
 check(typeof line==='string'&&line.length<1024&&!/[\r\n]/.test(line)&&stream.writable===true);
 if(!stream.write(line+'\n'))await once(stream,'drain');
}
