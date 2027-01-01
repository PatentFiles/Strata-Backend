import type {RequestHandler} from 'express';import type {Pool} from '@workspace/db';
import {warrenOwnerBoundary,forwardedIntentHeaders,warrenRoutedOwnerPath} from './warrenRuntimeBoundary';
/** Routing-only process: keeps an already-running C52 service on its exact
 * release while Warren deploys independently. Both destinations authenticate
 * their original bearer again; no header impersonation or retry is permitted. */
export function executionRouterSurface(deps:{db:Pick<Pool,'query'>;requireOwner:RequestHandler;championOrigin:string;warrenOrigin:string;fetch?:typeof fetch}):RequestHandler{
 const primary=new URL(deps.championOrigin),other=new URL(deps.warrenOrigin);
 for(const u of [primary,other])if(u.protocol!=='https:'||u.username||u.password||u.pathname!=='/'||u.search||u.hash)throw Error('execution_router_origin_invalid');
 if(primary.origin===other.origin)throw Error('execution_router_destinations_must_differ');
 const send=deps.fetch??fetch,ownerRoute=warrenOwnerBoundary({db:deps.db,role:'ROUTER',origin:other.origin,championOrigin:primary.origin,fetch:send});
 return async(req,res,next)=>{
  const path=req.path;
  if(path==='/api/healthz')return next();
  // The isolated Champion worker does not serve the public market feed.
  // Use the Router's existing, rate-limited Kalshi display handler for
  // discovery and exact BTC detail. No owner headers reach the venue.
  if(req.method==='GET'&&(path==='/api/kalshi/markets/open'||
    /^\/api\/kalshi\/markets\/KXBTC15M-[A-Za-z0-9-]{1,119}$/.test(path)))return next();
  // Public reviewed-release identity must report this Router process SHA.
  // Forwarding it to Champion made the dashboard compare Router health with a
  // different Champion SHA and block every owner control after an independent deploy.
  if(req.method==='GET'&&path==='/api/strata/release')return next();
  // Reporting is read-only and reads the common authoritative journal. This
  // exposes new profile attribution without replacing the old worker process.
  if(req.method==='GET'&&(path==='/api/strata/live-history'||path.startsWith('/api/strata/live-history/')))return next();
  // Reporting reset writes metadata only; it must not route to a trading engine.
  if(req.method==='POST'&&path==='/api/strata/live-history/sessions')return next();
  // STRIKE research reads are independent of the saved Warren or C52 bot.
  // Serve them in the Router process so a Warren-selected owner is not sent to
  // the independently versioned Warren runtime, which does not host this route.
  if((req.method==='GET'&&(path==='/api/strata/me/strike-v4'||path==='/api/strata/me/strike-v4/console'||path==='/api/strata/me/strike-v4/qualification'))||(req.method==='POST'&&path==='/api/strata/me/strike-v4/select')){
   return deps.requireOwner(req,res,error=>{if(error)return next(error);next();});
  }
  // Cryptocurrency intelligence and owner wallet routes stay on the Router.
  // They must never follow the saved Kalshi bot to Champion or Warren.
  if(path==='/api/strata/crypto'||path.startsWith('/api/strata/crypto/'))return next();
  if(path==='/api/strata/me/crypto'||path.startsWith('/api/strata/me/crypto/')){
   return deps.requireOwner(req,res,error=>{if(error)return next(error);next();});
  }
  if(path==='/api/strata/me'||path.startsWith('/api/strata/me/')){
   return deps.requireOwner(req,res,error=>{if(error)return next(error);void ownerRoute(req,res,next);});
  }
  // Owner exact-SHA approval and standing grant must execute on the same
  // runtime that ARM/START later check. C52 stays on Champion; Warren/STRIKE
  // never fall back to Champion if Warren is unavailable.
  if(warrenRoutedOwnerPath(path)&&path!=='/api/strata/me'&&!path.startsWith('/api/strata/me/')){
   if(req.method==='OPTIONS')return next();
   return deps.requireOwner(req,res,error=>{if(error)return next(error);void ownerRoute(req,res,next);});
  }
  if(!path.startsWith('/api/')||!['GET','POST','PUT','PATCH','DELETE','OPTIONS'].includes(req.method))return void res.status(404).json({error:'Route unavailable'});
  if(req.method==='OPTIONS')return next();
  const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),90000),abort=()=>controller.abort();req.once('aborted',abort);
  try{
   const r=await send(primary.origin+req.originalUrl,{method:req.method,redirect:'error',signal:controller.signal,
    headers:{accept:'application/json','content-type':typeof req.headers['content-type']==='string'?req.headers['content-type']:'application/json',...(req.headers.authorization?{authorization:req.headers.authorization}:{}),
     ...forwardedIntentHeaders(req.headers)},
    ...(req.method==='GET'?{}:{body:Buffer.isBuffer(req.body)?req.body:JSON.stringify(req.body??{})})});
   const reader=r.body?.getReader(),chunks:Uint8Array[]=[];let size=0;
   if(reader)while(true){const p=await reader.read();if(p.done)break;size+=p.value.length;if(size>8*1024*1024){await reader.cancel();throw Error('response_budget_exceeded');}chunks.push(p.value);}
   const data=Buffer.concat(chunks);JSON.parse(data.toString('utf8'));res.setHeader('Cache-Control','private, no-store');res.status(r.status).type('application/json').send(data);
  }catch{if(!res.destroyed)res.status(503).json({ok:false,reason:req.method==='GET'?'upstream_read_unavailable':'upstream_write_outcome_unknown',outcomeUnknown:req.method!=='GET',retryAuthorized:false});}
  finally{clearTimeout(timer);req.off('aborted',abort);}
  return;
 };
}
