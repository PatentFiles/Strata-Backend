// Private transport only. No DB creation, command, listener, owner decision, or order path.
import {createHash,createPublicKey,verify} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {checkServerIdentity} from 'node:tls';
import {fileURLToPath} from 'node:url';
export type Link={getTransactionStatus():string|null;query<T=Record<string,unknown>>(sql:string,params?:unknown[]):Promise<{rowCount:number|null;rows:T[]}>};
export type Pin=Readonly<{revision:string;tree:string;source:string;observerBundle:string;issuerBundle:string;login:string;loginOid:number;proofLogin:string;proofOid:number;spki:string;host:string}>;
export type Challenge={nonce:string;account:string;owner_id:string;login_name:string;login_id:number;spki:string;pin:string;plan:string;fingerprint:string;cash:string;created_ms:string};
export type Observation={observed_ms:string;history:string;snapshot:string;sig:string};
declare const __STRATA_SCOPED_RENEWAL_REVIEW__:boolean;
declare const __STRATA_DISPOSABLE_PG17__:boolean;
declare const __STRATA_RENEWAL_BUILD__:{revision:string;tree:string;dirty:boolean;provenance:string;
 role?:'observer'|'operator';source?:string;issuerBundle?:string;observerBundle?:string;templates?:Record<string,string>};
