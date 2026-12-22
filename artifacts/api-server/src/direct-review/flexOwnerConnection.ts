import type { Pool, PoolClient, PoolConfig } from 'pg';
import type { IssuerScope } from './config';

const noAuthority=Object.freeze({permissionRecorded:false,workerStarted:false,ordersSubmitted:false,executionAuthority:'NONE'} as const);
const RUN_LOGIN='strata_direct_flex_run_service';
const RUN_WRITER='strata_champion_flex_run_issuer';
const GATE='private.strata_flex_owner_run_issue_v3(uuid,uuid,text,bigint,text,jsonb)';
// Digest of the exact separately reviewed issuing function. A different SQL body
// requires its own review and release; never take this comparison from env.
const GATE_BODY_SHA256='7c64f246bb37146eaa7a83e572837bc5ffaece29c9261a49d3f3c7d5067b1110';
const COMMON_TRIGGER_A='public.strata_direct_source_immutable()';
const COMMON_TRIGGER_B='public.strata_intent_source_immutable()';
const HASH_A='5f9ea29c40b86a5cb7404282c676fb13ad9fa7135b988fec263609fa23c205f1';
const HASH_B='3f00e02b901ae360d1364886ea8cbf91d69eb235aaa171bcf54c21c7900969e1';

/** This opt-in is only a one-shot, read-only connection plan. It deliberately
 * never mounts the issuer route or grants a worker permission. */
export function planFlexOwnerConnection(env:NodeJS.ProcessEnv,mode:string|undefined,legacy:PoolConfig,scope:IssuerScope){
 const pin=env.STRATA_FLEX_OWNER_PREFLIGHT_SHA;
 const password=env.STRATA_FLEX_OWNER_ISSUER_DB_PASSWORD;
 if(pin===undefined&&password===undefined)return null;
 if(mode!=='--service-preflight'||!scope.runMode||typeof pin!=='string'||!/^[a-f0-9]{40}$/.test(pin)||
    pin!==scope.binding.issuerRevision||pin!==env.RAILWAY_GIT_COMMIT_SHA||env.RAILWAY_GIT_BRANCH!=='main'||
    !password?.trim()||password===legacy.password||legacy.user!=='strata_direct_review_service'||
    legacy.host!=='db.'+new URL(scope.binding.authIssuer).hostname||legacy.port!==5432||legacy.database!=='postgres'||
    !legacy.ssl||typeof legacy.ssl!=='object'||legacy.ssl.rejectUnauthorized!==true||
    legacy.ssl.servername!==legacy.host||legacy.connectionString||
    ['PGHOST','PGPORT','PGUSER','PGDATABASE','PGOPTIONS','PGPASSWORD','PGSERVICE','PGSERVICEFILE','PGSSLMODE',
    'DATABASE_URL','SUPABASE_SERVICE_ROLE_KEY','STRATA_FLEX_OWNER_ISSUER_ENABLED'].some(k=>env[k]!==undefined))
  throw Error('flex_owner_connection_configuration_refused');
 return {poolConfig:{host:legacy.host,port:5432,database:'postgres',user:RUN_LOGIN,password,max:1,
   ssl:{rejectUnauthorized:true,servername:legacy.host},application_name:'strata-flex-owner-readiness',
   options:'-c search_path=pg_catalog -c row_security=on',connectionTimeoutMillis:4000,
   idleTimeoutMillis:5000,statement_timeout:5000,query_timeout:6500} satisfies PoolConfig,revision:pin};
}

