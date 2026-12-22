import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync} from 'node:fs';
import {createIsolatedLedgerTestDatabase} from './isolatedLedgerTestDatabase';
import {LATEST_OWNER_STRIKE_DECISION_SQL} from './ownerStrikeDecisionReadback';

const ownerA='11111111-1111-4111-8111-111111111111';
const ownerB='22222222-2222-4222-8222-222222222222';
const unknownOwner='99999999-9999-4999-8999-999999999999';
const accountA='strike-account-a',accountB='strike-account-b',emptyAccount='strike-account-empty';
const INDEX_NAME='strata_owner_latest_strike_decision_v1';
const migration=readFileSync('../../supabase/migrations/20261222013317_bot_settings_strike_lookup.sql','utf8');
type Row=Record<string,unknown>;
type Plan=Row&{Plans?:Plan[]};
type Explanation={Plan:Plan;'Execution Time':number};
function nodes(plan:Plan):Plan[]{return [plan,...(plan.Plans??[]).flatMap(nodes)];}
const legacySql=`
 SELECT observed_at::text AS observed_at,reason_code
 FROM private.strata_live_decision_log_v1
 WHERE execution_account_id=$1 AND owner_user_id=$2::uuid AND facts->>'botId'='strike-quantitative-v4'
 ORDER BY observed_at DESC,id DESC LIMIT 1`;

async function fixture(){
 const db=await createIsolatedLedgerTestDatabase();
 try{
  // The harness creates a fresh random database on a fenced local cluster.
  // This is journal-shaped test data, with no worker, provider, or production connection.
  await db.exec(`
   SET TIME ZONE 'UTC';SET DateStyle='ISO';
   CREATE SCHEMA private;
   CREATE TABLE private.strata_live_decision_log_v1(
    id uuid PRIMARY KEY,execution_account_id text NOT NULL,owner_user_id uuid NOT NULL,
    observed_at timestamptz NOT NULL,reason_code text,facts jsonb NOT NULL);
   CREATE INDEX strata_live_decision_owner_time_v1
    ON private.strata_live_decision_log_v1(owner_user_id,observed_at DESC,id DESC);
   CREATE INDEX strata_live_decision_account_time_v1
    ON private.strata_live_decision_log_v1(execution_account_id,observed_at DESC,id DESC);
   CREATE INDEX strata_live_decision_time_v1
    ON private.strata_live_decision_log_v1(observed_at DESC,id DESC);`);
  // Include 30,000 matching decisions, 30,000 different-bot decisions for
  // that same owner/account, a different owner, and an entirely empty STRIKE cohort.
  await db.query(`
   INSERT INTO private.strata_live_decision_log_v1
   SELECT ('10000000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid,
    CASE n%4 WHEN 2 THEN $4::text WHEN 3 THEN $5::text ELSE $3::text END,
    CASE WHEN n%4=2 THEN $2::uuid ELSE $1::uuid END,
    '2026-01-01T00:00:00Z'::timestamptz+n*interval '1 millisecond',
    'historic-'||n,
    jsonb_build_object('botId',CASE WHEN n%4 IN (0,2) THEN 'strike-quantitative-v4' ELSE 'c52-c53' END,
     'context',repeat('unchanged historical journal observation ',8),'sequence',n)
   FROM generate_series(1,120000) n`,[ownerA,ownerB,accountA,accountB,emptyAccount]);
  const specials:Array<[number,string,string,string,string,Row]>=[
   [999,accountA,ownerA,'2026-01-03T10:00:00.000001Z','older_high_id',{botId:'strike-quantitative-v4'}],
   [1,accountA,ownerA,'2026-01-03T10:00:00.000002Z','latest_low_id',{botId:'strike-quantitative-v4'}],
   [2,accountA,ownerA,'2026-01-03T10:00:00.000002Z','expected_a_latest_high_id',{botId:'strike-quantitative-v4'}],
   [3,accountA,ownerA,'2026-12-01T00:00:00Z','ignore_other_bot',{botId:'c52-c53'}],
   [4,accountA,ownerA,'2026-12-02T00:00:00Z','ignore_missing_bot',{}],
   [5,accountA,ownerA,'2026-12-03T00:00:00Z','ignore_null_bot',{botId:null}],
   [6,accountA,ownerA,'2026-12-04T00:00:00Z','ignore_similar_bot',{botId:'strike-quantitative-v4-extra'}],
   [7,accountA,ownerB,'2026-12-05T00:00:00Z','foreign_owner_same_account',{botId:'strike-quantitative-v4'}],
   [8,'other-account-a',ownerA,'2026-12-06T00:00:00Z','same_owner_other_account',{botId:'strike-quantitative-v4'}],
   [9,accountB,ownerB,'2026-02-01T00:00:00Z','expected_b_latest',{botId:'strike-quantitative-v4'}],
   // The repeated local hour on DST fallback also exposes the correctness
   // difference between timestamp ordering and sorting its display string.
   [10,'dst-account',ownerA,'2026-11-01T05:59:59Z','earlier_dst_display',{botId:'strike-quantitative-v4'}],
   [11,'dst-account',ownerA,'2026-11-01T06:00:00Z','later_dst_instant',{botId:'strike-quantitative-v4'}],
  ];
  for(const [id,account,owner,observedAt,reason,facts] of specials){
   await db.query(`INSERT INTO private.strata_live_decision_log_v1
    VALUES($1::uuid,$2,$3::uuid,$4::timestamptz,$5,$6::jsonb)`,
    ['20000000-0000-4000-8000-'+String(id).padStart(12,'0'),account,owner,observedAt,reason,JSON.stringify(facts)]);
  }
  await db.exec('ANALYZE private.strata_live_decision_log_v1');
  return db;
 }catch(error){await db.close();throw error;}
}

