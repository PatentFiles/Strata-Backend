import {names,network} from './guard.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
// Run only the directory preamble with an empty synthetic shell. No package or
// fixture command is invoked here. An extra cd must fail the original guard.
for (const name of ['acquire.sh','host-only.sh','qualify.sh']) {
 test(name+' verifies WORKDIR without exporting a previous directory', () => {
   const body=readFileSync(new URL(name,import.meta.url),'utf8');
   const expected='test "$(pwd -P)" = /q';
   const start=body.indexOf(expected);
   assert.ok(start>=0 && start<body.indexOf('node guard.mjs'));
   const preamble=body.slice(0,start+expected.length).replace(expected,'test "$(pwd -P)" = "$1"');
   const shell=(path)=>spawnSync('/bin/bash',['--noprofile','--norc','-c',
     preamble+'\n/usr/bin/env -0','check',path],{env:{PATH:'/usr/bin:/bin',HOME:'/home/node'},encoding:'utf8'});
   const result=shell(process.cwd());
   assert.equal(result.status,0);
   names(result.stdout.split('\0').filter(Boolean).map(v=>v.split('=',1)[0]));
   assert.equal(shell('/wrong-workdir').status,1);
 });
}
const lo=[{internal:true,address:'127.0.0.1'},{internal:true,address:'::1'}];
const route='Iface Destination\n';
test('loopback namespace',()=>{names(['PATH','HOME']);network({lo},route,'000 lo')});
for(const key of ['DATABASE_URL','PGPASSWORD','KALSHI_PRIVATE_KEY','KALSHI_API_KEY_ID','PRODUCTION_DATABASE_URL','HTTP_PROXY','NODE_OPTIONS','LIVE_EXECUTION_ENABLED','STRATA_CUSTODY','CUSTOM_CREDENTIAL','OLDPWD'])test('reject ambient '+key,()=>assert.throws(()=>names(['PATH',key])));
test('unknown NIC',()=>assert.throws(()=>network({lo,eth0:[]},route,'')));
test('public address marked internal',()=>assert.throws(()=>network({lo:[...lo,{internal:true,address:'192.0.2.5'}]},route,'')));
test('nonlocal IPv4',()=>assert.throws(()=>network({lo},route+'eth0 000','')));
test('nonlocal IPv6',()=>assert.throws(()=>network({lo},route,'000 eth0')));
test('missing route file',()=>assert.throws(()=>network({lo},'','')));

import {report} from './pair-failure.mjs';
for (const [component,log,expected] of [
  ['reader','server started\nFATAL: unavailable','createdb postgres'],
  ['reader','Reading config file drizzle.config.ts\ncode: "42501"','schema sql_permission'],
  ['reader','Changes applied\nCould not resolve','bundle compile'],
  ['flex','acceptance.cjs  1.5mb\nMODULE_NOT_FOUND','load dependency'],
  ['flex','{"fixtureRelease":"synthetic"}\nERR_ASSERTION','test assertion'],
  ['reader','ℹ fail 0\nDisposable test command failed (timedOut=true)','stop timeout'],
  ['reader','no matching marker','bootstrap unknown'],
]) test('fixed failure label '+expected,()=>{
  const input=log+'\nDO_NOT_PRINT\n::warning::untrusted\nSTRATA_PAIR_FAILURE reader test injected';
  assert.equal(report(component,input),'STRATA_PAIR_FAILURE '+component+' '+expected);
});
test('reject arbitrary component',()=>assert.throws(()=>report('other','')));

