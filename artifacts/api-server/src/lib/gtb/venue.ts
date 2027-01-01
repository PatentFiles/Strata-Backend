import {constants,createPrivateKey,createSign} from "node:crypto";
import {consumeGtbPermit,type Port,type Terms,type Receipt} from "./custody";
import {cancelV5OrderPath,encodeV5Order} from "../strike/v5/venueOrders";
import {readKalshiV2OrderAcknowledgment} from "../v13-production/postAcknowledgment";
import {requireProof as check} from "../v13-production/types";
import {GTB,ticker} from "./engine";

const HOST="https://external-api.kalshi.com";
const PATH="/trade-api/v2/portfolio/events/orders";
export async function readTerms(market:string,closeMs:number):Promise<Terms>{
  check(ticker.test(market),"gtb_market");
  const [s,m]=await Promise.all(["series/KXBTC15M","markets/"+market].map(async path=>{
    const r=await fetch(HOST+"/trade-api/v2/"+path,{redirect:"error",signal:AbortSignal.timeout(3000)});
    check(r.ok,"gtb_venue_terms_unavailable");
    return await r.json() as Record<string,Record<string,unknown>>;
  }));
  const series=s?.series,listing=m?.market;
  // The ordinary quadratic series has no extra maker fee. The existing 1 cent
  // allowance remains reserved per share. A changed schedule needs a new bound.
  check(series?.ticker===GTB.series&&series.exchange_index===2&&series.fee_type==="quadratic"&&
    series.fee_multiplier===1&&listing?.ticker===market&&listing.exchange_index===2&&
    listing.status==="active"&&Date.parse(String(listing.close_time))===closeMs,"gtb_venue_terms_changed");
  const grid=listing.price_ranges;
  check(Array.isArray(grid)&&grid.length>0&&grid.length<=10,"gtb_price_grid_missing");
  const micros=(v:unknown)=>typeof v==="string"&&/^[01]\.\d{4}$/.test(v)?Math.round(Number(v)*1e6):-1;
  for(let price=10000;price<1000000;price+=10000){
    check(grid.some(r=>micros(r.start)>=0&&micros(r.start)<=price&&micros(r.end)>=price&&
      micros(r.step)>0&&(price-micros(r.start))%micros(r.step)===0),"gtb_price_grid_changed");
  }
  return {at:Date.now(),market,feeType:"quadratic",multiplier:1,priceGrid:String(listing.price_level_structure)};
}

// A documented post-only cross is a definitive refusal. A timeout, malformed
// response or duplicate ID never releases collateral or authorizes a retry.
// https://docs.kalshi.com/getting_started/order_errors
export async function gtbReply(r:Response,clientOrderId:string):Promise<Receipt>{
  if(r.status===400&&r.body){
    const reader=r.body.getReader();
    try{
      const decoder=new TextDecoder("utf-8",{fatal:true});
      let size=0,json="";
      for(;;){
        const part=await reader.read();
        if(part.done)break;
        size+=part.value.byteLength;
        if(size>4096)return {kind:"UNKNOWN"};
        json+=decoder.decode(part.value,{stream:true});
      }
      const body=JSON.parse(json+decoder.decode());
      const error=body?.error??body;
      if(error?.code==="invalid_order"&&error.details==="post only cross"&&
        !body.order_id&&!body.client_order_id&&!body.order)return {kind:"REJECTED"};
    }catch{return {kind:"UNKNOWN"};}
    finally{void reader.cancel().catch(()=>{});}
    return {kind:"UNKNOWN"};
  }
  const ack=await readKalshiV2OrderAcknowledgment(r,clientOrderId);
  return ack?.orderId?{kind:"ACK",id:ack.orderId}:{kind:"UNKNOWN"};
}

/** Internal adapter for the existing restricted account signer. No browser
 * path accepts a trading order, credential, URL, network or subaccount. */
export function gtbPort(key:{keyId:string;privateKey:string},fingerprint:string,snapshot:Port["snapshot"]):Port{
  const privateKey=createPrivateKey(key.privateKey);
  function send(method:"POST"|"DELETE",path:string,body?:string){
    const timestamp=String(Date.now());
    const sig=createSign("sha256").update(timestamp+method+path.split("?")[0]).end()
      .sign({key:privateKey,padding:constants.RSA_PKCS1_PSS_PADDING,saltLength:32}).toString("base64");
    return fetch(HOST+path,{method,redirect:"error",body,signal:AbortSignal.timeout(2500),
      headers:{"Content-Type":"application/json","KALSHI-ACCESS-KEY":key.keyId,
      "KALSHI-ACCESS-TIMESTAMP":timestamp,"KALSHI-ACCESS-SIGNATURE":sig}});
  }
  return {snapshot,fingerprint,
    async post(q,expiry){
      consumeGtbPermit(this,q,expiry);
      const now=Date.now();
      check(q.mode==="POST_ONLY_GTC"&&q.action==="BUY"&&/^gtb-[0-9a-f-]{36}$/.test(q.clientOrderId)&&
        expiry<=q.closeMs-GTB.withdrawBeforeCloseMs&&expiry>now&&expiry<=now+8000&&expiry%1000===0,"gtb_invalid_wire");
      const body={...encodeV5Order(q,now),expiration_time:expiry/1000};
      const r=await send("POST",PATH,JSON.stringify(body));
      return gtbReply(r,q.clientOrderId);
    },
    async cancel(market,id){
      const r=await send("DELETE",cancelV5OrderPath({market,orderId:id,subaccount:1,exchangeIndex:2}));
      await r.body?.cancel();
      check(r.ok,"gtb_cancel_unconfirmed");
    }};
}