export const hash=(x:string|Buffer)=>createHash('sha256').update(x).digest('hex');
export const digest=(v:string)=>/^[a-f0-9]{64}$/.test(v);
export function must(ok:unknown,label:string):asserts ok{if(ok!==true)throw Error(label);}
export function checkPins(pin:Pin){
 must(typeof __STRATA_SCOPED_RENEWAL_REVIEW__!=='undefined'&&__STRATA_SCOPED_RENEWAL_REVIEW__===true&&
  typeof __STRATA_RENEWAL_BUILD__!=='undefined'&&__STRATA_RENEWAL_BUILD__.dirty===false&&
  __STRATA_RENEWAL_BUILD__.provenance==='git-at-build'&&pin.revision===__STRATA_RENEWAL_BUILD__.revision&&
  pin.tree===__STRATA_RENEWAL_BUILD__.tree&&[pin.revision,pin.tree].every(v=>/^[a-f0-9]{40}$/.test(v))&&
  [pin.source,pin.observerBundle,pin.issuerBundle].every(digest)&&pin.login==='strata_renewal_delivery_v1'&&
  typeof pin.proofLogin==='string'&&/^[a-z][a-z0-9_]{0,62}$/.test(pin.proofLogin)&&pin.login!==pin.proofLogin&&
  [pin.loginOid,pin.proofOid].every(n=>Number.isSafeInteger(n)&&n>0&&n<=4294967295)&&pin.loginOid!==pin.proofOid&&
  /^302a300506032b6570032100[0-9a-f]{64}$/.test(pin.spki),'build_unverified');
 for(const k of ['LIVE_EXECUTION_ENABLED','V13_PRODUCTION_EXECUTION_ENABLED','FORWARD_TEST_PRODUCTION_WORKER_ENABLED'])
  must(process.env[k]==='false','execution_switches_unverified');
 return hash(JSON.stringify(['STOPPED_TECHNICAL_RENEWAL_SEPARATE_V2',pin.revision,pin.tree,pin.source,pin.observerBundle,
   pin.issuerBundle,pin.login,pin.loginOid,pin.proofLogin,pin.proofOid,pin.spki,pin.host]));
}
export async function channel(c:Link,pin:Pin,observer:boolean,proof=false){
 const d=checkPins(pin);
 must(c.getTransactionStatus()==='I','dedicated_idle_session_required');
 const local=typeof __STRATA_DISPOSABLE_PG17__!=='undefined'&&__STRATA_DISPOSABLE_PG17__===true;
 if(!local){
  const b=__STRATA_RENEWAL_BUILD__;
  must(b.role===(observer?'observer':'operator')&&b.source===pin.source&&b.issuerBundle===pin.issuerBundle&&
   (observer||b.observerBundle===pin.observerBundle),'release_pair_mismatch');
  if(!observer){
   must(b.templates!==undefined&&Object.keys(b.templates).length===6,'operator_templates_missing');
   for(const [path,expected] of Object.entries(b.templates))
    must(hash(readFileSync(new URL('../../'+path,import.meta.url)))===expected,'operator_template_drift');
  }
 }
 if(local){
  must(process.env.NODE_ENV==='test'&&process.env.STRATA_OFFLINE_ORDERS_DISABLED==='true'&&pin.host==='disposable.invalid'
   &&!['RAILWAY_SERVICE_ID','RAILWAY_PROJECT_ID','RAILWAY_ENVIRONMENT_ID','DATABASE_URL','PGPASSWORD','PGSERVICE',
   'KALSHI_PRIVATE_KEY','KALSHI_API_KEY_ID','SUPABASE_SERVICE_ROLE_KEY'].some(k=>k in process.env),'disposable_only');
 }else{
  const pg=c as unknown as {host:string;port:number;connection:{stream:import('node:tls').TLSSocket}};
  const s=pg.connection.stream;
  must(process.env.NODE_ENV==='production'&&/^db\.[a-z0-9]{20}\.supabase\.co$/.test(pin.host)
    &&pg.host===pin.host&&Number(pg.port)===5432&&s.encrypted===true&&s.authorized===true
    &&checkServerIdentity(pin.host,s.getPeerCertificate())===undefined,'direct_verified_tls_required');
  if(observer)must(process.env.RAILWAY_GIT_REPO_OWNER==='PatentFiles'&&
    process.env.RAILWAY_GIT_REPO_NAME==='Strata-Backend'&&process.env.RAILWAY_GIT_BRANCH==='main'&&process.env.RAILWAY_GIT_COMMIT_SHA===pin.revision,'provider_identity_required');
 }
 if(observer)must(hash(readFileSync(fileURLToPath(import.meta.url)))===pin.observerBundle,'observer_bundle_changed');
 const r=await c.query(`SELECT session_user=current_user AND current_setting('row_security')='on'
   AND ($3::oid IS NULL OR session_user::regrole::oid=$3::oid) AND session_user=$1::name AND current_setting('role')='none'
   AND current_setting('server_version_num')::int/10000=17 AND current_database()='postgres'
   AND NOT pg_is_in_recovery() AND current_setting('session_replication_role')='origin'
   AND CASE WHEN $2 THEN inet_server_addr() IS NULL AND inet_client_addr() IS NULL AND current_setting('listen_addresses')=''
     AND current_setting('cluster_name')='isolated_scoped_renewal'
    ELSE EXISTS(SELECT FROM pg_stat_ssl WHERE pid=pg_backend_pid() AND ssl) END ok`,[observer?(proof?pin.proofLogin:pin.login):'postgres',local,observer?(proof?pin.proofOid:pin.loginOid):null]);
 must(r.rows[0]?.ok===true,'unverified_channel');
 return d;
}
// Bind the exact, already-authorized proof host separately from the inbox login.
// The operator checks both catalog identities at issue, claim and locked consumption.
declare const __STRATA_DELIVERY_PROFILE__:string;
export const ids=(pin:Pin)=>[String(pin.loginOid),pin.proofLogin,String(pin.proofOid)];
export function loginSql(i:2|6|9){
 const a='$'+i+'::text[]';
 return `SELECT delivery.oid FROM (${__STRATA_DELIVERY_PROFILE__}) delivery
 JOIN pg_catalog.pg_roles r ON r.rolname=(${a})[2]::name
 WHERE $1::name='strata_renewal_delivery_v1'
 AND delivery.oid=(${a})[1]::oid AND r.oid=(${a})[3]::oid AND r.oid<>delivery.oid AND r.rolcanlogin
 AND pg_has_role(r.oid,'strata_api_runtime','USAGE') AND NOT EXISTS(SELECT FROM pg_roles x
 WHERE (x.oid=r.oid OR pg_has_role(r.oid,x.oid,'MEMBER')) AND (x.rolsuper OR x.rolbypassrls OR x.rolcreaterole
 OR x.rolreplication OR x.rolcreatedb OR x.rolname IN ('postgres','strata_direct_review_writer','strata_direct_review_service')))
 AND NOT has_any_column_privilege(r.oid,'private.strata_direct_review_custody_v1','SELECT,INSERT,UPDATE')
 AND NOT has_table_privilege(r.oid,'private.strata_direct_review_custody_v1','DELETE,TRUNCATE,TRIGGER')
 AND NOT EXISTS(SELECT FROM pg_catalog.pg_class t WHERE t.oid IN
 ('private.renewal_challenge_v1'::regclass,'private.renewal_observation_v1'::regclass,
  'private.renewal_claim_v1'::regclass,'private.renewal_consumed_v1'::regclass)
 AND (has_table_privilege(r.oid,t.oid,'TRUNCATE,DELETE,TRIGGER,MAINTAIN')
 OR has_any_column_privilege(r.oid,t.oid,'SELECT,INSERT,UPDATE,REFERENCES')))`;
}
export async function verifyPair(delivery:Link,proof:Link,pin:Pin){
 must(delivery!==proof,'separate_sessions_required');
 const hash=await channel(delivery,pin,true);
 await channel(proof,pin,true,true);
 const r=await delivery.query(`SELECT 1 FROM (${loginSql(2)}) x WHERE x.oid=session_user::regrole::oid AND current_setting('row_security')='on'`,[pin.login,ids(pin)]);
 must(r.rowCount===1,'observer_login_unverified');
 return hash;
}
export function bytes(c:Challenge,o:Omit<Observation,'sig'>){
 return Buffer.from(JSON.stringify(['RENEWAL_SIGNED_FLAT_SEPARATE_V2','NONE',c.pin,c.nonce,c.account,c.owner_id,
  c.login_name,c.login_id,c.spki,c.plan,c.fingerprint,c.cash,c.created_ms,o.observed_ms,o.history,o.snapshot]));
}
export function authenticated(pin:Pin,c:Challenge,o:Observation){
 return c.pin===checkPins(pin)&&c.login_name===pin.login&&c.spki===pin.spki&&
  verify(null,bytes(c,o),createPublicKey({key:Buffer.from(pin.spki,'hex'),format:'der',type:'spki'}),Buffer.from(o.sig,'hex'));
}
