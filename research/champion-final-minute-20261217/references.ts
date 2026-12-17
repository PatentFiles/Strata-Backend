import {parseKalshiFastBrtiTick} from '../../artifacts/api-server/src/lib/cfBenchmarksFastReference';
import {parseKalshiBrtiInstantFrame,parseKalshiBrtiQuarterHourFrame,type BrtiWindowFrame} from '../../artifacts/api-server/src/lib/cfBenchmarksSettlement';
const scaled=(raw:unknown):bigint=>{if(typeof raw!=='string'||!/^\d{1,12}(?:\.\d{1,12})?$/.test(raw))throw Error('REFERENCE_DECIMAL_INVALID');const [whole,fraction='']=raw.split('.');return BigInt(whole!)*1000000000000n+BigInt(fraction.padEnd(12,'0'));};
import {integer,label,object,REFERENCE_MAX_AGE,type Event} from './contract';
export type Tick={price:number;provider:number;received:number;available:number;connection:string;sid:number;seq:number};
type Stream={connection:string;sid:number;seq:number;last?:Tick;ready:boolean};
export class DualReferences{
 private streams=new Map<string,Stream>();private seconds=new Map<number,{value:bigint;tick:Tick}>();
 window:BrtiWindowFrame|null=null;fast:Tick|null=null;slow:Tick|null=null;
 reset(channel?:string){
  if(!channel||channel==='cfbenchmarks_value'){this.slow=null;this.window=null;this.seconds.clear();this.streams.delete('cfbenchmarks_value');}
  if(!channel||channel==='cfbenchmarks_value_5hz'){this.fast=null;this.streams.delete('cfbenchmarks_value_5hz');}
 }
 /** Channels have distinct sequence cursors. Neither can repair the other. */
 push(e:Event):{fastTick?:Tick;gap?:string;channel:string}{
  const channel=String(e.payload.channel);
  try{
   if(!['cfbenchmarks_value','cfbenchmarks_value_5hz'].includes(channel))throw Error('REFERENCE_CHANNEL_INVALID');
   const f=object(e.payload.frame),connection=label(e.payload.connection),sid=integer(f.sid,1),seq=integer(f.seq,1),sent=integer(f.sending_ts_ms,1,e.receivedAtMs),msg=object(f.msg);
   if(f.type!==channel||msg.index_id!=='BRTI')throw Error('REFERENCE_IDENTITY_INVALID');
   const isFast=channel==='cfbenchmarks_value_5hz',parsed=isFast?parseKalshiFastBrtiTick(f,e.receivedAtMs):parseKalshiBrtiInstantFrame(f,e.receivedAtMs,REFERENCE_MAX_AGE);
   if(!parsed.ok)throw Error(parsed.reason);
   const tick=parsed.tick as {sourceTimestampMs:number;valueUsd?:string;currentIndexUsd?:string};
   const provider=tick.sourceTimestampMs,relay=integer(msg.received_at,provider,sent);
   if(provider>e.receivedAtMs||e.availableAtMs-provider>REFERENCE_MAX_AGE||relay>sent)throw Error('REFERENCE_CLOCK_INVALID');
   const t:Tick={price:Number(tick.valueUsd??tick.currentIndexUsd),provider,received:e.receivedAtMs,available:e.availableAtMs,connection,sid,seq};
   const old=this.streams.get(channel),gap=old&&(old.connection!==connection||old.sid!==sid||seq!==old.seq+1||
    !!old.last&&(provider<=old.last.provider||provider-old.last.provider>(isFast?1000:1500)||e.receivedAtMs-old.last.received>(isFast?1000:1500)));
   if(gap)this.reset(channel);
   const ready=!!old&&!gap;this.streams.set(channel,{connection,sid,seq,last:t,ready});
   if(isFast){this.fast=ready?t:null;return {...(ready?{fastTick:t}:{}),...(gap?{gap:'FAST_SEQUENCE_OR_CLOCK_GAP'}:{}),channel};}
   this.slow=ready?t:null;
   const bucket=Math.ceil(provider/1000);
   if(this.seconds.has(bucket))throw Error('SLOW_DUPLICATE_SECOND');
   this.seconds.set(bucket,{value:scaled(tick.currentIndexUsd),tick:t});
   for(const k of this.seconds.keys())if(k<bucket-61)this.seconds.delete(k);
   const win=parseKalshiBrtiQuarterHourFrame(f,e.receivedAtMs,REFERENCE_MAX_AGE);
   this.window=ready&&win.ok?win.frame:null;
   if(win.ok){
    const close=win.frame.quarterCloseTimestampMs,start=close/1000-60,count=Math.ceil(provider/1000)-start,w=object(msg.last_60s_windowed_average_15min);
    if(count!==win.frame.windowSize||w.window_start_ts_ms!==close-60000||w.window_end_ts_exclusive!==provider)throw Error('RUNNING_WINDOW_BOUNDARY_MISMATCH');
    let total=0n;for(let second=start+1;second<=start+count;second++){
     const x=this.seconds.get(second);if(!x||x.tick.available>e.availableAtMs){this.window=null;return {channel,...(gap?{gap:'SLOW_SEQUENCE_OR_CLOCK_GAP'}:{})};}total+=x.value;
    }
    const published=scaled(win.frame.windowAverageUsd);
    if(total>published*BigInt(count)+BigInt(count)*10000n||total<published*BigInt(count)-BigInt(count)*10000n)throw Error('RUNNING_WINDOW_MEAN_MISMATCH');
   }
   return {channel,...(gap?{gap:'SLOW_SEQUENCE_OR_CLOCK_GAP'}:{})};
  }catch(error){this.reset(channel);return {channel,gap:error instanceof Error?error.message:'REFERENCE_INVALID'};}
 }
 fresh(now:number){return !!this.fast&&!!this.slow&&[this.fast,this.slow].every(t=>t.available<=now&&now-t.provider<=REFERENCE_MAX_AGE);}
 /** Availability is separate from directional agreement. A missing average is
  * unmeasured evidence, never proof that the final-minute strategy abstained. */
 finalEvidenceAvailable(close:number,now:number):boolean{
  const w=this.window;return !!w&&this.fresh(now)&&w.quarterCloseTimestampMs===close&&w.sourceTimestampMs<=now&&
   now-w.sourceTimestampMs<=1500&&w.sourceTimestampMs<close;
 }
 finalAgreement(close:number,target:number,side:'yes'|'no',now:number){
  if(!this.finalEvidenceAvailable(close,now))return false;const w=this.window!;
  const sign=side==='yes'?1:-1;
  // Current means Champion's latest 5-Hz price. The independent 1-Hz
  // stream supplies the running-average evidence, not a lagged spot veto.
  return sign*(Number(w.windowAverageUsd)-target)>0&&sign*(this.fast!.price-target)>0;
 }
}
