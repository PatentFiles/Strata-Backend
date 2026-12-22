import {performance} from 'node:perf_hooks';

const RELEASE_CONNECT_MS=90_000; // Leave at least 150 s of the 240 s slot for launch, checks and teardown.
export const ATTEMPT_MS=10_000;
const WATCHDOG_MS=ATTEMPT_MS+500;
const CLEANUP_MS=2_000;
const NETWORK_CODES=new Set(['ETIMEDOUT','ECONNREFUSED','ECONNRESET','ENOTFOUND','EAI_AGAIN','EPIPE']);
const CONFIG_CODES=new Set(['database_protocol_invalid','database_host_override_not_supported','database_host_required',
 'database_tls_mode_invalid','database_tls_verification_required','database_tls_url_override_not_supported',
 'database_tls_ca_invalid','database_unix_socket_tls_not_supported']);

/** Only fixed categories are loggable. Permanent failures outrank transient text. */
export function classifyReadinessError(error){
 const message=String(error?.message??error??'');
 const code=String(error?.code??'');
 const reject=(stage,code)=>({retryable:false,stage,code});
 if(message==='database_connect_budget')return reject('database_connect','CONNECT_BUDGET');
 if(CONFIG_CODES.has(message))return reject(message.includes('tls')?'database_tls':'database_connect',message);
 if(/^database_/.test(message))return reject('database_connect','CONFIG');
 if(/^28[A-Z0-9]{3}$/.test(code)||/password authentication failed|SASL|role .* does not exist|no pg_hba/i.test(message))
  return reject('database_auth','AUTH');
 if(/certificate|unable to verify|self[- ]signed|\bTLS\b|\bSSL\b/i.test(message)||/^(ERR_(TLS|SSL)_|CERT_|UNABLE_TO_|DEPTH_ZERO_)/.test(code))
  return reject('database_tls','TLS');
 if(/^(42|3D|3F|23|25)[A-Z0-9]{3}$/.test(code))return reject(null,'CHECK_FAILED');
 if(code==='EMAXCONNSESSION'||code==='ECHECKOUTFAILED'||/\b(?:EMAXCONNSESSION|ECHECKOUTFAILED)\b|max clients reached in session mode/i.test(message))
  return {retryable:true,stage:'database_pool',code:'EMAXCONNSESSION'};
 if(NETWORK_CODES.has(code)||(!code&&/^(timeout expired|connection terminated due to connection timeout)$/i.test(message)))
  return {retryable:true,stage:'database_connect',code:NETWORK_CODES.has(code)?code:'CONNECT'};
 return reject(null,'CHECK_FAILED');
}

export function launchFailureReason(error){
 const code=String(error?.code??'');
 const message=String(error?.message??'');
 if(code==='ENOENT'||/build-manifest\.json/.test(message))return 'build_manifest_missing';
 if(error instanceof SyntaxError||/JSON/.test(message)&&/manifest/i.test(message))return 'build_manifest_invalid';
 if(code==='ERR_ASSERTION')return 'identity_assertion';
 return 'launch_failed';
}

export function sanitizedReadinessFailure(stage,error){
 const classified=classifyReadinessError(error);
 return {event:'railway_readiness_failed',stage:stage==='database_connect'?(classified.stage??stage):stage,code:classified.code};
}

// No SQL or route transition runs inside this loop. Never open a second
// connection after ambiguous cleanup. The normal pg connection timeout remains.
async function bounded(client,work,ms){
 let timer;
 try{
  return await Promise.race([work(),new Promise((_,reject)=>{
   timer=setTimeout(()=>{
    reject(Error('database_connect_budget'));
    client.connection?.stream?.destroy();
   },ms);
  })]);
 }finally{clearTimeout(timer)}
}

export async function connectReadinessClient(createClient,{
 attempts=12,delayMs,sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms)),
 now=()=>performance.now(),random=Math.random
}={}){
 const deadline=now()+RELEASE_CONNECT_MS;
 const fits=()=>deadline-now()>=WATCHDOG_MS+CLEANUP_MS;
 for(let attempt=1;attempt<=attempts;attempt++){
  if(!fits())throw Error('database_connect_budget');
  const client=createClient();
  try{
   await bounded(client,()=>client.connect(),WATCHDOG_MS);
   if(now()>deadline-CLEANUP_MS)throw Error('database_connect_budget');
   return client;
  }catch(error){
   await bounded(client,()=>client.end(),CLEANUP_MS);
   const classified=classifyReadinessError(error);
   if(!classified.retryable||attempt===attempts)throw error;
   // Stagger replicas even when the pool returns an immediate rejection.
   const floor=attempt===1?3000:6000;
   const wait=delayMs??(floor+Math.floor(random()*floor));
   if(deadline-now()<wait+WATCHDOG_MS+CLEANUP_MS)throw error;
   console.error(JSON.stringify({event:'railway_readiness_retry',stage:classified.stage,code:classified.code,attempt,waitMs:wait}));
   await sleep(wait);
  }
 }
 throw Error('database_connect_budget');
}
