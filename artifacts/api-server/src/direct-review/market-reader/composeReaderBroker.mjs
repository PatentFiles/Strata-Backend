import {createHash,timingSafeEqual} from 'node:crypto';
import {openReaderBroker} from './persistentReaderBroker.mjs';
import {openVolumeSigner} from './volumeSigner.mjs';

const refused=()=>{throw Error('isolated_reader_composition_refused')};
const H=/^[a-f0-9]{64}$/;

// Private single-service composition. Never load this from default worker/web main.
export async function composeReaderBroker(config) {
 if(config?.profile!=='private-market-reader-orders-disabled'||
   !Buffer.isBuffer(config.integrityKey)||!Buffer.isBuffer(config.volumeMasterKey)||
   config.integrityKey.length!==32||config.volumeMasterKey.length!==32||
   timingSafeEqual(config.integrityKey,config.volumeMasterKey)||
   config.brokerDirectory===config.signerDirectory||typeof config.isOwnerScopeCurrent!=='function'||
   typeof config.enrollment?.checkExactOwnerIntent!=='function'||
   typeof config.enrollment?.createExactReadKey!=='function'||
   typeof config.enrollment?.readIndependentlyReviewedAssociation!=='function')return null;
 const current=scope=>config.isOwnerScopeCurrent(scope)===true;
 const signer=await openVolumeSigner({directory:config.signerDirectory,masterKey:config.volumeMasterKey,
   authorize:scope=>current(scope),providerIO:config.fixedProviderTransport,clock:config.clock,timeoutMs:config.timeoutMs});
 if(!signer)return null;
 return openReaderBroker({directory:config.brokerDirectory,integrityKey:config.integrityKey,
   active:current,clock:config.clock,timeoutMs:config.timeoutMs,
   keys:{
     getOrCreateForReference:(id,scope,signal)=>signer.getOrCreateForReference(id,scope,signal),
     retireUnusedHandle:(id,scope,signal)=>signer.retireUnusedHandle(id,scope,signal),
     openVerifiedPair:(scope,id,key,fingerprint,ticker,signal)=>
       signer.openExactPair(scope,id,key,ticker,signal,fingerprint),
   },
   enrollment:{
     checkExactOwnerIntent:(approval,pins,signal)=>config.enrollment.checkExactOwnerIntent(approval,pins,signal),
     createExactReadKey:(payload,signal)=>config.enrollment.createExactReadKey(payload,signal),
     readIndependentEnrollment:async(req,signal)=>{
       // Reviewed association must bind original request AND persisted key public half.
       // IDs/name hints or successful create replies are not association proof.
       const {keyHandle,...associationRequest}=req;
       const a=await config.enrollment.readIndependentlyReviewedAssociation(associationRequest,signal);
       if(!a||a.requestReference!==req.requestReference||a.publicFingerprint!==req.publicFingerprint||
         typeof a.reviewDigest!=='string'||!H.test(a.reviewDigest)||signal.aborted||
         !a.scope||Object.keys(req.scope).some(k=>a.scope[k]!==req.scope[k])||
         (req.venueKeyRefHint&&req.venueKeyRefHint!==a.venueKeyRef))return refused();
       const observed=await signer.verifyReaderMetadata(req.scope,keyHandle,a.venueKeyRef,signal);
       if(observed.publicFingerprint!==req.publicFingerprint||observed.subaccount!==req.scope.subaccount)return refused();
       const metadataDigest=createHash('sha256').update(JSON.stringify({
         review:a.reviewDigest,request:req.requestReference,fingerprint:observed.publicFingerprint,
         subaccount:observed.subaccount,exchangeIndex:req.scope.exchangeIndex,keyType:observed.keyType,scope:observed.scope,
       })).digest('hex');
       return {requestReference:req.requestReference,publicFingerprint:observed.publicFingerprint,
         subaccount:observed.subaccount,keyType:observed.keyType,scopes:[observed.scope],venueKeyRef:a.venueKeyRef,metadataDigest};
     },
   },
 });
}
