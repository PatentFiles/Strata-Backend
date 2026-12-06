import assert from 'node:assert/strict';
import {once} from 'node:events';
import {readFileSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
import express from 'express';
import {pool} from '@workspace/db';
import {createUserExecutionRouter} from '../../routes/userExecutionRouter';
import {createDatabaseUserScopePort} from './userScopeDatabase';
import {approvedFromRow,OWNER_STAKE_POLICY_CONFIRM} from './ownerStakePolicyAmendment';
import {computeV13LiveMoneyPolicyHash} from '../v13LiveMoneyRisk';
import {FIXED_FIFTEEN_DOLLAR_PRESET} from './sharedPresets';
import {HISTORICAL_BASELINE_ID,HISTORICAL_BASELINE_SHA256,HISTORICAL_FEE_VERSION,HISTORICAL_MODEL_CONFIRM,HISTORICAL_SOURCE_KIND} from './historicalOwnerFeeBaseline';

// Called only inside the network-fenced, disposable economic discharge native suite,
// after its actual settlement, discharge transaction, and immutable-receipt triggers.
export async function fixedStakeSaveWithDischarge(owner:string,account:string,client:string) {
  const model=randomUUID(), policy=randomUUID(), formula='standard-quadratic-0.07-v1';
  const policyDdl=readFileSync('../../lib/db/drizzle/0000_reviewed_release_schema.sql','utf8')
    .match(/CREATE TABLE IF NOT EXISTS "v13_live_money_policy" \([\s\S]*?\n\);/)?.[0];
  assert.ok(policyDdl);await pool.query(policyDdl);
  await pool.query(readFileSync('../../supabase/migrations/20261127154500_economic_discharge_join_order.sql','utf8'));
  await pool.query(`ALTER TABLE public.v13_live_money_policy ADD execution_account_id text, ADD entry_policy_version text;
    ALTER TABLE public.v13_production_account ADD policy_id text, ADD commissioned boolean DEFAULT true,
      ADD cash_precision_verified boolean DEFAULT true, ADD kalshi_connection_id uuid,
      ADD fee_artifact_digest text, ADD commissioning_digest text, ADD minimum_exit_micros bigint DEFAULT 10000;
    CREATE TABLE public.v13_shared_preset(id text PRIMARY KEY);
    CREATE TABLE private.provider_connections(bot_eligible boolean);
    CREATE TABLE public.strata_configured_stake(id text PRIMARY KEY,execution_account_id text UNIQUE,configured_stake_cents integer,
      revision integer,updated_at timestamptz,risk_preset_id text,risk_preset_revision integer,risk_capital_cents integer);
    CREATE TABLE private.strata_owner_sha_approvals(approval_id uuid PRIMARY KEY,owner_user_id uuid,execution_account_id text,revoked_at timestamptz);
    CREATE TABLE private.strata_durable_historical_baseline(baseline_id text PRIMARY KEY,original_bytes bytea,content_sha256 text,effective_date date,formula_version text);
    CREATE TABLE private.strata_durable_owner_fee_model(model_id uuid PRIMARY KEY,owner_user_id uuid,execution_account_id text,
      release_commit_sha text,approved_policy_hash text,source_capture_id uuid,official_source_digest text,policy_version text,
      formula_version text,effective_date date,confirmation text,genuine_source_verified boolean,source_kind text,historical_baseline_id text);
    CREATE TABLE private.strata_durable_owner_fee_state(model_id uuid PRIMARY KEY,entry_revoked boolean DEFAULT false,known_publication_change boolean DEFAULT false);`);
  await pool.query(`INSERT INTO public.v13_live_money_policy
    (id,execution_account_id,version,created_by,approved_by,approved_at,champion_selection_review_id,champion_selection_evidence_hash,
    champion_selected_by,champion_selected_at,capital_limit_cents,max_entry_stake_cents,max_entry_all_in_cents,max_daily_loss_cents,
    max_total_loss_cents,max_quote_age_ms,max_fee_evidence_age_ms,fee_policy_version,fee_source_url,fee_formula_version)
    VALUES($1,$2,1,$3,$3,now(),'fixture-review',repeat('a',64),$3,now(),4500,500,625,1000,1500,5000,5000,$4,$5,$6)`,
    [policy,account,owner,HISTORICAL_FEE_VERSION,'strata-durable-owner-fee://'+model,formula]);
  const prior=approvedFromRow((await pool.query('SELECT * FROM public.v13_live_money_policy WHERE id=$1',[policy])).rows[0])!;
  const policyHash=computeV13LiveMoneyPolicyHash(prior);
  await pool.query("UPDATE public.v13_live_money_policy SET state='APPROVED',policy_hash=$1 WHERE id=$2",[policyHash,policy]);
  await pool.query(`INSERT INTO private.strata_durable_historical_baseline VALUES($1,$2,$3,'2026-07-07',$4)`,
    [HISTORICAL_BASELINE_ID,readFileSync('../../attached_assets/0_kalshi-fee-schedule_1790474920034.pdf'),HISTORICAL_BASELINE_SHA256,formula]);
  await pool.query(`INSERT INTO private.strata_durable_owner_fee_model VALUES($1,$2,$3,repeat('a',40),$4,NULL,$5,$6,$7,
    '2026-07-07',$8,false,$9,$10)`,[model,owner,account,policyHash,HISTORICAL_BASELINE_SHA256,HISTORICAL_FEE_VERSION,formula,
    HISTORICAL_MODEL_CONFIRM,HISTORICAL_SOURCE_KIND,HISTORICAL_BASELINE_ID]);
  await pool.query('INSERT INTO private.strata_durable_owner_fee_state(model_id) VALUES($1)',[model]);
  await pool.query('INSERT INTO private.strata_owner_sha_approvals VALUES($1,$2,$3,NULL)',[randomUUID(),owner,account]);
  await pool.query('INSERT INTO public.strata_configured_stake VALUES($1,$1,500,1,now(),NULL,NULL,NULL)',[account]);
  await pool.query(`UPDATE public.v13_production_account SET policy_id=$2,fee_artifact_digest=$3,reconciled_at=clock_timestamp(),
    cash_micros=cash_micros+30000000,initial_cash_micros=initial_cash_micros+30000000 WHERE id=$1`,[account,policy,HISTORICAL_BASELINE_SHA256]);
  await pool.query("UPDATE private.kalshi_account_worker_lease SET state='killed',account_kill=true WHERE execution_account_id=$1",[account]);
  const canonical=async(id=account)=> (await pool.query('SELECT private.strata_has_economic_exit_discharge($1,$2) AS ok',[id,client])).rows[0].ok;
  assert.equal(await canonical(),true);
  const owned=async()=> (await pool.query('SELECT * FROM public.v13_production_account WHERE id=$1',[account])).rows[0];
  const history=async()=>Promise.all(['v13_production_intent','v13_production_event','v13_production_position',
    'private.strata_economic_settlement_receipt','private.strata_economic_exit_discharge','private.strata_emergency_exit_reservations']
    .map(async table=>(await pool.query('SELECT * FROM '+table+' ORDER BY 1,2')).rows));
  const before=await history(),initial=await owned();
  const loss=await pool.query("SELECT sum(least(pnl_micros,0)) AS loss FROM v13_production_event WHERE account_id=$1",[account]);
  assert.ok(BigInt(loss.rows[0].loss)<0n,'fixture must carry an existing lifetime loss');
  const worker=async()=>(await pool.query('SELECT * FROM private.kalshi_account_worker_lease WHERE execution_account_id=$1',[account])).rows[0];
  const beforeWorker=await worker();
  let subject=owner, afterOuterRead:(()=>Promise<void>)|undefined;
  const database={
    query:async(sql:string,values?:unknown[])=>{
      const result=await pool.query(sql,values);
      if(sql.includes('-- account-stake:exposure')&&afterOuterRead){
        const intervene=afterOuterRead;afterOuterRead=undefined;await intervene();
      }
      return result;
    },connect:()=>pool.connect(),
  };
  const port=createDatabaseUserScopePort(database);
  const app=express();app.use(express.json());
  app.use('/api/strata/me',createUserExecutionRouter((_req,res,next)=>{res.locals.strata={subject};next();},port));
  const server=app.listen(0,'127.0.0.1');await once(server,'listening');
  const address=server.address();assert.ok(address&&typeof address!=='string');
  const endpoint='http://127.0.0.1:'+address.port+'/api/strata/me/stake';
  const body={configuredStakeCents:1500,revision:1,policyConfirmation:OWNER_STAKE_POLICY_CONFIRM,
    presetSelection:{presetId:FIXED_FIFTEEN_DOLLAR_PRESET.id,presetRevision:1,capitalBudgetCents:4500}};
  const save=async()=>{const r=await fetch(endpoint,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)});
    return {status:r.status,data:await r.json() as {reason?:string}};};
  const denied=async(reason:string)=>{const r=await save();assert.equal(r.status,409,JSON.stringify(r));assert.equal(r.data.reason,reason);
    assert.equal((await owned()).policy_id,policy);};
  const intruder=async(kind:string,state:string,id=account,clientId:string=randomUUID())=>{
    await pool.query('INSERT INTO v13_production_intent(id,account_id,kind,state,client_order_id) VALUES($1,$2,$3,$4,$5)',
      ['extra',id,kind,state,clientId]);};
  const clear=()=>pool.query("DELETE FROM v13_production_intent WHERE id='extra'");
  const baselineFlag=process.env.STRATA_DURABLE_HISTORICAL_BASELINE_ENABLED;
  process.env.STRATA_DURABLE_HISTORICAL_BASELINE_ENABLED='true';
  try{
    process.env.STRATA_ECONOMIC_EXIT_FINALITY_ENABLED='false';
    await denied('dispatched_intent');
    process.env.STRATA_ECONOMIC_EXIT_FINALITY_ENABLED='true';
    for(const [kind,state,reason] of [['EXIT','UNKNOWN','unknown_intent'],['EXIT','DISPATCHED','dispatched_intent'],
      ['ENTRY','DISPATCHED','dispatched_intent'],['EXIT','PREPARED','prepared_intent']]){
      await intruder(kind,state);await denied(reason);await clear();
    }
    const foreign=randomUUID();
    await pool.query('INSERT INTO auth.users VALUES($1)',[foreign]);
    await pool.query("INSERT INTO v13_production_account(id,owner_user_id,subaccount,exchange_index,cash_micros,reserved_micros) VALUES('foreign',$1,1,2,60000000,0)",[foreign]);
    await intruder('EXIT','DISPATCHED','foreign',client);subject=foreign;
    assert.equal(await canonical('foreign'),false);await denied('dispatched_intent');subject=owner;await clear();
    await pool.query("UPDATE private.kalshi_account_worker_lease SET state='owned',heartbeat_at=clock_timestamp() WHERE execution_account_id=$1",[account]);
    await denied('worker_running');
    await pool.query("UPDATE private.kalshi_account_worker_lease SET state='killed',heartbeat_at=$2 WHERE execution_account_id=$1",[account,beforeWorker.heartbeat_at]);
    await pool.query("UPDATE v13_production_position SET quantity_hundredths=1 WHERE account_id=$1",[account]);
    await denied('open_production_position');
    await pool.query("UPDATE v13_production_position SET quantity_hundredths=0 WHERE account_id=$1",[account]);
    await pool.query('UPDATE v13_production_account SET reserved_micros=1 WHERE id=$1',[account]);
    await denied('stake_exposure_or_worker_active');
    await pool.query('UPDATE v13_production_account SET reserved_micros=0 WHERE id=$1',[account]);
    await pool.query("UPDATE v13_production_account SET reconciled_at=clock_timestamp()-interval '16 minutes' WHERE id=$1",[account]);
    await denied('fresh_spendable_cash_unverified');
    await pool.query('UPDATE v13_production_account SET reconciled_at=clock_timestamp() WHERE id=$1',[account]);
    afterOuterRead=async()=>{await pool.query("UPDATE v13_production_intent SET exchange_order_id='late-evidence' WHERE account_id=$1 AND client_order_id=$2",[account,client]);};
    await denied('stake_exposure_or_worker_active');assert.equal(afterOuterRead,undefined);assert.equal(await canonical(),false);
    await pool.query('UPDATE v13_production_intent SET exchange_order_id=NULL WHERE account_id=$1 AND client_order_id=$2',[account,client]);
    assert.equal(await canonical(),true);
    const outcomes=await Promise.all([save(),save()]);
    const success=outcomes.filter(r=>r.status===200);assert.equal(success.length,1,JSON.stringify(outcomes));
    const loser=outcomes.find(r=>r.status===409);assert.ok(loser&&['stake_revision_conflict','stake_policy_transaction_failed'].includes(loser.data.reason??''));
    const readback=await fetch(new URL('bot-settings',endpoint));assert.equal(readback.status,200);
    const settings=await readback.json() as Record<string,unknown>;
    assert.deepEqual([settings.configuredStakeCents,settings.riskCapitalCents,settings.stakeRevision,settings.armed,settings.workerRunning,settings.killSwitch],
      [1500,4500,2,false,false,true]);
    const saved=(await pool.query('SELECT * FROM public.strata_configured_stake WHERE execution_account_id=$1',[account])).rows[0];
    assert.deepEqual([saved.configured_stake_cents,saved.revision,saved.risk_capital_cents,saved.risk_preset_id],[1500,2,4500,body.presetSelection.presetId]);
    const after=await owned(),policies=(await pool.query('SELECT * FROM public.v13_live_money_policy ORDER BY version')).rows;
    assert.equal(policies.length,2);assert.equal(policies[0].state,'REVOKED');assert.equal(policies[0].policy_hash,policyHash);
    const next=policies[1];assert.equal(next.id,after.policy_id);assert.equal(next.supersedes_policy_id,policy);assert.equal(next.state,'APPROVED');
    assert.deepEqual([next.capital_limit_cents,next.max_entry_stake_cents,next.max_entry_all_in_cents,next.max_daily_loss_cents,next.max_total_loss_cents],[4500,1500,1500,4500,1500]);
    assert.equal(next.policy_hash,computeV13LiveMoneyPolicyHash(approvedFromRow(next)!));
    assert.equal(after.execution_enabled,false);assert.equal(after.kill_switch,true);
    assert.equal(after.cash_micros,initial.cash_micros);assert.equal(after.reserved_micros,'0');
    assert.deepEqual(await worker(),beforeWorker);assert.deepEqual(await history(),before);assert.equal(await canonical(),true);
    const models=(await pool.query('SELECT m.approved_policy_hash,m.official_source_digest,s.entry_revoked FROM private.strata_durable_owner_fee_model m JOIN private.strata_durable_owner_fee_state s USING(model_id) ORDER BY s.entry_revoked DESC')).rows;
    assert.deepEqual(models.map(m=>[m.approved_policy_hash,m.official_source_digest,m.entry_revoked]),
      [[policyHash,HISTORICAL_BASELINE_SHA256,true],[next.policy_hash,HISTORICAL_BASELINE_SHA256,false]]);
    assert.equal((await pool.query('SELECT count(*)::int n FROM private.strata_owner_sha_approvals WHERE revoked_at IS NULL')).rows[0].n,0);
  }finally{
    process.env.STRATA_ECONOMIC_EXIT_FINALITY_ENABLED='true';
    if(baselineFlag===undefined)delete process.env.STRATA_DURABLE_HISTORICAL_BASELINE_ENABLED;
    else process.env.STRATA_DURABLE_HISTORICAL_BASELINE_ENABLED=baselineFlag;
    await new Promise<void>((resolve,reject)=>server.close(e=>e?reject(e):resolve()));
  }
}
