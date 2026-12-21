/**
 * Entry point for a separate, digest-pinned private reader process only.
 * Do not import from ordinary HTTP, Railway shared worker, or release scripts.
 */
import {pathToFileURL} from 'node:url';
import type {Pool} from 'pg';
import type {JWTVerifyGetKey} from 'jose';
import {bindReaderOwnerAuthorization} from './ownerGrantBinding';
import {configuredPurposeLockedProvider} from './providerOnePostBootstrap';
import {startPrivateReaderService} from './privateReaderService.mjs';

const SHA=/^[a-f0-9]{40}$/, HEX=/^[a-f0-9]{64}$/;
const absent='market_reader_private_composition_unavailable';
const mode='private-market-reader-hosted-v1';
type Target={
 ticker:string;exchangeIndex:number;openMs:number;closeMs:number;strike:number;
 side:'YES'|'NO';limitTicks:number;contracts:number;
};
type ReaderPorts={
  releaseSha:string;
  expectedDbRole:string;
  providerIssuerBinding:string;
  supabaseUrl:string;
  jwks:JWTVerifyGetKey;
  pool:Pool;
  socketPath:string;
  brokerDirectory:string;
  signerDirectory:string;
  stateIntegrityKey:Buffer;
  encryptedVolumeMasterKey:Buffer;
  // Custody review pins independently authenticated provisioning scope, account,
  // exact originating service/release and intended purpose, not variable presence.
  verifyBoundProvisionerPreflight:(binding:string,releaseSha:string,signal:AbortSignal)=>Promise<unknown>;
  authorizeProviderOwnerIntent:(request:Readonly<Record<string,unknown>>,signal:AbortSignal)=>Promise<unknown>;
  checkPersistedProviderIntent:(approval:unknown,pins:unknown,signal:AbortSignal)=>Promise<boolean>;
  readIndependentlyReviewedAssociation:(request:unknown,signal:AbortSignal)=>Promise<unknown>;
  isPrivateOwnerScopeCurrent:(scope:unknown)=>boolean;
  resolveTrustedExactTarget:(ticker:string,exchangeIndex:number)=>Target|null;
};

export function hostedConfigAllowed(env:NodeJS.ProcessEnv) {
  return env.STRATA_HOSTED_MARKET_READER_MODE===mode&&
    env.STRATA_READER_PRIVATE_SERVICE==='isolated-reader'&&
    env.LIVE_EXECUTION_ENABLED==='false'&&
    env.V13_PRODUCTION_EXECUTION_ENABLED==='false'&&
    env.FORWARD_TEST_PRODUCTION_WORKER_ENABLED==='false';
}

export async function verifyNarrowConnection(pool:Pool,expected:string) {
  // Missing or powerful roles must never reach credentials or provider I/O.
  const rows=(await pool.query(`SELECT current_user AS me, session_user AS authenticated,
      r.rolsuper,r.rolbypassrls,r.rolcreaterole,r.rolcreatedb,
      NOT EXISTS(SELECT 1 FROM pg_auth_members m WHERE m.member=r.oid) AS no_memberships,
      NOT EXISTS(SELECT 1 FROM pg_class c WHERE c.relowner=r.oid AND c.relname IN
        ('strata_reader_enrollment_grants_v1','strata_reader_probe_grants_v1','strata_reader_provider_one_post_v1'))
        AS does_not_own_tables,
      (SELECT count(*)::int FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
       WHERE n.nspname='private' AND c.relrowsecurity AND c.relforcerowsecurity AND
       c.relname IN ('strata_reader_enrollment_grants_v1','strata_reader_probe_grants_v1','strata_reader_provider_one_post_v1'))
        AS protected_tables,
      NOT EXISTS (SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
        WHERE n.nspname='private' AND c.relname IN
          ('strata_reader_enrollment_grants_v1','strata_reader_probe_grants_v1','strata_reader_provider_one_post_v1')
        AND (pg_catalog.has_table_privilege(c.oid,'SELECT,INSERT,UPDATE,DELETE')
          OR pg_catalog.has_any_column_privilege(c.oid,'SELECT,INSERT,UPDATE'))) AS no_direct_grant_access,
      NOT pg_catalog.has_any_column_privilege('public.v13_production_account','UPDATE') AS no_account_write,
      NOT pg_catalog.has_any_column_privilege('private.kalshi_connection_credentials','SELECT,UPDATE,INSERT') AS no_credential_access,
      (SELECT count(*)::int FROM pg_proc f JOIN pg_namespace n ON n.oid=f.pronamespace
        WHERE n.nspname='private' AND f.prosecdef AND
        f.oid IN (
          'private.consume_reader_probe_guard_v1(text,uuid,text,text,text,timestamptz)'::regprocedure,
          'private.consume_reader_enrollment_guard_v1(text,uuid,text,text,text,timestamptz)'::regprocedure,
          'private.read_reader_reconciliation_guard_v1(text,uuid,text,text,text,text,timestamptz)'::regprocedure,
          'private.read_reader_provider_post_guard_v1(text,text,text,text,integer)'::regprocedure,
          'private.consume_reader_provider_post_guard_v1(text,uuid,text,text,text,text,integer,integer,text,text,text,timestamptz,timestamptz)'::regprocedure)
        AND pg_catalog.has_function_privilege(f.oid,'EXECUTE')) AS approved_gates
    FROM pg_roles r WHERE r.rolname=current_user`)).rows;
  const r=rows[0];
  return rows.length===1&&r.me===expected&&r.authenticated===expected&&r.rolsuper===false&&
    r.rolbypassrls===false&&r.rolcreaterole===false&&r.rolcreatedb===false&&
    r.no_memberships===true&&r.does_not_own_tables===true&&r.protected_tables===3&&
    r.no_direct_grant_access===true&&r.no_account_write===true&&r.no_credential_access===true&&r.approved_gates===5;
}

