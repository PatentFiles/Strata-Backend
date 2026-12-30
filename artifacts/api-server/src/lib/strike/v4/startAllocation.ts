import { AsyncLocalStorage } from "node:async_hooks";

export type StartAllocation = Readonly<{policyHash:string; ceilingCents:number}>;
// STRIKE-local consent is only valid during the authenticated START call.
// It can never create or modify the server's owner fence. The STRIKE
// scheduler independently requires that fence and checks the current policy.
const choice=new AsyncLocalStorage<{value:StartAllocation;active:boolean}>();
export function strikeStartAllocation(){
 const state=choice.getStore();
 return state?.active ? state.value : undefined;
}
export async function withStrikeStartAllocation<T>(value:StartAllocation,run:()=>Promise<T>){
 const state={value:Object.freeze({...value}),active:true};
 try{return await choice.run(state,run);}
 finally{state.active=false;}
}
