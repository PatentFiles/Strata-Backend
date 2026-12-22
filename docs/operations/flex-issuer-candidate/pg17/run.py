"""Local PG17 only. One assertion transaction. The cluster never listens on a socket."""
import hashlib,json,os,re,subprocess,sys,tempfile
from pathlib import Path
here=Path(__file__).resolve().parent
sys.path.insert(0,str(here))
from make_scope import verify,schema,gate,pinned
def need(condition,error):
    if not condition: raise RuntimeError(error)
def digest(x): return hashlib.sha256(x.encode()).hexdigest()
need(len(sys.argv)==2,'usage: python3 -I -B run.py /path/to/pg17/bin')
pg=Path(sys.argv[1]).resolve(strict=True)
need((here/'verify_inert_owner_chain.sql').read_text()==verify,'verifier_drift')
need(not re.search(r'\b(insert|grant|delete|execute|alter|truncate|merge)\b',verify,re.I),'unexpected_operation')
conn=pinned('../../../artifacts/api-server/src/direct-review/flexOwnerConnection.ts','84bcf07379493e90932942eb1bd741bbe905f991f22b0c883763d1af2f89b9aa')
need(digest(gate) in conn and 'uuid,uuid,text,bigint,text,jsonb)' in conn,'gate_pin')
tables=schema[schema.index('CREATE TABLE private.'):schema.index('DO $deny$')]
need(tables.count('CREATE TABLE private.')==4,'expected_four_inert_relations')
tables=tables.replace('CREATE TABLE private.','CREATE TEMP TABLE ').replace('REFERENCES private.','REFERENCES pg_temp.')
seed=(here/'synthetic.sql').read_text().replace('-- @ORIGINAL_FOUR_TEMP_TABLES@',tables)
# The byte-identical reference is TEMP + INVOKER in --single only. The original
# principal check must return NULL before the absent service schemas are accessed.
# Encode line breaks so --single -j cannot split the pinned function text.
encoded_gate=gate.replace(chr(92),chr(92)*2).replace("'","''").replace(chr(10),chr(92)+'n')
old="""
CREATE FUNCTION pg_temp.boundary_only(p_owner uuid,p_request uuid,p_session text,p_expiry bigint,p_release text,p_binding jsonb)
 RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog SET row_security=on AS E'"""+encoded_gate+"""';
REVOKE ALL ON FUNCTION pg_temp.boundary_only(uuid,uuid,text,bigint,text,jsonb) FROM PUBLIC;
"""
start="""BEGIN ISOLATION LEVEL READ COMMITTED;
SET LOCAL search_path=pg_catalog;
SET LOCAL lock_timeout='500ms';
SET LOCAL statement_timeout='8s';
DO $x$ BEGIN RAISE NOTICE 'CHECK_XID=%',pg_current_xact_id(); END $x$;
"""
cases={}
def case(name,mutation='',*,cents=2001,expected=None,**override):
    need(name not in cases,'duplicate_case')
    inputs=dict(owner='s.person',request='s.request',session='s.sid',expiry='floor(extract(epoch from s.ts)*1000)::bigint+60000',
                sha='s.sha',binding='s.binding',slot='s.slot',revision='2::bigint')
    need(not override.keys()-inputs.keys(),'input_names')
    inputs.update(override)
    args=','.join(inputs.values())
    if expected:
        test="""jsonb_build_object('matched',true,'execution_authority',false,'permission_recorded',false,
            'stake_cents',s.cents,'revision',2,'expires_at',"""+expected+")"
    else:
        test="""'{"matched":false,"execution_authority":false,"permission_recorded":false}'::jsonb"""
    cases[name]=f"""
SAVEPOINT variant;
{mutation}
DO $c$ DECLARE s record; actual jsonb; BEGIN
 SELECT * INTO STRICT s FROM pg_temp.sample WHERE cents={cents};
 actual:=pg_temp.verify_inert_owner_chain({args});
 IF actual IS DISTINCT FROM {test} THEN RAISE EXCEPTION 'refused_assertion_{name}'; END IF;
 IF EXISTS(SELECT FROM pg_temp.strata_champion_flex_active_run_v3) THEN RAISE EXCEPTION 'unexpected_receipt'; END IF;
 RAISE NOTICE 'CHECK_PASS={name}';
END $c$;
ROLLBACK TO variant;
RELEASE SAVEPOINT variant;
"""
check="""
DO $b$ DECLARE s record; BEGIN
 SELECT * INTO STRICT s FROM pg_temp.sample WHERE cents=2001;
 IF NOT EXISTS(SELECT FROM pg_proc WHERE oid='pg_temp.boundary_only(uuid,uuid,text,bigint,text,jsonb)'::regprocedure
  AND NOT prosecdef AND encode(sha256(convert_to(prosrc,'UTF8')),'hex')='"""+digest(gate)+"""') THEN RAISE EXCEPTION 'wrong_gate'; END IF;
 IF pg_temp.boundary_only(s.person,s.request,s.sid, floor(extract(epoch FROM s.ts)*1000)::bigint+60000,s.sha,s.binding)
 IS NOT NULL THEN RAISE EXCEPTION 'reference_must_refuse'; END IF;
 IF to_regprocedure('pg_temp.verify_inert_owner_chain(uuid,uuid,text,bigint,text,jsonb)') IS NOT NULL
 OR EXISTS(SELECT FROM pg_proc WHERE oid='pg_temp.verify_inert_owner_chain(uuid,uuid,text,bigint,text,jsonb,uuid,bigint)'::regprocedure
 AND (prosecdef OR pronargdefaults<>0)) THEN RAISE EXCEPTION 'old_signature_allowed'; END IF;
 BEGIN
   PERFORM pg_temp.verify_inert_owner_chain(s.person,s.request,s.sid,123456789::bigint,s.sha,s.binding);
   RAISE EXCEPTION 'six_argument_verifier_not_refused';
 EXCEPTION WHEN undefined_function THEN NULL; END;
 RAISE NOTICE 'CHECK_PASS=frozen_six_arg_denied';
 RAISE NOTICE 'CHECK_PASS=no_six_arg_overload';
END $b$;
"""
case('exact_2001',expected="s.ts+interval '5 seconds'")
case('exact_2503',expected="s.ts+interval '5 seconds'",cents=2503)
case('short_session',expiry='floor(extract(epoch from s.ts)*1000)::bigint+3000',
     expected='to_timestamp((floor(extract(epoch from s.ts)*1000)::bigint+3000)/1000.0)')
