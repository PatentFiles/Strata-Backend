import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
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
  console.log('PG'+major+': committed source survived SIGKILL; two-owner replay, authorization, retirement, erasure/reprovision passed');
 }finally{try{docker(['rm','-f',box]);}catch{}}
});
