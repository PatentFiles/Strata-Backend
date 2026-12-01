import type {RequestHandler} from 'express';

// Match the Express candidate route, including case and the optional slash.
export const ownerUnknownRecoveryCandidateCache:RequestHandler=(req,res,next)=>{
 if (/^\/api\/strata\/me\/unknown-accounting\/candidates\/?$/i.test(req.path)) {
  res.setHeader('Cache-Control','private, no-store');
 }
 next();
};
