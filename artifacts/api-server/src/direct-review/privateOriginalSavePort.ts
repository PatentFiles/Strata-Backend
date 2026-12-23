// Private original-SAVE port only. No runtime registration, fallback or grant.
// This port requires a separate restricted submitter and a reviewed release
// witness that neither the submitter nor the sealer is allowed to populate.
import type { privateSavedStakeAction } from "./privateSavedStakeAction";
import type { OriginalSaveCapture } from "../lib/strata/ownerStakePolicyAmendment";
import { amendOwnedStakePolicy, OWNER_STAKE_POLICY_CONFIRM } from "../lib/strata/ownerStakePolicyAmendment";
import { authenticatedArmSession } from "../lib/strata/supabaseAuth";
import { isDigest, isUser, isAccount } from "../lib/strata/directRoundingReviewEvidence";
import { BUILD_PROVENANCE } from "../lib/buildProvenance";
import { deployedGitSha } from "../lib/strata/deployedGitSha";
import { digest } from "../lib/v13-production/types";
import { approvedFromRow } from "../lib/strata/approvedPolicyRow";
import { computeV13LiveMoneyPolicyHash } from "../lib/v13MoneyPolicyCodec";

type Scope=Parameters<typeof privateSavedStakeAction>[0];
type SavePort=Extract<Parameters<typeof privateSavedStakeAction>[2], {action:"save"}>;
type Tx=Parameters<OriginalSaveCapture["before"]>[0];
const refuse=():never=>{throw Error("private_save_scope_unverified")};
const source="bce32868ea016217690d142cc0bf7a712c8d23fef61b7c997af48ebb882a2fc9";
const guard=`SELECT pg_backend_pid() AS pid,pg_current_xact_id()::text AS xid,
  session_user=current_user AND u.rolname=session_user AND u.rolcanlogin AND NOT w.rolcanlogin
  AND NOT (u.rolsuper OR u.rolcreaterole OR u.rolcreatedb OR u.rolinherit OR u.rolbypassrls OR u.rolreplication
    OR w.rolsuper OR w.rolcreaterole OR w.rolcreatedb OR w.rolinherit OR w.rolbypassrls OR w.rolreplication)
  AND NOT EXISTS(SELECT FROM pg_auth_members WHERE member IN (u.oid,w.oid) OR roleid IN (u.oid,w.oid))
  AND current_setting('transaction_isolation')='serializable'
  AND current_setting('transaction_read_only')='off' AND current_setting('row_security')='on'
  AND current_setting('session_replication_role')='origin' AND current_setting('search_path')='pg_catalog'
  AND current_setting('server_version_num')::int/10000=17 AND current_database()='postgres'
  AND p.proowner=w.oid AND p.prosecdef AND NOT p.proretset AND p.prorettype='jsonb'::regtype
  AND p.proconfig=ARRAY['search_path=pg_catalog','row_security=on']
  AND p.prolang=(SELECT oid FROM pg_language WHERE lanname='plpgsql')
  AND encode(sha256(convert_to(p.prosrc,'UTF8')),'hex')=$1
  AND has_function_privilege(u.oid,p.oid,'EXECUTE')
  AND NOT EXISTS (SELECT FROM aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a
    WHERE a.grantee NOT IN (u.oid,w.oid) OR (a.grantee=u.oid AND a.is_grantable))
  AND (SELECT count(*)=3 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname||'.'||c.relname IN ('private.strata_owner_saved_terms_v1',
      'strata_saved_terms_capture.release_witness','private.strata_direct_review_custody_v1')
      AND c.relkind='r' AND c.relowner NOT IN (w.oid,u.oid) AND c.relrowsecurity
      AND NOT has_any_column_privilege(u.oid,c.oid,'SELECT,UPDATE,INSERT,REFERENCES')
      AND NOT has_table_privilege(u.oid,c.oid,'DELETE,TRUNCATE,TRIGGER'))
  AND NOT EXISTS (SELECT FROM pg_namespace n WHERE n.nspname !~ '^pg_' AND
    (has_schema_privilege(u.oid,n.oid,'CREATE') OR has_schema_privilege(w.oid,n.oid,'CREATE')))
  AND NOT EXISTS (SELECT FROM pg_proc f JOIN pg_namespace ns ON ns.oid=f.pronamespace
    WHERE ns.nspname !~ '^pg_' AND ns.nspname<>'information_schema' AND p.oid<>f.oid
    AND (f.proowner IN (u.oid,w.oid) OR (has_schema_privilege(u.oid,ns.oid,'USAGE')
      AND has_function_privilege(u.oid,f.oid,'EXECUTE'))))
  AS verified FROM pg_roles u CROSS JOIN pg_roles w CROSS JOIN pg_proc p
 WHERE u.rolname='strata_saved_terms_submit_v1' AND w.rolname='strata_saved_terms_writer_v1'
  AND p.oid=to_regprocedure('strata_saved_terms_capture.capture(text,uuid,integer,bigint,text,text,text,text,text,text,text,text,text,text,bigint,jsonb,uuid,jsonb)')`;

