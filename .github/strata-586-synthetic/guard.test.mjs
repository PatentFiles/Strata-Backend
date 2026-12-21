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
