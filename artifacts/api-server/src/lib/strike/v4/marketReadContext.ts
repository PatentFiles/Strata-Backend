import {AsyncLocalStorage} from 'node:async_hooks';
type StrikeMarketJsonReader=(path:string,signal?:AbortSignal)=>Promise<Record<string,unknown>>;

const context=new AsyncLocalStorage<{read:StrikeMarketJsonReader;active:boolean}>();
export function currentStrikeMarketReader():StrikeMarketJsonReader|undefined {
 const state=context.getStore();
 if(state&&!state.active)throw Error('strike_market_read_scope_expired');
 return state?.read;
}
export async function withStrikeMarketReader<T>(read:StrikeMarketJsonReader,work:()=>Promise<T>):Promise<T>{
 const state={read,active:true};
 try{return await context.run(state,work);}finally{state.active=false;}
}