case('short_custody',"UPDATE pg_temp.strata_direct_review_custody_v1 SET valid_until=configured_at+interval '63 seconds';",
     expected="s.ts+interval '3 seconds'")
case('wrong_owner',owner='gen_random_uuid()')
case('wrong_request',request='gen_random_uuid()')
case('wrong_session',session="repeat('9',64)")
case('wrong_build',sha="repeat('c',40)")
case('wrong_binding',binding="'{}'::jsonb")
case('missing_custody',slot='NULL::uuid')
case('wrong_custody',slot='gen_random_uuid()')
case('missing_revision',revision='NULL::bigint')
case('old_revision',revision='1::bigint')
case('forecast_revision',revision='3::bigint')
case('expired_session',expiry='floor(extract(epoch from s.ts)*1000)::bigint-1')
case('missing_expiry',expiry='NULL::bigint')
case('spliced_save_session',"""UPDATE pg_temp.strata_champion_flex_staged_receipt_v3 SET owner_session_digest=repeat('9',64);
UPDATE pg_temp.strata_champion_flex_transition_v3 SET owner_session_digest=repeat('9',64);""")
case('spliced_custody','UPDATE pg_temp.strata_champion_flex_staged_receipt_v3 SET custody_id=gen_random_uuid();')
case('stale_save_epoch','UPDATE pg_temp.strata_champion_flex_transition_v3 SET control_epoch=6;')
case('expired_custody',"UPDATE pg_temp.strata_direct_review_custody_v1 SET valid_until=clock_timestamp()-interval '1 second';")
case('replaced_custody','UPDATE pg_temp.strata_direct_review_custody_v1 SET id=gen_random_uuid();')
case('revoked_custody','UPDATE pg_temp.strata_direct_review_custody_v1 SET revoked_at=clock_timestamp();')
case('split_save_transaction',"UPDATE pg_temp.strata_champion_flex_staged_receipt_v3 SET transition_xid=pg_current_xact_id();")
case('changed_revision','UPDATE pg_temp.strata_configured_stake SET revision=3;')
case('same_amount_rewritten','UPDATE pg_temp.strata_configured_stake SET configured_stake_cents=configured_stake_cents;')
case('cash_short_one_micro','UPDATE pg_temp.v13_production_account SET cash_micros=cash_micros-1;')
case('cash_inconsistent',"UPDATE pg_temp.strata_champion_flex_transition_v3 SET cash_evidence_digest=repeat('e',64);")
case('expired_cash',"UPDATE pg_temp.v13_production_account SET reconciled_at=clock_timestamp()-interval '5 seconds';")
case('future_cash',"UPDATE pg_temp.v13_production_account SET reconciled_at=clock_timestamp()+interval '1 second';")
case('release_drift',"UPDATE pg_temp.strata_durable_owner_fee_model SET release_commit_sha=repeat('1',40);")
case('revoked_fee','UPDATE pg_temp.strata_durable_owner_fee_state SET entry_revoked=true;')
case('stopped','UPDATE pg_temp.v13_production_account SET execution_enabled=false;')
case('claimed_lease',"UPDATE pg_temp.kalshi_account_worker_lease SET state='owned',arm_requested=true;")
case('other_credential',"UPDATE pg_temp.kalshi_account_worker_lease SET credential_fingerprint=repeat('1',64);")
case('wrong_provider','UPDATE pg_temp.kalshi_account_worker_lease SET provider_connection_id=gen_random_uuid();')
case('wrong_family',"UPDATE pg_temp.v13_live_money_policy SET entry_limit_source='SIGNAL_REFERENCE_OFFER';")
case('relaxed_depth','UPDATE pg_temp.v13_live_money_policy SET require_full_depth=false;')
case('final_unchanged',expected="s.ts+interval '5 seconds'")
end="""
DO $d$ BEGIN
 IF EXISTS(SELECT FROM pg_temp.strata_champion_flex_active_run_v3)
    OR EXISTS(SELECT FROM pg_temp.strata_champion_flex_staged_receipt_v3 WHERE execution_authority IS NOT FALSE)
    OR EXISTS(SELECT FROM pg_temp.strata_champion_flex_transition_v3 WHERE execution_authority IS NOT FALSE)
    OR EXISTS(SELECT FROM pg_temp.strata_champion_flex_ready_v3 WHERE execution_authority IS NOT FALSE)
    OR NOT EXISTS(SELECT FROM pg_constraint WHERE conname='flex_active_installed_inert' AND convalidated
       AND conrelid='pg_temp.strata_champion_flex_active_run_v3'::regclass AND
       pg_get_expr(conbin,conrelid)='(execution_authority IS FALSE)')
 THEN RAISE EXCEPTION 'inert_boundary_failed'; END IF;
 RAISE NOTICE 'CHECK_PASS=inert_preserved';
 RAISE NOTICE 'CHECK_XID=%',pg_current_xact_id();
END $d$;
ROLLBACK;
DO $cleanup$ BEGIN
 IF to_regprocedure('pg_temp.verify_inert_owner_chain(uuid,uuid,text,bigint,text,jsonb,uuid,bigint)') IS NOT NULL
    OR to_regprocedure('pg_temp.boundary_only(uuid,uuid,text,bigint,text,jsonb)') IS NOT NULL
 THEN RAISE EXCEPTION 'rollback_incomplete'; END IF;
 RAISE NOTICE 'ROLLBACK_VERIFIED';
END $cleanup$;
"""
batch=seed+'\n'+start+old+verify+check+''.join(cases.values())+end
# -j uses two newlines as delimiters. All statements execute in this one stdin stream.
with tempfile.TemporaryDirectory(prefix='isolated-',dir=here) as tmp:
    base=Path(tmp)
    env=dict(PATH='/usr/bin:/bin',HOME=tmp,TMPDIR=tmp,LC_ALL='C',TZ='UTC',PGTZ='UTC')
    def run(prog,*args,sql=None):
        command=['/usr/bin/sandbox-exec','-p','(version 1) (allow default) (deny network*)',str(pg/prog),*args]
        r=subprocess.run(command,input=sql,env=env,cwd=tmp,stdout=subprocess.PIPE,
                         stderr=subprocess.STDOUT,text=True,timeout=25,check=False)
        if r.returncode or re.search(r'(ERROR|FATAL|PANIC):',r.stdout):
            print('\n'.join(v for v in r.stdout.splitlines() if re.search(r'(ERROR|FATAL|PANIC):|^LINE |^initdb:|^sandbox-exec:|^CONTEXT:',v))[:1000],file=sys.stderr)
            raise RuntimeError('disposable_check_failed')
        return r.stdout
    version=run('postgres','--version').strip()
    need(version.startswith('postgres (PostgreSQL) 17.'),'pg17_required')
    run('initdb','-D','data','--no-locale','--encoding=UTF8','--no-sync','--auth-host=reject','--auth-local=peer','-U','inert_stake_probe')
    out=run('postgres','--single','-j','-D','data','-c','listen_addresses=','-c','unix_socket_directories=','-c','jit=off',
        '-c','log_min_error_statement=panic','-c','log_min_messages=notice','postgres',sql=batch+'\n\n')
    marks=re.findall('CHECK_PASS=([a-z_0-9]+)',out)
    xids=re.findall('CHECK_XID=([0-9]+)',out)
    need(marks==['frozen_six_arg_denied','no_six_arg_overload',*cases.keys(),'inert_preserved'],'case_coverage_'+str(len(marks))+'_'+','.join(k for k in cases.keys() if k not in marks))
    need(len(xids)==2 and len(set(xids))==1 and 'ROLLBACK_VERIFIED' in out,'transaction_proof')
need(not base.exists(),'cleanup_failed')
print(json.dumps(dict(pg=version,execution_authority=False,active_receipts=0,tcp=False,unix_listener=False,
  sandbox='deny network*',single_user=True,assertion_transactions=1,rollback=True,cluster_removed=True,
  checked_gate_sha256=digest(gate),verifier_sha256=digest(verify),batch_sha256=digest(batch),passed=len(marks),cases=marks),indent=2))
