// This module is only loaded after the local PG17, role, deployment and
// orders-disabled checks in collectDisposableDrain. No live transport.
import {constants,createPublicKey,generateKeyPairSync,randomUUID,sign,verify} from "node:crypto";
import {canonical} from "../v13-production/types";
import {getScopedKalshiJson} from "../kalshiAccountClient";
import {PERSONAL_KALSHI_HOST,readOwnedKalshiFeeds} from "./personalExchangeRead";

export type DisposableOptions={
 bridge:string; target:string; bridgeTree:string; targetTree:string;
 read?:typeof readOwnedKalshiFeeds;
 scheduled?:(owner:string,account:string)=>boolean;
 beforeInsert?:()=>Promise<void>;
 inventory?:"absent"|"incomplete"|"replay"|"expired"|"wrong-build"|"tampered"|"changed";
 onVerifiedGet?:()=>void;
};
function reader(onGet?:()=>void):typeof readOwnedKalshiFeeds{
 return async(creds,at)=>{
  const paths=new Set(["portfolio/balance","portfolio/fills","historical/fills","portfolio/orders",
   "historical/orders","portfolio/positions","portfolio/settlements"].map(p=>"/trade-api/v2/"+p));
  const key=createPublicKey(creds.privateKey);
  const mock:typeof fetch=async(input,init)=>{
   const url=new URL(String(input)),h=new Headers(init?.headers),time=h.get("KALSHI-ACCESS-TIMESTAMP");
   if(init?.method!=="GET"||url.origin!==PERSONAL_KALSHI_HOST||!paths.delete(url.pathname)||
     url.searchParams.get("subaccount")!=="1"||url.searchParams.get("exchange_index")!=="2"||
     h.get("KALSHI-ACCESS-KEY")!==creds.keyId||!time||!/^\d+$/.test(time)||
     !verify("sha256",Buffer.from(time+"GET"+url.pathname),
       {key,padding:constants.RSA_PKCS1_PSS_PADDING,saltLength:32},
       Buffer.from(h.get("KALSHI-ACCESS-SIGNATURE")??"","base64")))throw Error("synthetic_get_refused");
   onGet?.();
   const part=url.pathname.split("/").at(-1)!;
   const reply=part==="balance"?{balance_dollars:"45.000000",subaccount:1,exchange_index:2}:
    {[part==="positions"?"market_positions":part]:[],cursor:""};
   return Response.json(reply);
  };
  const data=await readOwnedKalshiFeeds(creds,at,(material,path,query)=>
    getScopedKalshiJson(material,path,query,mock,PERSONAL_KALSHI_HOST));
  if(paths.size)throw Error("synthetic_get_missing");
  return data;
 };
}
export function disposable(options:DisposableOptions){
 const {bridge,bridgeTree,target,targetTree,inventory:mode}=options;
 const {publicKey,privateKey}=generateKeyPairSync("ed25519");
 const identity={bridge,bridgeTree,target,targetTree,project:randomUUID(),environment:randomUUID(),
   service:randomUUID(),deployment:randomUUID(),replica:randomUUID()};
 const id=randomUUID(),observedAtMs=Date.now()-(mode==="expired"?5001:0);
 let n=0;
 return {
  identity:()=>identity,
  scheduled:options.scheduled??(()=>false),
  beforeInsert:options.beforeInsert,
  read:options.read??reader(options.onVerifiedGet),
  inventory:async(binding:typeof identity & {generation:string;windowId:string})=>{
   const payload={version:"STRATA_DRAIN_INVENTORY_V1",id,observedAtMs,...binding,
     activeReplicas:[identity.replica],processes:1,previousReplicasDrained:true,deploymentFrozen:true};
   if(mode==="incomplete")payload.activeReplicas.push(randomUUID());
   if(mode==="wrong-build")payload.targetTree="f".repeat(40)===targetTree?"a".repeat(40):"f".repeat(40);
   if(mode==="replay")payload.windowId=randomUUID();
   if(mode==="changed"&&++n>1)payload.id=randomUUID();
   const signature=sign(null,Buffer.from(canonical(payload)),privateKey).toString("base64");
   if(mode==="tampered")payload.id=randomUUID();
   return {key:publicKey,document:mode==="absent"?"":JSON.stringify({payload,signature})};
  }
 };
}
