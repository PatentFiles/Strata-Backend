import assert from 'node:assert/strict';
import test from 'node:test';
import {withFirstEntryReads,firstEntryReads,classWireReads} from './v13-production/firstEntryReadScope';
import {withFirstEntryReads as warrenScope,firstEntryReads as warrenReads,classWireReads as warrenClass} from './warren-runtime/v1/v13-production/firstEntryReadScope';

test('Champion class and first-read pins never opt Warren in; Warren requires its own exact pins',async()=>{
 const names=['RAILWAY_GIT_COMMIT_SHA','STRATA_DIRECT_FIRST_READ_BATCH_SHA','STRATA_DIRECT_CHAMPION_IOC_V2_SHA',
  'STRATA_WARREN_DIRECT_FIRST_READ_BATCH_SHA','STRATA_WARREN_DIRECT_CHAMPION_IOC_V2_SHA'];
 const before=Object.fromEntries(names.map(n=>[n,process.env[n]]));
 const sha='a'.repeat(40),policy='b'.repeat(64),owner='owner',account='account';
 try{
  for(const n of names)delete process.env[n];
  process.env.RAILWAY_GIT_COMMIT_SHA=sha;
  process.env.STRATA_DIRECT_FIRST_READ_BATCH_SHA=sha;
  process.env.STRATA_DIRECT_CHAMPION_IOC_V2_SHA=sha;
  await withFirstEntryReads(owner,account,async()=>{
   assert.equal(firstEntryReads(owner,account,sha),true);
   assert.equal(classWireReads(owner,account,sha,policy),true);
   await warrenScope(owner,account,async()=>{
    assert.equal(warrenReads(owner,account,sha),false);
    assert.equal(warrenClass(owner,account,sha,policy),false);
   },policy);
  },policy);
  process.env.STRATA_WARREN_DIRECT_FIRST_READ_BATCH_SHA=sha;
  process.env.STRATA_WARREN_DIRECT_CHAMPION_IOC_V2_SHA=sha;
  delete process.env.STRATA_DIRECT_FIRST_READ_BATCH_SHA;
  delete process.env.STRATA_DIRECT_CHAMPION_IOC_V2_SHA;
  await warrenScope(owner,account,async()=>{
   assert.equal(warrenReads(owner,account,sha),true);
   assert.equal(warrenClass(owner,account,sha,policy),true);
   assert.equal(warrenReads('other',account,sha),false);
   assert.equal(warrenClass(owner,account,sha,'c'.repeat(64)),false);
   await withFirstEntryReads(owner,account,async()=>{
    assert.equal(firstEntryReads(owner,account,sha),false);
    assert.equal(classWireReads(owner,account,sha,policy),false);
   },policy);
  },policy);
  assert.equal(warrenReads(owner,account,sha),false);
  process.env.STRATA_WARREN_DIRECT_FIRST_READ_BATCH_SHA='c'.repeat(40);
  await warrenScope(owner,account,async()=>assert.equal(warrenReads(owner,account,sha),false),policy);
 }finally{for(const n of names){const v=before[n];if(v===undefined)delete process.env[n];else process.env[n]=v;}}
});