export async function startHostedReader(env:NodeJS.ProcessEnv,ports?:ReaderPorts) {
  if(!hostedConfigAllowed(env)||!ports)return {ok:false,reason:absent} as const;
  if(!SHA.test(ports.releaseSha)||!HEX.test(ports.providerIssuerBinding)||
      ports.expectedDbRole!=='strata_private_market_reader_runtime_v1'||
      !ports.supabaseUrl.startsWith('https://')||typeof ports.jwks!=='function'||
      typeof ports.verifyBoundProvisionerPreflight!=='function'||
      typeof ports.authorizeProviderOwnerIntent!=='function'||
      typeof ports.checkPersistedProviderIntent!=='function'||
      typeof ports.readIndependentlyReviewedAssociation!=='function'||
      typeof ports.isPrivateOwnerScopeCurrent!=='function'||typeof ports.resolveTrustedExactTarget!=='function')
    return {ok:false,reason:absent} as const;
  try{
    if(!await verifyNarrowConnection(ports.pool,ports.expectedDbRole))
      return {ok:false,reason:'market_reader_restricted_db_role_required'} as const;
    const checked=await ports.verifyBoundProvisionerPreflight(ports.providerIssuerBinding,ports.releaseSha,AbortSignal.timeout(2000));
    if(checked!==true)return {ok:false,reason:'market_reader_provider_scope_preflight_required'} as const;
    // Only the independent provider/custody preflight can justify reading sealed
    // provisioner variables, and only this private composition can read them.
    const createExactReadKey=configuredPurposeLockedProvider({env,db:ports.pool,releaseSha:ports.releaseSha,
      issuerBinding:ports.providerIssuerBinding});
    if(!createExactReadKey)return {ok:false,reason:'market_reader_provisioner_not_configured'} as const;
    const owner=bindReaderOwnerAuthorization({pool:ports.pool,keys:ports.jwks,
      supabaseUrl:ports.supabaseUrl,buildSha:ports.releaseSha,issuerBinding:ports.providerIssuerBinding});
    const service=await startPrivateReaderService({mode:'private-reader-orders-disabled',socketPath:ports.socketPath,
      timeLimitMs:1500,...owner,
      approveProviderEnrollment:ports.authorizeProviderOwnerIntent,
      resolveExactTarget:ports.resolveTrustedExactTarget,
      // No fixture software/widget is injectable through environment. No transport
      // override: the stock fixed HTTPS and exact Node24 WSS origin are used.
      brokerConfig:{profile:'private-market-reader-orders-disabled',brokerDirectory:ports.brokerDirectory,
        signerDirectory:ports.signerDirectory,integrityKey:ports.stateIntegrityKey,volumeMasterKey:ports.encryptedVolumeMasterKey,
        timeoutMs:1400,isOwnerScopeCurrent:ports.isPrivateOwnerScopeCurrent,
        enrollment:{checkExactOwnerIntent:ports.checkPersistedProviderIntent,createExactReadKey,
          readIndependentlyReviewedAssociation:ports.readIndependentlyReviewedAssociation}},
    });
    if(!service)return {ok:false,reason:absent} as const;
    return {ok:true,close:service.close} as const;
  }catch{
    // No secrets, raw role reports, environment, provider response or authorization/log payloads.
    return {ok:false,reason:absent} as const;
  }
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  // Production provisioning wiring cannot be nominated by env/source URLs.
  // An approved dedicated host module must provide all typed private ports.
  void startHostedReader(process.env).then(out=>{
    if(!out.ok){process.stdout.write('market reader: disabled (private composition unavailable)\n');return}
    throw Error(absent);
  });
}
