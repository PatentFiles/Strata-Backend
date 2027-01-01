import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync} from 'node:fs';
import {join} from 'node:path';
import {generateKeyPairSync,randomUUID,verify} from 'node:crypto';
import {build} from 'esbuild';
import type {SignerChallenge} from './stoppedSignerEvidence';

const owner=randomUUID(),account='strata-account-'+'2'.repeat(24);
const policy='a'.repeat(64),fingerprint='b'.repeat(64),cash='73031600',epoch='8';
const revision='3'.repeat(40),deployment=randomUUID();
const challenge=(amount='2000'):SignerChallenge=>({
  owner,account,policy,epoch,stakeRevision:'3',stakeCents:amount,nonce:randomUUID(),
  revision,deployment,scope:'c'.repeat(64),plan:'d'.repeat(64),createdMs:String(Date.now()-500),
});

// Bundle only the collector and build metadata. Substitute the exchange and
// lock-reader imports at build time. No production hook accepts a test result.
async function isolated(overrides:Record<string,string>={},prepare=false,probe:'ok'|'failed'|'bad'='ok'){
  const path='src/lib/strata/stoppedSignerEvidence.ts';
  const root=[process.cwd(),join(process.cwd(),'artifacts/api-server')].find(p=>existsSync(join(p,path)));
  assert.ok(root);
  const env={NODE_ENV:'production',STRATA_EXECUTION_RUNTIME_ROLE:'CHAMPION',
    RAILWAY_PROJECT_ID:'e254aec8-5b93-4938-b344-1020d5f854b4',
    RAILWAY_ENVIRONMENT_ID:'76dec66a-693b-41b3-9a28-70278bad6a8f',
    RAILWAY_SERVICE_ID:'9a58fc83-23bb-470a-9b1d-4be1f7931348',
    RAILWAY_GIT_BRANCH:'main',RAILWAY_GIT_REPO_OWNER:'PatentFiles',RAILWAY_GIT_REPO_NAME:'Strata-Backend',
    RAILWAY_GIT_COMMIT_SHA:revision,RAILWAY_DEPLOYMENT_ID:deployment,
    LIVE_EXECUTION_ENABLED:'false',V13_PRODUCTION_EXECUTION_ENABLED:'false',
    FORWARD_TEST_PRODUCTION_WORKER_ENABLED:'false',...overrides};
  const result=await build({absWorkingDir:root,entryPoints:[path],write:false,bundle:true,platform:'node',
    format:'esm',target:'node24',metafile:true,
    define:{'process.env':JSON.stringify(env),__STRATA_BUILD__:JSON.stringify({version:'STRATA_BUILD_V1',
      revision,tree:'4'.repeat(40),dirty:false,provenance:'git-at-build',sourceSha256:'5'.repeat(64),executionAuthority:'NONE'})},
    plugins:[{name:'isolated-exchange',setup(b){
      b.onResolve({filter:/^@workspace\/db$/},()=>({path:'probe',namespace:'probe'}));
      b.onLoad({filter:/.*/,namespace:'probe'},()=>({contents:
        "export const pool={query:async sql=>{if(sql!=='SELECT 1 AS ready')throw Error('unexpected SQL');"+
        (probe==='failed'?"throw Error('pool unavailable')":probe==='bad'?'return {rows:[{ready:0}]}':'return {rows:[{ready:1}]}')+
        "}}"}));
      b.onResolve({filter:/^\.\/(ownerSignedExchangeReleaseProof|neverPostedReleaseHistory)$/},
        a=>({path:a.path,namespace:'offline'}));
      b.onLoad({filter:/.*/,namespace:'offline'},a=>({contents:a.path.includes('neverPosted')
        ?'export const readNeverPostedReleaseHistory=(db,account,lock,scope)=>db.history(account,lock,scope);'
        :`export const OWNER_SIGNED_PROOF_ACCOUNT_SQL='owner-check';
          export async function prepareStoppedSignerProof(id,db,expected){
            const {rows:[a]}=await db.query('owner-check',[id]);
            if(a.id!==expected.account||a.owner_id!==id||a.key_fingerprint!==expected.fingerprint||a.cash_micros!==expected.cash)throw Error('refused');
            return (owner,conn,captureMaintenanceFlat)=>inspectOwnerSignedExchangeReleaseProof(owner,{db:conn,captureMaintenanceFlat});
          }
          export async function inspectOwnerSignedExchangeReleaseProof(id,{db,captureMaintenanceFlat}){
            await db.query(OWNER_SIGNED_PROOF_ACCOUNT_SQL,[id]);
            const {rows}=await db.query('signed-read',[id]);
            for(const e of rows[0].captured)captureMaintenanceFlat(e);
            return rows[0].proof;
          }`}));
    }}]});
  assert.equal(Object.keys(result.metafile.inputs).some(p=>p.includes('node_modules')),false);
  return (await import('data:text/javascript;base64,'+Buffer.from(result.outputFiles[0]!.contents).toString('base64')))[prepare?'prepareStoppedEvidence':'collectStoppedEvidence'];
}

