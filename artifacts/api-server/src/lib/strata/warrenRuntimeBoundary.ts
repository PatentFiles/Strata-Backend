import type {RequestHandler} from 'express';
import type {Pool} from '@workspace/db';
import {warrenServiceRuntime} from './ownedRuntimeScope';
/** Preserve only documented request-intent fields. No host, proxy, owner-id,
 * service-role or arbitrary header is accepted as upstream authority. */
export function forwardedIntentHeaders(headers:Record<string,string|string[]|undefined>):Record<string,string>{
 const allowed=['x-strata-read-intent','x-strata-action-intent','x-strata-confirmation','x-strata-fee-digest'];
 const out:Record<string,string>={};for(const k of allowed){const v=headers[k];if(typeof v==='string'&&v.length<=256&&!/[\r\n]/.test(v))out[k]=v;}return out;
}
export type ExecutionRuntimeRole='COMBINED'|'CHAMPION'|'WARREN'|'ROUTER';
export function executionRuntimeRole(env:NodeJS.ProcessEnv=process.env):ExecutionRuntimeRole{
 const v=env.STRATA_EXECUTION_RUNTIME_ROLE??'COMBINED';
 if(v!=='COMBINED'&&v!=='CHAMPION'&&v!=='WARREN'&&v!=='ROUTER')throw Error('execution_runtime_role_invalid');return v;
}
export function closedRuntime(){return {isScheduled:()=>false,start:async()=>({ok:false,reason:'wrong_isolated_runtime',workerStarted:false}),
 stop:async()=>({workerStopped:true,managingExposure:false}),stopOwner:async()=>({workerStopped:true,managingExposure:false}),
 quiesce:async()=>({stopped:true,managingExposure:false}),retireSettledStoppedTask:()=>false};}
function origin(value:string|undefined,localTest:boolean):string|null{
 if(!value)return null;const u=new URL(value);
 const local=localTest&&u.protocol==='http:'&&['127.0.0.1','localhost','[::1]'].includes(u.hostname);
 if((!local&&u.protocol!=='https:')||u.username||u.password||u.pathname!=='/'||u.search||u.hash)throw Error('warren_service_origin_invalid');
 return u.origin;
}
/** Owner execution and exact-SHA release approval must share the saved bot's
 * runtime. Protective-release is outside /me, so Router used to bind Champion
 * while Warren ARM/START checked the Warren SHA. */
export function warrenRoutedOwnerPath(path:string):boolean{
 const bare=path.split('?')[0];
 return bare==='/api/strata/me'||bare.startsWith('/api/strata/me/')
  ||bare==='/api/strata/production/protective-release'
  ||bare.startsWith('/api/strata/production/protective-release/');
}
/** ARM can remain PREPARING for 180 seconds in the durable owner journal.
 * Keep the single, non-retried proxy POST alive beyond that deadline so an
 * otherwise valid preparation is not reported as an unknown acknowledgment.
 * Ordinary routes retain their existing bound. */
export function warrenOwnerProxyTimeoutMs(method: string, path: string): number {
  return method === 'POST' && path.split('?')[0] === '/api/strata/me/arm' ? 195_000 : 90_000;
}
/** Verified owner requests are forwarded ONCE to the independently deployed
 * Warren API. The original bearer is reverified there. No internal owner-id
 * header, service-role impersonation, redirect, transparent retry or fallback
 * into Champion is allowed. Requests outside the routed owner paths keep the
 * established destinations. */
