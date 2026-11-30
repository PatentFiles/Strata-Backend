/** Coalesce only simultaneous reads of the current public market. There is no
 * successful-result cache: the next read starts a new upstream snapshot.
 * A different 15-minute market window never joins the previous window's read. */
export function createCurrentMarketSingleFlight<T>(
 read:(signal:AbortSignal)=>Promise<T>,
 now:()=>number=Date.now,
):(signal?:AbortSignal)=>Promise<T>{
 type Flight={controller:AbortController;result:Promise<T>;waiters:number};
 const flights=new Map<number,Flight>();
 return async(signal)=>{
  signal?.throwIfAborted();
  const at=now();
  if(!Number.isSafeInteger(at)||at<0)throw Error("current_market_single_flight_clock_invalid");
  const window=Math.floor(at/900_000);
  let entry=flights.get(window);
  if(!entry){
   const controller=new AbortController();
   const created:Flight={controller,waiters:0,result:Promise.resolve().then(()=>read(AbortSignal.any([controller.signal,AbortSignal.timeout(5000)])))};
   entry=created;
   flights.set(window,created);
   const clear=()=>{if(flights.get(window)===created)flights.delete(window);};
   void created.result.then(clear,clear);
  }
  const joined=entry;
  joined.waiters++;
  return new Promise<T>((resolve,reject)=>{
   let finished=false;
   const end=()=>{
    if(finished)return false;
    finished=true;
    signal?.removeEventListener("abort",aborted);
    joined.waiters--;
    return true;
   };
   const aborted=()=>{
    if(!end())return;
    if(joined.waiters===0&&flights.get(window)===joined){
     flights.delete(window);
     joined.controller.abort(signal?.reason);
    }
    reject(signal?.reason);
   };
   signal?.addEventListener("abort",aborted,{once:true});
   if(signal?.aborted)aborted();
   void joined.result.then(value=>{if(end())resolve(value);},error=>{if(end())reject(error);});
  });
 };
}