function fixture(fault='',amount='2000'){
  const queries:string[]=[];
  let state='I',fences=0;
  const db={
    getTransactionStatus:()=>state,
    async history(id:string,lock:boolean,scope:{expiredExitOwnerId:string}){
      assert.equal(id,account);assert.equal(lock,true);assert.equal(scope.expiredExitOwnerId,owner);
      assert.equal(state,'T');
      return {historyDigest:(fault==='history'?'a':'e').repeat(64)};
    },
    async query(q:string,args?:unknown[]){
      queries.push(q);
      if(q.startsWith('SELECT a.key_fingerprint')){
        fences++;
        assert.match(q,/w\.state='released' AND NOT w\.arm_requested/);
        assert.match(q,/p\.max_entry_all_in_cents=s\.configured_stake_cents/);
        if(JSON.stringify(args)!==JSON.stringify([account,owner,epoch,policy,'3',amount]))return {rows:[]};
        return {rows:[{fingerprint,cash,fence:fault==='aba'?String(fences):'unchanged',
          db_ms:String(Date.now()+(fault==='dbtime'&&fences===2?6000:0))}]};
      }
      if(q==='owner-check')return {rows:[{id:fault==='account'?'another':account,owner_id:owner,
        key_fingerprint:fingerprint,cash_micros:cash}]};
      if(q==='signed-read'){
        assert.equal(state,'I');assert.deepEqual(args,[owner]);
        const observedAtMs=Date.now();
        const e={observedAtMs,accountId:account,ownerId:owner,
          fingerprint:fault==='key'?'a'.repeat(64):fingerprint,cashMicros:fault==='cash'?'1':cash,
          historyDigest:'e'.repeat(64),snapshotDigest:'f'.repeat(64)};
        return {rows:[{proof:{ok:true,signedExchangeReadAttempted:true,authenticatedExchangeFlat:fault!=='exposure',
          exchangeCashMatchesLedger:true,readOnly:true,tradingAuthorized:false,ordersSubmitted:false,
          recordPersisted:false,liveEligible:false,observedAt:new Date(observedAtMs).toISOString()},
          captured:fault==='missing'?[]:fault==='double'?[e,e]:[e]}]};
      }
      if(q.startsWith('BEGIN '))state='T';
      else if(q==='ROLLBACK')state='I';
      else assert.match(q,/^SET LOCAL lock_timeout=/);
      return {rows:[]};
    }
  };
  return {db,queries};
}

test('only a signed, fresh, unchanged account can emit the four public proof fields',async()=>{
  const collect=await isolated();
  for(const amount of ['2000','2500','3000']){
    const c=challenge(amount),{db,queries}=fixture('',amount),{privateKey,publicKey}=generateKeyPairSync('ed25519');
    const r=await collect(c,db,privateKey);
    assert.deepEqual(Object.keys(r).sort(),['history','observed','signature','snapshot']);
    const bytes=(nonce:string)=>Buffer.from(JSON.stringify(['STRATA_OWNER_FLAT_V1',nonce,c.plan,c.revision,
      c.deployment,c.scope,r.observed,r.history,r.snapshot]));
    assert.equal(verify(null,bytes(c.nonce),publicKey,Buffer.from(r.signature,'hex')),true);
    assert.equal(verify(null,bytes(randomUUID()),publicKey,Buffer.from(r.signature,'hex')),false);
    assert.equal(queries.at(-1),'ROLLBACK');
  }
});
test('reject differences in signer, evidence, history, fence, or database time',async()=>{
  const collect=await isolated();
  for(const fault of ['account','key','cash','exposure','missing','double','history','aba','dbtime']){
    const {db,queries}=fixture(fault);
    await assert.rejects(collect(challenge(),db,generateKeyPairSync('ed25519').privateKey),/stopped_signer_evidence_unavailable/);
    assert.equal(db.getTransactionStatus(),'I');
    if(fault==='account')assert.ok(!queries.includes('signed-read'));
  }
});
test('stale, foreign, or changed scope fails before contacting the signer',async()=>{
  const collect=await isolated();
  for(const delta of [{nonce:'invalid'},{revision:'f'.repeat(40)},{owner:randomUUID()},{deployment:randomUUID()},
    {epoch:'9'},{policy:'d'.repeat(64)},{stakeRevision:'4'},{stakeCents:'3000'},{createdMs:String(Date.now()-6000)},
    {createdMs:String(Date.now()+6000)}]){
    const {db,queries}=fixture();
    await assert.rejects(collect({...challenge(),...delta},db,generateKeyPairSync('ed25519').privateKey));
    assert.ok(!queries.includes('signed-read'));
  }
});
test('an order flag, wrong runtime, or non-production process cannot collect',async()=>{
  for(const [k,v] of Object.entries({NODE_ENV:'test',STRATA_EXECUTION_RUNTIME_ROLE:'WARREN',
    LIVE_EXECUTION_ENABLED:'true',V13_PRODUCTION_EXECUTION_ENABLED:'true',FORWARD_TEST_PRODUCTION_WORKER_ENABLED:'true'})){
    const collect=await isolated({[k]:v}),{db,queries}=fixture();
    await assert.rejects(collect(challenge(),db,generateKeyPairSync('ed25519').privateKey));
    assert.deepEqual(queries,[]);
  }
});

