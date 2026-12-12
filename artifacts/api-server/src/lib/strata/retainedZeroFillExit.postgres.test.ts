import test,{after} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {pool} from '@workspace/db';
import {zeroFillExitFixture} from './retainedZeroFillExitFixture';
import {readRetainedZeroFillOrders,currentExpectedHistoryRequests} from './retainedZeroFillOrderEvidence';
import {migrationFlatHistoryCheck} from './ownerApiFeePolicyMigration';
import {readNeverPostedReleaseHistory} from './neverPostedReleaseHistory';
const url=process.env.V13_DISPOSABLE_DATABASE_URL;
assert.ok(url&&/^postgresql:\/\/v13_test@127\.0\.0\.1:\d+\/v13_disposable_\d+$/.test(url),'new isolated database required');
after(()=>pool.end());
test('native zero-fill EXIT archive: exact historical commitment, parent, tenant isolation and unchanged financial records',async()=>{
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
 await pool.query('UPDATE public.v13_production_account SET owner_user_id=$2::uuid WHERE id=$1',[account,foreign]);
 await assert.rejects(readRetainedZeroFillOrders(pool,account,local));
 await pool.query('UPDATE public.v13_production_account SET owner_user_id=$2::uuid WHERE id=$1',[account,owner]);
 assert.deepEqual(await financial(),before,'archive append/read changes no balance, order, fill, approval or account control');
 console.info('NATIVE_TERMINAL_ZERO_FILL_EXIT_HISTORY_ONLY_NO_FINANCIAL_REWRITE_PASS');
});
