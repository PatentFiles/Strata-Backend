import type {WarrenV5Venue, V5OrderRequest} from "../strike/v5/venueOrders";
import {encodeV5Order} from "../strike/v5/venueOrders";
import type {GtbJournal, Decision, Scope} from "./journal";
import {GTB, plan} from "./engine";

// Only a server-owned worker may supply these ports. Never create a signer in a dashboard read.
type Journal = Pick<GtbJournal,"claim"|"cancel">;
type Venue = Pick<WarrenV5Venue,"submit"|"cancel">;
type Cancel = Awaited<ReturnType<GtbJournal["cancel"]>>;
export type Authority = {
  // Must consume the one-use wire fence for these exact bytes under the
  // current owner, lease, selection, cash reservation, policy and STOP/KILL state.
  entry(d:Decision, request:V5OrderRequest):Promise<void>;
  // Risk-reducing cancellation remains available after STOP.
  cancel(s:Scope,id:string,cancel:Cancel):Promise<void>;
};
type Outcome = {clientId:string;exchangeId:string|null;state:"ACKNOWLEDGED"|"CANCEL_REQUESTED"|"UNKNOWN";
  next:"RECONCILE"};
export class GtbOrders {
  constructor(private readonly journal:Journal,private readonly venue:Venue,
    private readonly authority:Authority,private readonly clock=Date.now){}
  async submit(input:Decision):Promise<Outcome>{
    const d=structuredClone(input);
    const request=await this.journal.claim(d);
    const clientId=request.clientOrderId;
    const unknown={clientId,exchangeId:null,state:"UNKNOWN",next:"RECONCILE"} as const;
    try{
      const check=async()=>{
        if(request.mode!=="POST_ONLY_GTC"||request.action!=="BUY"||request.market!==d.tape.market||
           request.side!==d.side||!clientId.startsWith("gtb-"))throw Error("gtb_invalid_claim");
        const result=plan(d.tape,d.inventory,d.budget,this.clock(),d.feeCeiling);
        if(result.action!=="QUOTE"||!result.bids.some(q=>q.side===d.side&&q.price===request.priceMicros&&
          q.count*100===request.quantityHundredths))throw Error("gtb_decision_expired");
        encodeV5Order(request,this.clock());
        await this.authority.entry(d,request);
        if(this.clock()-d.tape.sourceMs>GTB.maxSourceAgeMs)throw Error("gtb_reference_expired");
        encodeV5Order(request,this.clock());
      };
      const ack=await this.venue.submit(request,check);
      if (!ack.acknowledgedOrderId) return unknown;
      return {clientId,exchangeId:ack.acknowledgedOrderId,state:"ACKNOWLEDGED",next:"RECONCILE"};
    }catch{return unknown;}
  }
  async cancel(s:Scope,id:string):Promise<Outcome>{
    const scope=structuredClone(s);
    const req=await this.journal.cancel(scope,id);
    const base={clientId:id,exchangeId:req.orderId,next:"RECONCILE"} as const;
    try{
      await this.venue.cancel(req,()=>this.authority.cancel(scope,id,req));
      return {...base,state:"CANCEL_REQUESTED"};
    }catch{return {...base,state:"UNKNOWN"};}
  }
}