test('the host does not load a database session for an unpinned deployment',async()=>{
  const path='src/lib/strata/stoppedSignerHost.ts';
  const root=[process.cwd(),join(process.cwd(),'artifacts/api-server')].find(p=>existsSync(join(p,path)));
  assert.ok(root);
  const result=await build({absWorkingDir:root,entryPoints:[path],bundle:true,format:'esm',platform:'node',
    write:false,target:'node24',define:{'process.env':'{}'},plugins:[{name:'signer-disabled',setup(b){
      b.onResolve({filter:/^\.\/stoppedSignerEvidence$/},()=>({path:'stub',namespace:'offline'}));
      b.onLoad({filter:/.*/,namespace:'offline'},()=>({contents:'export function prepareStoppedEvidence(){throw Error("unexpected")}' }));
    }}]});
  const api=await import('data:text/javascript;base64,'+Buffer.from(result.outputFiles[0]!.contents).toString('base64'));
  let connected=false;
  api.startStoppedSigner(()=>{connected=true;throw Error('unexpected checkout')});
  await new Promise<void>(ok=>setImmediate(ok));
  assert.equal(connected,false);
});

test('only history is prepared, each challenge requires a new exchange read and final locked digest',async()=>{
  const prepare=await isolated({},true),key=generateKeyPairSync('ed25519').privateKey;
  for(const fault of ['','aba','history','cash','key','exposure','double']){
    const {db,queries}=fixture(fault);
    const {nonce,...p}=challenge();
    p.createdMs=String(Date.now()-6500);
    const finish=await prepare(p,db);
    assert.ok(!queries.includes('signed-read'));
    const attempt=()=>finish({...p,nonce,createdMs:String(Date.now())},key);
    if(fault)await assert.rejects(attempt());else{
      const receipt=await attempt();
      assert.equal(receipt.history,'e'.repeat(64));
      assert.equal(queries.at(-1),'ROLLBACK');
    }
    assert.equal(db.getTransactionStatus(),'I');
    await assert.rejects(attempt());
    assert.equal(queries.filter(x=>x==='signed-read').length,fault==='aba'?0:1);
  }
});

test('failed or malformed pool readiness cannot mint a handle or start a signed read',async()=>{
  for(const probe of ['failed','bad'] as const){
    const prepare=await isolated({},true,probe),{db,queries}=fixture();
    const {nonce,...p}=challenge();
    await assert.rejects(prepare(p,db),probe==='failed'?/pool unavailable/:/stopped_signer_evidence_unavailable/);
    assert.equal(queries.filter(q=>q==='owner-check').length,1);
    assert.equal(queries.includes('signed-read'),false);
    assert.equal(db.getTransactionStatus(),'I');
  }
});

test('stale preparation, changed terms and a spent handle refuse before the exchange',async()=>{
  const prepare=await isolated({},true),key=generateKeyPairSync('ed25519').privateKey;
  for(const delta of [{revision:'a'.repeat(40)},{deployment:randomUUID()},{plan:'a'.repeat(64)},
      {scope:'d'.repeat(64)},{account:'strata-account-'+'c'.repeat(24)},{owner:randomUUID()},
      {epoch:'12'},{policy:'c'.repeat(64)},{stakeRevision:'4'},{stakeCents:'9999'},
      {createdMs:String(Date.now()-5001)}]){
    const {db,queries}=fixture();
    const {nonce,...p}=challenge();
    const finish=await prepare(p,db);
    await assert.rejects(finish({...p,nonce,createdMs:String(Date.now()),...delta},key));
    await assert.rejects(finish({...p,nonce,createdMs:String(Date.now())},key));
    assert.ok(!queries.includes('signed-read'));
  }
  const {db,queries}=fixture();
  await assert.rejects(prepare({...challenge(),createdMs:String(Date.now()-21000)},db));
  assert.deepEqual(queries,[]);
});