async function roleProof(c:PoolClient){
 const q=await c.query(`WITH login AS (
    SELECT oid FROM pg_catalog.pg_roles WHERE rolname=$1 AND rolcanlogin AND NOT
      (rolsuper OR rolcreaterole OR rolcreatedb OR rolreplication OR rolbypassrls OR rolinherit)
  ), writer AS (
    SELECT oid FROM pg_catalog.pg_roles WHERE rolname=$2 AND NOT (rolcanlogin OR rolsuper OR
      rolcreaterole OR rolcreatedb OR rolreplication OR rolbypassrls OR rolinherit)
  ), gate AS (
    SELECT f.oid,f.proowner,f.proconfig,f.proacl,f.prosrc FROM pg_catalog.pg_proc f
    JOIN pg_catalog.pg_language l ON l.oid=f.prolang AND l.lanname='plpgsql'
    WHERE f.oid=pg_catalog.to_regprocedure($3) AND f.prosecdef
      -- regprocedure identifies input types only. The reviewed body references
      -- all six names and the first two inputs have the same UUID type.
      AND f.proargnames=ARRAY['p_owner','p_request','p_session','p_expiry','p_release','p_binding']::text[]
      AND f.prokind='f' AND f.proargmodes IS NULL AND f.pronargdefaults=0
      AND NOT f.proretset AND f.provolatile='v'
      AND f.prorettype='pg_catalog.jsonb'::pg_catalog.regtype
  )
  SELECT session_user=$1 AND current_user=$1
   AND current_setting('transaction_isolation')='read committed'
   AND current_setting('transaction_read_only')='on'
   AND current_setting('search_path')='pg_catalog' AND current_setting('row_security')='on'
   AND current_setting('session_replication_role')='origin'
   AND EXISTS(SELECT 1 FROM login) AND EXISTS(SELECT 1 FROM writer)
   AND EXISTS(SELECT 1 FROM gate g,writer w,login l WHERE g.proowner=w.oid
     AND g.proconfig=ARRAY['search_path=pg_catalog','row_security=on']
     AND encode(sha256(convert_to(g.prosrc,'UTF8')),'hex')=$4
     AND has_schema_privilege(l.oid,'private','USAGE')
     AND has_schema_privilege(w.oid,'private','USAGE')
     AND has_schema_privilege(w.oid,'public','USAGE')
     AND has_function_privilege(l.oid,g.oid,'EXECUTE')
     AND NOT EXISTS(SELECT 1 FROM aclexplode(coalesce(g.proacl,acldefault('f',g.proowner))) a
       WHERE a.grantee NOT IN (l.oid,w.oid) OR (a.grantee=l.oid AND a.is_grantable)))
   AND NOT EXISTS(SELECT 1 FROM pg_catalog.pg_auth_members m,login l
      WHERE m.member=l.oid OR m.roleid=l.oid)
   AND NOT EXISTS(SELECT 1 FROM pg_catalog.pg_auth_members m,writer w
      WHERE m.member=w.oid OR m.roleid=w.oid)
   AND NOT EXISTS(SELECT 1 FROM login l WHERE has_database_privilege(l.oid,current_database(),'CREATE'))
   AND NOT EXISTS(SELECT 1 FROM login l,pg_catalog.pg_namespace n WHERE n.nspname NOT IN ('pg_catalog','information_schema')
     AND n.nspname !~ '^pg_' AND (n.nspowner=l.oid OR has_schema_privilege(l.oid,n.oid,'CREATE')))
   AND NOT EXISTS(SELECT 1 FROM login l,pg_catalog.pg_class r JOIN pg_catalog.pg_namespace n ON n.oid=r.relnamespace
     WHERE n.nspname NOT IN ('pg_catalog','information_schema') AND n.nspname !~ '^pg_'
      AND (r.relowner=l.oid OR (r.relkind IN ('r','p','v','m','f')
       AND (has_any_column_privilege(l.oid,r.oid,'SELECT,INSERT,UPDATE,REFERENCES') OR
        has_table_privilege(l.oid,r.oid,'DELETE,TRUNCATE,TRIGGER'))) OR
        (r.relkind='S' AND has_sequence_privilege(l.oid,r.oid,'USAGE,SELECT,UPDATE'))))
   AND NOT EXISTS(SELECT 1 FROM login l,pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid=p.pronamespace
     WHERE n.nspname NOT IN ('pg_catalog','information_schema') AND n.nspname !~ '^pg_'
      AND (p.proowner=l.oid OR (p.oid<>pg_catalog.to_regprocedure($3)
      AND has_schema_privilege(l.oid,n.oid,'USAGE') AND has_function_privilege(l.oid,p.oid,'EXECUTE')
      AND NOT (NOT p.prosecdef AND p.prokind='f' AND p.pronargs=0
        AND p.prorettype='pg_catalog.trigger'::pg_catalog.regtype
        AND ((p.oid=pg_catalog.to_regprocedure($5) AND encode(sha256(convert_to(p.prosrc,'UTF8')),'hex')=$6)
          OR (p.oid=pg_catalog.to_regprocedure($7) AND encode(sha256(convert_to(p.prosrc,'UTF8')),'hex')=$8))))))
  AS allowed`,[RUN_LOGIN,RUN_WRITER,GATE,GATE_BODY_SHA256,COMMON_TRIGGER_A,HASH_A,COMMON_TRIGGER_B,HASH_B]);
 return q.rows.length===1&&q.rows[0]?.allowed===true;
}

