import {Router,type RequestHandler} from 'express';
import type {WarrenExperimentService} from '../lib/warren-runtime/v1/experiments/selection';
/** Authenticated owner scope only; profile selection never starts a worker. */
export function warrenExperimentsRouter(requireOwner:RequestHandler,service?:WarrenExperimentService){
 const r=Router();r.use(requireOwner);r.use((_q,s,n)=>{s.setHeader('Cache-Control','private, no-store');n();});
 r.get('/',async(_q,s)=>{if(!service)return void s.status(503).json({ok:false,reason:'warren_experiments_unavailable'});
  try{s.json(await service.status(s.locals.strata.subject));}catch(e){s.status(409).json({ok:false,reason:safe(e)});}});
 r.get('/performance',async(_q,s)=>{if(!service)return void s.status(503).json({ok:false,reason:'warren_experiments_unavailable'});
  try{s.json(await service.performance(s.locals.strata.subject));}catch(e){s.status(503).json({ok:false,reason:safe(e)});}});
 r.post('/select',async(q,s)=>{if(!service)return void s.status(503).json({ok:false,reason:'warren_experiments_unavailable'});
  try{const out=await service.select(s.locals.strata.subject,q.body);s.status(out.ok?200:409).json(out);}
  catch(e){const reason=safe(e);s.status(409).json({ok:false,version:'WARREN_EXPERIMENT_SELECTED_V1',reason,outcomeUnknown:reason==='warren_experiment_operation_unverified',retryAuthorized:false,workerStarted:false,ordersSubmitted:false,riskSettingsChanged:false});}});
 return r;
}
function safe(e:unknown){const m=e instanceof Error?e.message:'';return /^(warren_|isolated_warren_|calibration_)[a-z_]+$/.test(m)?m:'warren_experiment_operation_unverified';}
