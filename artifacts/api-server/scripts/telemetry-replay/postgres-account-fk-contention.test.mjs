// Disposable telemetry fixture only. No service, secrets, provider, or network.
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {execFileSync,spawn} from 'node:child_process';
import {setTimeout as pause} from 'node:timers/promises';
import test from 'node:test';
const major=process.env.STRATA_PG_REPLAY_MAJOR;
assert.match(major??'',/^(16|17)$/);
const box='strata-fk-'+randomUUID();
const db=['exec','-i',box,'psql','-X','-U','postgres','-Atq','-v','ON_ERROR_STOP=1','-d','postgres'];
const docker=(a,input)=>execFileSync('docker',a,{input,encoding:'utf8',stdio:[input===undefined?'ignore':'pipe','pipe','pipe'],timeout:90000}).trim();
const sql=s=>docker(db,s);
async function until(fn){for(let i=0;i<100;i++){try{if(fn())return;}catch{}await pause(100);}throw Error('fixture handshake timed out');}
const owner='11111111-1111-4111-8111-111111111111',foreign='33333333-3333-4333-8333-333333333333',event='22222222-2222-4222-8222-222222222222';
const oldInsert="INSERT INTO private.strata_live_decision_log_v1(id,execution_account_id,owner_user_id,observed_at,release_commit_sha,stage,outcome,reason_code,facts) VALUES ('"+event+"','a','"+owner+"',clock_timestamp(),repeat('a',40),'OBSERVATION','PASS','fixture','{}');";
const detached=(id,o)=>"INSERT INTO private.scope_events_qa VALUES ("+id+",'a','"+o+"',1);";
function refused(s,code){assert.throws(()=>sql('\\set VERBOSITY verbose\n'+s),(e)=>String(e.stderr??'').includes(code));}
test('exact advisory account FK waits under FOR UPDATE; detached scope stays responsive', {timeout:180000},async()=>{
 try{
  docker(['run','--detach','--network','none','--name',box,'--env','POSTGRES_HOST_AUTH_METHOD=trust','postgres:'+major,'-c','listen_addresses=']);
  
  // Ensure Docker init's temporary socket process is not mistaken for the final boot.
  await until(()=>docker(['inspect','--format','{{.State.Running}}',box])==='true'&&
    docker(['exec',box,'cat','/proc/1/comm'])==='postgres');
  const v=Number(sql("SELECT current_setting('server_version_num');"));
  assert.equal(Math.floor(v/10000),Number(major));
  assert.equal(docker(['inspect','--format','{{.HostConfig.NetworkMode}}',box]),'none');
  sql("CREATE TABLE public.v13_production_account(id text PRIMARY KEY); INSERT INTO public.v13_production_account VALUES ('a');");
  sql(readFileSync(new URL('../../../../lib/db/drizzle/0050_strata_live_decision_history.sql',import.meta.url),'utf8'));
  sql(`CREATE ROLE qa_writer NOLOGIN; CREATE ROLE qa_untrusted NOLOGIN;
    CREATE TABLE private.scope_key_qa(account text,owner_id uuid,generation int,PRIMARY KEY(account,owner_id,generation));
    INSERT INTO private.scope_key_qa VALUES ('a','${owner}',1);
    CREATE TABLE private.scope_events_qa(id int PRIMARY KEY,account text NOT NULL,owner_id uuid NOT NULL,generation int NOT NULL,
      FOREIGN KEY(account,owner_id,generation) REFERENCES private.scope_key_qa(account,owner_id,generation));
    REVOKE ALL ON SCHEMA private FROM PUBLIC;
    GRANT USAGE ON SCHEMA private TO qa_writer,qa_untrusted;
    GRANT INSERT ON private.scope_events_qa TO qa_writer;`);
  for(const mode of ['UPDATE','NO KEY UPDATE']){
   const locker=spawn('docker',db,{stdio:['pipe','ignore','pipe']});
   let done; const stopped=new Promise(resolve=>{locker.once('close',c=>{done=c;resolve(c);});});locker.stdin.on('error',()=>{});
   try{
    locker.stdin.write("SET application_name='qa-financial-row-lock'; BEGIN; SELECT id FROM public.v13_production_account WHERE id='a' FOR "+mode+";\n");
    await until(()=>sql("SELECT count(*) FROM pg_stat_activity WHERE application_name='qa-financial-row-lock' AND state='idle in transaction';")==='1');
    if(mode==='UPDATE'){
     refused("SET lock_timeout='300ms'; "+oldInsert,'55P03');
     sql("SET lock_timeout='300ms'; SET ROLE qa_writer; "+detached(1,owner));
     refused("SET ROLE qa_writer; "+detached(2,foreign),'23503');
     refused("SET ROLE qa_untrusted; "+detached(3,owner),'42501');
     assert.equal(sql('SELECT count(*) FROM private.scope_events_qa'), '1');
    }else{
     sql("SET lock_timeout='300ms'; "+oldInsert);
     assert.equal(sql('SELECT count(*) FROM private.strata_live_decision_log_v1'),'1');
    }
   }finally{if(done===undefined)locker.stdin.end('ROLLBACK;\n');assert.equal(await stopped,0);}
  }
  console.log('PG'+major+': FOR UPDATE blocks exact FK; NO KEY UPDATE does not; detached scoped insert succeeds and foreign/untrusted each refuse');
 }finally{try{docker(['rm','-f',box]);}catch{}}
});