// The role probe only attests the login, ACL and reviewed function bytes.
// Inspect catalog metadata on the same read-only client, without invoking the
// function or reading any receipt. A future issuer needs its own contract.
type FlexRegistry = 'missing_or_partial' | 'inert' | 'unverified';
async function inspectRegistry(c:PoolClient):Promise<FlexRegistry>{
 const {rows}=await c.query(`WITH registry AS (
   SELECT t.oid,t.relname FROM pg_catalog.pg_class t
   JOIN pg_catalog.pg_namespace n ON n.oid=t.relnamespace
   WHERE n.nspname='private' AND t.relkind='r'
     AND t.relname IN ('strata_champion_flex_staged_receipt_v3','strata_champion_flex_transition_v3',
        'strata_champion_flex_ready_v3','strata_champion_flex_active_run_v3')
 )
 SELECT (SELECT count(*) FROM registry)=4 AS present,
   EXISTS(SELECT 1 FROM registry t JOIN pg_catalog.pg_constraint k ON k.conrelid=t.oid
     WHERE t.relname='strata_champion_flex_active_run_v3' AND k.contype='c'
       AND k.conname='flex_active_installed_inert' AND k.convalidated
       AND pg_catalog.pg_get_expr(k.conbin,k.conrelid)='(execution_authority IS FALSE)') AS inert;
`);
 if(rows.length!==1)return 'unverified';
 const row=rows[0];
 if(row?.present===false&&row.inert===false)return 'missing_or_partial';
 if(row?.present===true&&row.inert===true)return 'inert';
 return 'unverified';
}

export async function readFlexOwnerConnection(pool:Pool,revision:string){
 let c:PoolClient|undefined,destroy=false,roleVerified=false;
 let registry:FlexRegistry='unverified';
 try{
   c=await pool.connect();
   await c.query('BEGIN ISOLATION LEVEL READ COMMITTED READ ONLY');
   await c.query("SET LOCAL lock_timeout='2s'");
   await c.query("SET LOCAL statement_timeout='5s'");
   roleVerified=await roleProof(c);
   if(roleVerified)registry=await inspectRegistry(c);
 }catch{destroy=true;}
 finally{if(c){try{await c.query('ROLLBACK');}catch{destroy=true;}c.release(destroy);}}
 if(destroy){roleVerified=false;registry='unverified';}
 const reason=!roleVerified?'flex_isolated_gate_unverified':
   registry==='inert'?'flex_registry_inert':
   registry==='missing_or_partial'?'flex_registry_missing_or_partial':'flex_registry_unverified';
 return {ok:false,issuerReady:false,roleVerified,registry,reason,revision,...noAuthority};
}
