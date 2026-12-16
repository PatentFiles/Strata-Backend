import assert from 'node:assert/strict';
import test from 'node:test';
import {randomUUID} from 'node:crypto';
import type {Pool} from '@workspace/db';
import {maintenanceSchema} from '../../routes/maintenanceSchema.fixture';
import {prepareStoppedPricingAccounts,PRICING_PREPARATION_KIND} from './operatorStoppedPricingPreparation';
import {readNeverPostedReleaseHistory} from './neverPostedReleaseHistory';
import type {MaintenanceFlatEvidence} from './ownerSignedExchangeReleaseProof';

test('operator preparation is signed-flat disable only, preserves all money/consents, rolls back and reads back without replay',async t=>{
 const {setup,worker,owners}=await maintenanceSchema(t,2);
 // Mirror the existing production SELECT-only registry grant; never issue a decision.
 await setup.query("GRANT SELECT ON private.strata_direct_rounding_authority TO strata_api_runtime; CREATE POLICY strata_direct_rounding_runtime_read_only ON private.strata_direct_rounding_authority FOR SELECT TO strata_api_runtime USING(true)");
 assert.equal((await worker.query("SELECT has_any_column_privilege(current_user,'private.strata_direct_rounding_authority','INSERT,UPDATE') AS writable")).rows[0]!.writable,false);

 const window=randomUUID(),release='2'.repeat(40),accounts=['fixture-0','fixture-1'];
 const scope={window,release,request:randomUUID(),operator:'disposable-admin-test',accounts};
 await setup.query("UPDATE public.v13_production_account SET execution_enabled=false,kill_switch=true WHERE id=$1",[accounts[1]]);
 await setup.query("SELECT private.strata_maintenance_phase_v1($1,'PIN',$2,$3)",[window,'1'.repeat(40),release]);
 const state=async()=> (await setup.query(`SELECT jsonb_build_object(
 'accounts',(SELECT jsonb_agg(to_jsonb(a) ORDER BY id) FROM public.v13_production_account a),
 'leases',(SELECT jsonb_agg(to_jsonb(w) ORDER BY execution_account_id) FROM private.kalshi_account_worker_lease w),
 'policy',(SELECT jsonb_agg(to_jsonb(p) ORDER BY id) FROM public.v13_live_money_policy p),
 'consents',(SELECT jsonb_agg(to_jsonb(m)) FROM private.strata_owner_maintenance_v1 m)) AS value`)).rows[0]!.value;
 const before=await state();let signedReads=0;
 const signed=async(owner:string):Promise<MaintenanceFlatEvidence|null>=>{
  signedReads++;
  const a=(await worker.query('SELECT id,key_fingerprint,cash_micros::text FROM public.v13_production_account WHERE owner_user_id=$1::uuid',[owner])).rows[0]!;
  const h=await readNeverPostedReleaseHistory(worker,a.id,false,{expiredExitOwnerId:owner,batchDischargeEvidence:true});
  return {accountId:a.id,ownerId:owner,fingerprint:a.key_fingerprint,cashMicros:a.cash_micros,observedAtMs:Date.now(),
   historyDigest:h.historyDigest,snapshotDigest:'b'.repeat(64)};
 };
 await assert.rejects(prepareStoppedPricingAccounts(worker,{...scope,accounts:[accounts[0]!]},signed),/census_changed/);
 for(const mutate of [
  (_:MaintenanceFlatEvidence)=>null,
  (e:MaintenanceFlatEvidence)=>({...e,observedAtMs:Date.now()-5001}),
  (e:MaintenanceFlatEvidence)=>({...e,cashMicros:'1'}),
  (e:MaintenanceFlatEvidence)=>({...e,ownerId:randomUUID()}),
  (e:MaintenanceFlatEvidence)=>({...e,fingerprint:'f'.repeat(64)}),
  (e:MaintenanceFlatEvidence)=>({...e,historyDigest:'f'.repeat(64)}),
 ]){
  await assert.rejects(prepareStoppedPricingAccounts(worker,scope,async owner=>mutate((await signed(owner))!)),/operator_preparation_/);
  assert.deepEqual(await state(),before);
 }
 // Fail the final audit append after controls were changed: every change rolls back.
 const failed={query:worker.query.bind(worker),connect:async()=>{
  const tx=await worker.connect(),query=tx.query.bind(tx);
  return {query:(...args:unknown[])=>{
   if(String(args[0]).startsWith('INSERT INTO public.v13_production_observation'))return Promise.reject(Error('injected_audit_failure'));
   return (query as (...args:unknown[])=>unknown)(...args);
  },release:tx.release.bind(tx)};
 }} as unknown as Pool;
 await assert.rejects(prepareStoppedPricingAccounts(failed,scope,signed),/injected_audit_failure/);
 assert.deepEqual(await state(),before);
 const receipt=await prepareStoppedPricingAccounts(worker,scope,signed);
 assert.deepEqual(receipt.changed,[accounts[0]]);
 assert.equal(receipt.ownerApprovalsIssued,0);assert.equal(receipt.ordersSubmitted,0);assert.equal(receipt.transfersSubmitted,0);
 const after=await state();
 for(let i=0;i<before.accounts.length;i++){
  const old=before.accounts[i],next=after.accounts[i],delta=old.id===accounts[0]?1:0;
  assert.deepEqual(next,{...old,execution_enabled:false,kill_switch:true,revision:old.revision+delta,owner_control_epoch:old.owner_control_epoch+delta});
 }
 assert.deepEqual(after.policy,before.policy);assert.deepEqual(after.consents,before.consents);
 assert.equal((await setup.query('SELECT phase FROM private.strata_maintenance_window_v1 ORDER BY n DESC LIMIT 1')).rows[0]!.phase,'PIN');
 const reads=signedReads,again=await prepareStoppedPricingAccounts(worker,scope,signed);
 assert.equal(again.replayed,true);assert.equal(signedReads,reads);assert.deepEqual(await state(),after);
 assert.equal((await setup.query('SELECT count(*)::int n FROM public.v13_production_observation WHERE kind=$1',[PRICING_PREPARATION_KIND])).rows[0]!.n,1);
 await assert.rejects(prepareStoppedPricingAccounts(worker,{...scope,operator:'changed-operator'},signed),/receipt_conflict/);
 assert.equal((await setup.query('SELECT count(*)::int n FROM private.strata_owner_maintenance_v1')).rows[0]!.n,0);
 assert.equal((await setup.query("SELECT count(*)::int n FROM private.strata_owner_arm_attempt WHERE state IN ('PREPARING','READY','STARTING','STARTED')")).rows[0]!.n,0);
 // Lost COMMIT acknowledgment: the exact existing receipt, not a retry, resolves it.
 const lostScope={...scope,request:randomUUID()};
 const lost={query:worker.query.bind(worker),connect:async()=>{
  const tx=await worker.connect(),query=tx.query.bind(tx);
  return {query:async(...args:unknown[])=>{
   const result=await (query as (...args:unknown[])=>Promise<unknown>)(...args);
   if(args[0]==='COMMIT')throw Error('injected_lost_commit_ack');
   return result;
  },release:tx.release.bind(tx)};
 }} as unknown as Pool;
 await assert.rejects(prepareStoppedPricingAccounts(lost,lostScope,signed),/commit_unknown_read_exact_receipt/);
 const lostReads=signedReads,resolved=await prepareStoppedPricingAccounts(worker,lostScope,signed);
 assert.equal(resolved.replayed,true);assert.equal(signedReads,lostReads);assert.deepEqual(await state(),after);
 assert.equal((await setup.query('SELECT count(*)::int n FROM public.v13_production_observation WHERE kind=$1',[PRICING_PREPARATION_KIND])).rows[0]!.n,2);

 assert.equal(owners.length,2);
});