test('native latest STRIKE status stays bounded and preserves owner journal semantics',async t=>{
 const db=await fixture();
 const explain=async(sql:string,account=accountA,owner=ownerA)=>{
  const result=await db.query('EXPLAIN (ANALYZE,BUFFERS,FORMAT JSON) '+sql,[account,owner]);
  const documents=result.rows[0]?.['QUERY PLAN'] as Explanation[];
  assert.equal(documents.length,1);
  return documents[0]!;
 };
 const lookup=async(account:string,owner:string)=>(await db.query(LATEST_OWNER_STRIKE_DECISION_SQL,[account,owner])).rows;
 const fingerprint=async()=>(await db.query(`
  SELECT count(*)::text AS rows,
   md5(string_agg(id::text||':'||xmin::text||':'||coalesce(reason_code,'')||':'||
    observed_at::text||':'||facts::text,'|' ORDER BY id)) AS fingerprint
  FROM private.strata_live_decision_log_v1`)).rows;
 const assertBounded=(plan:Explanation,expectedRows:number)=>{
  const all=nodes(plan.Plan);
  assert.ok(all.some(p=>p['Index Name']===INDEX_NAME),'actual exported production SQL must use the bot-scoped lookup index: '+JSON.stringify(plan));
  assert.equal(all.some(p=>String(p['Node Type']).includes('Sort')),false,'LIMIT must stop in timestamp/index order');
  assert.equal(all.some(p=>p['Node Type']==='Seq Scan'&&p['Relation Name']==='strata_live_decision_log_v1'),false);
  const scans=all.filter(p=>p['Index Name']===INDEX_NAME);
  assert.equal(scans.length,1);
  assert.equal(Number(scans[0]!['Actual Rows']),expectedRows);
  assert.equal(Number(scans[0]!['Rows Removed by Filter']??0),0,'no unrelated bot or owner rows may be scanned then discarded');
  const buffers=Number(plan.Plan['Shared Hit Blocks']??0)+Number(plan.Plan['Shared Read Blocks']??0);
  assert.ok(buffers<100,'lookup buffers must stay bounded rather than grow with the owner history');
  assert.ok(plan['Execution Time']<1000,'isolated indexed lookup must finish well inside the preparation budget');
 };
 try{
  const journalBefore=await fingerprint();
  await t.test('reproduce the text alias sort, then remove it with the actual repeatable migration',async()=>{
   const before=await explain(legacySql);
   const sorts=nodes(before.Plan).filter(p=>String(p['Node Type']).includes('Sort'));
   assert.ok(sorts.length>0,'legacy unqualified timestamp alias must reproduce a real sort');
   const sortedInputs=sorts.flatMap(p=>p.Plans??[]).reduce((sum,p)=>sum+Number(p['Actual Rows']??0)*Number(p['Actual Loops']??1),0);
   assert.ok(sortedInputs>=30000,'baseline must sort the large matching STRIKE cohort');
   await db.exec(migration);await db.exec(migration);
   await db.exec('ANALYZE private.strata_live_decision_log_v1');
   const after=await explain(LATEST_OWNER_STRIKE_DECISION_SQL);
   assertBounded(after,1);
   console.info(JSON.stringify({event:'latest_strike_status_native_plan',journalRows:journalBefore[0]!.rows,
    legacySortedRows:sortedInputs,legacyMs:before['Execution Time'],indexedMs:after['Execution Time'],index:INDEX_NAME}));
  });
  await t.test('timestamp precision wins before UUID tie-breaking and exact bot/account/owner scope',async()=>{
   assert.deepEqual(await lookup(accountA,ownerA),[
    {observed_at:'2026-01-03 10:00:00.000002+00',reason_code:'expected_a_latest_high_id'},
   ]);
   assert.equal((await lookup(accountB,ownerB))[0]!.reason_code,'expected_b_latest');
   assert.equal((await lookup(accountA,ownerB))[0]!.reason_code,'foreign_owner_same_account');
   assert.equal((await lookup('other-account-a',ownerA))[0]!.reason_code,'same_owner_other_account');
   assert.deepEqual(await lookup(accountA,unknownOwner),[]);
   assert.deepEqual(await lookup(accountB,ownerA),[]);
   assert.deepEqual(await lookup('missing-account',ownerA),[]);
  });
  await t.test('a large account without this bot returns empty without scanning other bot decisions',async()=>{
   assert.deepEqual(await lookup(emptyAccount,ownerA),[]);
   assertBounded(await explain(LATEST_OWNER_STRIKE_DECISION_SQL,emptyAccount,ownerA),0);
   // An owner absent from all history may use the existing owner index:
   // it proves emptiness in zero rows without needing the bot-specific key.
   const absent=await explain(LATEST_OWNER_STRIKE_DECISION_SQL,accountA,unknownOwner);
   assert.ok(nodes(absent.Plan).every(p=>Number(p['Actual Rows']??0)===0&&Number(p['Rows Removed by Filter']??0)===0));
   assert.ok(Number(absent.Plan['Shared Hit Blocks']??0)+Number(absent.Plan['Shared Read Blocks']??0)<100);
  });
  await t.test('latest means the actual instant even when a display timezone repeats its local hour',async()=>{
   try{
    await db.exec("SET TIME ZONE 'America/New_York'");
    assert.equal((await db.query(legacySql,['dst-account',ownerA])).rows[0]!.reason_code,'earlier_dst_display');
    assert.equal((await lookup('dst-account',ownerA))[0]!.reason_code,'later_dst_instant');
   }finally{await db.exec("SET TIME ZONE 'UTC'");}
  });
  await t.test('an interrupted index build is repaired without changing the journal',async()=>{
   const location=(await db.query('SELECT current_database() AS name')).rows[0]!;
   assert.match(String(location.name),/^strata_ledger_test_[a-f0-9]{32}$/);
   const status=async()=>(await db.query(`SELECT indisvalid,indisready,indislive,
    pg_get_indexdef(indexrelid) AS definition FROM pg_index
    WHERE indexrelid='private.strata_owner_latest_strike_decision_v1'::regclass`)).rows[0]!;
   const original=await status();
   assert.equal(original.indisvalid,true);assert.equal(original.indisready,true);
   for(const wasReady of [true,false]){
    // Only the randomly named disposable database's catalog is changed to
    // model the two interrupted concurrent-build states deterministically.
    await db.query(`UPDATE pg_index SET indisvalid=false,indisready=$1
     WHERE indexrelid='private.strata_owner_latest_strike_decision_v1'::regclass`,[wasReady]);
    const invalid=await status();
    assert.equal(invalid.indisvalid,false);assert.equal(invalid.indisready,wasReady);
    await db.exec(migration);
    const repaired=await status();
    assert.equal(repaired.indisvalid,true);assert.equal(repaired.indisready,true);assert.equal(repaired.indislive,true);
    assert.equal(repaired.definition,original.definition);
    assertBounded(await explain(LATEST_OWNER_STRIKE_DECISION_SQL),1);
   }
  });
  await t.test('the index and all readback calls leave every journal value and row version unchanged',async()=>{
   assert.deepEqual(await fingerprint(),journalBefore);
  });
 }finally{await db.close();}
});
