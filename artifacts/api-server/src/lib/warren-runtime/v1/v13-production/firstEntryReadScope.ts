import {AsyncLocalStorage} from "node:async_hooks";

// Scheduling scope only. No row, grant or authorization survives a query.
// Only an exact pinned first-entry invocation can select a different SQL plan.
const reads=new AsyncLocalStorage<{owner:string;account:string;sha:string;active:boolean;classPolicy?:string}>();
export async function withFirstEntryReads<T>(owner:string,account:string,run:()=>Promise<T>,classPolicy?:string):Promise<T>{
 const scope={owner,account,sha:process.env.RAILWAY_GIT_COMMIT_SHA??"",active:true,classPolicy};
 try{return await reads.run(scope,run);}finally{scope.active=false;}
}
export function firstEntryReads(owner:string,account:string,sha:string){
 const current=reads.getStore();
 return !!current?.active&&current.owner===owner&&current.account===account&&current.sha===sha&&
   /^[a-f0-9]{40}$/.test(sha)&&process.env.RAILWAY_GIT_COMMIT_SHA===sha&&
   process.env.STRATA_WARREN_DIRECT_FIRST_READ_BATCH_SHA===sha;
}

// This hint can select only the stronger locked read. Authority is proven
// inside the SQL statement itself and again by the original final wire guard.
export function classWireReads(owner:string,account:string,sha:string,policy:string) {
 return firstEntryReads(owner,account,sha)&&reads.getStore()?.classPolicy===policy&&
  /^[0-9a-f]{64}$/.test(policy)&&
  process.env.STRATA_WARREN_DIRECT_CHAMPION_IOC_V2_SHA===sha;
}
