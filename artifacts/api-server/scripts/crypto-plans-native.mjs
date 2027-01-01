// Disposable cluster bound to loopback, with its own password and random port.
// Never read a configured production DATABASE_URL or use an existing server.
import {execFileSync} from 'node:child_process';
import {mkdtempSync,writeFileSync,rmSync,readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {randomBytes,randomUUID} from 'node:crypto';
import {createServer} from 'node:net';
import {createRequire} from 'node:module';
import assert from 'node:assert/strict';
import {buildSync} from 'esbuild';
import pg from 'pg';
const probe=createServer();
await new Promise((ok,fail)=>probe.once('error',fail).listen(0,'127.0.0.1',ok));
const port=probe.address().port;await new Promise(ok=>probe.close(ok));
const root=mkdtempSync(join(tmpdir(),'strata-crypto-native-'));
const password=randomBytes(24).toString('hex'),pw=join(root,'pw'),dir=join(root,'db');
const url='postgres://crypto_test:'+password+'@127.0.0.1:'+port+'/postgres';
const env={...process.env,DATABASE_URL:url,PGHOST:'127.0.0.1',PGUSER:'crypto_test',PGPASSWORD:password,PGPORT:String(port),PGDATABASE:'postgres'};
const run=(name,args)=>execFileSync(name,args,{env,windowsHide:true,stdio:'ignore',timeout:60000});
let started=false,admin,app;
try{
 writeFileSync(pw,password+'\n',{mode:0o600});
 run('initdb',['-D',dir,'-U','crypto_test','-A','scram-sha-256','--pwfile='+pw,'--no-locale','-E','UTF8']);
 run('pg_ctl',['-D',dir,'-l',join(root,'log'),'-o','-h 127.0.0.1 -p '+port,'-w','start']);started=true;
 admin=new pg.Pool({connectionString:url});
 await admin.query("CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE strata_api_runtime LOGIN PASSWORD '"+password+"'; CREATE SCHEMA private; GRANT USAGE ON SCHEMA private TO strata_api_runtime");
 for(const f of ['20261221120000_strata_crypto_platform_v1.sql','20261221140000_strata_crypto_intelligence_v1.sql','20261221180000_strata_crypto_runtime_access_v1.sql','20261231230000_strata_crypto_plans_v2.sql']){
   await admin.query(readFileSync(resolve('../../supabase/migrations',f),'utf8'));
 }
 app=new pg.Pool({connectionString:url.replace('crypto_test:','strata_api_runtime:')});
 const require=createRequire(import.meta.url);
 buildSync({entryPoints:['src/lib/crypto/planStore.ts'],platform:'node',bundle:true,format:'cjs',outfile:'dist/crypto-native.cjs'});
 const {planFor,reserveBuy}=require('../dist/crypto-native.cjs');
 const ids=['swing','trend','grid','whales','arbitrage','momentum'];
 const make=()=>({owner:randomUUID(),address:'0x'+randomBytes(20).toString('hex'),chainId:8453});
 const a=make(),b=make();
 const plan={selection:'manual',tokens:['0x'+'ab'.repeat(20)],excluded:[],watched:[],sector:'all',
 rules:ids.map(id=>({id,budget:['swing','whales'].includes(id)?'100':'0',percent:80,enabled:id==='swing',compound:false}))};
 const balance=async()=>200000000n;
 for(const s of [a,b]){
   await admin.query('INSERT INTO private.strata_crypto_wallet_v1(owner_user_id,address,chain_id) VALUES($1,$2,$3)',[s.owner,s.address,s.chainId]);
   await admin.query("INSERT INTO private.strata_crypto_control_v1(owner_user_id,state) VALUES($1,'STARTED')",[s.owner]);
   const result=await planFor(app,s,{revision:0,plan},balance);
   assert.equal(result.allocation.lines[0].entry,'80');assert.equal(result.allocation.unassigned,'0');
 }
 await assert.rejects(planFor(app,{...a,address:b.address},undefined,balance),/verify_wallet/);
 assert.equal((await app.query('SELECT * FROM private.strata_crypto_plan_v2')).rowCount,0);
 assert.equal((await admin.query("SELECT has_table_privilege('authenticated','private.strata_crypto_plan_v2','SELECT') AS ok")).rows[0].ok,false);
 const race=await Promise.allSettled([1,2].map(()=>planFor(app,a,{revision:1,plan},balance)));
 assert.equal(race.filter(r=>r.status==='fulfilled').length,1);
 await assert.rejects(planFor(app,b,{revision:1,plan},async()=>199999999n),/over_budget/);
 const ops=[1,2].map(()=>({strategy:'swing',id:randomUUID(),revision:2,amount:80000000n,token:plan.tokens[0]}));
 const attempts=await Promise.allSettled(ops.map(op=>reserveBuy(app,a,op,balance)));
 assert.equal(attempts.filter(x=>x.status==='fulfilled').length,1);
 const won=ops[attempts.findIndex(x=>x.status==='fulfilled')];
 assert.equal((await reserveBuy(app,a,won,balance)).created,false);
 await assert.rejects(planFor(app,a,{revision:2,plan},balance),/unsettled_activity/);
 await app.end();app=new pg.Pool({connectionString:url.replace('crypto_test:','strata_api_runtime:')});
 const after=await planFor(app,a,undefined,balance);
 assert.equal(after.allocation.lines[0].held,'80');assert.equal(after.allocation.lines[0].entry,'0');
 assert.equal((await planFor(app,b,undefined,balance)).allocation.lines[0].held,'0');
 console.log('PASS native crypto migrations, role isolation, two owners, over-allocation, revision races, idempotency, concurrent reserves, reconnect');
}finally{
 await app?.end();await admin?.end();
 if(started)run('pg_ctl',['-D',dir,'-m','fast','-w','stop']);
 rmSync(root,{recursive:true,force:true});
}
