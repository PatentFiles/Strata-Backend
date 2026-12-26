// Pure SELECTs over synthetic CTEs in a loopback-only disposable PostgreSQL DB.
// Uses no live tables, keys, mutation, production env or web services.
// Run with Node 24, pg, and the same test-only variables as savedClassRun.postgres.test.ts.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {stripTypeScriptTypes} from 'node:module';
import test from 'node:test';
import {runInNewContext} from 'node:vm';

const source=stripTypeScriptTypes(readFileSync(new URL('./directControlledRun.ts',import.meta.url),'utf8'));
const declarations=source.slice(source.indexOf('const legacyTerms='),source.indexOf('export async function readDirectRun('));
const CLASS_IOC_V2='DIRECT_CHAMPION_IOC_V2:SCOUT=520000:CONFIRM=530000:NATIVE_ZERO=1';
const presetId='strata-cash-all-in-no-loss-v1';
const env={STRATA_DIRECT_CHAMPION_IOC_V2_SHA:'a'.repeat(40),RAILWAY_GIT_COMMIT_SHA:'a'.repeat(40)};
const {policyMatch,STAKE_MATCH,runRead}=runInNewContext(declarations+';({policyMatch,STAKE_MATCH,runRead})',{process:{env},CLASS_IOC_V2});
function fixture(x=2000,legacy=false) {
 const terms=legacy?{}:{entryCents:x,capitalCents:x,presetId,presetRevision:1,stakeRevision:8};
 const run={releaseSha:'release',executionId:'ex',verificationId:'ver',executionAt:'at',verificationAt:'at',
   provider:'provider',connection:'con',stakeCents:legacy?'1500':x,...terms};
 const evidence={...terms,rules:'rules',documentation:'doc',feeDigest:'fees',feeVersion:'fee-version',
   formula:'formula',version:CLASS_IOC_V2,execution:'signer',verification:'verifier',executionId:'ex',
   verificationId:'ver',executionAt:'at',verificationAt:'at',provider:'provider',connection:'con'};
 return {
  a:{id:'account',owner_user_id:'owner',policy_id:'policy',fee_artifact_digest:'fees'},
  r:{final_stake_cents:x,final_policy_hash:'hash',created_at:12},
  g:{run_binding:run,execution_fingerprint:'signer',verification_fingerprint:'verifier'},
  p:{id:'policy',execution_account_id:'account',policy_hash:'hash',state:'APPROVED',max_quote_age_ms:5000,
    entry_limit_source:CLASS_IOC_V2,supersedes_policy_id:'old',approved_at:11,
    fee_policy_version:'fee-version',fee_formula_version:'formula',capital_limit_cents:legacy?4500:x,
    max_entry_stake_cents:x,max_entry_all_in_cents:x},
  st:{execution_account_id:'account',configured_stake_cents:x,
    cols:legacy?{}:{risk_capital_cents:x,risk_preset_id:presetId,risk_preset_revision:1,revision:8}},
  cr:{account_id:'account',owner_id:'owner',release_sha:'release',policy_id:'policy',policy_hash:'hash',
    predecessor:'old',confirmed_at:11,decision:'decision',evidence},
  live:{policy_id:'policy',decision:'decision'}
 };
}

