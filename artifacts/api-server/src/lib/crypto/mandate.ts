import { jsonRpc } from './rpc';
import { parseUnits,formatUnits } from './amounts';

export const methods = ['swing','trend','grid','whales','arbitrage','momentum'] as const;
export type Method = typeof methods[number];
export const sectors = ['all','gaming','meme','ai','defi','new','revival'] as const;
export const networks:Record<string,number> = {
  ethereum:1,base:8453,avalanche:43114,arbitrum:42161,optimism:10,polygon:137,bsc:56,solana:0,
};
// Native Circle USDC only. No implicit bridge or USD parity assumption.
export const usdc:Record<number,string> = {
  1:'0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48',8453:'0x833589fcd6edb6e08f4c7c32d4f71b54bda02913',
  43114:'0xb97ef9ef8734c71904d8002f8b6bc66dd9c48a6e',42161:'0xaf88d065e77c8cc2239327c5edb3a432268e5831',
  10:'0x0b2c639c533813f4aa9d7837caf62653d097ff85',137:'0x3c499c542cef5e3811e1192ce70d8cc03d5c3359',
};
export function check(ok:unknown,reason:string):asserts ok {if(!ok)throw new Error(reason);}
export function addressOf(v:unknown){
  check(typeof v==='string' && /^0x[\da-f]{40}$/i.test(v) && !/^0x0{40}$/i.test(v),'invalid_address');
  return v.toLowerCase();
}
export type Rule={id:Method; enabled:boolean; budget:string; percent:number; compound:boolean; ceiling:string};
export type Mandate={selection:'auto'|'manual'; sector:typeof sectors[number]; tokens:string[]; excluded:string[]; watched:string[]; rules:Rule[]};
export const micros=(v:string)=>parseUnits(v,6);
export const display=(v:bigint)=> (v<0n?'-':'')+formatUnits(v<0n?-v:v,6);
function money(v:unknown){
  check(typeof v==='string'&&/^(0|[1-9]\d{0,10})(\.\d{1,6})?$/.test(v),'invalid_usdc');
  return display(micros(v));
}
function addresses(v:unknown){
  check(Array.isArray(v)&&v.length<=100,'invalid_list');
  return [...new Set(v.map(addressOf))];
}
export function validatePlan(raw:unknown):Mandate{
  check(!!raw && typeof raw==='object','invalid_plan');
  const p=raw as Mandate;
  check(['auto','manual'].includes(p.selection)&&sectors.includes(p.sector),'invalid_selection');
  const tokens=addresses(p.tokens), excluded=addresses(p.excluded), watched=addresses(p.watched);
  check(p.selection==='auto'||tokens.length>0,'missing_contract');
  check(tokens.every(t=>!excluded.includes(t)),'excluded_contract');
  check(Array.isArray(p.rules)&&p.rules.length===methods.length,'invalid_rules');
  const rules=methods.map(id=>{
    const r=p.rules.find(s=>s?.id===id);
    check(r&&typeof r.enabled==='boolean'&&typeof r.compound==='boolean','invalid_rule');
    check(Number.isInteger(r.percent)&&r.percent>=1&&r.percent<=100,'invalid_percent');
    const budget=money(r.budget), ceiling=r.compound?money(r.ceiling):budget;
    check((!r.enabled||micros(budget)>0n)&&micros(ceiling)>=micros(budget),'invalid_budget');
    return {id,enabled:r.enabled,compound:r.compound,budget,ceiling,percent:r.percent};
  });
  return {selection:p.selection,sector:p.sector,tokens,excluded,watched,rules};
}
export type Entry={strategy:Method;delta:string;net:string;held:string;open:boolean};
const min=(a:bigint,b:bigint)=>a<b?a:b;
export function allocate(plan:Mandate, balance:bigint|null, ledger:Entry[]){
  let total=0n;
  const lines=plan.rules.map(rule=>{
    const e=ledger.find(x=>x.strategy===rule.id);
    const cash=micros(rule.budget)+BigInt(e?.delta??0);
    const realized=BigInt(e?.net??0);
    const cap=min(micros(rule.ceiling),micros(rule.budget)+(rule.compound?realized:min(0n,realized)));
    // The entire envelope stays assigned, even if the strategy is paused.
    const funded=min(cash,cap);
    check(funded>=0n,'capital_deficit');
    total+=funded;
    const held=BigInt(e?.held??0);
    const amount=min(funded-held,cap*BigInt(rule.percent)/100n);
    return {...rule,assigned:display(funded),held:display(held),realized:display(realized),
      entry:display(!rule.enabled||amount<=0n||e?.open?0n:amount),open:e?.open??false};
  });
  const covered=balance!==null&&balance>=total;
  return {balance:balance===null?null:display(balance),assigned:display(total),covered,
    unassigned:balance===null?null:display(balance-total),
    lines:lines.map(l=>({...l,entry:covered?l.entry:'0'}))};
}
export async function confirmedUSDC(chain:number, wallet:string){
  const token=usdc[chain]; if(!token)return null;
  const data='0x70a08231'+addressOf(wallet).slice(2).padStart(64,'0');
  const [id,read]=await Promise.all([
    jsonRpc<string>(chain,'eth_chainId',[],{timeoutMs:2000,maxAgeMs:0}),
    jsonRpc<string>(chain,'eth_call',[{to:token,data},'latest'],{timeoutMs:2500,maxAgeMs:0}),
  ]);
  if(!id.ok||!id.value||Number(id.value)!==chain||!read.ok||!read.value||!/^0x[\da-f]{64}$/i.test(read.value))return null;
  return BigInt(read.value);
}
