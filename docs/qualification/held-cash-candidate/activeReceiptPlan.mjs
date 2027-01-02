// Private managed operator module. No connection, account write, service
// activation or renewal. Run only after independent CONFIRMED_STOPPED inspection.
// Use a fresh, authenticated, dedicated connection for each transaction.
// Never log arguments, parameters, statements, exceptions or the returned plan.
import {checkServerIdentity} from 'node:tls';
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {planSql} from '../stopped-signer-plan.mjs';
import {confirmReadback} from '../stopped-signer-operator.mjs';
import {comparison,privateParams} from './activeReceiptProof.mjs';
import {hash,read,once,prior,seal,successor} from './technicalLink.mjs';

function need(ok){if(ok!==true)throw Error('active_receipt_install_refused')}
const planner='artifacts/api-server/scripts/direct-review-plan.mjs';
const root=new URL('../../../',import.meta.url);
const pinned=(name,digest)=>{
 const src=readFileSync(new URL(name,root),'utf8');
 need(hash(src)===digest);return src;
};
const basis=read('technicalLinkPlan.mjs');
need(hash(basis)==='adafc5ccf27d5c933cb06bd3ebb86548904605899e13d4e7085b533fea849b0a');
const base='docs/qualification/';
for(const [name,sha] of Object.entries({
 [base+'stopped-signer-plan.mjs']:'76f4d1f0d1e31b2a30244a7da212fa1beecf7ef74f215cb6e6f51da0b6e69c98',
 [planner]:'00110b222313255e341900ad2bd08af3a904168f488b5b5d8aab450d5c17062c',
 [base+'direct-review-bind.sql']:'72e294d150e0f6f6d3f4c12c55be2ce9b8e052395faff1c2e4954e019d28c09a',
 [base+'direct-review-install.sql']:'ec0195ebbb1911fd4b67482430c553cc1c6ab0fe969568e553a55895dd09588f',
 [base+'direct-rounding-custody.sql']:'ba264a5cfcca6e18347d033d851350c3f305eee2d9476486f5b9ffeb26a1e078',
 [base+'direct-rounding-review-audit.sql']:'4bd25a82e0ef683e02356d65c117082206726e10e22a539813b8939a7c48529d'
}))pinned(name,sha);
for(const [name,sha] of Object.entries({
 'activeReceiptProof.mjs':'827876b937afe47f708f9ca26c089cbc75b0199f16bf382e734ec2575a62e752',
 'technicalLink.mjs':'82d5245915311eed38421a3d90883e68ceb3fa4efe1bfbc1c94f29ecdfe57054',
 'technicalLink.fragment.sql':'046e5668c00464ae9a2049609373488e5efdc64c6ea6168253a4c1f90015c60c',
 'technicalLink.check.sql':'4eab50fc1f71ef295d76196300b809d1cb0e3081f165ae8da6bf538aa65253fa',
 'technicalLink.guards.sql':'ae9bc67155e8af9419e7a43ecbabab180a332eb2e1aad113f9eb7414ee0e0961',
 'technicalLink.schema.sql':'aa4d507e9c6ed36629204d507c6dca3c0712824f4237c98ac766246933ace202'
}))need(hash(read(name))===sha);
const next='40781bd2e5ce040afa8ca2c8ba29ea99e0182977b357db823264201106addeef';
need(hash(successor())===next);
// Read existing, hash-pinned SQL fragments as text. Never evaluate generated JS.
function part(src,left,right){
 const a=src.indexOf(left),b=src.indexOf(right,a+left.length);
 need(a>=0&&a===src.lastIndexOf(left)&&b>a&&b===src.lastIndexOf(right));
 return src.slice(a+left.length,b);
}
const profile=part(basis,'function profile(expected){return `',' AS verified`;}')+' AS verified';
const verify=part(basis,'function verify(expected){return `','END $authority$;`;}')+'END $authority$;';
function roleCheck(digest){
 const gate=once(profile,'${expected}',digest);
 const noLink="to_regclass('private.strata_held_renewal_link_v1') IS NULL";
 const sql=once(once(verify,'${profile(expected)}',gate),
   '${expected===next?acl:"'+noLink+'"}',digest===prior?noLink:read('technicalLink.check.sql'));
 need(!sql.includes('${'));return sql;
}
// Exactly the reviewed one-column schema, ACLs and writer. No change to
// ownership, signer access or authorized policy. Revoke temporary membership.
const body=part(basis,"${read('technicalLink.schema.sql')}\n",'${verify(next)}`;');
const installation=read('technicalLink.schema.sql')+'\n'+once(body,'${body}',successor());
need(!installation.includes('${')&&installation.split('$pinned_body$')[1]===successor());
const guard=read('technicalLink.guards.sql').trimEnd();
need(guard.endsWith(';')&&guard.split(';').length===2);
const drained=`DO $drained$
BEGIN
 PERFORM pg_stat_clear_snapshot();
 IF EXISTS (SELECT FROM pg_stat_activity WHERE usename='strata_direct_review_service')
 THEN RAISE EXCEPTION 'held_issuer_not_drained'; END IF;
 IF (${guard.slice(0,-1)}) IS NOT TRUE THEN RAISE EXCEPTION 'held_signed_provenance_changed'; END IF;
END $drained$;`;
const stopped=`DO $stopped$
DECLARE scoped_account text;
BEGIN
 IF NOT pg_try_advisory_xact_lock(hashtextextended('strata:owner-review-install:v1',0))
 THEN RAISE EXCEPTION 'active_link_busy'; END IF;
`+part(basis,'DECLARE scoped_account text;\nBEGIN\n',' IF (${read(\'technicalLink.guards.sql\')')
 +` PERFORM set_config('strata.direct_review_account',scoped_account,true);
END $stopped$;`;
// No submitted values enter SQL here. Only validated public release fields,
// slot UUID, canonical timestamps and hex digests from the verified readback.
function lockFor(r){
 let sql=stopped;
 for(const [key,val] of Object.entries({old:r.next,deadline:r.until,previousBuild:r.revision,oldDigest:r.bindingDigest})){
   need(typeof val==='string'&&!/[^0-9a-fTZ:.-]/.test(val));sql=once(sql,'${'+key+'}',val);
 }
 // No replacement slot exists in this path. Refuse a different active slot.
 sql=once(sql,"AND NOT EXISTS(SELECT FROM private.strata_direct_review_custody_v1 WHERE id='${id}'::uuid)",
  "AND NOT EXISTS(SELECT FROM private.strata_direct_review_custody_v1 other WHERE other.account_id=a.id AND other.id<>c.id AND other.revoked_at IS NULL)");
 need(!sql.includes('${'));return sql;
}
// Verify the ordinary binder's installed digest, original user, credential
// metadata and diagnostic, with no ability to create a missing custody row.
function sameBinding(r){
 const raw=execFileSync(process.execPath,[fileURLToPath(new URL(planner,root)),'binding',
    r.revision,r.source,r.next,r.until],{encoding:'utf8',env:{},stdio:['ignore','pipe','ignore'],timeout:5000});
 const src=part(raw,'DO $bind$','  ELSE\n    IF EXISTS(SELECT 1 FROM private.strata_direct_review_custody_v1');
 const check='DO $bind$'+src+
  "  ELSE RAISE EXCEPTION 'existing_binding_required'; END IF;\nEND\n$bind$;";
 need(!/\b(?:INSERT|UPDATE\s+private|DELETE|COMMIT|BEGIN;|ROLLBACK|CREATE|GRANT)\b/i.test(check));
 const binding=JSON.parse(part(raw,'binding jsonb:=$binding$','$binding$::jsonb;'));
 const project=new URL(binding.authIssuer).hostname.match(/^([a-z0-9]+)\.supabase\.co$/)?.[1];
 need(Boolean(project)&&binding.issuerRevision===r.revision&&binding.issuerSourceDigest===r.source);
 return {host:'db.'+project+'.supabase.co',check:once(check,'FOR SHARE OF a,e,v,u;', 'FOR SHARE OF a,e,v,u NOWAIT;')};
}
// Only the digest is retained. Include the original and all historical slots.
const project=seal('live_slot','selected','selected_owner','selected_binding');
function commitment(insert){
 return `DO $seal$
DECLARE
 selected text:=current_setting('strata.direct_review_account');
 live_slot uuid;selected_owner uuid;selected_binding jsonb;expected bytea;
BEGIN
 SELECT id,owner_user_id,service_binding INTO STRICT live_slot,selected_owner,selected_binding
 FROM private.strata_direct_review_custody_v1
 WHERE account_id=selected AND revoked_at IS NULL AND valid_until>clock_timestamp();
 SELECT projected.digest INTO STRICT expected FROM (
${project}
 ) projected;
 IF expected IS NULL OR octet_length(expected)<>32 THEN RAISE EXCEPTION 'missing_active_seal'; END IF;
 ${insert?'INSERT INTO private.strata_held_renewal_link_v1(digest) VALUES(expected);':''}
 IF (SELECT count(*)=1 AND bool_and(digest=expected) FROM private.strata_held_renewal_link_v1)
   IS NOT TRUE THEN RAISE EXCEPTION 'active_seal_mismatch'; END IF;
END $seal$;`;
}
const start=`BEGIN ISOLATION LEVEL READ COMMITTED READ WRITE;
SET LOCAL search_path=pg_catalog;
SET LOCAL row_security=on;
SET LOCAL lock_timeout='250ms';
SET LOCAL statement_timeout='10s';
SET LOCAL idle_in_transaction_session_timeout='12s';`;
const finish=`DO $deadline$
BEGIN
 PERFORM pg_stat_clear_snapshot();
 IF EXISTS(SELECT FROM pg_stat_activity WHERE usename='strata_direct_review_service')
    OR NOT EXISTS (SELECT FROM private.strata_direct_review_custody_v1
      WHERE account_id=current_setting('strata.direct_review_account')
        AND revoked_at IS NULL AND valid_until>clock_timestamp())
 THEN RAISE EXCEPTION 'held_upgrade_deadline_or_session_changed'; END IF;
END $deadline$;`;
// There is no automatic commit, retry, reconnection, signing or repair on
// failure. An ambiguous commit is inspection-only on a different connection.
export function prepareActiveInstallation({receipts,snapshot,releases}){
 const evidence=structuredClone(receipts),observed=structuredClone(releases);
 const values=privateParams(evidence,structuredClone(snapshot),observed);
 const r=evidence.records[2];
 const {pin,claimant}=evidence.decisions[2];
 const readback=planSql({...pin,action:'readback',nonce:r.nonce,signature:r.signature,claimant});
 need(readback.startsWith('BEGIN ISOLATION LEVEL READ COMMITTED, READ ONLY;')&&
   readback.trimEnd().endsWith('ROLLBACK;')&&!/\bCOMMIT\b/i.test(readback));
 const lock=lockFor(r),{check:bind,host}=sameBinding(r);
 const before=roleCheck(prior),after=roleCheck(next);
 const check=Object.freeze([comparison,Object.freeze(values)]);
 const seen=new WeakSet();
 let rehearsed=false,attempted=false;
 const initial=[start,before,lock,drained,bind,check];
 const post=[after,drained,bind,check,commitment(false),finish];
 const steps=[...initial,installation,after,check,commitment(true),'SET CONSTRAINTS ALL IMMEDIATE;',...post];
 const inspect=[start,after,lock,...post];
 const plan=createHash('sha256').update(JSON.stringify([steps,readback,observed])).digest('hex');
 // Use a *dedicated fresh* client only. This API never constructs a connection
 // or accepts SQL, schema identifiers, desired stake or replacement identity.
 async function run(client,mode,reviewed){
  need(['rollback','install','inspect'].includes(mode));
  need(!attempted||mode==='inspect');
  if(mode==='install')need(rehearsed&&reviewed===plan);
  if(mode==='rollback')rehearsed=false;
  need(process.env.STRATA_OFFLINE_ORDERS_DISABLED==='true'&&
    ['LIVE_EXECUTION_ENABLED','V13_PRODUCTION_EXECUTION_ENABLED','FORWARD_TEST_PRODUCTION_WORKER_ENABLED']
     .every(k=>process.env[k]==='false'));
  const stream=client?.connection?.stream;
  need(!seen.has(client)&&client?.getTransactionStatus?.()==='I'&&client.host===host&&
    Number(client.port)===5432&&client.database==='postgres'&&client.user==='postgres'&&
    client.ssl?.rejectUnauthorized===true&&stream?.authorized===true&&stream.encrypted===true&&!stream.destroyed&&
    stream.servername===host&&checkServerIdentity(host,stream.getPeerCertificate())===undefined);
  seen.add(client);
  if(mode==='install')attempted=true;
  need(Date.now()<Date.parse(r.until));
  let finalizing=false;
  try{
   const {rows}=await client.query("SELECT pg_backend_pid() AS pid, s.ssl FROM pg_catalog.pg_stat_ssl s WHERE s.pid=pg_backend_pid()");
   need(rows.length===1&&rows[0].ssl===true&&rows[0].pid===client.processID);
   // Rebuild the exact read-only query. Never execute SQL supplied by a journal.
   const batch=await client.query(readback);
   need(Array.isArray(batch)&&batch.at(-1)?.command==='ROLLBACK'&&
     client.getTransactionStatus()==='I'&&client.processID===rows[0].pid);
   const result=batch.at(-2);
   need(result.command==='SELECT'&&result.rowCount===1&&result.rows.length===1);
   const live=result.rows[0];
   need(['nonce','plan','revision','deployment','scope','createdMs','observed','history','snapshot','signature','claimant']
      .every(k=>typeof live[k]==='string'&&live[k]===r[k]));
   const verified=confirmReadback(pin,live,claimant);
   need(verified.status==='CONFIRMED_STOPPED'&&verified.execution==='NONE'&&
       verified.ordersSubmitted===false&&verified.ownerApprovalIssued===false);
   for(const op of mode==='inspect'?inspect:steps){
    if(op===check){
      const result=await client.query(comparison,[...values]);
      need(result.rows?.length===1&&result.rows[0].matched===true&&result.rows[0].authority==='NONE');
    }else await client.query(op);
    need(client.getTransactionStatus()==='T'&&client.processID===rows[0].pid);
   }
   need(Date.now()<Date.parse(r.until));
   finalizing=mode==='install';
   const verb=finalizing?'COMMIT':'ROLLBACK';
   need((await client.query(verb)).command===verb);
   need(client.getTransactionStatus()==='I');
   if(mode==='rollback')rehearsed=true;
   return Object.freeze({status:finalizing?'COMMITTED_VERIFY_INDEPENDENTLY':
     mode==='inspect'?'VERIFIED_STOPPED':'ROLLED_BACK',plan,execution:'NONE'});
  }catch{
   if(finalizing)throw Error('inspect_only_do_not_repeat');
   try{await client.query('ROLLBACK')}catch{throw Error('destroy_client_inspect_only')}
   throw Error('active_receipt_install_refused');
  }
 }
 return Object.freeze({
  rehearse:client=>run(client,'rollback'),
  install:(client,reviewed)=>run(client,'install',reviewed),
  inspect:client=>run(client,'inspect')
 });
}
