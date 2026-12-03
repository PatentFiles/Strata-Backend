import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {resolve} from 'node:path';
import {checkContinuousBootstrap,checkContinuousEligibility,renewContinuousTechnicalLease,hasContinuousGrantHistory,enrollContinuousGrant,revokeContinuousGrant,CONTINUOUS_OWNER_CONFIRM,CONTINUOUS_OWNER_REVOKE} from './continuousExecutionAuthorization';

// Embedded disposable PostgreSQL only. Never uses a connected DATABASE_URL.
const {PGlite}=createRequire(resolve('package.json'))('@electric-sql/pglite');
const owner='11111111-1111-4111-8111-111111111111';
const reviewer='22222222-2222-4222-8222-222222222222';
const grant='33333333-3333-4333-8333-333333333333';
const release='44444444-4444-4444-8444-444444444444';
const sha='a'.repeat(40),policy='b'.repeat(64);
test('standing grant SQL fails closed across revocation, restart, scope drift and expiry',async(t)=>{
 const pg=new PGlite();
 const db={query:(sql:string,args?:unknown[])=>pg.query(sql,args),
   connect:async()=>({query:(sql:string,args?:unknown[])=>pg.query(sql,args),release(){}})};
 try{
  await pg.exec(`
   CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
   CREATE SCHEMA auth; CREATE SCHEMA private;
   CREATE TABLE auth.users(id uuid PRIMARY KEY);
   CREATE TABLE public.v13_production_account(id text PRIMARY KEY,owner_user_id uuid,
    policy_id text,commissioned boolean,execution_enabled boolean,kill_switch boolean,
    blocked_reason text,cash_micros bigint);
   CREATE TABLE public.v13_live_money_policy(id text,execution_account_id text,policy_hash text,state text);
   CREATE TABLE private.strata_owner_sha_approvals(owner_user_id uuid,execution_account_id text,
    release_commit_sha text,revoked_at timestamptz);
   CREATE TABLE private.strata_protective_exit_release(release_id uuid PRIMARY KEY,
    release_commit_sha text,state text,revoked_at timestamptz,created_at timestamptz,
    expires_at timestamptz,independent_reviewer_id uuid);
   CREATE TABLE private.kalshi_account_worker_lease(execution_account_id text,owner_user_id uuid,
    state text,arm_requested boolean,account_kill boolean,fencing_token bigint,heartbeat_at timestamptz);
   CREATE TABLE private.strata_emergency_exit_reservations(execution_account_id text,state text);
   CREATE FUNCTION private.strata_protective_approval_audit_immutable()
    RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'immutable'; END $$;
   INSERT INTO auth.users VALUES('${owner}'),('${reviewer}');
   INSERT INTO public.v13_production_account VALUES('acct','${owner}','p',true,true,false,NULL,25000000);
   INSERT INTO public.v13_live_money_policy VALUES('p','acct','${policy}','APPROVED');
   INSERT INTO private.strata_owner_sha_approvals VALUES('${owner}','acct','${sha}',NULL);
   INSERT INTO private.strata_protective_exit_release VALUES('${release}','${sha}','approved',NULL,
    now()-interval '1 minute',now()+interval '2 hours','${reviewer}');
   INSERT INTO private.kalshi_account_worker_lease VALUES('acct','${owner}','owned',true,false,7,now());
  `);
  await pg.exec(readFileSync(resolve('../../lib/db/drizzle/0043_strata_continuous_execution_grants.sql'),'utf8'));
  await pg.exec(readFileSync(resolve('../../docs/reviews/maintenance-hardening-20261028.sql'),'utf8'));
  const guard=(await pg.query("SELECT proconfig FROM pg_proc WHERE proname='strata_continuous_grant_guard'")).rows[0] as {proconfig:string[]};
  assert.ok(guard.proconfig.some(x=>x==='search_path=\"\"'));

  await pg.query(`INSERT INTO private.strata_standing_execution_reviews
   (release_id,owner_user_id,execution_account_id,release_commit_sha,policy_hash,independent_reviewer_id,
   qualification_id,evidence_digest,review_url,review_note,confirmation)
   VALUES($1,$2,'acct',$3,$4,$5,$1,$4,'https://github.com/PatentFiles/Strata-Backend/pull/246',repeat('review ',30),
   'I_INDEPENDENTLY_APPROVE_STANDING_ENTRIES_AND_REDUCE_ONLY_EXITS_FOR_THIS_EXACT_SHA_ACCOUNT_POLICY_V1')`,
   [release,owner,sha,policy,reviewer]);
  await pg.query(`INSERT INTO private.strata_continuous_execution_grants
    (grant_id,owner_user_id,execution_account_id,release_commit_sha,policy_hash,reviewed_release_id,
     independent_reviewer_id,owner_confirmation) VALUES($1,$2,'acct',$3,$4,$5,$6,
     'I_AUTHORIZE_REVOCABLE_CONTINUOUS_EXECUTION_FOR_MY_REVIEWED_EXACT_SHA_V1')`,
    [grant,owner,sha,policy,release,reviewer]);
  const proof=()=>({ownerId:owner,accountId:'acct',releaseSha:sha,policyHash:policy,
    observedAtMs:Date.now()-100,cashMicros:'25000000',fencingToken:'7',authenticated:true,
    complete:true,unexplainedCashActivity:false,providerEvidence:{source:'isolated_fixture'}});
  await t.test('bootstrap never substitutes for signed technical evidence',async()=>{
   assert.equal(await checkContinuousBootstrap(db,owner,sha),true);
   assert.equal(await checkContinuousEligibility(db,owner,sha),false);
   assert.equal((await renewContinuousTechnicalLease(proof(),{db})).ok,true);
   assert.equal(await checkContinuousEligibility(db,owner,sha),true);
  });
  await t.test('current lease reuses one database read without opening a renewal transaction',async()=>{
   let reads=0;
   const readOnly={query:async(sql:string,args?:unknown[])=>{reads++;return pg.query(sql,args)},
     connect:async()=>{throw new Error('unexpected renewal transaction')}};
   assert.equal((await renewContinuousTechnicalLease(proof(),{db:readOnly})).ok,true);
   assert.equal(reads,1);
   for(const change of [{cashMicros:'1'},{fencingToken:'8'},{policyHash:'c'.repeat(64)},
       {accountId:'foreign'},{authenticated:false},{complete:false},{unexplainedCashActivity:true}]){
    assert.equal((await renewContinuousTechnicalLease({...proof(),...change},{db:readOnly})).ok,false);
   }
   await pg.exec("INSERT INTO private.strata_emergency_exit_reservations VALUES('acct','UNKNOWN')");
   assert.equal((await renewContinuousTechnicalLease(proof(),{db:readOnly})).ok,false);
   await pg.exec('DELETE FROM private.strata_emergency_exit_reservations');
   await pg.exec("UPDATE private.strata_continuous_execution_technical_lease SET expires_at=now()+interval '60 seconds'");
   assert.equal((await renewContinuousTechnicalLease(proof(),{db:readOnly})).ok,false);
   assert.equal((await renewContinuousTechnicalLease(proof(),{db})).ok,true,'approaching expiry still runs full signed renewal');
  });
  for(const [label,hold,restore] of [
   ['owner approval revoked',"UPDATE private.strata_owner_sha_approvals SET revoked_at=now()","UPDATE private.strata_owner_sha_approvals SET revoked_at=NULL"],
   ['policy changed',"UPDATE public.v13_live_money_policy SET policy_hash=repeat('c',64)",`UPDATE public.v13_live_money_policy SET policy_hash='${policy}'`],
   ['account killed',"UPDATE public.v13_production_account SET kill_switch=true","UPDATE public.v13_production_account SET kill_switch=false"],
  ])await t.test(label,async()=>{
   await pg.exec(hold);
   assert.equal(await checkContinuousBootstrap(db,owner,sha),false);
   assert.equal(await checkContinuousEligibility(db,owner,sha),false);
   assert.equal((await renewContinuousTechnicalLease(proof(),{db})).ok,false);
   await pg.exec(restore);
  });
  await t.test('finite legacy review expiry does not expire a separately signed standing review',async()=>{
   await pg.exec("UPDATE private.strata_protective_exit_release SET expires_at=now()-interval '1 day'");
   assert.equal(await checkContinuousBootstrap(db,owner,sha),true);
   assert.equal((await renewContinuousTechnicalLease(proof(),{db})).ok,true);
  });
  await t.test('wrong owner and changed SHA cannot borrow a grant',async()=>{
   for(const [who,version] of [[reviewer,sha],[owner,'c'.repeat(40)]]){
    assert.equal(await checkContinuousBootstrap(db,who,version),false);
    assert.equal(await checkContinuousEligibility(db,who,version),false);
   }
  });
  await t.test('worker restart invalidates old generation until new signed proof',async()=>{
   await pg.exec('UPDATE private.kalshi_account_worker_lease SET fencing_token=8');
   assert.equal(await checkContinuousEligibility(db,owner,sha),false);
   assert.equal((await renewContinuousTechnicalLease(proof(),{db})).ok,false);
   assert.equal((await renewContinuousTechnicalLease({...proof(),fencingToken:'8'},{db})).ok,true);
   assert.equal(await checkContinuousEligibility(db,owner,sha),true);
   await pg.exec('UPDATE private.kalshi_account_worker_lease SET fencing_token=7');
   assert.equal((await renewContinuousTechnicalLease(proof(),{db})).ok,true);
  });
  await t.test('STOP and stale heartbeat cannot retain entry eligibility',async()=>{
   await pg.exec('UPDATE private.kalshi_account_worker_lease SET arm_requested=false');
   assert.equal(await checkContinuousEligibility(db,owner,sha),false);
   assert.equal((await renewContinuousTechnicalLease(proof(),{db})).ok,false);
   await pg.exec("UPDATE private.kalshi_account_worker_lease SET arm_requested=true,heartbeat_at=now()-interval '1 minute'");
   assert.equal(await checkContinuousEligibility(db,owner,sha),false);
   assert.equal((await renewContinuousTechnicalLease(proof(),{db})).ok,false);
   await pg.exec('UPDATE private.kalshi_account_worker_lease SET heartbeat_at=now()');
  });
  await t.test('cash mismatch and unresolved exits cannot renew',async()=>{
   assert.equal((await renewContinuousTechnicalLease({...proof(),cashMicros:'1'},{db})).ok,false);
   await pg.exec("INSERT INTO private.strata_emergency_exit_reservations VALUES('acct','UNKNOWN')");
   assert.equal((await renewContinuousTechnicalLease(proof(),{db})).ok,false);
   await pg.exec('DELETE FROM private.strata_emergency_exit_reservations');
  });
  await t.test('grant scope and audit records cannot be rewritten',async()=>{
   await assert.rejects(pg.exec("UPDATE private.strata_continuous_execution_grants SET policy_hash=repeat('c',64)"));
   await assert.rejects(pg.exec('DELETE FROM private.strata_continuous_execution_grants'));
   await assert.rejects(pg.exec('DELETE FROM private.strata_continuous_execution_audit'));
   await assert.rejects(pg.exec('UPDATE private.strata_continuous_execution_grants SET revoked_at=now()'));
  });
  await t.test('standing review scope is immutable and explicit revocation blocks entries',async()=>{
   await assert.rejects(pg.exec("UPDATE private.strata_standing_execution_reviews SET policy_hash=repeat('c',64)"));
   await pg.exec("UPDATE private.strata_standing_execution_reviews SET revoked_at=now(),revocation_reason='reviewer_revoked'");
   assert.equal(await checkContinuousBootstrap(db,owner,sha),false);
   assert.equal(await checkContinuousEligibility(db,owner,sha),false);
   assert.equal((await renewContinuousTechnicalLease(proof(),{db})).ok,false);
  });
  await t.test('owner revocation is irreversible and blocks every permission path',async()=>{
   await pg.exec("UPDATE private.strata_continuous_execution_grants SET revoked_at=now(),revocation_reason='owner_revoked'");
   assert.equal(await hasContinuousGrantHistory(db,owner,sha),true,'revocation retains standing mode; no legacy fallback');
   assert.equal(await checkContinuousBootstrap(db,owner,sha),false);
   assert.equal(await checkContinuousEligibility(db,owner,sha),false);
   assert.equal((await renewContinuousTechnicalLease(proof(),{db})).ok,false);
   await assert.rejects(pg.exec('UPDATE private.strata_continuous_execution_grants SET revoked_at=NULL,revocation_reason=NULL'));
  });
 }finally{await pg.close()}
});

