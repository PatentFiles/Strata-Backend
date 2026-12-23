import type { Pool } from 'pg';
import type { SavedStakeReviewPort } from './savedStakeReviewTransaction';
import { authenticatedArmSession } from '../lib/strata/supabaseAuth';
import { isAccount, isDigest, isUser } from '../lib/strata/directRoundingReviewEvidence';

type Connection = Awaited<ReturnType<SavedStakeReviewPort['checkout']>>;
type Scope = Parameters<Connection['verifiedFor']>[0];
type Contract = Readonly<{
  login: string; writer: string; gate: string; gateHash: string;
  terms: string; seals: string; immutabilityHash: string;
}>;
declare const __STRATA_OFFLINE_SAVE_PROOF__: boolean;
declare const __STRATA_SAVED_TERMS_FIXTURE_CONTRACT__: Contract;

// No reviewed managed gate, role or pin is installed. Configuration, variables
// and a client-supplied digest cannot activate one. Fixture builds test the
// exact state machine on local Unix sessions only.
const managedContract = (): Contract | null => null;
const refuse = (): never => { throw Error('saved_review_database_unavailable'); };
const signature = '(uuid,text,bigint,text,bigint,uuid,text,text,text,jsonb,text)';
const catalog = `WITH
 principals AS (SELECT * FROM pg_roles WHERE rolname IN ($1,$2) AND NOT
  (rolsuper OR rolinherit OR rolbypassrls OR rolreplication OR rolcreatedb OR rolcreaterole)),
 login AS (SELECT oid FROM principals WHERE rolname=$1 AND rolcanlogin),
 writer AS (SELECT oid FROM principals WHERE rolname=$2 AND NOT rolcanlogin),
 gate AS (SELECT p.* FROM pg_proc p JOIN pg_language l ON p.prolang=l.oid
  WHERE p.oid=to_regprocedure($3) AND l.lanname='plpgsql' AND p.prosecdef
  AND p.prokind='f' AND p.provolatile='v' AND NOT p.proretset AND p.proargmodes IS NULL
  AND p.prorettype='jsonb'::regtype AND p.pronargdefaults=0 AND NOT p.proisstrict
  AND p.proargnames=ARRAY['p_owner','p_account','p_revision','p_session','p_end_ms',
    'p_custody','p_sha','p_tree','p_backend','p_binding','p_confirm']::text[]
  AND p.proconfig=ARRAY['search_path=pg_catalog','row_security=on']
  AND encode(sha256(convert_to(p.prosrc,'UTF8')),'hex')=$4),
 evidence AS (SELECT c.* FROM pg_class c WHERE c.oid IN ((SELECT a.oid FROM pg_class a JOIN pg_namespace n ON a.relnamespace=n.oid WHERE n.nspname||'.'||a.relname=$5),to_regclass($6))
  AND c.relkind='r' AND c.relpersistence='p' AND c.relrowsecurity AND c.relforcerowsecurity
  AND EXISTS(SELECT FROM pg_constraint k WHERE k.conrelid=c.oid AND k.contype='c'
    AND k.convalidated AND pg_get_expr(k.conbin,k.conrelid)='(execution_authority IS FALSE)')
  AND EXISTS(SELECT FROM pg_constraint k JOIN pg_attribute a ON a.attrelid=c.oid AND a.attname='nonce'
    WHERE k.conrelid=c.oid AND k.contype='p' AND k.convalidated AND NOT k.condeferrable
      AND k.conkey=ARRAY[a.attnum] AND a.atttypid='uuid'::regtype)
  AND EXISTS(SELECT FROM pg_trigger t JOIN pg_proc p ON p.oid=t.tgfoid
    WHERE t.tgrelid=c.oid AND t.tgenabled IN ('O','A') AND NOT t.tgisinternal AND t.tgtype=58
      AND t.tgqual IS NULL AND NOT p.prosecdef AND p.prorettype='trigger'::regtype
      AND p.proconfig=ARRAY['search_path=pg_catalog'] AND p.pronargs=0
      AND p.prolang=(SELECT oid FROM pg_language WHERE lanname='plpgsql')
      AND encode(sha256(convert_to(p.prosrc,'UTF8')),'hex')=$7))
 SELECT session_user=current_user AND session_user=$1 AND current_database()='postgres'
  AND current_setting('session_replication_role')='origin'
  AND current_setting('transaction_isolation')='serializable'
  AND current_setting('transaction_read_only')='off'
  AND current_setting('row_security')='on' AND current_setting('search_path')='pg_catalog'
  AND CASE WHEN $8::boolean THEN inet_server_addr() IS NULL AND inet_client_addr() IS NULL
    AND current_setting('listen_addresses')='' AND current_setting('server_version_num')::int/10000=17
    ELSE inet_server_port()=5432 AND inet_server_addr() IS NOT NULL
      AND EXISTS(SELECT FROM pg_stat_ssl WHERE pid=pg_backend_pid() AND ssl AND version IN ('TLSv1.2','TLSv1.3')) END
  AND f.proowner=w.oid AND has_function_privilege(u.oid,f.oid,'EXECUTE')
  AND has_schema_privilege(u.oid,f.pronamespace,'USAGE')
  AND NOT EXISTS(SELECT FROM aclexplode(coalesce(f.proacl,acldefault('f',f.proowner))) a
    WHERE a.grantee NOT IN (w.oid,u.oid) OR (a.grantee=u.oid AND a.is_grantable))
  AND NOT EXISTS(SELECT FROM pg_auth_members WHERE member IN (u.oid,w.oid) OR roleid IN (u.oid,w.oid))
  AND NOT has_database_privilege(u.oid,current_database(),'CREATE')
  AND NOT has_database_privilege(w.oid,current_database(),'CREATE')
  AND NOT EXISTS(SELECT FROM pg_namespace n WHERE n.nspname !~ '^pg_' AND
    (has_schema_privilege(u.oid,n.oid,'CREATE') OR has_schema_privilege(w.oid,n.oid,'CREATE')))
  AND NOT EXISTS(SELECT FROM pg_class t JOIN pg_namespace n ON n.oid=t.relnamespace
    WHERE n.nspname !~ '^pg_' AND n.nspname<>'information_schema' AND
    (t.relowner=u.oid OR (t.relkind IN ('r','p','v','m','f') AND
     (has_any_column_privilege(u.oid,t.oid,'SELECT,INSERT,UPDATE,REFERENCES') OR
      has_table_privilege(u.oid,t.oid,'DELETE,TRUNCATE,TRIGGER'))) OR
     (t.relkind='S' AND has_sequence_privilege(u.oid,t.oid,'SELECT,UPDATE,USAGE'))))
  AND NOT EXISTS(SELECT FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
    WHERE n.nspname !~ '^pg_' AND n.nspname<>'information_schema' AND p.oid<>f.oid
    AND (p.proowner IN (u.oid,w.oid) OR (has_schema_privilege(u.oid,n.oid,'USAGE')
      AND has_function_privilege(u.oid,p.oid,'EXECUTE'))))
  AND (SELECT count(*)=2 FROM evidence)
  AND NOT EXISTS(SELECT FROM evidence t WHERE t.relowner IN (u.oid,w.oid)
    OR NOT has_table_privilege(w.oid,t.oid,'SELECT')
    OR has_any_column_privilege(w.oid,t.oid,'UPDATE,REFERENCES')
    OR has_table_privilege(w.oid,t.oid,'DELETE,TRUNCATE,TRIGGER')
    OR has_any_column_privilege(w.oid,t.oid,'INSERT')<>(t.oid=to_regclass($6))
    OR EXISTS(SELECT FROM pg_policy p WHERE p.polrelid=t.oid AND
      (0::oid=ANY(p.polroles) OR u.oid=ANY(p.polroles) OR p.polcmd NOT IN ('a','r'))))
  AND EXISTS(SELECT FROM pg_constraint k WHERE k.contype='f' AND k.convalidated
     AND k.conrelid=to_regclass($6) AND k.confrelid=(SELECT a.oid FROM pg_class a JOIN pg_namespace n ON a.relnamespace=n.oid WHERE n.nspname||'.'||a.relname=$5)
     AND k.conkey=ARRAY[(SELECT attnum FROM pg_attribute WHERE attrelid=to_regclass($6) AND attname='nonce')]
     AND k.confkey=ARRAY[(SELECT attnum FROM pg_attribute WHERE attrelid=(SELECT a.oid FROM pg_class a JOIN pg_namespace n ON a.relnamespace=n.oid WHERE n.nspname||'.'||a.relname=$5) AND attname='nonce')])
  AS ok,pg_backend_pid() AS pid,pg_current_xact_id()::text AS xid
 FROM login u CROSS JOIN writer w CROSS JOIN gate f`;

