import { Router, type IRouter, type Response } from "express";
import { createKalshiDisplayProxy } from "../lib/kalshiDisplayProxy";

const router: IRouter = Router();
const readDisplay=createKalshiDisplayProxy();

async function serve(res:Response,ticker?:string){
 const result=await readDisplay(ticker);
 res.set("Cache-Control","no-store");
 if(result.observedAtMs!==undefined)res.set("X-Strata-Market-Observed-At",new Date(result.observedAtMs).toISOString());
 if(result.retryAfterSeconds!==undefined)res.set("Retry-After",String(result.retryAfterSeconds));
 res.status(result.status).json(result.payload);
}
router.get("/kalshi/markets/open",async(_req,res)=>{await serve(res);});
router.get("/kalshi/markets/:ticker",async(req,res)=>{await serve(res,req.params.ticker);});
export default router;
