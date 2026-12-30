type Facts = Record<string, number|string|boolean|null>;
type Input = {key:string; nowMs:number; reason:string; phase:string; market:string|null; coalesce:boolean; facts?:Facts};
/** Repeated failed account reads are one ongoing recovery condition, not new
 * trading evaluations. Persist every transition and a 30-second heartbeat;
 * retain the number of suppressed repeats on the next record. The caller must
 * still update worker health and the durable lease on EVERY cycle. */
export function recoveryObservationRecorder(intervalMs=30_000) {
  const states = new Map<string,{signature:string;reason:string;lastMs:number;repeats:number}>();
  return (input:Input):{persist:boolean;facts:Facts} => {
    const facts={...input.facts};
    const old=states.get(input.key);
    if (!input.coalesce) {
      states.delete(input.key);
      if(old?.repeats) Object.assign(facts,{coalescedRecoveryObservations:old.repeats,previousRecoveryReason:old.reason});
      return {persist:true,facts};
    }
    const signature=JSON.stringify([input.reason,input.phase,input.market,
      facts.refusalReason??null,facts.refusalStage??null,facts.historyMappingStage??null]);
    if(old && old.signature===signature && input.nowMs>=old.lastMs && input.nowMs-old.lastMs<intervalMs){
      old.repeats++;
      return {persist:false,facts};
    }
    if(old?.repeats)Object.assign(facts,{coalescedRecoveryObservations:old.repeats,previousRecoveryReason:old.reason});
    if(!states.has(input.key)&&states.size>=512)states.delete(states.keys().next().value!);
    states.set(input.key,{signature,reason:input.reason,lastMs:input.nowMs,repeats:0});
    return {persist:true,facts};
  };
}