const begin = ['BEGIN ISOLATION LEVEL SERIALIZABLE','SET LOCAL search_path=pg_catalog',
  'SET LOCAL row_security=on',"SET LOCAL lock_timeout='800ms'","SET LOCAL statement_timeout='2000ms'"];
const offline = () => typeof __STRATA_OFFLINE_SAVE_PROOF__ !== 'undefined' &&
  __STRATA_OFFLINE_SAVE_PROOF__ === true && typeof __STRATA_SAVED_TERMS_FIXTURE_CONTRACT__ !== 'undefined' &&
  process.env.NODE_ENV === 'test' && process.env.STRATA_OFFLINE_ORDERS_DISABLED === 'true' &&
  process.env.LIVE_EXECUTION_ENABLED === 'false' && process.env.V13_PRODUCTION_EXECUTION_ENABLED === 'false' &&
  !process.env.RAILWAY_PROJECT_ID && !process.env.RAILWAY_SERVICE_ID && !process.env.DATABASE_URL;

// A private service must separately supply its dedicated pool and verified release.
// A reviewed, server-pinned function must reconstruct scope under row locks and
// enforce physical uniqueness. This adapter alone is never a permission.
export function savedStakePostgresPort(
  pool: Pool, scope: Scope, action: 'preview'|'confirm',
): SavedStakeReviewPort {
  const local = offline();
  const reviewed = local ? __STRATA_SAVED_TERMS_FIXTURE_CONTRACT__ : managedContract();
  if (!reviewed || !isDigest(reviewed.gateHash) || !isDigest(reviewed.immutabilityHash) ||
      !/^[a-z_][a-z_0-9]*\.[a-z_][a-z_0-9]*$/.test(reviewed.gate) ||
      (action !== 'preview' && action !== 'confirm')) return refuse();
  const pin = Object.freeze({...reviewed});
  const sealed = JSON.stringify(scope);
  const service = JSON.stringify(scope.binding);
  const cfg = pool.options;
  const allowed = () => {
    if (JSON.stringify(scope) !== sealed || offline() !== local || cfg.user !== pin.login ||
        cfg.database !== 'postgres' || cfg.connectionString || cfg.max !== 1 ||
        scope.binding.mode !== 'OWNER_ONLY') return false;
    if (local) return /^\/private\/tmp\/flex611\.[a-zA-Z0-9]{8}$/.test(cfg.host ?? '') &&
      scope.binding.authIssuer === 'https://synthetic.invalid/auth/v1';
    const ssl = cfg.ssl;
    return /^https:\/\/[a-z0-9]{20}\.supabase\.co\/auth\/v1$/.test(scope.binding.authIssuer) &&
      cfg.host === 'db.'+new URL(scope.binding.authIssuer).hostname && cfg.port === 5432 &&
      !!ssl && typeof ssl === 'object' && ssl.rejectUnauthorized === true && ssl.servername === cfg.host &&
      !ssl.checkServerIdentity && process.env.NODE_TLS_REJECT_UNAUTHORIZED !== '0' &&
      process.env.RAILWAY_GIT_COMMIT_SHA === scope.binding.issuerRevision &&
      process.env.RAILWAY_GIT_BRANCH === 'main';
  };
  if (!allowed()) return refuse();
  const factsSql = 'SELECT '+pin.gate+'($1::uuid,$2::text,$3::bigint,$4::text,$5::bigint,$6::uuid,'+
    '$7::text,$8::text,$9::text,$10::jsonb,$11::text) AS fact';
  return {
    async checkout(){
      if (!allowed()) return refuse();
      const db = await pool.connect();
      let step=0, released=false, busy=false, started=false, committed=false;
      let original:string|undefined, stopAt=0;
      let active:Readonly<{owner:string;digest:string;expires:number}>|undefined;
      const live=()=>{
        if (!active || !allowed() || Date.now()>=stopAt) return false;
        const session=authenticatedArmSession(active.owner);
        return session.digest===active.digest && session.expires===active.expires;
      };
      const once = async <T>(op:()=>Promise<T>) => {
        if (released || busy) return refuse();
        busy=true;
        try { return await op(); }
        catch(error) {step=-1;throw error;}
        finally {busy=false;}
      };
      return {
        control:statement=>once(async()=>{
          if (statement==='ROLLBACK') {
            if (!started || committed) return refuse();
            const ack=await db.query('ROLLBACK'); started=false; step=10;
            return ack.command;
          }
          if (!allowed()) return refuse();
          if (statement==='COMMIT') {
            if (step!==8 || action!=='confirm' || !live()) return refuse();
            committed=true;
            const ack=await db.query('COMMIT');
            if (ack.command!=='COMMIT') return refuse();
            started=false;step=10;
            return ack.command;
          }
          if (step<0 || step>=begin.length || statement!==begin[step]) return refuse();
          const ack=await db.query(statement);
          started=true;step++;
          return ack.command;
        }),
        verifiedFor:given=>once(async()=>{
          if ((step!==5 && step!==7) || !allowed() || JSON.stringify(given)!==sealed ||
              (step===7 && !live())) return refuse();
          const r=await db.query(catalog,[pin.login,pin.writer,pin.gate+signature,pin.gateHash,
            pin.terms,pin.seals,pin.immutabilityHash,local]);
          const q=r.rows[0];
          if (r.rows.length!==1 || q?.ok!==true || !Number.isInteger(q.pid) ||
              typeof q.xid!=='string' || !/^[1-9][0-9]*$/.test(q.xid)) return refuse();
          const id=q.pid+':'+q.xid;
          if (step===5) original=id;
          else if (original!==id || !live()) return refuse();
          step++;
          return true;
        }),
        lockedFacts:values=>once(async()=>{
          if (!allowed() || step!==6 || values.length!==11) return refuse();
          const [owner,account,revision,digest,expires,slot,sha,tree,backend,binding,confirm]=values;
          if (!isUser(owner) || !isAccount(account) || typeof revision!=='number' ||
              !Number.isSafeInteger(revision) || revision<2 || revision>2147483646 ||
              !isDigest(digest) || typeof expires!=='number' || !Number.isSafeInteger(expires) ||
              slot!==scope.custodyId || sha!==scope.binding.issuerRevision || tree!==scope.tree ||
              backend!==scope.backendDigest || binding!==service ||
              (action==='confirm'?!isDigest(confirm):confirm!==null)) return refuse();
          active={owner,digest,expires};stopAt=expires;
          if (!live()) return refuse();
          const r=await db.query(factsSql,[...values]);
          const fact=r.rows[0]?.fact;
          if (r.rows.length!==1 || !fact || fact.recorded!==(action==='confirm') ||
              fact.execution_authority!==false || fact.revision!==revision ||
              !isDigest(fact.digest) || (confirm!==null && fact.digest!==confirm) ||
              !Number.isSafeInteger(fact.deadline) || fact.deadline>expires) return refuse();
          stopAt=fact.deadline;
          if (!live()) return refuse();
          step++;
          return [fact];
        }),
        release(discard){
          if (!released) {
            released=true;
            db.release(discard || busy || started || step!==10);
          }
        },
      };
    },
  };
}
