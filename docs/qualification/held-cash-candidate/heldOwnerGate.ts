// Private host composition. No service URL, credentials, session forwarding,
// listener, issuer enrollment or grant can be obtained from the request.
import type {Pool,PoolClient} from 'pg';
import { decodePolicy } from '../../../artifacts/api-server/src/lib/v13MoneyPolicyCodec.ts';
import { matchesDiagnostic, policyDigest, retainedDiagnostic } from '../../../artifacts/api-server/src/lib/strata/directRoundingReviewEvidence.ts';
import { heldStakeIssuer, type Session, type State } from './heldStakeIssue.ts';
import { heldPostgresPort, type Gate } from './heldPostgresPort.ts';
import { assertHeldOwnerSession, privateHeldOwnerActions } from './heldOwnerAction.ts';

type OwnerArgs=Parameters<typeof privateHeldOwnerActions>;
type Scope=OwnerArgs[0];
type Db=Pick<Pool,'connect'>;
type Row=Record<string,unknown>;
export type Host=Readonly<{
 // Existing private host verifies the independently approved ACL profile,
 // release and custody. The API and wallet cannot select these dependencies.
 approved:(c:PoolClient,scope:Scope)=>Promise<boolean>;
 // Both operations belong on the authenticated signed reader. The service
 // gets only scoped evidence and never has exchange signing credentials.
 waitForQueue?:(s:Session)=>Promise<void>;
 refreshPreview:(s:Session)=>Promise<void>;
 refresh:Gate['refresh'];
}>;
const heldSource='e03636fbe2a8f07344040820f09af2531dd5ef3b14cfddb59c6f7e01a1b09d9d';
const linkedSource='40781bd2e5ce040afa8ca2c8ba29ea99e0182977b357db823264201106addeef';
const runSource='481a74359c4a67ee9dc27106c8cf75dbc32bf13b5ded860bcc47a774d231236f';
function requireTrue(ok:unknown):asserts ok {if(ok!==true)throw Error('held_stake_refused')}

export async function verifyInstallation(c:PoolClient,scope:Scope,host:Host){
 const {binding}=scope;
 const link=process.env.STRATA_DIRECT_HELD_LINK_SHA;
 requireTrue(link===undefined||(link===binding.issuerRevision&&link===process.env.RAILWAY_GIT_COMMIT_SHA&&link===process.env.STRATA_DIRECT_HELD_CASH_SHA));
 requireTrue(scope.runMode===true&&binding.mode==='OWNER_ONLY'&&binding.documentationPolicyDigest===policyDigest&&
   binding.diagnostic.receiptDigest===retainedDiagnostic.receiptDigest);
 const result=await c.query(`SELECT session_user='strata_direct_review_service'
  AND current_user=session_user AND current_setting('row_security')='on'
  AND current_setting('session_replication_role')='origin' AND NOT pg_is_in_recovery()
  AND (SELECT count(*)=2 FROM pg_catalog.pg_proc proc
    JOIN (VALUES ('private.strata_held_stake_gate_v1(uuid,jsonb,uuid,text,jsonb)','strata_champion_policy_writer',$1::text),
                 ('private.strata_direct_run_gate_v2(uuid,jsonb,uuid,text,text)','strata_direct_review_writer',$2::text))
         expected(signature,writer,source) ON proc.oid=to_regprocedure(expected.signature)
    JOIN pg_catalog.pg_roles role_info ON role_info.oid=proc.proowner AND role_info.rolname=expected.writer
    WHERE proc.prosecdef AND NOT role_info.rolcanlogin AND NOT role_info.rolsuper AND NOT role_info.rolbypassrls
      AND proc.proconfig @> ARRAY['search_path=pg_catalog','row_security=on']
      AND encode(sha256(convert_to(proc.prosrc,'UTF8')),'hex')=expected.source
      AND has_function_privilege(session_user,proc.oid,'EXECUTE')
      AND NOT EXISTS(SELECT FROM aclexplode(coalesce(proc.proacl,acldefault('f',proc.proowner))) acl
       WHERE acl.privilege_type='EXECUTE' AND acl.grantee NOT IN
          (proc.proowner,(SELECT oid FROM pg_roles WHERE rolname=session_user))))
  AS valid`,[link===undefined?heldSource:linkedSource,runSource]);
 requireTrue(result.rows.length===1&&result.rows[0].valid===true&&await host.approved(c,scope));
}
async function invoke(c:PoolClient,scope:Scope,owner:string,account:string|null,request:Row){
 const result=await c.query(`SELECT private.strata_held_stake_gate_v1(
    $1::uuid,$2::jsonb,$3::uuid,$4::text,$5::jsonb) AS result`,
    [scope.custodyId,JSON.stringify(scope.binding),owner,account,JSON.stringify(request)]);
 const value=result.rows[0]?.result;
 requireTrue(result.rows.length===1&&!!value&&typeof value==='object'&&!Array.isArray(value));
 return value as Row;
}

