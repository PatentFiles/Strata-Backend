import {readFileSync} from 'node:fs';
import test,{after} from 'node:test';
import assert from 'node:assert/strict';
import {digest} from '../v13-production/types';
import {readEconomicHistoryBatch,readBlockedDischargeEvidence} from './economicRecoveryReadBatch';
import {randomUUID} from 'node:crypto';
import {pool} from '@workspace/db';
import {zeroFillExitFixture} from './retainedZeroFillExitFixture';
import {readRetainedZeroFillOrders,currentExpectedHistoryRequests} from './retainedZeroFillOrderEvidence';
import {migrationFlatHistoryCheck} from './ownerApiFeePolicyMigration';
import {readNeverPostedReleaseHistory} from './neverPostedReleaseHistory';
const url=process.env.V13_DISPOSABLE_DATABASE_URL;
assert.ok(url&&/^postgresql:\/\/v13_test@127\.0\.0\.1:\d+\/v13_disposable_\d+$/.test(url),'new isolated database required');
assert.equal(process.env.DATABASE_URL,url);
after(()=>pool.end());
test('native zero-fill EXIT archive: exact historical commitment, parent, tenant isolation and unchanged financial records',async t=>{
 const owner=randomUUID(),foreign=randomUUID(),account='native-archive-exit';
 const f=zeroFillExitFixture(owner,account);
 await pool.query('ALTER TABLE public.v13_production_account ADD COLUMN IF NOT EXISTS owner_user_id uuid');
 await pool.query(`INSERT INTO public.v13_live_money_policy
  (id,version,state,champion_selection_review_id,champion_selection_evidence_hash,champion_selected_by,champion_selected_at,
   capital_limit_cents,max_entry_stake_cents,max_entry_all_in_cents,max_daily_loss_cents,max_total_loss_cents,max_quote_age_ms,max_fee_evidence_age_ms,
   fee_policy_version,fee_source_url,fee_formula_version,policy_hash,created_by,approved_by,approved_at)
  VALUES('native-archive-policy',1,'APPROVED','native-test',$1,$2,clock_timestamp()-interval '1 day',2500,500,625,1000,1500,5000,15000,
   'native-test','native-fee://source','test-v1',$1,$2,$2,clock_timestamp())`,['c'.repeat(64),owner]);
 await pool.query(`INSERT INTO public.v13_production_account(id,policy_id,subaccount,exchange_index,key_fingerprint,commissioning_digest,minimum_exit_micros,
  fee_artifact_digest,cash_precision_verified,commissioned,kill_switch,execution_enabled,cash_micros,initial_cash_micros,reconciled_at,owner_user_id)
  VALUES($1,'native-archive-policy',1,2,$2,$2,10000,$2,true,true,true,false,25000000,25000000,clock_timestamp(),$3::uuid)`,[account,'f'.repeat(64),owner]);
 await pool.query(`INSERT INTO public.strata_direct_entry_source(id,account_id,market_ticker,crossing_key,observed_at,oldest_source_at,closes_at,evidence_bytes,evidence_sha256)
  VALUES('native-archive-source',$1,$2,$2||':first',$3,$3,$3::timestamptz+interval '15 minutes','{}',encode(sha256(convert_to('{}','UTF8')),'hex'))`,[account,f.request.market,f.parent.created_at]);
 for(const i of [f.parent,f.intent])await pool.query(`INSERT INTO public.v13_production_intent
  (id,account_id,kind,market,side,state,request,decision,policy_hash,fee_fingerprint,capability_digest,client_order_id,exchange_order_id,
   filled_hundredths,reserved_micros,exit_fee_micros,terminal,cancel_attempted,parent_id,created_at,dispatch_at,direct_source_id,crossing_key)
  VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,0,0,true,false,$15,$16,$17,CASE WHEN $3='ENTRY' THEN 'native-archive-source' ELSE NULL END,CASE WHEN $3='ENTRY' THEN $4||':first' ELSE NULL END)`,
  [i.id,account,i.kind,i.market,i.side,i.state,i.request,i.decision,i.policy_hash,i.fee_fingerprint,i.capability_digest,i.client_order_id,
   i.exchange_order_id,i.filled_hundredths,i.parent_id,i.created_at,i.dispatch_at]);
 // A never-sent entry makes the locked renewal exercise immutable receipt
 // AND event queries, not only the archive's own SELECT path.
 const blocked={...f.parent,id:'never-sent-entry',market:'KXBTC15M-TEST-BLOCKED',client_order_id:'v13p-never-sent-entry',request:{...f.parent.request,market:'KXBTC15M-TEST-BLOCKED',clientOrderId:'v13p-never-sent-entry'}};
 const blockedCapability=digest({id:blocked.id,request:blocked.request,decision:blocked.decision,policyHash:blocked.policy_hash,fee:blocked.fee_fingerprint});
 await pool.query(`INSERT INTO public.strata_direct_entry_source(id,account_id,market_ticker,crossing_key,observed_at,oldest_source_at,closes_at,evidence_bytes,evidence_sha256)
  VALUES('native-blocked-source',$1,$2,$2||':first',$3,$3,$3::timestamptz+interval '15 minutes','{}',encode(sha256(convert_to('{}','UTF8')),'hex'))`,[account,blocked.market,blocked.created_at]);
 await pool.query(`INSERT INTO public.v13_production_intent(id,account_id,kind,market,side,state,request,decision,policy_hash,fee_fingerprint,capability_digest,client_order_id,exchange_order_id,filled_hundredths,reserved_micros,exit_fee_micros,terminal,cancel_attempted,parent_id,created_at,dispatch_at,direct_source_id,crossing_key)
  VALUES($1,$2,'ENTRY',$3,'NO','BLOCKED',$4,$5,$6,$7,$8,$9,NULL,0,0,0,true,false,NULL,$10,NULL,'native-blocked-source',$3||':first')`,[blocked.id,account,blocked.market,blocked.request,blocked.decision,blocked.policy_hash,blocked.fee_fingerprint,blockedCapability,blocked.client_order_id,blocked.created_at]);
 const noSend={id:blocked.id,reason:'synthetic_pre_wire_rejection'};
 await pool.query("INSERT INTO public.v13_production_observation(id,account_id,kind,payload,digest) VALUES('blocked-proof',$1,'PROVEN_NOT_POSTED',$2,$3)",[account,noSend,digest(noSend)]);
 const financial=async()=>({account:(await pool.query('SELECT to_jsonb(a) AS row FROM public.v13_production_account a WHERE id=$1',[account])).rows,
  intents:(await pool.query('SELECT to_jsonb(i) AS row FROM public.v13_production_intent i WHERE account_id=$1 ORDER BY id',[account])).rows,
  events:(await pool.query('SELECT to_jsonb(e) AS row FROM public.v13_production_event e WHERE account_id=$1',[account])).rows});
 const before=await financial();
 const current={...f.snapshot,observedAtMs:Date.now(),positions:[],orders:[f.snapshot.orders[1]!]};
 const local=(await pool.query('SELECT * FROM public.v13_production_intent WHERE account_id=$1',[account])).rows;
 assert.equal((await readRetainedZeroFillOrders(pool,account,local)).length,0);
 assert.equal(migrationFlatHistoryCheck(current,[f.parent.request,f.request]).ok,false);
 for(const o of [f.source,f.receipt])await pool.query('INSERT INTO public.v13_production_observation(id,account_id,kind,payload,digest,observed_at) VALUES($1,$2,$3,$4,$5,$6)',
  [o.id,account,o.kind,o.payload,o.digest,o.observed_at]);
 const history=await readNeverPostedReleaseHistory(pool,account);
 assert.equal(history.retainedZeroFillOrders?.length,1);
 const expected=currentExpectedHistoryRequests(history,current);
 assert.equal(migrationFlatHistoryCheck(current,expected).ok,true);assert.deepEqual(expected,[f.parent.request]);
 assert.equal((await readRetainedZeroFillOrders(pool,account,local)).length,1,'repeated read is idempotent');
 const client=await pool.connect();try{await client.query('BEGIN');const proof=await readRetainedZeroFillOrders(client,account,local,true);assert.equal(proof.length,1);await client.query('ROLLBACK');}finally{client.release();}
 // Production grants immutable observations/events SELECT+INSERT, not UPDATE.
 // Row-share locks on those rows must not be required just to verify receipts.
 await pool.query('CREATE ROLE archive_readonly_runtime NOLOGIN NOSUPERUSER NOBYPASSRLS; GRANT USAGE ON SCHEMA public TO archive_readonly_runtime; GRANT SELECT ON public.v13_production_account,public.v13_production_observation,public.v13_production_intent,public.v13_production_event,public.v13_production_position TO archive_readonly_runtime; GRANT UPDATE ON public.v13_production_account,public.v13_production_intent,public.v13_production_position TO archive_readonly_runtime');
 await pool.query(`CREATE SCHEMA IF NOT EXISTS private;
  CREATE TABLE private.strata_emergency_exit_reservations(reservation_id uuid,execution_account_id text,owner_user_id uuid,client_order_id text,state text,trading_authorized boolean,market_ticker text,reducing_side text,quantity_hundredths bigint,order_request_json text,order_digest text,worker_holder_id text,worker_fencing_token bigint);
  CREATE TABLE private.strata_protective_exit_reconciliations(reservation_id uuid,execution_account_id text);
  CREATE TABLE private.strata_protective_exit_local_no_send(reservation_id uuid,execution_account_id text,client_order_id text,worker_fencing_token bigint,quantity_hundredths bigint,limit_micros bigint);`);
 for(const table of ['kalshi_owner_topups','kalshi_owner_shard_allocations','kalshi_owner_pilot_transfers','strata_manual_profit_withdrawals','strata_auto_withdrawal_maintenance'])await pool.query('CREATE TABLE private.'+table+'(execution_account_id text,state text)');
 await pool.query('GRANT USAGE ON SCHEMA private TO archive_readonly_runtime; GRANT SELECT,UPDATE ON ALL TABLES IN SCHEMA private TO archive_readonly_runtime');
 const restricted=await pool.connect();try{
  await restricted.query('SET ROLE archive_readonly_runtime');
  assert.equal((await restricted.query("SELECT has_table_privilege(current_user,'public.v13_production_observation','UPDATE') AS allowed")).rows[0].allowed,false);
  await t.test('large two-owner history uses the partial archive index without changing proof or privileges',async()=>{
   const other='archive-other-account';
   await pool.query(`INSERT INTO public.v13_production_account
     (id,owner_user_id,subaccount,exchange_index,key_fingerprint,cash_micros,initial_cash_micros)
     VALUES($1,$2,1,2,$3,0,0)`,[other,randomUUID(),'a'.repeat(64)]);
   // A same-intent decoy from a separate owner must never enter this proof.
   await pool.query(`INSERT INTO public.v13_production_observation(id,account_id,kind,payload,digest)
     VALUES('other-source',$1,'RECONCILIATION','{}',$2),
     ('other-receipt',$1,'TERMINAL_ZERO_FILL_ARCHIVE_V1',
       jsonb_build_object('intentId',$3::text,'sourceObservationId','other-source'),$2)`,[other,'c'.repeat(64),f.intent.id]);
   await pool.query(`INSERT INTO public.v13_production_observation(id,account_id,kind,payload,digest)
     SELECT 'unrelated-'||n,CASE WHEN n<=320000 THEN $1 ELSE $2 END,'RECONCILIATION','{}',$3
     FROM generate_series(1,350000) n`,[account,other,'b'.repeat(64)]);
   await pool.query('ANALYZE public.v13_production_observation');
   const lookup='strata_observation_zero_fill_archive_lookup_v1';
   const measure=async(indexed:boolean)=>{
    let measured=false;
    const reader={query:async(sql:string,args?:unknown[])=>{
     assert.match(sql,/^SELECT r\.id,/);
     const plan=(await restricted.query('EXPLAIN (ANALYZE,BUFFERS,TIMING OFF,FORMAT JSON) '+sql,args)).rows[0]['QUERY PLAN'][0];
     const nodes=JSON.stringify(plan.Plan);
     assert.equal(nodes.includes(lookup),indexed);
     if(indexed)assert.match(nodes,/"Index Cond":"[^"]*account_id/);
     measured=true;
     t.diagnostic(JSON.stringify({indexed,executionMs:plan['Execution Time'],
      buffers:plan.Plan['Shared Hit Blocks']+plan.Plan['Shared Read Blocks']}));
     return restricted.query(sql,args);
    }};
    const proof=await readRetainedZeroFillOrders(reader,account,local,true);
    assert.ok(measured);
    assert.deepEqual(proof,history.retainedZeroFillOrders);
   };
   await measure(false);
   const ddl=readFileSync('../../docs/operations/retained-zero-fill-lookup-index.sql','utf8');
   await pool.query(ddl);
   const index=async()=> (await pool.query(`SELECT indexrelid::oid AS oid,indisvalid AND indisready AND indislive AS ready,
     pg_get_indexdef(indexrelid) AS definition FROM pg_index
     WHERE indexrelid=$1::regclass AND indrelid='public.v13_production_observation'::regclass`,['public.'+lookup])).rows[0];
   const created=await index();
   assert.equal(created.ready,true);
   assert.match(created.definition,/USING btree \(account_id\) WHERE .*TERMINAL_ZERO_FILL_ARCHIVE_V1.*TERMINAL_ZERO_FILL_EXIT_ARCHIVE_V1/);
   await pool.query(ddl);
   assert.deepEqual(await index(),created);
   await measure(true);
   assert.equal((await readNeverPostedReleaseHistory(restricted,account,true)).historyDigest,history.historyDigest);
   assert.equal((await restricted.query("SELECT has_table_privilege(current_user,'public.v13_production_observation','UPDATE') AS allowed")).rows[0].allowed,false);
  });
  for(const lock of [false,true])assert.equal((await readRetainedZeroFillOrders(restricted,account,local,lock)).length,1);
  const lockedHistory=await readNeverPostedReleaseHistory(restricted,account,true);
  assert.equal(lockedHistory.neverPosted.length,1);assert.equal(lockedHistory.retainedZeroFillOrders?.length,1);
  assert.equal(migrationFlatHistoryCheck(current,currentExpectedHistoryRequests(lockedHistory,current)).ok,true);
  assert.equal((await readEconomicHistoryBatch(restricted,account,true)).events.length,0);
  const batch=await readBlockedDischargeEvidence(restricted,account,[blocked.id],[],[],true,true);
  assert.equal(batch.observations.length,1);assert.equal(batch.events.length,0);assert.ok(batch.downstream);
  await assert.rejects(restricted.query('SELECT id FROM public.v13_production_observation FOR SHARE'),{code:'42501'});
  await assert.rejects(restricted.query('UPDATE public.v13_production_observation SET digest=digest'),{code:'42501'});
 }finally{await restricted.query('RESET ROLE');restricted.release();}
 // The account-first writer fence still blocks new observation appends;
 // immutable row locks are not a substitute for this phantom-write fence.
 const fence=await pool.connect(),rival=await pool.connect();try{
  await fence.query('BEGIN');await fence.query('SELECT id FROM public.v13_production_account WHERE id=$1 FOR UPDATE',[account]);
  await readRetainedZeroFillOrders(fence,account,local,true);
  await rival.query('BEGIN');await rival.query("SET LOCAL lock_timeout='60ms'");
  await assert.rejects(rival.query("INSERT INTO public.v13_production_observation(id,account_id,kind,payload,digest) VALUES('blocked-concurrent-append',$1,'TEST','{}',$2)",[account,'a'.repeat(64)]),{code:'55P03'});
 }finally{await rival.query('ROLLBACK');await fence.query('ROLLBACK');rival.release();fence.release();}
 await pool.query('UPDATE public.v13_production_account SET owner_user_id=$2::uuid WHERE id=$1',[account,foreign]);
 await assert.rejects(readRetainedZeroFillOrders(pool,account,local));
 await pool.query('UPDATE public.v13_production_account SET owner_user_id=$2::uuid WHERE id=$1',[account,owner]);
 assert.deepEqual(await financial(),before,'archive append/read changes no balance, order, fill, approval or account control');
 console.info('NATIVE_TERMINAL_ZERO_FILL_EXIT_HISTORY_ONLY_NO_FINANCIAL_REWRITE_PASS');
});
