import { computeV13LiveMoneyPolicyHash } from "../lib/v13MoneyPolicyCodec";
import type { Pool } from "pg";
import type { IssuerScope } from "./config";
import type { StartStatement } from "./attestStarting";
import type { StartInputs } from "../lib/strata/directionRunCheck";
import { inspectDirectionOwnerRequest } from "../lib/strata/inspectDirectionRun";
import { authenticatedArmSession } from "../lib/strata/supabaseAuth";
import { currentDirectAccountRoundingEvidence } from "../lib/strata/directAccountRoundingEvidence";
import { approvedDirectionFromRow } from "../lib/strata/approvedPolicyRow";
import { REVERSED } from "../lib/v13-production/championDirection";
import { canonical,digest,requireProof } from "../lib/v13-production/types";

const refused = "direction_witness_refused";
const readerProfile = `SELECT current_database()='postgres' AND current_user=session_user
 AND session_user='strata_direction_pending_reader' AND current_setting('role')='none'
 AND current_setting('server_version_num')::int/10000=17 AND NOT pg_is_in_recovery()
 AND current_setting('transaction_read_only')='on' AND current_setting('row_security')='on'
 AND current_setting('transaction_isolation')='read committed' AND current_setting('search_path')='pg_catalog'
 AND current_setting('session_replication_role')='origin'
 AND (SELECT count(*)=2 AND bool_and(NOT (rolinherit OR rolsuper OR rolcreaterole OR rolcreatedb OR
    rolbypassrls OR rolreplication) AND rolconfig IS NULL AND rolcanlogin=(rolname=session_user)
    AND (rolname<>session_user OR rolconnlimit=1)
    AND NOT EXISTS(SELECT FROM pg_db_role_setting WHERE setrole=r.oid)
    AND NOT EXISTS(SELECT FROM pg_namespace n WHERE n.nspname NOT LIKE 'pg_%'
       AND n.nspname<>'information_schema' AND has_schema_privilege(r.oid,n.oid,'CREATE'))
    AND NOT EXISTS(SELECT FROM pg_auth_members m WHERE m.member=r.oid OR
      (m.roleid=r.oid AND (member<>'postgres'::regrole OR set_option OR inherit_option))))
   FROM pg_roles r WHERE rolname IN ('strata_direction_pending_reader','strata_direction_pending_owner'))
 AND NOT EXISTS (
   WITH required(rel,col) AS (VALUES
     ('private.strata_owner_arm_attempt'::regclass,'execution_account_id'),
     ('private.strata_champion_direction_review'::regclass,'execution_account_id'),
     ('private.strata_champion_direction_choice'::regclass,'execution_account_id'),
     ('private.strata_direct_review_custody_v1'::regclass,'account_id'),
     ('public.strata_configured_stake'::regclass,'execution_account_id'),
     ('public.v13_production_account'::regclass,'id'),
     ('private.kalshi_account_worker_lease'::regclass,'execution_account_id')
   )
   SELECT FROM required x JOIN pg_class t ON t.oid=x.rel
   WHERE t.relkind<>'r' OR NOT t.relrowsecurity OR t.relowner<>'postgres'::regrole OR t.relpersistence<>'p'
      OR 1<>(SELECT count(*) FROM pg_policy p WHERE p.polrelid=x.rel AND p.polcmd IN ('r','*')
             AND (0=ANY(p.polroles) OR 'strata_direction_pending_owner'::regrole=ANY(p.polroles)))
      OR NOT EXISTS(SELECT FROM pg_policy p WHERE p.polrelid=x.rel AND p.polcmd='r' AND p.polpermissive
           AND p.polroles=ARRAY['strata_direction_pending_owner'::regrole::oid]
           AND p.polname='pending_scope_v1' AND pg_get_expr(p.polqual,p.polrelid)=
             format('(%I = current_setting(''strata.dp_account''::text, true))',x.col))
 )
 AND NOT EXISTS(SELECT FROM pg_proc f JOIN pg_namespace n ON n.oid=f.pronamespace
   WHERE n.nspname IN ('public','private','auth')
   AND (f.proowner=session_user::regrole OR (f.prosecdef AND has_function_privilege(session_user,f.oid,'EXECUTE'))))
 AND NOT EXISTS(SELECT FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname IN ('private','public','auth') AND c.relkind IN ('r','p','m','f','v')
    AND (c.relowner=session_user::regrole OR has_any_column_privilege(session_user,c.oid,'INSERT,UPDATE,REFERENCES')
      OR has_table_privilege(session_user,c.oid,'DELETE,TRUNCATE,TRIGGER,MAINTAIN')
      OR (c.oid<>'private.strata_direction_pending_v1'::regclass
        AND has_any_column_privilege(session_user,c.oid,'SELECT'))))
 AND EXISTS(SELECT FROM pg_class c WHERE c.oid='private.strata_direction_pending_v1'::regclass
    AND c.relkind='v' AND c.relpersistence='p' AND c.relowner='strata_direction_pending_owner'::regrole
    AND c.reloptions @> ARRAY['security_barrier=true'] AND NOT COALESCE('security_invoker=true'=ANY(c.reloptions),false)
    AND has_table_privilege(session_user,c.oid,'SELECT')
    AND encode(sha256(convert_to(pg_get_viewdef(c.oid,false),'UTF8')),'hex')=$1) AS ok`;

