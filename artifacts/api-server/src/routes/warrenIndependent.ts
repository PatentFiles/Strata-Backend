import {Router,type RequestHandler} from 'express';
import type {IndependentWarrenStatusService} from '../lib/warren-value/v3/ownerStatus';
/** Authenticated/read-only status. No selection, order, configuration, preview
 * upload or financial-state mutation endpoint exists in this version. */
export function warrenIndependentRouter(requireUser:RequestHandler,service?:IndependentWarrenStatusService){
 const router=Router();router.use(requireUser);router.use((_req,res,next)=>{res.set('Cache-Control','private, no-store');next();});
 router.get('/',async(req,res)=>{
  const owner=res.locals.strata?.subject;if(!owner)return void res.status(401).json({error:'Unauthorized'});
  if(Object.keys(req.query).length||req.body&&Object.keys(req.body).length)return void res.status(400).json({error:'Owner-scoped status takes no parameters'});
  if(!service)return void res.status(503).json({ok:false,reason:'warren_independent_status_unavailable'});
  try{res.json(await service.status(owner));}catch(e){const message=e instanceof Error?e.message:'';
   const reason=/^wv3_(?:owner_identity_invalid|isolated_runtime_required|owned_warren_account_required)$/.test(message)?message:'warren_independent_status_unavailable';
   res.status(reason==='wv3_owned_warren_account_required'?403:503).json({ok:false,reason,ordersSubmitted:0,financialWrites:0,workerStarted:false});
  }
 });
 router.use((_req,res)=>res.status(405).json({ok:false,reason:'warren_independent_no_mutation_surface'}));return router;
}
