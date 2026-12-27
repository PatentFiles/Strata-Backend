// Run a single listener on the same project's direct endpoint. The main API
// keeps its own pooled URL. No environment mutation, new role, or fallback.
import type {PoolConfig} from 'pg';

export function stoppedSignerConnection(env:NodeJS.ProcessEnv):PoolConfig{
  const refuse=()=>{throw Error('stopped_signer_connection_unavailable')};
  try{
    const host='db.wqsmfbzfbiilhtzpqbrb.supabase.co';
    const user='strata_api_login_20261125';
    const ca=env.STRATA_DATABASE_CA_CERT;
    if(!ca||!ca.includes('-----BEGIN CERTIFICATE-----')||ca.length>131072||
       env.NODE_TLS_REJECT_UNAUTHORIZED==='0'||!env.DATABASE_URL)return refuse();
    const u=new URL(env.DATABASE_URL);
    if(!['postgresql:','postgres:'].includes(u.protocol)||u.pathname!=='/postgres'||u.hash||!u.password||
       !u.hostname.endsWith('.pooler.supabase.com')||u.username!==user+'.wqsmfbzfbiilhtzpqbrb'||
       !['','5432','6543'].includes(u.port)||
       [...u.searchParams.keys()].some(k=>!['sslmode','pgbouncer','connection_limit','pool_timeout','application_name'].includes(k))
       ||u.searchParams.getAll('sslmode').some(k=>!['require','verify-ca','verify-full','prefer'].includes(k)))
      return refuse();
    return {host,user,database:'postgres',port:5432,password:decodeURIComponent(u.password),
      ssl:{ca,servername:host,rejectUnauthorized:true},max:1,application_name:'strata-stopped-signer',
      options:'-c search_path=pg_catalog',connectionTimeoutMillis:5000,idleTimeoutMillis:5000};
  }catch{return refuse()}
}