const dsn=process.env.V13_DISPOSABLE_DATABASE_URL;
test('PostgreSQL typed class approval and direct run predicates', {skip:!dsn},async()=>{
 assert.equal(process.env.NODE_ENV,'test');
 assert.equal(process.env.STRATA_OFFLINE_ORDERS_DISABLED,'true');
 assert.equal(process.env.DATABASE_URL,dsn);
 assert.match(dsn,/^postgresql:\/\/v13_test@127\.0\.0\.1:\d+\/v13_disposable_\d+$/);
 const {Client}=await import('pg');
 const client=new Client({connectionString:dsn});
 await client.connect();
 try {
  await client.query("BEGIN TRANSACTION READ ONLY");
  await client.query("SET LOCAL statement_timeout='3s'");
  const policy=policyMatch().replaceAll('private.strata_class_review_v2','receipts')
                            .replaceAll('private.strata_current_class_v2','current_receipts');
  async function actual(f,bounded,legacySchema=false) {
   const data={...f,st:{execution_account_id:f.st.execution_account_id,
     configured_stake_cents:f.st.configured_stake_cents,...f.st.cols}};
   const stakeCols=legacySchema?'':',revision bigint, risk_capital_cents integer,risk_preset_id text,risk_preset_revision integer';
   const definitions={
    a:'id text,owner_user_id text,policy_id text,fee_artifact_digest text',
    r:'final_stake_cents integer,final_policy_hash text,created_at int',
    g:'run_binding jsonb,execution_fingerprint text,verification_fingerprint text',
    policy_rows:'id text,execution_account_id text,policy_hash text,state text,max_quote_age_ms int,entry_limit_source text,supersedes_policy_id text,approved_at int,fee_policy_version text,fee_formula_version text,capital_limit_cents int,max_entry_stake_cents int,max_entry_all_in_cents int',
    stakes:'execution_account_id text,configured_stake_cents int'+stakeCols,
    receipts:'account_id text,owner_id text,release_sha text,policy_id text,policy_hash text,predecessor text,confirmed_at int,decision text,evidence jsonb',
    current_receipts:'policy_id text,decision text'
   };
   const rows={policy_rows:'p',stakes:'st',receipts:'cr',current_receipts:'live'};
   const cte=Object.entries(definitions).map(([name,decl])=>
    `${name} AS (SELECT * FROM jsonb_to_record($1::jsonb->'${rows[name]??name}') AS t(${decl}))`
   ).join(', ');
   const join=bounded
    ?`JOIN LATERAL (SELECT 1 FROM policy_rows p CROSS JOIN stakes st WHERE ${policy} AND ${STAKE_MATCH} OFFSET 0) financial ON true`
    :`JOIN policy_rows p ON p.id=a.policy_id JOIN stakes st ON ${STAKE_MATCH} AND ${policy}`;
   const result=await client.query(`WITH ${cte} SELECT 1 FROM a CROSS JOIN r CROSS JOIN g ${join} WHERE $2::int=$3::int`,
     [data,1,1,'rules','doc']);
   return result.rowCount===1;
  }
  for (const b of [false,true]){
   assert.equal(await actual(fixture(1500,true),b,true),true);
   assert.equal(await actual(fixture(2000),b,true),false);
   for(const x of [500,1500,2000,2500,3000,3333,4500,2500000])assert.equal(await actual(fixture(x),b),true);
   for(const x of [499,2500001])assert.equal(await actual(fixture(x),b),false);
   for(const k of ['entryCents','capitalCents','presetId','presetRevision','stakeRevision']){
    for(const receipt of [false,true]){
     const f=fixture();delete (receipt?f.cr.evidence:f.g.run_binding)[k];
     assert.equal(await actual(f,b),false);
    }
   }
   for(const change of [
    f=>{f.st.cols.revision++}, f=>{f.st.cols.risk_preset_id='strata-cash-all-in-allocation-100pct-v1'},
    f=>{f.p.capital_limit_cents++}, f=>{f.r.final_stake_cents++}, f=>{f.st.configured_stake_cents++},
    f=>{f.cr.owner_id='foreign'}, f=>{f.cr.evidence.feeDigest='other'}, f=>{f.live.decision='other'},
    f=>{f.g.run_binding.stakeRevision='8'}, f=>{f.g.run_binding.stakeCents='2000'},
    f=>{f.p.entry_limit_source='SIGNAL_REFERENCE_OFFER'}
   ]){
    const f=fixture();change(f);assert.equal(await actual(f,b),false);
   }
  }
 } finally {await client.query('ROLLBACK').finally(()=>client.end());}
});

