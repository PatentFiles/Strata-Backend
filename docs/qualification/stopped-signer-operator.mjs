// Managed operator only. Caller supplies reviewed non-secret pins and an
// authenticated SQL transport. No keys, connection strings or account data
// are ever returned to the web application or the delivery service.
import {createHash,createPublicKey,randomBytes,verify} from 'node:crypto';
import {planSql} from './stopped-signer-plan.mjs';
const check=x=>{if(x!==true)throw Error('stopped_signer_operation_refused')};
const hex=(s,n)=>typeof s==='string'&&s.length===n&&/^[a-f0-9]+$/.test(s);
const uuid=s=>typeof s==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(s);
const stamp=s=>typeof s==='string'&&/^[1-9][0-9]{12}$/.test(s);
const digest=bytes=>createHash('sha256').update(bytes).digest('hex');

// Compare the public element registered by the actual PG login with the
// independent Railway deployment event and the private issuer's build.
function enrolled(p){
 check(p&&p.deployment!==p.issuerDeployment&&uuid(p.deployment)&&uuid(p.issuerDeployment)&&
  p.deployment===p.backendDeployment&&hex(p.revision,40)&&p.revision===p.backendRevision&&
  p.revision===p.issuerRevision&&hex(p.source,64)&&p.source===p.issuerSource&&
  hex(p.spki,88)&&p.spki.startsWith('302a300506032b6570032100')&&
  digest(Buffer.from(p.spki,'hex'))===p.publicDigest);
}
export function previewSql(p){
 enrolled(p);
 return planSql({...p,action:'preview'});
}
function reviewed(p){
 enrolled(p);
 check(hex(p.plan,64)&&hex(p.scope,64)&&p.confirmation==='RENEW STOPPED '+p.plan);
}
export function issueSql(p){
 reviewed(p);
 // Commit before waiting so the empty notification can reach the signer.
 // Subsequent reads are read-only. Never issue again on a lost response.
 const request=planSql({...p,action:'request'});
 return request+`
 BEGIN ISOLATION LEVEL READ COMMITTED READ ONLY;
 SET LOCAL search_path=pg_catalog;
 SET LOCAL statement_timeout='4900ms';
 DO $wait$
 DECLARE started bigint;
 BEGIN
   SELECT created_ms INTO STRICT started FROM private.stopped_signer_request_v1
     WHERE plan='${p.plan}' AND scope='${p.scope}' AND deployment='${p.deployment}';
   LOOP
     EXIT WHEN EXISTS(SELECT FROM private.stopped_signer_request_v1 q
        JOIN private.stopped_signer_observation_v1 o USING(nonce) WHERE q.plan='${p.plan}');
     IF floor(extract(epoch FROM clock_timestamp())*1000)-started NOT BETWEEN 0 AND 4800
       THEN RAISE EXCEPTION 'observation_unconfirmed_readback_only'; END IF;
     PERFORM pg_sleep(0.02);
   END LOOP;
 END $wait$;
 SELECT q.nonce::text,q.plan,q.scope,q.revision,q.deployment::text,q.created_ms::text AS "createdMs",
   o.observed_ms::text AS observed,o.history,o.snapshot,o.signature
 FROM private.stopped_signer_request_v1 q JOIN private.stopped_signer_observation_v1 o USING(nonce)
 WHERE q.plan='${p.plan}' AND q.scope='${p.scope}' AND q.deployment='${p.deployment}';
 ROLLBACK;`;
}

function authenticated(p,r){
 reviewed(p);
 check(uuid(r.nonce)&&r.plan===p.plan&&r.scope===p.scope&&r.revision===p.revision&&
    r.deployment===p.deployment&&stamp(r.createdMs)&&stamp(r.observed)&&
    Number(r.observed)>=Number(r.createdMs)&&Number(r.observed)-Number(r.createdMs)<=5000&&
    hex(r.history,64)&&hex(r.snapshot,64)&&hex(r.signature,128));
 const key=createPublicKey({format:'der',type:'spki',key:Buffer.from(p.spki,'hex')});
 const wire=JSON.stringify(['STRATA_OWNER_FLAT_V1',r.nonce,r.plan,r.revision,r.deployment,
    r.scope,r.observed,r.history,r.snapshot]);
 check(key.asymmetricKeyType==='ed25519'&&verify(null,Buffer.from(wire),key,Buffer.from(r.signature,'hex')));
}

// Reserve a new random claimant for just this immutable proof. The database
// durably spends the nonce before taking any account locks. A failed response
// permits independent readback of this exact claim only.
export function redemption(p,r){
 authenticated(p,r);
 const claimant=randomBytes(32).toString('hex');
 const x={...p,nonce:r.nonce,signature:r.signature,claimant};
 const statement=planSql({...x,action:'consume'});
 const inspect=planSql({...x,action:'readback'});
 const claim=`BEGIN ISOLATION LEVEL READ COMMITTED;
 SET LOCAL search_path=pg_catalog;
 SET LOCAL lock_timeout='250ms';
 SET LOCAL statement_timeout='1100ms';
 DO $claim$
 BEGIN
 IF (session_user='postgres' AND current_user=session_user AND current_setting('role')='none'
    AND current_setting('session_replication_role')='origin' AND NOT pg_is_in_recovery()
    AND current_database()='postgres' AND current_setting('server_version_num')::int/10000=17
    AND EXISTS(SELECT FROM pg_roles WHERE oid=10 AND rolname='supabase_admin' AND rolsuper)
    AND EXISTS(SELECT FROM pg_roles WHERE rolname=session_user AND rolcreaterole AND NOT rolsuper)
    AND pg_try_advisory_xact_lock(72521347)) IS NOT TRUE
 THEN RAISE EXCEPTION 'managed_operator_required'; END IF;
 INSERT INTO private.stopped_signer_claim_v1(nonce,claimant)
 SELECT q.nonce,'${claimant}' FROM private.stopped_signer_request_v1 q
  JOIN private.stopped_signer_observation_v1 o USING(nonce)
  WHERE q.nonce='${r.nonce}' AND q.plan='${p.plan}' AND q.scope='${p.scope}'
    AND q.deployment='${p.deployment}' AND q.revision='${p.revision}' AND q.spki='${p.spki}'
    AND q.created_ms=${r.createdMs} AND o.observed_ms=${r.observed}
    AND o.signature='${r.signature}' AND o.history='${r.history}' AND o.snapshot='${r.snapshot}'
    AND q.valid_until>clock_timestamp() AND o.observed_ms>=q.created_ms
    AND floor(extract(epoch FROM clock_timestamp())*1000)-q.created_ms BETWEEN 0 AND 5000;
 IF NOT FOUND THEN RAISE EXCEPTION 'signed_receipt_unavailable'; END IF;
 END $claim$;
 COMMIT;`;
 return {claimant,write:claim+'\n'+statement,inspect};
}
export function confirmReadback(p,r,claimant){
 authenticated(p,r);
 check(hex(claimant,64)&&claimant===r.claimant&&r.kind==='CONFIRMED_STOPPED');
 return {status:'CONFIRMED_STOPPED',execution:'NONE',ordersSubmitted:false,ownerApprovalIssued:false};
}