export function warrenOwnerBoundary(deps:{db:Pick<Pool,'query'>;role:ExecutionRuntimeRole;origin?:string;championOrigin?:string;
 fetch?:typeof fetch;localTest?:boolean}):RequestHandler{
 const warrenTarget=origin(deps.origin,deps.localTest===true),championTarget=origin(deps.championOrigin,deps.localTest===true),send=deps.fetch??fetch;
 return async(req,res,next)=>{
  if(deps.role==='COMBINED')return next();
  const owner=res.locals.strata?.subject;
  if(typeof owner!=='string')return void res.status(401).json({error:'Unauthorized'});
  try{
   const r=await deps.db.query(`SELECT s.bot_id FROM public.v13_production_account a
    LEFT JOIN private.strata_owner_bot_selection s ON s.execution_account_id=a.id AND s.owner_user_id=a.owner_user_id
    WHERE a.owner_user_id=$1::uuid AND a.subaccount=1 AND a.exchange_index=2`,[owner]);
   if(r.rows.length>1)return void res.status(409).json({ok:false,reason:'execution_runtime_account_ambiguous'});
   const selected=r.rows[0]?.bot_id;
   // GTB reads the verified BRTI buffer hosted on the quote source. No saved
   // strategy, trading operation or account mutation is routed by this exception.
   const gtbRead=req.method==='GET' && req.originalUrl.split('?')[0]==='/api/strata/me/gtb';
   const isWarren=gtbRead||warrenServiceRuntime(selected);
   if(deps.role==='WARREN'){
    if(!isWarren)return void res.status(409).json({ok:false,reason:'warren_selected_owned_account_required'});
    res.setHeader('X-Strata-Execution-Runtime','WARREN');return next();
   }
   if(!isWarren&&deps.role!=='ROUTER')return next();
   const target=isWarren?warrenTarget:championTarget;
   if(!target)return void res.status(503).json({ok:false,reason:'warren_service_unavailable',retryAuthorized:false});
   const bearer=req.headers.authorization;
   if(!bearer?.startsWith('Bearer '))return void res.status(401).json({error:'Unauthorized'});
   const path=req.originalUrl;
   if(!warrenRoutedOwnerPath(path))return void res.status(400).json({error:'Invalid path'});
   if(!['GET','POST','PUT','PATCH','DELETE'].includes(req.method))return void res.status(405).end();
   const controller=new AbortController(),abort=()=>controller.abort();
   // ARM is an owner-authorized, durable preparation. A lost browser response
   // must not cancel the in-flight server attempt: its exact requestId can be
   // recovered through GET /arm/outcome without dispatching ARM a second time.
   const durableArm=req.method==='POST'&&path.split('?')[0]==='/api/strata/me/arm';
   if(!durableArm)req.once('aborted',abort);
   const timer=setTimeout(abort,warrenOwnerProxyTimeoutMs(req.method,path));
   try{
    const response=await send(target+path,{method:req.method,redirect:'error',signal:controller.signal,
     headers:{authorization:bearer,'content-type':typeof req.headers['content-type']==='string'?req.headers['content-type']:'application/json',accept:'application/json',
      ...forwardedIntentHeaders(req.headers)},
     ...(req.method==='GET'?{}:{body:Buffer.isBuffer(req.body)?req.body:JSON.stringify(req.body??{})})});
    if(isWarren&&response.headers.get('x-strata-execution-runtime')!=='WARREN')throw Error('runtime_identity_unverified');
    if(Number(response.headers.get('content-length')??0)>8*1024*1024)throw Error('response_too_large');
    const reader=response.body?.getReader(),chunks:Uint8Array[]=[];let size=0;
    if(reader)while(true){const part=await reader.read();if(part.done)break;size+=part.value.length;if(size>8*1024*1024){await reader.cancel();throw Error('response_too_large');}chunks.push(part.value);}
    const data=Buffer.concat(chunks);JSON.parse(data.toString('utf8'));
    res.setHeader('Cache-Control','private, no-store');res.setHeader('X-Strata-Execution-Runtime',isWarren?'WARREN':'CHAMPION');
    const retry=response.headers.get('retry-after');if(retry&&/^\d{1,5}$/.test(retry))res.setHeader('Retry-After',retry);
    res.status(response.status).type('application/json').send(data);
   }catch(error){
    // Log a bounded category, never bearer credentials, owner IDs or request bodies.
    // A transport failure is not proof the upstream did not commit an ARM.
    const cause=controller.signal.aborted?'proxy_deadline_or_disconnect':
      error instanceof SyntaxError?'upstream_invalid_json':
      error instanceof Error&&['runtime_identity_unverified','response_too_large'].includes(error.message)
        ?error.message:'upstream_transport_error';
    console.warn(JSON.stringify({event:'warren_owner_proxy_failed',action:durableArm?'ARM':'OTHER',cause}));
    if(!res.destroyed)res.status(503).json({ok:false,reason:req.method==='GET'?'warren_service_unavailable':'warren_request_outcome_unknown',
      outcomeUnknown:req.method!=='GET',retryAuthorized:false,transportCause:cause});
   }
   finally{clearTimeout(timer);req.off('aborted',abort);}
  }catch{if(!res.destroyed)res.status(503).json({ok:false,reason:'execution_runtime_scope_unavailable',retryAuthorized:false});}
 };
}

/** Defense in depth before provisioning, legacy or other platform routers.
 * A dedicated Warren service exposes only liveness, authenticated owner
 * surfaces, and owner exact-SHA protective-release approval. Other app routes
 * cannot schedule the original engine there. */
export function isolatedWarrenSurface(role:ExecutionRuntimeRole):RequestHandler{
 return (req,res,next)=>{
  if(role!=='WARREN')return next();
  const path=req.path;
  if(path==='/api/healthz'||warrenRoutedOwnerPath(path))return next();
  res.status(404).json({error:'Route unavailable on isolated Warren runtime'});
 };
}
