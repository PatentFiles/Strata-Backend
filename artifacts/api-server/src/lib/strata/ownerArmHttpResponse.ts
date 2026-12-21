/** Deliver the committed PREPARING receipt immediately, then finish the same
 * financial checks in the existing server task. Never emit a second HTTP
 * response, start a worker, or replay the owner ARM mutation. */
export async function sendDurableArmResponse<T>(
  prepare:(accept:(receipt:T)=>void)=>Promise<T>,
  send:(value:T)=>void,
):Promise<void>{
  let sent=false;
  const sendOnce=(value:T)=>{
    if(sent)return;
    sent=true;
    send(value);
  };
  const result=await prepare(sendOnce);
  sendOnce(result);
}
