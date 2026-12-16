import test from 'node:test';
import assert from 'node:assert/strict';
import {violations,notice} from './no-deployment-maintenance.mjs';
test('known deployment-freeze activation paths fail the repository policy',()=>{
 for(const text of ['process.env.STRATA_SHARED_DRAIN_ENABLED','startSharedDrainScheduler()',
 'private.strata_generation_admit_v2','import("./sharedReactivation.fixture")',
 'router.use("/me/maintenance",x)','<OwnerMaintenance/>','STRATA_OWNER_MAINTENANCE_SHA']){
  assert.equal(violations([{path:'src/new.ts',text}]).length,1,text);
 }
 assert.match(notice,/Brady/);assert.match(notice,/normal START\/STOP\/KILL/);
});
test('normal trade, funding and emergency protections are not prohibited',()=>{
 const text=['kill_switch','reserved_micros','owner_topup_maintenance','STOP','KILL',
 'readNeverPostedReleaseHistory','requireProof(priceAge<=3000)','account_kill','hasAuthenticatedOwner'].join('\n');
 assert.deepEqual(violations([{path:'src/financial.ts',text}]),[]);
});
