import {openDecisionBrtiConnection,isCurrentDecisionBrti,waitForDecisionBrti as wait} from "../../brtiDecisionPublisher";
import {parseKalshiFastBrtiTick} from "../../cfBenchmarksFastReference";
export {isCurrentDecisionBrti};
type Sample={price:string; delayMs?:number; observed?:(sourceTimestampMs:number)=>void};
let read:typeof wait=wait;
export function installDecisionBrtiFixture(sample:(signal?:AbortSignal)=>Promise<Sample>,
 advance:()=>Promise<void>=()=>new Promise(resolve=>setTimeout(resolve,2)), lagMs=0){
 const socket=openDecisionBrtiConnection();
 const sid=7;
 socket.observe({type:"subscribed",id:3,msg:{channel:"cfbenchmarks_value_5hz",sid}},Date.now());
 socket.observe({type:"cfbenchmarks_value_5hz_indexlist",id:4,sid,msg:{index_ids:["BRTI"]}},Date.now());
 let seq=0,lastFrameAt=0;
 let latest:Awaited<ReturnType<typeof wait>>;
 const tick=(price:string,forceGap=false)=>{
  const at=Date.now();
  if(at===lastFrameAt&&!forceGap)return;
  lastFrameAt=at;
  const frame={type:"cfbenchmarks_value_5hz",sid,seq:++seq,
   msg:{index_id:"BRTI",source_ts_ms:at-lagMs,received_at:at,value_usd:price,
    data:JSON.stringify({id:"BRTI",type:"value",time:at-lagMs,value:price})}};
  socket.observe(frame,at,parseKalshiFastBrtiTick(frame,at));
 };
 read=async(requested,signal)=>{
  const {price,delayMs,observed}=await sample(signal);
  signal?.throwIfAborted();
  const pending=wait(requested,signal);
  const publish=async()=>{
   await advance();tick(price);
   await advance();tick(price);
  };
  const [event]=await Promise.all([pending,publish()]);
  latest=event;
  observed?.(event.sourceTimestampMs);
  if(delayMs)await new Promise(resolve=>setTimeout(resolve,delayMs));
  signal?.throwIfAborted();
  return event;
 };
 return Object.assign(socket.close,{latest:()=>latest,publish:tick, gap(){
  seq++;
  tick("100000",true);
 }});
}
export const waitForDecisionBrti:typeof wait=(at,signal)=>read(at,signal);
