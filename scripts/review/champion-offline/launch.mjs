// Standalone future hook. Invoke only under the re-reviewed host-only.sh,
// right before its 'receipt' step, after the mandatory native and retained checks.
import {readFileSync as bytes,lstatSync,realpathSync,writeFileSync,existsSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {isDeepStrictEqual} from 'node:util';
import {publicRelease,checkSource,guard,digest} from './source.mjs';
import {order,args,parse,previousOff,validateSet} from './receipt.mjs';
function run(){
  const pin=publicRelease();
  guard(process.argv.length===2&&process.cwd()==='/q'&&process.getuid()===1000&&
    process.platform==='linux'&&process.arch==='x64'&&process.versions.node.split('.')[0]==='24','wrong_host');
  guard(!existsSync('owner-component.json'),'reuse');
  function load(f){
    guard(lstatSync(f).isFile()&&realpathSync(f)==='/q/'+f,'invalid_input');
    return bytes(f,'utf8');
  }
  const call=(bin,argv,opts={})=>{
    const r=spawnSync(bin,argv,{cwd:'/q',encoding:'utf8',timeout:225000,maxBuffer:2_000_000,
      stdio:['ignore','pipe','pipe'],...opts});
    guard(r.status===0&&!r.signal&&!r.error,'child_failure');
    return r;
  };
  const proc=bytes('/proc/self/status','utf8');
  for(const name of ['CapInh','CapPrm','CapEff','CapBnd','CapAmb'])
    guard(new RegExp('^'+name+':\\s*0+$','m').test(proc),'capability');
  guard(/^NoNewPrivs:\s+1$/m.test(proc)&&/^Seccomp:\s+2$/m.test(proc),'kernel_policy');
  function wall(){
    call(process.execPath,['guard.mjs','fixture']);
    call('sha256sum',['--quiet','--check','SHA256SUMS']);
    checkSource('/q/source',pin,'built');
  }
  wall();
  // Independently recheck both native denial probes without duplicating their public markers.
  const probes=call('./native-denial',[]).stdout.split('\n');
  guard(probes.filter(x=>x==='NATIVE_LOOPBACK_OK_DENY_V4_V6_PARENT_AND_CHILD').length===1,'no_native_proof');
  for(const family of [4,6])
    guard(probes.filter(x=>new RegExp('^native_ipv'+family+'_denied errno=(1|13|101)$').test(x)).length===2,'native_denial');
  const blocked=JSON.parse(load('blocked.json'));
  guard(isDeepStrictEqual(blocked,{sha:pin.commit,tree:pin.tree,syntheticOnly:true,orders:0,
    hostedProviderRead:false,flexActiveGrant:false,readerAndShadow:'isolated-components-passed',
    fullQualification:'BLOCKED',armStart:'NOT_CLEARED'}),'missing_inert_gate');
  for(const lane of ['durable','reviewed'])call(process.execPath,['verify-native.mjs',lane]);
  guard(load('readerHostIntegration.postgres.test.ts.log').split('\n')
    .filter(l=>l==='STRATA_READER_PAIR accepted_once used verified accepted').length===1,'reader_race');
  const rows=[];
  const env={PATH:'/usr/lib/postgresql/17/bin:/usr/local/bin:/usr/bin:/bin',HOME:'/home/node',TZ:'UTC',PGTZ:'UTC',
    LANG:'C',NODE_ENV:'test',STRATA_OFFLINE_ORDERS_DISABLED:'true',LIVE_EXECUTION_ENABLED:'false',
    V13_PRODUCTION_EXECUTION_ENABLED:'false',FORWARD_TEST_PRODUCTION_WORKER_ENABLED:'false'};
  guard(/^postgres \(PostgreSQL\) 17\./.test(call('postgres',['--version'],{env}).stdout),'postgres17_required');
  for(const k of order){
    wall();
    // Off is already mandatory in pair.sh. Consume only the same-process-tree log
    // from that successful step. Never accept a caller-provided receipt.
    if(k==='off')rows.push(previousOff(load('flexShadow.postgres.test.ts.log'),pin));
    else rows.push(parse(k,call(process.execPath,args(k),{cwd:'/q/source/artifacts/api-server',env}),pin));
  }
  validateSet(rows);
  wall();
  const out={...blocked,authority:'NONE',stage:'restricted-synthetic-only',rows};
  const body=JSON.stringify(out)+'\n';
  writeFileSync('owner-component.json',body,{flag:'wx',mode:0o600});
  guard(load('owner-component.json')===body,'readback');
  console.log('STRATA_OWNER_COMPONENT '+digest(body)+' '+JSON.stringify(out));
}
try{run()}catch(e){
  console.error(e.message==='missing_reviewed_public_binding'?'missing_reviewed_public_binding':'owner_fixture_refused');
  process.exitCode=1;
}
