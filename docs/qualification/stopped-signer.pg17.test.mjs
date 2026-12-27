// Usage: node docs/qualification/stopped-signer.pg17.test.mjs /absolute/path/to/pg17/bin
// This test owns a fresh cluster, roles and Unix socket. It never uses a project URL.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {existsSync,mkdtempSync,readFileSync,realpathSync,rmSync,statSync} from 'node:fs';
import {createRequire} from 'node:module';
import {isAbsolute,join} from 'node:path';
import {fileURLToPath} from 'node:url';

assert.equal(realpathSync(process.argv[1]),realpathSync(fileURLToPath(import.meta.url)));
assert.equal(process.argv.length,3,'pass the absolute PG17 bin path');
assert.ok(process.getuid && process.getuid()!==0 && isAbsolute(process.argv[2]));
const bin=realpathSync(process.argv[2]);
for(const name of ['postgres','initdb','pg_ctl'])assert.ok(statSync(join(bin,name)).isFile());
const root=realpathSync('/tmp');
const scratch=mkdtempSync(join(root,'stopped-signer-'));
const data=join(scratch,'data');
const env={HOME:scratch,PATH:'/usr/bin:/bin',LC_ALL:'C',TZ:'UTC',NODE_ENV:'test',
 STRATA_OFFLINE_ORDERS_DISABLED:'true',LIVE_EXECUTION_ENABLED:'false',
 V13_PRODUCTION_EXECUTION_ENABLED:'false',FORWARD_TEST_PRODUCTION_WORKER_ENABLED:'false'};
for(const k of Object.keys(process.env))delete process.env[k];
Object.assign(process.env,env);
const run=(name,args)=>execFileSync(join(bin,name),args,
 {cwd:scratch,env,encoding:'utf8',timeout:60000,stdio:['ignore','pipe','pipe']});
const source=name=>readFileSync(new URL('./stopped-signer.'+name+'.sql',import.meta.url),'utf8');
let client;
try{
 assert.match(scratch,/^\/(?:private\/)?tmp\/stopped-signer-[a-zA-Z0-9]{6}$/);
 assert.equal(statSync(scratch).mode&0o777,0o700);
 assert.match(run('postgres',['--version']),/\(PostgreSQL\) 17\./);
 run('initdb',['-D',data,'-U','supabase_admin','--auth-local=trust','--auth-host=reject',
   '--no-sync','--locale=C','--encoding=UTF8']);
 run('pg_ctl',['-D',data,'-l',join(scratch,'server.log'),'-o',
   "-c listen_addresses='' -c unix_socket_directories="+scratch+
   " -c unix_socket_permissions=0700 -c cluster_name=isolated_stopped_signer",'-w','start']);
 const {Client}=createRequire(new URL('../../artifacts/api-server/package.json',import.meta.url))('pg');
 client=new Client({host:scratch,user:'supabase_admin',port:5432,database:'postgres',ssl:false,connectionTimeoutMillis:3000});
 await client.connect();
 const fixture=source('pg17.test').split('-- EMBED ROLLBACK-ONLY INSTALLATION HERE');
 assert.equal(fixture.length,2);
 await client.query(fixture[0]);
 const id=await client.query("SELECT oid FROM pg_roles WHERE rolname='strata_api_login_20261125'");
 const oid=id.rows[0]?.oid;
 assert.ok(Number.isSafeInteger(oid)&&oid>0);
 const install=source('review');
 assert.equal(install.match(/^BEGIN;$/gm)?.length,1);
 assert.equal(install.match(/^COMMIT;$/gm)?.length,1);
 assert.equal(install.match(/35527::oid/g)?.length,3);
 const local=install.replace(/^BEGIN;$/m,'').replace(/^COMMIT;$/m,'').replaceAll('35527::oid',oid+'::oid');
 await client.query(local);
 const end='RESET SESSION AUTHORIZATION;\nROLLBACK;';
 assert.equal(fixture[1].trimEnd().endsWith(end),true);
 await client.query(fixture[1].trimEnd().slice(0,-end.length));
 const preparation=name=>readFileSync(new URL('./stopped-prepare.'+name+'.sql',import.meta.url),'utf8');
 const migration=preparation('review');
 assert.equal(migration.match(/^BEGIN;$/gm)?.length,1);
 assert.equal(migration.match(/^COMMIT;$/gm)?.length,1);
 assert.equal(migration.match(/35527::oid/g)?.length,3);
 await client.query(migration.replace(/^BEGIN;$/m,'').replace(/^COMMIT;$/m,'').replaceAll('35527::oid',oid+'::oid'));
 const checks=preparation('pg17.test');
 assert.ok(checks.trimEnd().endsWith(end));
 await client.query(checks);
 const result=await client.query("SELECT to_regnamespace('private') IS NULL AND to_regrole('postgres') IS NULL AS clean");
 assert.deepEqual(result.rows,[{clean:true}]);
 console.log('PASS PG17 existing signer identity, scoped grants, replay refusal and rollback');
}finally{
 try{if(client)await client.end()}finally{
   if(existsSync(join(data,'postmaster.pid')))run('pg_ctl',['-D',data,'-m','fast','-w','stop']);
   if(!existsSync(join(data,'postmaster.pid'))&&realpathSync(scratch)===scratch)
     rmSync(scratch,{recursive:true,force:true});
 }
}
