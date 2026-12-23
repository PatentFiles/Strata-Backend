// Private collector only. Neither a pool nor a general database proxy.
// Only two reviewed quota imports can see this deliberately narrow interface.
import {AsyncLocalStorage} from 'node:async_hooks';
import {performance} from 'node:perf_hooks';
import {BALANCE_IDENTITY_RESERVATION_SQL,BALANCE_RESERVATION_SQL} from '../../artifacts/api-server/src/lib/strata/kalshiBalanceQuota';
import {MEMBER_READ_ADMISSION_SQL,MEMBER_READ_BINDING_SQL} from '../../artifacts/api-server/src/lib/strata/kalshiMemberReadBudget';
import {digest,hash,must,type Challenge,type Link} from './renewal-wire.review';

type Scope=Pick<Challenge,'owner_id'|'account'|'fingerprint'|'created_ms'>;
type RequestScope={session:Link;bound:Readonly<Scope>;active:boolean;balance:boolean;end:number;
 mode:string|undefined;publicScope:string|undefined;binding?:string};
const local=new AsyncLocalStorage<RequestScope>();
const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const closed='renewal_quota_scope_refused';
function current(s:RequestScope|undefined):asserts s is RequestScope {
 must(!!s&&s.active&&s.session.getTransactionStatus()==='I'&&
  s.mode===process.env.STRATA_MEMBER_READ_BUDGET&&s.publicScope===process.env.STRATA_PUBLIC_SELF_SERVICE_ENABLED,closed);
 const age=Date.now()-Number(s.bound.created_ms);
 must(age>=0&&age<=5000&&performance.now()<=s.end,'renewal_quota_expired');
}
export async function withObserverQuota<T>(session:Link,row:Scope,read:()=>Promise<T>):Promise<T>{
 const {owner_id,account,fingerprint,created_ms}=row;
 must(!local.getStore()&&uuid.test(owner_id)&&!!account&&digest(fingerprint)&&Number.isSafeInteger(Number(created_ms)),closed);
 const s:RequestScope={session,bound:Object.freeze({owner_id,account,fingerprint,created_ms}),
  active:true,balance:false,end:performance.now()+5000-(Date.now()-Number(created_ms)),
  mode:process.env.STRATA_MEMBER_READ_BUDGET,publicScope:process.env.STRATA_PUBLIC_SELF_SERVICE_ENABLED};
 current(s);
 try{const value=await local.run(s,read);current(s);return value}
 finally{s.active=false}
}

// Use the existing reservation statements, identity resolution, pricing and waits
// verbatim. Do not admit another query, another signer, another owner or a pool.
export const pool=Object.freeze({async query(sql:string,values:unknown[]){
 const s=local.getStore();current(s);
 must(Array.isArray(values),closed);
 const v=values.slice(),{account,owner_id,fingerprint}=s.bound;
 const slot=sql===BALANCE_IDENTITY_RESERVATION_SQL||sql===BALANCE_RESERVATION_SQL;
 if(slot){
  const key=sql===BALANCE_IDENTITY_RESERVATION_SQL?fingerprint:hash('strata:kalshi:balance:member:'+owner_id+':v1');
  must(!s.balance&&v.length===1&&v[0]===key,closed);
  s.balance=true;
 }else{
  const admission=sql===MEMBER_READ_ADMISSION_SQL;
  must(s.balance&&s.mode==='experimental_v1'&&(admission||sql===MEMBER_READ_BINDING_SQL)&&
   v.length===(admission?6:4)&&v[3]===fingerprint&&
   (s.publicScope==='true'?v[0]===null&&v[2]===null&&(v[1]===null||v[1]===owner_id)
    :v[0]===account&&v[1]===owner_id&&typeof v[2]==='string'&&uuid.test(v[2]))&&
   (!admission||typeof v[4]==='boolean'&&(v[5]===10||v[4]===false&&v[5]===60)),closed);
 }
 const result=await s.session.query(sql,v);
 current(s);
 if(!slot){
  const row=result.rows[0];
  must(result.rowCount===1&&row?.binding_verified===true&&typeof row.binding_token==='string',closed);
  const binding=JSON.parse(row.binding_token);
  must(Array.isArray(binding)&&binding.length===5&&uuid.test(binding[0])&&binding[1]==='restricted_execution'&&
    binding[2]===account&&binding[3]===owner_id&&uuid.test(binding[4])&&(v[2]===null||binding[4]===v[2])&&
    (s.binding===undefined||s.binding===row.binding_token),closed);
  s.binding=row.binding_token;
 }
 return result;
}});
