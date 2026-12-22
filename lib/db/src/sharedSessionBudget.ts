import type {Pool, PoolConfig} from 'pg';

// One shared Supavisor user/database/session-mode group. Side pools are
// counted separately so advisory writes never occupy a worker checkout.
const limits = {
  CHAMPION: {primary:3, writers:1},
  WARREN: {primary:2, writers:2}, // STRIKE and the independent frozen writer
  ROUTER: {primary:2, writers:0},
  CRYPTO: {primary:1, writers:0},
} as const;
export type Service = keyof typeof limits;
const services = Object.keys(limits) as Service[];
const capacity = 15;
const total = (s:Service) => limits[s].primary + limits[s].writers;
const reject = ():never => {throw Error('shared_session_inventory_unproven');};

// For the rollout controller, not a count inferred from a local pg.Pool.
// A preflight is a separate, mutually exclusive phase. It must be closed
// before starting one replacement. No credit for idle sessions.
export type Fleet = {replicas:Record<Service,number>, otherSessions:number,
  preflight:number, replacing:Service|null};
export function budgetPlan(f:Fleet){
  if(!f || !f.replicas || Object.keys(f.replicas).length!==services.length ||
     services.some(s=>f.replicas[s]!==1) || f.otherSessions!==0 ||
     ![0,1].includes(f.preflight) || (f.replacing!==null &&
       (!services.includes(f.replacing) || f.preflight!==0)))return reject();
  const steady = services.reduce((n,s)=>n+total(s),0);
  const required = steady + f.preflight + (f.replacing===null ? 0 : total(f.replacing));
  if(required>capacity)return reject();
  return {steady,required,remaining:capacity-required};
}

export function runtimeBudget(env:NodeJS.ProcessEnv, entry:string|undefined){
  const mode=env.STRATA_SHARED_SESSION_BUDGET;
  if(mode===undefined || mode==='off')return null;
  if(mode!=='serialized-v1' || !['false',undefined].includes(env.STRATA_TELEMETRY_HEARTBEAT_ENABLED))return reject();
  const role=env.STRATA_EXECUTION_RUNTIME_ROLE;
  const crypto=entry?.endsWith('/dist/cryptoMain.mjs');
  if(crypto ? role!==undefined : (!entry?.endsWith('/dist/index.mjs') ||
      (role!=='CHAMPION' && role!=='WARREN' && role!=='ROUTER')))return reject();
  const service = crypto ? 'CRYPTO' : role as Service;
  const id=env.RAILWAY_REPLICA_ID;
  if(!id || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(id))return reject();
  return {service,replica:id.slice(0,8),...limits[service]};
}

export function sharedRuntimeConfig(base:PoolConfig, env:NodeJS.ProcessEnv, entry:string|undefined):PoolConfig{
  const b=runtimeBudget(env,entry);
  if(!b)return base;
  // Do not override the release route's PGAPPNAME, TLS, URL or timeouts.
  const named=env.PGAPPNAME || base.application_name ||
      (base.connectionString && new URL(base.connectionString).searchParams.has('application_name'));
  return {...base,max:b.primary,...(named ? {} : {application_name:'strata-'+b.service+'-'+b.replica})};
}

export function monitorSharedPool(pool:Pool,env:NodeJS.ProcessEnv,entry:string|undefined){
  const b=runtimeBudget(env,entry);
  if(!b)return;
  const timer=setInterval(()=>{
    try{
      const total=pool.totalCount,idle=pool.idleCount;
      console.info(JSON.stringify({event:'shared_primary_pool',service:b.service,replica:b.replica,
        max:b.primary,total,idle,nonIdle:total-idle,waiting:pool.waitingCount}));
    }catch{/* Metrics must never interrupt a transaction. */}
  },15_000);
  timer.unref();
  const end=()=>clearInterval(timer);
  process.once('beforeExit',end);
}
