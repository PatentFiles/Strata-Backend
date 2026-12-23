// Synthetic TLS only. A newly created test cluster has one random delivery
// credential that exists only for the duration of this test.
import {Client} from 'pg';
import {randomBytes} from 'node:crypto';
import {readFileSync,realpathSync} from 'node:fs';
import {strict as assert} from 'node:assert';
import {privateDelivery} from './renewal-connection.review';
const root=realpathSync(process.cwd());
assert.match(root,/^\/private\/tmp\/rn-tls\.[A-Za-z0-9]{8}$/);
assert.equal(process.env.HOME,root);
assert.equal(process.env.NODE_ENV,'test');
assert.equal(process.env.STRATA_OFFLINE_ORDERS_DISABLED,'true');
for(const k of ['LIVE_EXECUTION_ENABLED','V13_PRODUCTION_EXECUTION_ENABLED','FORWARD_TEST_PRODUCTION_WORKER_ENABLED'])assert.equal(process.env[k],'false');
assert.ok(!Object.keys(process.env).some(k=>/^(DATABASE_URL|PG|RAILWAY_|KALSHI_|SUPABASE_)/.test(k)));
const setup=new Client({host:root,user:'fixture',database:'postgres',port:48836});
const rejects:string[]=[];
async function deny(label:string,action:()=>Promise<unknown>){
 await assert.rejects(action,e=>e instanceof Error&&e.message==='delivery_connection_refused');
 rejects.push(label);
}
try{
 await setup.connect();
 const state=await setup.query(`SELECT current_setting('data_directory')=$1 AND current_setting('server_version_num')::int/10000=17
   AND current_setting('listen_addresses')='127.0.0.1' AND current_setting('ssl')='on' AND current_setting('cluster_name')='synthetic_restricted_tls'
   AND inet_server_addr() IS NULL AND current_user='fixture' ok`,[root+'/data']);
 assert.equal(state.rows[0].ok,true);
 const value=randomBytes(36).toString('hex');
 await setup.query("CREATE ROLE strata_renewal_delivery_v1 NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS CONNECTION LIMIT 1 PASSWORD '"+value+"'");
 const oid=(await setup.query("SELECT oid FROM pg_roles WHERE rolname='strata_renewal_delivery_v1'")).rows[0].oid;
 const target={host:'localhost',port:48836,ca:readFileSync('server.crt','utf8'),oid};
 let releases=0;
 const supplier=async()=>{releases++;return value};
 await deny('missing_ca',()=>privateDelivery({...target,ca:''},supplier));
 await deny('foreign_ca',()=>privateDelivery({...target,ca:readFileSync('other.crt','utf8')},supplier));
 await deny('incorrect_hostname',()=>privateDelivery({...target,host:'127.0.0.1'},supplier));
 assert.equal(releases,0);
 await deny('login_disabled',()=>privateDelivery(target,supplier));
 await setup.query('ALTER ROLE strata_renewal_delivery_v1 LOGIN');
 await deny('unavailable_custodian',()=>privateDelivery(target,async()=>{throw Error('synthetic internal cause')}));
 await deny('incorrect_password',()=>privateDelivery(target,async()=>randomBytes(36).toString('hex')));
 await deny('wrong_oid',()=>privateDelivery({...target,oid:oid+1},supplier));
 await setup.query('ALTER ROLE strata_renewal_delivery_v1 INHERIT');
 await deny('role_drift',()=>privateDelivery(target,supplier));
 await setup.query('ALTER ROLE strata_renewal_delivery_v1 NOINHERIT');
 const before=releases;
 const connected=await privateDelivery(target,supplier);
 try{
   assert.equal(releases,before+1);
   const x=await connected.db.query("SELECT current_user=session_user AND session_user='strata_renewal_delivery_v1' AND ssl ok FROM pg_stat_ssl WHERE pid=pg_backend_pid()");
   assert.equal(x.rows[0].ok,true);
   await deny('connection_limit',()=>privateDelivery(target,supplier));
 }finally{await connected.close();await connected.close()}
 await setup.query('ALTER ROLE strata_renewal_delivery_v1 NOLOGIN');
 await deny('login_closed',()=>privateDelivery(target,supplier));
 console.log(JSON.stringify({tls:true,isolated:true,deliveryConnected:true,publicNetwork:false,rejects,authority:'NONE',orders:0}));
}finally{await setup.end()}