// Generated from the reviewed PG17 view in an empty, socket-only cluster.
// Do not learn the fingerprint from the serving database.
const viewHash = "1edcfa6dfaecfa33b5b5a552a9a5c6abae7d9735c7d3b7346932356b259ed310";

// Internal only. The issuer obtains the decision on its own authenticated
// request. None of these fields can come from the API claim or an HTTP body.
export type PrivateStartRead = Readonly<{
  pool: Pool;
  pending: StartInputs;
  observation: unknown;
}>;

export async function readStartingDirection(
  source:PrivateStartRead,scope:IssuerScope,signal:AbortSignal,
):Promise<StartStatement> {
  const p=source.pending, c=p.stoppedProof.request, a=p.start, ticket=p.decision;
  const r=ticket.record as Record<string,unknown>;
  const begin=Date.now();
  const stillOpen=()=>{
    const s=authenticatedArmSession(a.ownerId), now=Date.now();
    inspectDirectionOwnerRequest(a,ticket);
    requireProof(!signal.aborted && now>=begin && now>=p.issuedAt && now<p.issuedAt+5000 &&
      now<p.custodyExpires && s.digest===p.sessionDigest && s.expires===p.ownerSessionExpires &&
      p.custodyId===scope.custodyId && a.sha===scope.binding.issuerRevision &&
      p.issuerSource===scope.binding.issuerSourceDigest && c.mode===REVERSED &&
      a.ownerId===c.owner && a.accountId===c.account && c.release===a.sha &&
      String(BigInt(c.epoch)+1n)===a.epoch && r.issuedAt===p.issuedAt &&
      r.custody===p.custodyId && r.issuerSource===p.issuerSource &&
      r.stoppedCommitment===p.stoppedProof.commitment && digest(c)===p.stoppedProof.commitment &&
      r.confirmation===c.confirmation && r.mode===c.mode && r.revision===c.directionRevision &&
      r.review===c.reviewId && r.allInCents===c.allInCents && r.stakeRevision===c.stakeRevision &&
      r.predecessor===c.predecessor && r.execution===c.credential &&
      r.verification===p.current.verificationCredentialFingerprint &&
      r.execution===p.current.executionCredentialFingerprint &&
      p.current.authorityExpiresAtMs===null && r.directDecision===p.current.ownerDecisionDigest && r.generation===p.current.scopeGeneration &&
      p.current.accountId===a.accountId && p.current.runId===a.requestId &&
      p.current.controlEpoch===a.epoch && p.current.releaseSha===a.sha &&
      p.current.authorityIssuedAtMs<=p.issuedAt &&
      r.currentClass===c.classDecision && r.selectionRevision===c.selectionRevision &&
      r.preset==="strata-cash-all-in-no-loss-v1" && r.hold==="HOLD_TO_SETTLEMENT_V1" &&
      typeof r.policy==="string" && typeof r.policyHash==="string" &&
      currentDirectAccountRoundingEvidence(source.observation,p.current,now) &&
      source.observation.observedAtMs>=p.issuedAt,refused);
    return source.observation.expiresAtMs;
  };
  const until=stillOpen();
  requireProof(p.current.authorityExpiresAtMs===null && typeof r.policy==="string" && typeof r.policyHash==="string",refused);
  const next=approvedDirectionFromRow(p.storedPolicy,{
    ownerId:c.owner, accountId:c.account,policyId:r.policy,policyHash:r.policyHash,
    stakeCents:c.allInCents,mode:c.mode,directionRevision:c.directionRevision,releaseSha:a.sha});
  requireProof(next && next.supersedesPolicyId===c.policyId && next.approvedAt &&
    next.approvedAt.getTime()<=p.issuedAt && next.policyHash===r.policyHash,refused);
  const prior=p.priorPolicy;
  requireProof(prior && prior.approvedAt instanceof Date && prior.state==="APPROVED" &&
    prior.championDirectionMode==null && prior.championDirectionRevision==null &&
    prior.id===c.policyId && prior.policyHash===c.predecessor && prior.policyHash===p.predecessor &&
    computeV13LiveMoneyPolicyHash(prior)===c.predecessor && p.currentClass===c.classDecision &&
    Number.isSafeInteger(prior.version) && prior.version>=2 && next.version===prior.version+1 &&
    next.id!==prior.id && next.id.startsWith("class-v2-"+a.sha+"-") && !next.id.endsWith("-"+c.classDecision) &&
    next.approvedAt.getTime()>=prior.approvedAt.getTime() &&
    computeV13LiveMoneyPolicyHash({...prior,id:next.id,version:prior.version+1,
      approvedAt:next.approvedAt,supersedesPolicyId:prior.id,championDirectionMode:REVERSED,
      championDirectionRevision:c.directionRevision})===next.policyHash,refused);
  // Independently reconstruct the exact private statement. Omitting a field
  // or rehashing extra data cannot create a matching comparison.
  const statement=Object.freeze({
    kind:"CHAMPION_DIRECTION_RUN_V1",owner:c.owner,account:c.account,
    consent:"OWNER_CONFIRMED_DIRECTION_FOR_RUN",assurance:"aal2",
    session:p.sessionDigest,sessionExpires:p.ownerSessionExpires,issuedAt:p.issuedAt,
    release:a.sha,issuerSource:scope.binding.issuerSourceDigest,custody:scope.custodyId,
    request:a.requestId,epoch:a.epoch,execution:c.credential,verification:p.current.verificationCredentialFingerprint,
    generation:p.current.scopeGeneration,directDecision:p.current.ownerDecisionDigest,
    heldRevision:c.policyId.slice("class-v2-".length,"class-v2-".length+40),
    stoppedCommitment:p.stoppedProof.commitment,review:c.reviewId,confirmation:c.confirmation,
    mode:REVERSED,revision:c.directionRevision,selectionRevision:c.selectionRevision,
    stakeRevision:c.stakeRevision,allInCents:c.allInCents,preset:"strata-cash-all-in-no-loss-v1",
    currentClass:c.classDecision,predecessor:c.predecessor,policy:next.id,policyHash:next.policyHash,
    hold:"HOLD_TO_SETTLEMENT_V1"
  });
  const statementDigest=digest(statement);
  requireProof(canonical(statement)===canonical(r) && statementDigest===ticket.recordDigest &&
    statementDigest!==p.current.ownerDecisionDigest && statementDigest!==c.confirmation,refused);
  const match={request:a.requestId,owner:c.owner,epoch:a.epoch,parent:c.predecessor,parentId:c.policyId,
    execution:c.credential,release:a.sha,amount:c.allInCents,stakeRevision:c.stakeRevision,
    review:c.reviewId,revision:c.directionRevision,confirmation:c.confirmation,session:p.sessionDigest,
    issuedAt:p.issuedAt,custody:p.custodyId,verification:p.current.verificationCredentialFingerprint,
    binding:scope.binding};
  const before=canonical(ticket);
  const db=await source.pool.connect();
  let clean=false;
  try {
    stillOpen();
    await db.query("BEGIN ISOLATION LEVEL READ COMMITTED READ ONLY");
    await db.query("SET LOCAL search_path=pg_catalog; SET LOCAL lock_timeout='250ms'; SET LOCAL statement_timeout='1s'; SET LOCAL idle_in_transaction_session_timeout='2s'");
    requireProof((await db.query(readerProfile,[viewHash])).rows[0]?.ok===true,refused);
    await db.query("SELECT set_config('strata.dp_account',$1,true),set_config('strata.dp_match',$2,true)",
      [c.account,JSON.stringify(match)]);
    const result=await db.query("SELECT request_ms::text,custody_ms::text FROM private.strata_direction_pending_v1");
    requireProof(result.rows.length===1,refused);
    const armExpiry=Number(result.rows[0]!.request_ms);
    const slotExpiry=Number(result.rows[0]!.custody_ms);
    requireProof(Number.isSafeInteger(armExpiry)&&Number.isSafeInteger(slotExpiry)&&slotExpiry===p.custodyExpires,refused);
    const admissionDeadline=Math.min(until,armExpiry,slotExpiry,p.ownerSessionExpires,p.issuedAt+5000);
    requireProof((await db.query(readerProfile,[viewHash])).rows[0]?.ok===true,refused);
    await db.query("COMMIT");
    clean=true;
    requireProof(stillOpen()===until && Date.now()<admissionDeadline && before===canonical(ticket),refused);
    return Object.freeze({
      admissionDeadline,request:a.requestId,account:c.account,owner:c.owner,epoch:a.epoch,
      review:c.reviewId,revision:c.directionRevision,statementDigest,
      policyHash:next.policyHash,parentPolicyId:c.policyId,parentHash:c.predecessor,
      projectionId:next.id,projectionMs:next.approvedAt.getTime(),issuedAt:p.issuedAt,
      custodyExpires:slotExpiry,custody:p.custodyId,session:p.sessionDigest,sessionExpires:p.ownerSessionExpires,
      release:a.sha,issuerSource:p.issuerSource,
    });
  }finally{
    if(!clean)await db.query("ROLLBACK").catch(()=>undefined);
    db.release(!clean);
  }
}