export function connectHeldOwnerActions(db:Db,scope:Scope,keys:OwnerArgs[1],auth:OwnerArgs[4],host:Host){
 const session=(s:Session)=>{
  assertHeldOwnerSession(auth,s);
  requireTrue(s.custody===scope.custodyId&&s.sha===scope.binding.issuerRevision&&s.issuerDigest===scope.binding.issuerSourceDigest);
 };
 const gate:Gate={
  preflight:async(c,s)=>{
   await verifyInstallation(c,scope,host);
   session(s);
   return true;
  },
  refresh:async(s,request)=>{
   // A signed cash failure here precedes any policy transaction. Never
   // classify COMMIT or wallet readback errors through this boundary.
   try{
    session(s);
    const reply=await host.refresh(s,request);
    session(s);
    return reply;
   }catch{throw Error('held_stake_refused')}
  },
  inspect:async(c,s,lock)=>{
   session(s);
   const row=await invoke(c,scope,s.subject,s.account,{action:lock?'locked':'snapshot'});
   const state={...row,policy:decodePolicy(row.policy as Row)} as State;
   requireTrue(matchesDiagnostic(retainedDiagnostic,{accountId:s.account,executionFingerprint:state.executionFingerprint,
      verificationFingerprint:state.route.verification},state.now));
   return state;
  },
  prepare:async(c,s,fields)=>{
   session(s);
   const v=await c.query('SELECT ($1::jsonb)::text AS proof',[JSON.stringify(fields)]);
   requireTrue(v.rows.length===1&&typeof v.rows[0].proof==='string');
   return v.rows[0].proof;
  },
  record:async(c,s,x)=>{
   session(s);
   const v=await invoke(c,scope,s.subject,s.account,{action:'approve',fields:JSON.parse(x.proofText),
      digest:x.decision,nextHash:x.next.policyHash,approvedAt:x.next.approvedAt?.toISOString(),expiresMs:x.expires});
   // The issuer verifies all fields, policy hash and wallet view before COMMIT.
   return v as Awaited<ReturnType<Gate['record']>>;
  }
 };
 const port=heldPostgresPort(db,gate);
 const issuer=heldStakeIssuer({...port,snapshot:async s=>{
    session(s);
    await host.refreshPreview(s);
    session(s);
    return port.snapshot(s);
 }});
 const resolve=async(subject:string,custody:string)=>{
   requireTrue(custody===scope.custodyId);
   const c=await db.connect();
   let failed=true,open=false;
   try{
    await c.query('BEGIN ISOLATION LEVEL SERIALIZABLE READ ONLY');open=true;
    await verifyInstallation(c,scope,host);
    const row=await invoke(c,scope,subject,null,{action:'resolve'});
    requireTrue(typeof row.account==='string');
    await c.query('ROLLBACK');open=false;failed=false;
    return row;
   }finally{
    if(open)try{await c.query('ROLLBACK')}catch{failed=true}
    c.release(failed);
   }
 };
 return privateHeldOwnerActions(scope,keys,resolve,issuer,auth,host.waitForQueue);
}