test('ephemeral database ports and timings cannot masquerade as SQLSTATE',()=>{
  for (const port of [42501,42703,42883,57014]) {
    const raw='ISOLATED_FINAL_OVERLAP_ENV '+JSON.stringify({port,fullSuite:false})+
      '\n{"fixtureRelease":"synthetic"}\nERR_ASSERTION\nelapsedMs=23505';
    assert.equal(report('reader',raw),'STRATA_PAIR_FAILURE reader test assertion');
  }
});
for(const [message,label] of [
  ['{"code":"42703"}','sql_object'],
  ["code: '23505'","sql_constraint"],
  ['SQLSTATE 55P03','sql_wait'],
  ['sqlstate=57014','sql_wait'],
  ['permission denied for table synthetic','sql_permission'],
]) test('recognizes structured SQL error '+message,()=>{
  const raw='ISOLATED_FINAL_OVERLAP_ENV {"port":42501}\nReading config file drizzle.config.ts\n'+message;
  assert.equal(report('flex',raw),'STRATA_PAIR_FAILURE flex schema '+label);
});
for (const [inner,label] of [
  ['code: "42P01"','sql_object'],
  ['MODULE_NOT_FOUND','dependency'],
  ['Could not resolve','compile'],
  ['','package'],
]) test('pnpm wrapper retains '+label,()=>{
  const raw='Changes applied\n'+inner+'\nERR_PNPM_RECURSIVE_EXEC_FIRST_FAIL\n::error::DO_NOT_PRINT';
  assert.equal(report('reader',raw),'STRATA_PAIR_FAILURE reader bundle '+label);
});
import {failure,owned} from './unix-preflight.mjs';
import {report as site} from './reader-assertion.mjs';
const dir = { uid:1000, mode:0o40700, isDirectory:()=>true };
const sock = { uid:1000, mode:0o140600, isSocket:()=>true };
test('reader directory and socket must have exact permissions, type and owner',()=>{
  assert.ok(owned(dir,1000,false) && owned(sock,1000,true));
  for (const [st,socket] of [[dir,false],[sock,true]]){
    assert.equal(owned(st,1001,socket),false);
    assert.equal(owned({...st,mode:st.mode|0o010},1000,socket),false);
    assert.equal(owned({...st,mode:st.mode|0o4000},1000,socket),false);
    assert.equal(owned({...st,isDirectory:()=>false,isSocket:()=>false},1000,socket),false);
  }
});
test('Unix preflight reports only known stage and error class',()=>{
  for(const step of ['directory','listen','mode','connect','close','cleanup']){
    assert.equal(failure(step,{code:'EPERM',message:'untrusted'}),'STRATA_UNIX node '+step+' eperm');
  }
  assert.equal(failure('directory',null),'STRATA_UNIX node directory scope');
  assert.equal(failure('listen',{code:'EACCES'}),'STRATA_UNIX node listen eacces');
  assert.equal(failure('unexpected\n::warning::',{code:'hidden'}),'STRATA_UNIX node unknown other');
});
test('only exact single-source assertion sites have a label',()=>{
  const release={fixtureRelease:'2c7929fc256515415dd68e06ffc694a7b1e2a764',
    tree:'f46e336e09aca5835bd961e2cb3dfe82ac34e2d8',executionAuthority:'NONE'};
  const prefix=JSON.stringify(release)+'\nERR_ASSERTION\n';
  const raw=i=>'    at fn (/synthetic/acceptance.cjs:'+i+':1)\n';
  const map=new Map([[90,'R273'],[91,'R303'],[92,'R500'],[93,'R040']]);
  for (const [i,want] of [[90,'R273 host_mount'],[91,'R303 restricted_role'],[92,'R500 paired_probe']])
    assert.equal(site(prefix+raw(i)+'::warning::private',map),'STRATA_READER_SITE '+want);
  for(const value of [prefix+raw(90)+raw(91),prefix+raw(93),prefix+raw(94),
    prefix.replace(release.tree,'bad')+raw(90),prefix+prefix+raw(91),
    prefix.replace('NONE','other')+raw(90),prefix.replace('ERR_ASSERTION','')+raw(90),
    prefix+raw(90)+'x'.repeat(1_000_000)])
    assert.equal(site(value,map),'STRATA_READER_SITE UNKNOWN');
});
test('shared assertions retain the exact restart or denial caller only when unambiguous',()=>{
  const raw=(...ids)=>'{"fixtureRelease":"2c7929fc256515415dd68e06ffc694a7b1e2a764","tree":"f46e336e09aca5835bd961e2cb3dfe82ac34e2d8","executionAuthority":"NONE"}\nAssertionError\n'+
    ids.map(i=>'    at fn (/sample/acceptance.cjs:'+i+':1)\n').join('');
  const sites=Object.assign(new Map([[1,'R273'],[2,'R130'],[3,'R427']]),
    {callers:new Map([[4,'C391'],[5,'C463'],[6,'C507'],[7,'C401'],[8,'C432']])});
  for(const i of [4,5,6])
    assert.equal(site(raw(1,i),sites),'STRATA_READER_SITE R273 host_mount '+sites.callers.get(i));
  assert.equal(site(raw(2,7),sites),'STRATA_READER_SITE R130 denied_route C401');
  assert.equal(site(raw(3,8),sites),'STRATA_READER_SITE R427 enroll_restart C432');
  for(const body of [raw(1,4,5),raw(2,4),raw(3,6)])assert.equal(site(body,sites),'STRATA_READER_SITE UNKNOWN');
});

import {watchPair,observeFixture} from './reader-assertion.mjs';
test('R500 observer retains the original SQL promise, frame proof, grant and final result',async t=>{
  const output=[];
  t.mock.method(console,'log',line=>output.push(line));
  const sentinel={executionAuthority:'NONE',enough:true};
  class Observer{readCompletedDepth(){return sentinel}}
  const promise=Promise.resolve({rowCount:1});
  const pool={query(){return promise}};
  const depth=Observer.prototype.readCompletedDepth, query=pool.query;
  let state={reads:1,pairs:0,closed:0};
  const finish=watchPair(pool,async()=>({rows:[{used:true}]}),'fixture',()=>state,Observer);
  const observer=new Observer();
  assert.equal(observer.readCompletedDepth({ready:true}),sentinel);
  state={reads:2,pairs:1,closed:1};
  const result=pool.query('SELECT * FROM private.read_reader_host_evidence_v1(',Array(7).fill(null).concat('probe_current'));
  assert.equal(result,promise);
  await result;
  await finish([[403,{}],[409,{}]]);
  assert.equal(pool.query,query);
  assert.equal(Observer.prototype.readCompletedDepth,depth);
  assert.deepEqual(output,['STRATA_READER_PAIR refused_exception used depth_ready row']);
  assert.throws(()=>observeFixture('unreviewed'));
});
test('R500 distinguishes consumed timeout, refusal, duplicate success and untrusted inputs',async t=>{
  const output=[];
  t.mock.method(console,'log',line=>output.push(line));
  class Observer{readCompletedDepth(){return null}}
  for(const [codes,spent,expected] of [
    [[403,403],false,'both_refused unspent idle unseen'],
    [[403,409],true,'refused_exception used closed unseen'],
    [[409,409],false,'double_exception unspent idle unseen'],
    [[200,200],true,'double_success used closed accepted'],
    [[409,200],true,'success_exception used closed accepted'],
    [[200,403],true,'accepted_once used closed accepted'],
    [[777,999],null,'other unknown idle unseen'],
  ]){
    const finish=watchPair({},async()=>{
      if(spent===null)throw Error('::warning::sensitive');
      return {rows:[{used:spent}]};
    },'private',()=>({reads:1,pairs:0,closed:spent?1:0}),Observer);
    await finish(codes.map(code=>[code,{unknown:'::warning::sensitive'}]));
    assert.equal(output.pop(),'STRATA_READER_PAIR '+expected);
  }
});
