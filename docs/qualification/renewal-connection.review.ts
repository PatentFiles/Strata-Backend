// Restricted host only. This module is not an HTTP handler or a credential store.
// Its caller owns the proof connection. Never expose the delivery Client outside
// the restricted process or use a pool, application login, or operator fallback.
import {Client} from 'pg';
import {checkServerIdentity, type TLSSocket} from 'node:tls';

export type DeliverySecret = () => Promise<string>;
type Target = Readonly<{host:string;port:number;ca:string;oid:number}>;
const refused='delivery_connection_refused';
const deliveryName='strata_renewal_delivery_v1';
const tcp=(db:Client)=>(db as unknown as {connection:{stream:TLSSocket}}).connection.stream;

// Only the release-bound adapter chooses a target. The production observer
// bundle exports neither this low-level factory nor a variable host selector.
export async function privateDelivery(config:Target, secret:DeliverySecret){
 const {host,port,ca,oid}=config;
 if(typeof secret!=='function'||!Number.isSafeInteger(oid)||oid<=0||oid>4294967295||
    typeof ca!=='string'||ca.length>131072||!ca.includes('-----BEGIN CERTIFICATE-----')||ca.includes('PRIVATE KEY')||
    !host||!Number.isInteger(port)||port<1||port>65535||
    Object.keys(process.env).some(k=>/^PG(?:PASSWORD|SERVICE|PASSFILE|OPTIONS|HOST|PORT|USER|DATABASE|SSL)|^NODE_TLS_REJECT_UNAUTHORIZED$/.test(k)))
   throw Error(refused);
 let claimed=false,closed=false,rejected=false;
 let db:Client|undefined;
 function authenticated(){
   if(!db)throw Error(refused);
   const s=tcp(db);
   if(rejected||closed||s.destroyed||!s.encrypted||!s.authorized||
     checkServerIdentity(host,s.getPeerCertificate())!==undefined)throw Error(refused);
 }
 async function close(){
   if(!closed){closed=true;await db?.end().catch(()=>undefined)}
 }
 try{
   db=new Client({
     host,port,user:deliveryName,database:'postgres',application_name:'strata_stopped_delivery',
     ssl:{ca,rejectUnauthorized:true,servername:host,minVersion:'TLSv1.2'},
     connectionTimeoutMillis:4000,statement_timeout:1100,query_timeout:1500,
     options:'-c search_path=pg_catalog -c row_security=on',enableChannelBinding:true,
     password:async()=>{
       authenticated();
       if(claimed)throw Error(refused);
       claimed=true;
       const value=await secret();
       authenticated();
       if(typeof value!=='string'||value.length<32||value.length>512||/[\s\0]/.test(value))throw Error(refused);
       return value;
     }
   });
   db.on('error',()=>{rejected=true});
   await db.connect();
   authenticated();
   if(!claimed)throw Error(refused);
   const profile=await db.query(`SELECT current_user=session_user AND session_user='strata_renewal_delivery_v1'
    AND current_setting('role')='none' AND current_setting('row_security')='on'
    AND current_setting('server_version_num')::int/10000=17 AND current_database()='postgres'
    AND NOT pg_is_in_recovery() AND r.rolcanlogin AND NOT r.rolinherit AND r.rolconnlimit=1
    AND NOT (r.rolsuper OR r.rolbypassrls OR r.rolreplication OR r.rolcreatedb OR r.rolcreaterole)
    AND EXISTS(SELECT FROM pg_stat_ssl WHERE pid=pg_backend_pid() AND ssl) AS ok
    FROM pg_roles r WHERE r.rolname=session_user AND r.oid=$1::oid`,[oid]);
   if(profile.rowCount!==1||profile.rows[0]?.ok!==true||db.getTransactionStatus()!=='I')throw Error(refused);
   return Object.freeze({db,close});
 }catch{
   await close();
   throw Error(refused);
 }
}