// #241: deliberately separate from the near-expiry and review-revocation cases.
// Freeze the native SQL clock, not the authority checks or the app query text.
test('one standing grant continuously renews for 48 simulated hours and denies after STOP or revoke', async t=>{
 const releaseSha='80545ce4804983837d258dc45160380f8e10f229';
 const minute=60_000, interval=3*minute, horizon=48*60*minute;
 const epoch=Date.UTC(2026,11,3,18,37,15);
 const account='fixture-account', holder='fixture-same-worker', token='7', cash='25000000';
 for(const mode of ['OWNER_SELF_V1','INDEPENDENT_V1']) await t.test(mode,async t=>{
  const pg=new PGlite();
  const query=(sql:string,args?:unknown[])=>pg.query(sql,args);
  const db={query,connect:async()=>({query,release(){}})};
  const self=mode==='OWNER_SELF_V1';
  let virtualMs=epoch;
  let heartbeatCount=0;
  let renewals=0;
  const proof=(ageMs=100)=>({
   ownerId:owner,accountId:account,releaseSha,policyHash:policy,
   observedAtMs:virtualMs-ageMs,cashMicros:cash,fencingToken:token,
   authenticated:true,complete:true,unexplainedCashActivity:false,
   providerEvidence:{kind:'synthetic-fresh-reconciliation',time:virtualMs-ageMs}
  });
  const attempt=async(ageMs=100)=>{
   const r=await renewContinuousTechnicalLease(proof(ageMs),{db,now:()=>virtualMs});
   assert.equal(r.ordersSubmitted,false);
   assert.equal(r.workerStarted,false);
   return r;
  };
  const eligible=()=>checkContinuousEligibility(db,owner,releaseSha);
  const setClock=async(ms:number)=>{
   assert.ok(Number.isSafeInteger(ms)&&ms>=virtualMs&&ms<=epoch+horizon+minute);
   virtualMs=ms;
   await query("SELECT pg_catalog.set_config('strata_fixture.clock',$1,false)",[new Date(ms).toISOString()]);
  };
  const heartbeat=async(ms:number)=>{
   await setClock(ms);
   // Simulates the heartbeat of the SAME already-owned worker. Deliberately
   // match the original generation and never acquire another worker lease.
   const r=await query(`UPDATE private.kalshi_account_worker_lease SET heartbeat_at=now()
    WHERE execution_account_id=$1 AND owner_user_id=$2::uuid AND holder_id=$3
     AND fencing_token=$4::bigint AND state='owned' AND arm_requested AND NOT account_kill
    RETURNING fencing_token::text AS fence`,[account,owner,holder,token]);
   assert.deepEqual(r.rows,[{fence:token}]);
   heartbeatCount++;
  };
  const readGrant=()=>query(`SELECT grant_id,release_commit_sha,policy_hash,review_authority,owner_authorizer_id,
    independent_reviewer_id,reviewed_release_id,consented_at,revoked_at
    FROM private.strata_continuous_execution_grants WHERE execution_account_id=$1`,[account]);
  const readLease=()=>query(`SELECT grant_id,generation::int,observed_at,expires_at,fencing_token::text AS fence,evidence_digest
    FROM private.strata_continuous_execution_technical_lease WHERE execution_account_id=$1`,[account]);
  try{
   await pg.exec(`
    CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
    CREATE SCHEMA auth; CREATE SCHEMA private; CREATE SCHEMA strata_fixture_clock;
    CREATE FUNCTION strata_fixture_clock.now() RETURNS timestamptz LANGUAGE sql STABLE
     SET search_path TO pg_catalog AS $$ SELECT pg_catalog.current_setting('strata_fixture.clock')::timestamptz $$;
    CREATE FUNCTION strata_fixture_clock.clock_timestamp() RETURNS timestamptz LANGUAGE sql VOLATILE
     SET search_path TO pg_catalog AS $$ SELECT pg_catalog.current_setting('strata_fixture.clock')::timestamptz $$;
    SET search_path TO strata_fixture_clock,pg_catalog,public;
    CREATE TABLE auth.users(id uuid PRIMARY KEY);
    CREATE TABLE public.v13_production_account(id text PRIMARY KEY,owner_user_id uuid,policy_id text,
     subaccount int,exchange_index int,commissioned boolean,execution_enabled boolean,kill_switch boolean,
     blocked_reason text,cash_micros bigint);
    CREATE TABLE public.v13_live_money_policy(id text,execution_account_id text,policy_hash text,state text);
    CREATE TABLE private.strata_owner_sha_approvals(approval_id uuid,owner_user_id uuid,execution_account_id text,
     release_commit_sha text,revoked_at timestamptz);
    CREATE TABLE private.kalshi_account_worker_lease(execution_account_id text,owner_user_id uuid,
     state text,arm_requested boolean,account_kill boolean,fencing_token bigint,heartbeat_at timestamptz,holder_id text);
    CREATE TABLE private.strata_emergency_exit_reservations(execution_account_id text,state text);
    CREATE FUNCTION private.strata_protective_approval_audit_immutable()
     RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'immutable'; END $$;
   `);
   await setClock(epoch);
   assert.deepEqual((await query("SELECT now()=$1::timestamptz AS same_now,clock_timestamp()=$1::timestamptz AS same_wall",[new Date(epoch)])).rows,
    [{same_now:true,same_wall:true}]);
   await pg.exec(readFileSync(resolve('../../lib/db/drizzle/0043_strata_continuous_execution_grants.sql'),'utf8'));
   await pg.exec(readFileSync(resolve('../../lib/db/owner-self-release/001_explicit_owner_authority.sql'),'utf8'));
   await pg.exec(readFileSync(resolve('../../docs/reviews/maintenance-hardening-20261028.sql'),'utf8'));
   await query('INSERT INTO auth.users VALUES($1),($2)',[owner,reviewer]);
   await query("INSERT INTO public.v13_production_account VALUES($1,$2,'p',1,2,true,true,false,NULL,$3)",[account,owner,cash]);
   await query("INSERT INTO public.v13_live_money_policy VALUES('p',$1,$2,'APPROVED')",[account,policy]);
   await query("INSERT INTO private.strata_owner_sha_approvals VALUES($1,$2,$3,$4,NULL)",[release,owner,account,releaseSha]);
   // This is a fixture for the separately authorized standing review. It is
   // not an actual review, fee authorization, exchange signature, or ARM.
   await query(`INSERT INTO private.strata_standing_execution_reviews
    (release_id,owner_user_id,execution_account_id,release_commit_sha,policy_hash,independent_reviewer_id,
     qualification_id,evidence_digest,review_url,review_note,confirmation,review_authority,owner_authorizer_id)
    VALUES($1,$2,$3,$4,$5,$6,$1,$5,'https://example.invalid/fixture',repeat('review ',30),$7,$8,$9)`,
    [release,owner,account,releaseSha,policy,self?null:reviewer,self
     ?'I_AUTHORIZE_OWNER_ONLY_STANDING_EXECUTION_FOR_THIS_EXACT_SHA_ACCOUNT_POLICY_V1'
     :'I_INDEPENDENTLY_APPROVE_STANDING_ENTRIES_AND_REDUCE_ONLY_EXITS_FOR_THIS_EXACT_SHA_ACCOUNT_POLICY_V1',
     mode,self?owner:null]);
   // Exercise the real enrollment function exactly once per episode. Nothing
   // in the 48-hour loop invokes enrollment, ARM/START, a signer or a transport.
   const enrolled=await enrollContinuousGrant(owner,{expectedSha:releaseSha,accountId:account,policyHash:policy,
    confirmation:CONTINUOUS_OWNER_CONFIRM},{db,sha:()=>releaseSha,scope:()=>({ownerId:owner,accountId:account})});
   assert.ok(enrolled.ok,JSON.stringify(enrolled));
   assert.equal(enrolled.ordersSubmitted,false);
   assert.equal(enrolled.workerStarted,false);
   const initial=await readGrant();
   assert.equal(initial.rows.length,1);
   const grantRow=initial.rows[0] as Record<string,unknown>;
   assert.equal(grantRow.release_commit_sha,releaseSha);
   assert.equal(grantRow.policy_hash,policy);
   assert.equal(grantRow.review_authority,mode);
   assert.equal(grantRow.owner_authorizer_id,self?owner:null);
   assert.equal(grantRow.independent_reviewer_id,self?null:reviewer);
   const grantId=String(grantRow.grant_id);
   await query("INSERT INTO private.kalshi_account_worker_lease VALUES($1,$2,'owned',true,false,$3,now(),$4)",[account,owner,token,holder]);
   assert.equal(await checkContinuousBootstrap(db,owner,releaseSha),true);
   assert.equal(await eligible(),false,'a standing grant alone is not entry eligibility');
   assert.equal((await attempt(15_001)).reason,'standing_signed_exchange_proof_stale');
   for(let elapsed=0;elapsed<=horizon;elapsed+=interval){
    await heartbeat(epoch+elapsed);
    if(elapsed>0){
     assert.equal(await eligible(),true,`previous lease still current at rotation ${elapsed/minute} min`);
    }
    const renewed=await attempt();
    assert.equal(renewed.reason,'standing_short_technical_lease_renewed',`${elapsed/minute} minutes`);
    renewals++;
    const {rows}=await readLease();
    assert.equal(rows.length,1);
    const lease=rows[0] as {grant_id:string;generation:number;fence:string;observed_at:Date;expires_at:Date};
    assert.equal(lease.grant_id,grantId);
    assert.equal(lease.fence,token);
    assert.equal(lease.generation,renewals);
    assert.equal(new Date(lease.observed_at).getTime(),virtualMs-100);
    assert.equal(new Date(lease.expires_at).getTime(),virtualMs-100+5*minute);
    assert.equal(await eligible(),true);
    if(elapsed===0||elapsed===horizon-interval){
     await heartbeat(epoch+elapsed+minute);
     assert.equal((await attempt()).reason,'standing_short_technical_lease_current','reuse does not renew');
     assert.deepEqual((await readLease()).rows,rows);
    }
   }
   assert.equal(virtualMs-epoch,horizon);
   assert.equal(renewals,961);
   assert.equal(heartbeatCount,963);
   assert.deepEqual((await readGrant()).rows,initial.rows,'one identical owner grant throughout 48 simulated hours');
   assert.equal(await checkContinuousEligibility(db,owner,'c'.repeat(40)),false);
   assert.equal((await renewContinuousTechnicalLease({...proof(),releaseSha:'c'.repeat(40)},{db,now:()=>virtualMs})).ok,false);
   const beforeStop=(await readLease()).rows;
   // Model the observed committed STOP fence, not an HTTP/control-route call.
   await setClock(epoch+horizon+1);
   await query("UPDATE private.kalshi_account_worker_lease SET state='released',arm_requested=false WHERE execution_account_id=$1",[account]);
   assert.equal(await eligible(),false);
   assert.equal((await attempt()).reason,'standing_fencing_account_or_cash_mismatch');
   assert.deepEqual((await readLease()).rows,beforeStop);
   // Restore only the synthetic worker fixture so STOP cannot mask the
   // independent revocation assertion. No owner auth or lease is recreated.
   await query("UPDATE private.kalshi_account_worker_lease SET state='owned',arm_requested=true WHERE execution_account_id=$1",[account]);
   assert.equal(await eligible(),true,'verify still-current lease cannot mask revocation');
   const revoked=await revokeContinuousGrant(owner,{expectedSha:releaseSha,confirmation:CONTINUOUS_OWNER_REVOKE},
    {db,sha:()=>releaseSha});
   assert.equal(revoked.ok,true,JSON.stringify(revoked));
   assert.equal(revoked.ordersSubmitted,false);
   assert.equal(revoked.workerStarted,false);
   assert.equal(await hasContinuousGrantHistory(db,owner,releaseSha),true,'cannot fall back to legacy');
   assert.equal(await checkContinuousBootstrap(db,owner,releaseSha),false);
   assert.equal(await eligible(),false);
   assert.equal((await attempt()).reason,'standing_fencing_account_or_cash_mismatch');
   assert.deepEqual((await readLease()).rows,beforeStop);
   const audit=await query(`SELECT kind,count(*)::int AS n,count(DISTINCT evidence_digest)::int AS evidence
    FROM private.strata_continuous_execution_audit WHERE grant_id=$1 GROUP BY kind ORDER BY kind`,[grantId]);
   assert.deepEqual(audit.rows,[
    {kind:'GRANT_AUTHORIZED',n:1,evidence:0},
    {kind:'GRANT_REVOKED',n:1,evidence:0},
    {kind:'LEASE_RENEWED',n:renewals,evidence:renewals},
   ]);
   t.diagnostic(`simulatedHours=48 grantMode=${mode} immutableGrants=1 technicalRenewals=${renewals} workerFences=1 STOP=DENY revoke=DENY exchangeTransport=NONE`);
  }finally{await pg.close()}
 });
});
