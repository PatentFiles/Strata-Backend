import {Router,type RequestHandler} from 'express';
import type {createKnownFilledSettlementService} from '../lib/warren-runtime/v1/strata/knownFilledSettlementService';
type Service=ReturnType<typeof createKnownFilledSettlementService>;
export function warrenKnownSettlementRouter(requireUser:RequestHandler,service?:Service){
 const router=Router();router.use(requireUser);router.use((_req,res,next)=>{res.set('Cache-Control','private, no-store');next();});
 const owner=(res:{locals:{strata?:{subject?:string}}})=>res.locals.strata?.subject;
 router.post('/preview',async(req,res)=>{
  if(!service)return void res.status(503).json({ok:false,reason:'warren_settlement_service_unavailable'});
  if(!owner(res))return void res.status(401).json({error:'Unauthorized'});
  if(req.get('X-Strata-Read-Intent')!=='inspect-known-warren-settlement'||Object.keys(req.query).length||
   !req.body||Array.isArray(req.body)||Object.keys(req.body).length)return void res.status(400).json({error:'Empty owner preview required'});
  const result=await service.preview(owner(res)!);res.status(result.ok?200:409).json(result);
 });
 router.post('/apply',async(req,res)=>{
  if(!service)return void res.status(503).json({ok:false,reason:'warren_settlement_service_unavailable'});
  if(!owner(res))return void res.status(401).json({error:'Unauthorized'});
  if(req.get('X-Strata-Action-Intent')!=='reconcile-known-warren-settlement'||Object.keys(req.query).length)return void res.status(400).json({error:'Owner accounting intent required'});
  const result=await service.apply(owner(res)!,req.body);res.status(result.ok?200:409).json(result);
 });
 router.post('/cancel',async(req,res)=>{
  if(!service)return void res.status(503).json({ok:false,reason:'warren_settlement_service_unavailable'});
  if(!owner(res))return void res.status(401).json({error:'Unauthorized'});
  if(req.get('X-Strata-Action-Intent')!=='cancel-known-warren-settlement'||Object.keys(req.query).length)return void res.status(400).json({error:'Exact cancellation intent required'});
  const result=await service.cancel(owner(res)!,req.body);res.status(result.ok?200:409).json(result);
 });
 router.get('/outcome',async(req,res)=>{
  if(!service)return void res.status(503).json({ok:false,reason:'warren_settlement_service_unavailable'});
  if(!owner(res))return void res.status(401).json({error:'Unauthorized'});
  if(Object.keys(req.query).join(',')!=='requestId'||typeof req.query.requestId!=='string')return void res.status(400).json({error:'Exact request required'});
  const result=await service.outcome(owner(res)!,req.query.requestId);res.status(result.ok?200:409).json(result);
 });return router;
}
