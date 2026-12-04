import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {execFileSync,spawn} from 'node:child_process';
import {setTimeout as pause} from 'node:timers/promises';
import test from 'node:test';
const major=process.env.STRATA_PG_REPLAY_MAJOR;
assert.match(major??'',/^(16|17)$/);
const box='strata-ingress-'+randomUUID();
const args=['exec','-i',box,'psql','-X','-U','postgres','-Atq','-v','ON_ERROR_STOP=1','-d','postgres'];
const docker=(a,input)=>execFileSync('docker',a,{input,encoding:'utf8',stdio:[input===undefined?'ignore':'pipe','pipe','pipe'],timeout:90000}).trim();
const sql=s=>docker(args,s);
async function ready(){for(let i=0;i<120;i++){try{if(docker(['exec',box,'cat','/proc/1/comm'])==='postgres'&&sql('SELECT 1;')==='1')return;}catch{}await pause(100);}throw Error('fixture unavailable');}
test('owner-scoped committed outbox survives database crash and projects once', {timeout:180000},async()=>{
 const raw=readFileSync(new URL('./postgres-durable-ingress.fixture.sql',import.meta.url),'utf8');
 const split=raw.indexOf('COMMIT;')+'COMMIT;'.length;
 try{
  docker(['run','--detach','--network','none','--name',box,'--env','POSTGRES_HOST_AUTH_METHOD=trust','postgres:'+major,'-c','listen_addresses=']);
  await ready();
  assert.equal(docker(['inspect','--format','{{.HostConfig.NetworkMode}}',box]),'none');
  const version=Number(sql('SHOW server_version_num;'));
  assert.equal(Math.floor(version/10000),Number(major));
  sql(raw.slice(0,split));
  assert.equal(sql('SELECT count(*) FROM durable_ingress_qa.outbox;'),'2');
  assert.equal(sql('SELECT count(*) FROM durable_ingress_qa.receipt;'),'0');
  docker(['kill','--signal','KILL',box]);docker(['start',box]);await ready();
  const values=sql(raw.slice(split)).split('\n');
  assert.deepEqual(values,['ACK','t','t']);
  assert.equal(sql('SELECT count(*) FROM durable_ingress_qa.receipt;'),'1');
  // Model 0044's identity allocation before COMMIT. A scope scan sees 4 while 3
  // is still parked; querying only ids greater than 4 would lose event 3 forever.
  sql("INSERT INTO durable_ingress_qa.outbox VALUES (4,'a','oa',repeat('d',64));");
  const late=spawn('docker',args,{stdio:['pipe','ignore','ignore']});
  const lateDone=new Promise(resolve=>late.once('close',resolve));
  late.stdin.on('error',()=>{});
  try{
   late.stdin.write("SET application_name='qa-late-source'; BEGIN; INSERT INTO durable_ingress_qa.outbox VALUES (3,'a','oa',repeat('c',64));\n");
   let parked=false;
   for(let i=0;i<60&&!parked;i++){
    parked=sql("SELECT count(*) FROM pg_stat_activity WHERE application_name='qa-late-source' AND state='idle in transaction';")==='1';
    if(!parked)await pause(50);
   }
   assert.equal(parked,true);
   const boundedIds=()=>sql("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY; SELECT id FROM durable_ingress_qa.outbox WHERE account='a' AND owner_id='oa' AND id BETWEEN 3 AND 4 ORDER BY id LIMIT 3; COMMIT;");
   assert.equal(boundedIds(),'4');
   assert.equal(sql("SET ROLE qa_ingress; SELECT durable_ingress_qa.project('a','oa',2,4);"),'ACK');
   late.stdin.end("COMMIT;\n");
   assert.equal(await lateDone,0);
   assert.equal(sql("SELECT id FROM durable_ingress_qa.outbox WHERE id>4;"),'');
   assert.equal(boundedIds(),'3\n4');
   for(const id of [3,4])assert.equal(sql("SET ROLE qa_ingress; SELECT durable_ingress_qa.project('a','oa',2,"+id+");"),'ACK');
   assert.equal(sql("SELECT count(*) FROM durable_ingress_qa.receipt WHERE owner_id='oa' AND generation=2;"),'2');
   console.log('PG'+major+': late commit below high-water recovered by bounded rescan; no duplicate projection');
  }finally{if(!late.stdin.destroyed)late.stdin.end('ROLLBACK;\n');await lateDone;}
  console.log('PG'+major+': committed source survived SIGKILL; two-owner replay, authorization, retirement, erasure/reprovision passed');
 }finally{try{docker(['rm','-f',box]);}catch{}}
});
