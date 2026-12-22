"""Build the disposable, non-installable verifier from the pinned SELECTs only."""
from pathlib import Path
from hashlib import sha256
def pinned(file,h):
    data = (Path(__file__).resolve().parent.parent / file).read_bytes()
    if sha256(data).hexdigest()!=h: raise ValueError('source_drift')
    return data.decode()
gate=pinned('issue-gate-body.sql','7c64f246bb37146eaa7a83e572837bc5ffaece29c9261a49d3f3c7d5067b1110')
delta=pinned('issue-chain.review.sql.inc','f0c360db243bc04e1d6b3edbd13e005549b4ecc0ef62bf9321bd7326bfee4a3d')
schema=pinned('01-default-off-schema.sql','6ea0117fb0733bb53497ee061b19ed8fc04840bfd068bc120ae0d0f4197c6290')
def temp(s): return s.replace('public.', 'pg_temp.').replace('private.', 'pg_temp.')
acct=temp(gate[gate.index(' SELECT acct.id,'):gate.index(' IF NOT FOUND')]).replace('INTO a','INTO STRICT a')
joined=temp(gate[gate.index(' FROM public.v13_production_account acct',gate.index(' INSERT INTO')):gate.index(' FOR SHARE OF')])
locks=gate[gate.index(' FOR SHARE OF'):gate.index(' ON CONFLICT')].strip()
guard=delta[delta.index('AND st.'):delta.index('-- Post-lock')].strip()
clock=delta[delta.index('IF r.expires_at'):delta.index('-- Never substitute')].strip()
for old,new in [('r.expires_at','x.expires_at'),('cust.valid_until','x.valid_until'),('acct.reconciled_at','x.reconciled_at'),('r.created_at','x.created_at'),('cust.configured_at','x.configured_at'),('st.accepted_at','x.accepted_at'),('t.confirmed_at','x.confirmed_at'),('RETURN NULL;','RETURN denied;')]:
    clock=clock.replace(old,new)
verify="""-- Disposable PG17 single-user check only. No service grants, DML or network.
-- All relation references are session-local. This is not an issuing function.
CREATE FUNCTION pg_temp.verify_inert_owner_chain(
 p_owner uuid, p_request uuid, p_session text, p_expiry bigint, p_release text,
 p_binding jsonb, p_reviewed_custody uuid, p_committed_revision bigint
) RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER VOLATILE
SET search_path=pg_catalog SET row_security=on AS $review$
DECLARE a record; x record; checked_at timestamptz; start_by timestamptz;
 denied constant jsonb:='{"matched":false,"execution_authority":false,"permission_recorded":false}';
BEGIN
 IF session_user<>'inert_stake_probe' OR current_user<>session_user OR
    current_database()<>'postgres' OR current_setting('server_version_num')::int/10000<>17 OR
    current_setting('listen_addresses')<>'' OR current_setting('unix_socket_directories')<>'' OR
    inet_server_addr() IS NOT NULL OR inet_client_addr() IS NOT NULL OR
    current_setting('session_replication_role')<>'origin' OR
    current_setting('transaction_isolation')<>'read committed' OR
    p_owner IS NULL OR p_request IS NULL OR p_reviewed_custody IS NULL OR
    p_committed_revision IS NULL OR p_committed_revision NOT BETWEEN 2 AND 2147483647 OR
    p_session IS NULL OR p_session !~ '^[a-f0-9]{64}$' OR
    p_release IS NULL OR p_release !~ '^[a-f0-9]{40}$' OR
    p_binding->>'issuerRevision' IS DISTINCT FROM p_release OR
    p_binding->>'mode' IS DISTINCT FROM 'OWNER_ONLY' OR
    p_expiry IS NULL OR p_expiry NOT BETWEEN 1 AND 253402300799999 OR
    p_expiry<=extract(epoch from clock_timestamp())*1000 THEN RETURN denied; END IF;
""" + acct.rstrip() + """
 SELECT r.expires_at,cust.valid_until,acct.reconciled_at,r.created_at,cust.configured_at,
        st.accepted_at,t.confirmed_at,s.revision,t.stake_cents
 INTO STRICT x
""" + joined + guard + """
 AND s.revision=p_committed_revision AND s.xmin=t.transition_xid::xid
 AND t.transition_xid<pg_current_xact_id()
 AND r.xmin<>pg_current_xact_id()::xid AND b.xmin<>pg_current_xact_id()::xid
 AND p.entry_time_in_force='IOC' AND p.capital_limit_cents>=t.stake_cents
 AND t.stake_cents BETWEEN 500 AND 4500 AND w.fencing_token>0
 AND NOT EXISTS(SELECT FROM pg_temp.strata_champion_flex_active_run_v3 g
       WHERE g.request_id=p_request OR g.saved_receipt_id=t.nonce)
 """ + locks + """;
 -- All clock tests run again after the final row lock.
""" + clock + """
 RETURN jsonb_build_object('matched',true,'execution_authority',false,'permission_recorded',false,
      'stake_cents',x.stake_cents,'revision',x.revision,'expires_at',start_by);
EXCEPTION WHEN no_data_found OR too_many_rows THEN RETURN denied;
END
$review$;
REVOKE ALL ON FUNCTION pg_temp.verify_inert_owner_chain(uuid,uuid,text,bigint,text,jsonb,uuid,bigint) FROM PUBLIC;
"""
if __name__=='__main__': print(verify,end='')
