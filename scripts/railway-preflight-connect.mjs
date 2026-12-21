const SECRETISH=/postgres(?:ql)?:\/\/\S+|password[=:][^\s]+|DATABASE_URL|BEGIN CERTIFICATE|PRIVATE KEY/i;

/** Classify readiness connection failures without echoing secrets, hosts or SQL. */
export function classifyReadinessError(error){
 const message=String(error?.message??error??'');
 const code=String(error?.code??'');
 if(/EMAXCONNSESSION|ECHECKOUTFAILED|max clients reached/i.test(message))
  return {retryable:true,stage:'database_pool',code:'EMAXCONNSESSION'};
 if(/timeout|ETIMEDOUT|ECONNREFUSED|ECONNRESET|ENOTFOUND|EAI_AGAIN|EPIPE/i.test(message+' '+code))
  return {retryable:true,stage:'database_connect',code:/^[A-Z0-9_]+$/.test(code)?code:'CONNECT'};
 if(/^database_tls_/.test(message)||/certificate|unable to verify|self[- ]signed|TLS|SSL/i.test(message))
  return {retryable:false,stage:'database_tls',code:message.startsWith('database_')?message.slice(0,64):'TLS'};
 if(/^database_/.test(message))
  return {retryable:false,stage:'database_connect',code:message.slice(0,64)};
 if(/password authentication failed|SASL|role .* does not exist/i.test(message))
  return {retryable:false,stage:'database_auth',code:'AUTH'};
 return {retryable:false,stage:null,code:/^[A-Z0-9_]+$/.test(code)?code:'CHECK_FAILED'};
}

export function launchFailureReason(error){
 const code=String(error?.code??'');
 const message=String(error?.message??'');
 if(code==='ENOENT'||/build-manifest\.json/.test(message))return 'build_manifest_missing';
 if(error instanceof SyntaxError||/JSON/.test(message)&&/manifest/i.test(message))return 'build_manifest_invalid';
 if(code==='ERR_ASSERTION')return 'identity_assertion';
 if(SECRETISH.test(message))return 'launch_failed';
 return 'launch_failed';
}

export function sanitizedReadinessFailure(stage,error){
 const classified=classifyReadinessError(error);
 return {event:'railway_readiness_failed',stage:classified.stage??stage,code:classified.code};
}

/** Open one read-only preflight client. Session-pool exhaustion is retried;
 * TLS identity, auth and schema failures still fail closed immediately. */
export async function connectReadinessClient(createClient,{attempts=20,delayMs=3000,sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms))}={}){
 let last;
 for(let attempt=1;attempt<=attempts;attempt++){
  const client=createClient();
  try{
   await client.connect();
   return client;
  }catch(error){
   last=error;
   try{await client.end?.();}catch{}
   const classified=classifyReadinessError(error);
   if(!classified.retryable||attempt===attempts){
    if(classified.stage)error.readinessStage=classified.stage;
    throw error;
   }
   console.error(JSON.stringify({event:'railway_readiness_retry',stage:classified.stage,code:classified.code,attempt}));
   await sleep(delayMs);
  }
 }
 throw last;
}
