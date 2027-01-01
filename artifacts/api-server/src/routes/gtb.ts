import {Router,type RequestHandler} from "express";
import {assessMarket,sharedFeed,type Feed} from "../lib/gtb/feed";

export function gtbRouter(requireUser: RequestHandler, read: Feed = sharedFeed()) {
  const router=Router();
  router.use((_req,res,next)=>{res.set("Cache-Control","private, no-store");next();});
  router.use(requireUser);
  router.get("/",async(req,res)=>{
    if(!res.locals.strata?.subject) return void res.status(401).json({error:"Unauthorized"});
    const raw=req.query.budgetCents;
    if (Object.keys(req.query).length!==1 || typeof raw!=="string" ||
        !/^[1-9][0-9]{0,8}$/.test(raw) || Number(raw)>100_000_000 ||
        (req.body && Object.keys(req.body).length))
      return void res.status(400).json({error:"Expected a single positive budget in cents"});
    try {
      const market=await read();
      res.json(assessMarket(market,Number(raw),Date.now()));
    } catch {
      res.status(503).json({error:"GTB market evidence unavailable"});
    }
  });
  router.use((_req,res)=>res.status(405).json({error:"GET only"}));
  return router;
}