test('host prepares once, authenticates the later challenge and destroys its dedicated checkout',async()=>{
  const path='src/lib/strata/stoppedSignerHost.ts';
  const root=[process.cwd(),join(process.cwd(),'artifacts/api-server')].find(p=>existsSync(join(p,path)));
  assert.ok(root);
  const env={NODE_ENV:'production',STRATA_EXECUTION_RUNTIME_ROLE:'CHAMPION',
    RAILWAY_PROJECT_ID:'e254aec8-5b93-4938-b344-1020d5f854b4',
    RAILWAY_ENVIRONMENT_ID:'76dec66a-693b-41b3-9a28-70278bad6a8f',
    RAILWAY_SERVICE_ID:'9a58fc83-23bb-470a-9b1d-4be1f7931348',
    RAILWAY_GIT_BRANCH:'main',RAILWAY_GIT_REPO_OWNER:'PatentFiles',RAILWAY_GIT_REPO_NAME:'Strata-Backend',
    RAILWAY_GIT_COMMIT_SHA:revision,RAILWAY_DEPLOYMENT_ID:deployment,STRATA_STOPPED_SIGNER_SHA:revision,
    LIVE_EXECUTION_ENABLED:'false',V13_PRODUCTION_EXECUTION_ENABLED:'false',FORWARD_TEST_PRODUCTION_WORKER_ENABLED:'false'};
  const result=await build({absWorkingDir:root,entryPoints:[path],bundle:true,format:'esm',platform:'node',
    target:'node24',write:false,define:{'process.env':JSON.stringify(env),
      __STRATA_BUILD__:JSON.stringify({revision,tree:'a'.repeat(40),dirty:false,provenance:'git-at-build',executionAuthority:'NONE'})},
    banner:{js:'const console={info(){},error(){}};'},
    plugins:[{name:'host-only',setup(b){
      b.onResolve({filter:/^\.\/stoppedSignerEvidence$/},()=>({path:'stub',namespace:'offline'}));
      b.onLoad({filter:/.*/,namespace:'offline'},()=>({contents:
        'export async function prepareStoppedEvidence(p,db){db.sequence.push("history");return async c=>{db.sequence.push("fresh");return {observed:c.createdMs,history:"h",snapshot:"s",signature:"x"}}}'
      }));
    }}]});
  const api=await import('data:text/javascript;base64,'+Buffer.from(result.outputFiles[0]!.contents).toString('base64'));
  const {EventEmitter}=await import('node:events');
  for(const fail of ['','prepare','request']){
    const {nonce,...p}=challenge();
    const sequence:string[]=[];
    let resolve!:()=>void;const promise=new Promise<void>(done=>{resolve=done});
    const db=Object.assign(new EventEmitter(),{
      sequence,getTransactionStatus:()=>'I',release:(destroy:boolean)=>sequence.push(destroy?'destroy':'reuse'),
      async query(sql:string){
        if(sql.startsWith('SELECT session_user'))return {rows:[{ready:true}],rowCount:1};
        if(sql.startsWith('INSERT INTO private.stopped_signer_boot_v1')){
          sequence.push('boot');db.emit('notification',{channel:'strata_stopped_signer_v1'});
          db.emit('notification',{channel:'strata_stopped_prepare_v1'});return {rowCount:1};
        }
        if(sql.includes('FROM private.stopped_prepare_v1')&&sql.startsWith('SELECT'))
          return {rows:[p],rowCount:fail==='prepare'?0:1};
        if(sql.startsWith('INSERT INTO private.stopped_prepare_ready_v1')){
          sequence.push('ready');db.emit('notification',{channel:'strata_stopped_signer_v1'});return {rowCount:1};
        }
        if(sql.startsWith('SELECT nonce'))return {rowCount:fail==='request'?0:1,rows:[{...p,nonce}]};
        if(sql.startsWith('INSERT INTO private.stopped_signer_observation_v1')){
          sequence.push('publish');return {rowCount:1};
        }
        assert.match(sql,/^(LISTEN |SELECT set_config)/);return {rowCount:1};
      }
    });
    api.startStoppedSigner(()=>({connect:async()=>db,end:async()=>resolve()}));
    await promise;
    assert.deepEqual(sequence,fail==='prepare'?['boot','destroy']:fail==='request'?
      ['boot','history','ready','destroy']:['boot','history','ready','fresh','publish','destroy']);
    assert.equal(db.listenerCount('notification'),0);
    assert.equal(db.listenerCount('error'),0);
  }
});
