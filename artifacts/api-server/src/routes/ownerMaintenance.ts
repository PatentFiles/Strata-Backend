import {Router,type RequestHandler} from "express";
import {decodeJwt} from "jose";
import {createMaintenanceService,type Session} from "../lib/strata/ownerMaintenance";
import {MaintenanceRefusal} from "../lib/strata/ownerMaintenanceScope";

const uuid=/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
function only(input:unknown,...keys:string[]){
 return input!==null&&typeof input==="object"&&!Array.isArray(input)&&
  Object.keys(input).length===keys.length&&keys.every(k=>Object.hasOwn(input,k));
}
function action(value:unknown){return value==="PIN"||value==="RELEASE";}

export function createOwnerMaintenanceRouter(requireUser:RequestHandler,service=createMaintenanceService()){
 const r=Router();
 r.use((_req,res,next)=>{res.set("Cache-Control","private, no-store");next();});
 r.post(["/preview","/confirm","/outcome"],requireUser,async(req,res)=>{
  const fail=(status:number,reason:string)=>res.status(status).json({reason,tradingAuthorized:false});
  const owner=res.locals.strata?.subject;
  let user:Session;
  try{
   // The same bearer was already signature, issuer, audience, exp and AAL2
   // verified by requireUser. Decode only to narrow this decision to that
   // session and enforce its expiry again after signed reads and lock waits.
   const token=/^Bearer\s+(\S+)$/i.exec(req.header("authorization")?.trim()??"")?.[1];
   if(!token)throw Error();
   const p=decodeJwt(token);
   if(!uuid.test(owner)||p.sub!==owner||p.aal!=="aal2"||p.role!=="authenticated"||
     typeof p.session_id!=="string"||!uuid.test(p.session_id)||!p.exp||!Number.isSafeInteger(p.exp))throw Error();
   user={owner,expires:p.exp*1000,session:p.session_id,connected:()=>!req.aborted&&!res.destroyed};
  }catch{return fail(401,"maintenance_authenticated_owner_required");}
  const b=req.body,c=b?.challenge;
  if(!req.is("application/json")||Object.keys(req.query).length)return fail(400,"maintenance_invalid_input");
  try{
   if(req.path==="/preview"&&only(b,"action")&&action(b.action))
    return res.json(await service.preview(user,b.action));
   if(req.path==="/outcome"&&only(b,"requestId")&&typeof b.requestId==="string"&&uuid.test(b.requestId))
    return res.json(await service.outcome(user,b.requestId));
   if(req.path==="/confirm"&&only(b,"challenge","confirmation")&&typeof b.confirmation==="string"&&
     only(c,"requestId","action","decision","issued","deadline")&&action(c.action)&&
     typeof c.requestId==="string"&&uuid.test(c.requestId)&&Number.isSafeInteger(c.issued)&&Number.isSafeInteger(c.deadline)&&
     typeof c.decision==="string"&&/^[0-9a-f]{64}$/.test(c.decision))
    return res.json(await service.confirm(user,c,b.confirmation));
   return fail(400,"maintenance_invalid_input");
  }catch(error){
   if(error instanceof MaintenanceRefusal)return fail(409,error.message);
   return fail(503,"maintenance_unavailable_check_outcome");
  }
 });
 return r;
}