// No default connection. A reviewed private host must independently verify the
// dedicated transport and release. No client-supplied connection, grant or build.
export function privateOriginalSavePort(scope: Scope, db: Parameters<typeof amendOwnedStakePolicy>[0]): SavePort {
  const pinned=JSON.stringify(scope);
  const issuer=scope.binding.authIssuer;
  const verifyRelease=()=>{
    const b=BUILD_PROVENANCE;
    if(!b || b.executionAuthority!=="NONE" || b.provenance!=="git-at-build" || b.dirty!==false ||
      !isUser(scope.custodyId) || scope.binding.mode!=="OWNER_ONLY" ||
      !/^https:\/\/[a-z0-9.-]+\/auth\/v1$/.test(issuer) ||
      !isDigest(scope.binding.issuerSourceDigest) || scope.binding.issuerRevision!==deployedGitSha() ||
      !/^[a-f0-9]{40}$/.test(scope.binding.issuerRevision) || scope.binding.issuerRevision!==b.revision ||
      !/^[a-f0-9]{40}$/.test(scope.tree) || scope.tree!==b.tree || !isDigest(scope.backendDigest) ||
      scope.backendDigest!==b.sourceSha256 || scope.backendDigest===scope.binding.issuerSourceDigest || JSON.stringify(scope)!==pinned) return refuse();
  };
  verifyRelease();
  return Object.freeze({action:"save",save:async(owner:string,input:Parameters<SavePort["save"]>[1])=>{
    const session=authenticatedArmSession(owner);
    const {accountId,cents,expectedRevision,presetId,presetRevision,capitalBudgetCents,confirmation}=input;
    if(!isAccount(accountId)||!isUser(owner)||confirmation!==OWNER_STAKE_POLICY_CONFIRM ||
       presetId!=="strata-cash-all-in-allocation-100pct-v1" || presetRevision!==1 ||
       !Number.isSafeInteger(cents)||cents<500||cents>4500||cents!==capitalBudgetCents||
       !Number.isSafeInteger(expectedRevision)||expectedRevision<1||expectedRevision>2147483645)return refuse();
    let original:string|undefined, until=session.expires;
    const current=()=>{
      verifyRelease();
      const live=authenticatedArmSession(owner);
      if(session.digest!==live.digest||session.expires!==live.expires||Date.now()>=until)return refuse();
    };
    const verify=async(tx:Tx)=>{
      current();
      const r=await tx.query(guard,[source]), row=r.rows[0];
      if(r.rows.length!==1||row?.verified!==true||!Number.isSafeInteger(row.pid)||
         typeof row.xid!=="string"||!/^[1-9][0-9]*$/.test(row.xid))return refuse();
      const id=JSON.stringify([row.pid,row.xid]);
      if(original!==undefined&&id!==original)return refuse();
      original=id;current();
    };
    const proof:OriginalSaveCapture={
      async before(tx){
        current();
        await tx.query("SET LOCAL search_path=pg_catalog");
        await tx.query("SET LOCAL row_security=on");
        await verify(tx);
      },
      async append(tx,policy,hash,revision,auditId,auditDigest,audit){
        current();
        if(!original||revision!==expectedRevision+1||!isDigest(hash)||!isUser(auditId)||
           digest(audit)!==auditDigest)return refuse();
        const record=await tx.query(`SELECT strata_saved_terms_capture.capture(
          $1::text,$2::uuid,$3::integer,$4::bigint,$5::text,$6::text,$7::text,$8::text,$9::text,
          $10::text,$11::text,$12::text,$13::text,$14::text,$15::bigint,$16::jsonb,$17::uuid,$18::jsonb) AS proof`,
          [accountId,owner,cents,revision,presetId,policy,hash,auditId,auditDigest,scope.binding.issuerRevision,
           issuer,scope.tree,scope.backendDigest,session.digest,session.expires,JSON.stringify(audit),
           scope.custodyId,JSON.stringify(scope.binding)]);
        const fact=record.rows[0]?.proof as Record<string,unknown>|null;
        if(record.rows.length!==1||fact?.matched!==true||fact.execution_authority!==false||
          !isUser(fact.nonce)||typeof fact.deadline!=="number"||!Number.isSafeInteger(fact.deadline)||
          fact.deadline>session.expires)return refuse();
        until=fact.deadline;
        const saved=await tx.query("SELECT * FROM public.v13_live_money_policy WHERE execution_account_id=$1 AND id=$2 AND policy_hash=$3 AND state='APPROVED'",[accountId,policy,hash]);
        const p=saved.rows.length===1?approvedFromRow(saved.rows[0]!):null;
        if(!p||computeV13LiveMoneyPolicyHash(p)!==hash)return refuse();
        await verify(tx);
      },
      current,
    };
    current();
    return amendOwnedStakePolicy(db,owner,accountId,cents,expectedRevision,confirmation,
      {presetId,presetRevision,capitalBudgetCents},proof);
  }});
}
