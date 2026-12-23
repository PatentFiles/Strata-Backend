// Isolated private child. Parent cannot send SQL, key material or a callback.
import {Client} from 'pg';
import {generateKeyPairSync,randomUUID} from 'node:crypto';
import {verifyPair} from './renewal-wire.review';
import {createRestrictedCollector} from './renewal-observer.review';
import {dedicatedSignerFingerprint} from '../../artifacts/api-server/src/lib/strata/commissioning';
import {inspectOwnerSignedExchangeReleaseProof as actual} from '../../artifacts/api-server/src/lib/strata/ownerSignedExchangeReleaseProof';
if(!process.send||process.env.NODE_ENV!=='test'||process.env.STRATA_OFFLINE_ORDERS_DISABLED!=='true'||process.env.HOME!==process.cwd())throw Error('local only');
const material={keyId:randomUUID(),privateKey:generateKeyPairSync('rsa',{modulusLength:2048}).privateKey.export({format:'pem',type:'pkcs8'})};
const fp=dedicatedSignerFingerprint(material.keyId,material.privateKey as string)!;
const rc=new Client({host:process.cwd(),port:48659,database:'postgres',user:'maintenance_fixture'});
await rc.connect();
let mode='flat',observer=createRestrictedCollector();
globalThis.__iso_signed=async (id:string,options:any)=>actual(id,{...options,material:async()=>material,
 read:async (_m:any,ms:number)=>({ok:true,observedAtMs:ms,historicalCoverageComplete:mode!=='incomplete',
  cashMicros:mode==='mismatch'?'1':'45000000',orders:[],fills:[],settlements:[],positions:mode==='open'?[{ticker:'synthetic',position_fp:'1'}]:[]})} as never);
process.on('message',async(m:any)=>{
 if(m.cmd==='stop'){await rc.end();process.disconnect();return}
 if(m.cmd==='next'){observer=createRestrictedCollector();process.send!({spki:observer.spki});return}
 const delivery=new Client({host:process.cwd(),port:48659,database:'postgres',user:'strata_renewal_delivery_v1'});
 try{
   mode=m.mode;await delivery.connect();
   if(m.cmd==='swapped'){
     try{await verifyPair(rc,delivery,m.pin);process.send!({refused:'accepted'})}
     catch(e){process.send!({refused:e.message==='unverified_channel'?'unverified_channel':'unexpected'})}
     return;
   }
   process.send!(await observer.publish(delivery,rc,m.pin,m.plan,m.nonce))
 }
 catch(e){process.send!({refused:['observer_spent','observer_pin_refused','observer_bundle_changed','build_unverified','observation_unconfirmed_no_retry'].includes(e.message)?e.message:'other'})}
 finally{await delivery.end()}
});
process.send!({fp});
