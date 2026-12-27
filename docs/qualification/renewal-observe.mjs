// Run only inside the dedicated Railway container, over provider SSH without a PTY.
// The long-running park mode does not open a socket, read a password or contact PostgreSQL.
import {check,digest,direct,lines,release,scope,send,service,uuid} from './renewal-host.mjs';
const env=process.env;
async function main(){
 const [mode,sha,manifest,deployment]=process.argv.slice(2);
 const park=mode==='park';
 check((park?process.argv.length===5:mode==='once'&&process.argv.length===6)&&
  env.RAILWAY_SERVICE_ID===service&&env.STRATA_RENEWAL_RESTRICTED_HOST_ID===service&&
  env.RAILWAY_ENVIRONMENT_ID==='76dec66a-693b-41b3-9a28-70278bad6a8f'&&
  env.RAILWAY_PROJECT_ID==='e254aec8-5b93-4938-b344-1020d5f854b4'&&
  env.RAILWAY_GIT_BRANCH==='main'&&env.RAILWAY_GIT_REPO_NAME==='Strata-Backend'&&
  env.RAILWAY_GIT_REPO_OWNER==='PatentFiles'&&env.RAILWAY_GIT_COMMIT_SHA===sha&&
  uuid(env.RAILWAY_DEPLOYMENT_ID)&&env.STRATA_MEMBER_READ_BUDGET==='experimental_v1'&&
  !('PGPASSFILE' in env)&&['true','false'].includes(env.STRATA_RENEWAL_RESTRICTED_HOST_ENABLED));
 const {m,entry}=release(sha,manifest,'restricted');
 if(park){
   console.log(JSON.stringify({event:'renewal_package_verified',revision:sha,execution:'NONE',db:false,activated:false}));
   setInterval(()=>{},3600000);
   return;
 }
 check(env.STRATA_PUBLIC_SELF_SERVICE_ENABLED==='true'&&deployment===env.RAILWAY_DEPLOYMENT_ID&&env.STRATA_RENEWAL_RESTRICTED_HOST_ENABLED==='true'&&
   !process.stdin.isTTY&&!process.stdout.isTTY&&
   ['STRATA_RENEWAL_DELIVERY_PASSWORD','STRATA_RENEWAL_PROOF_PASSWORD','STRATA_DATABASE_CA_CERT'].every(k=>!!env[k])&&
   env.STRATA_RENEWAL_DELIVERY_PASSWORD!==env.STRATA_RENEWAL_PROOF_PASSWORD);
 const pin=scope(m,{proofLogin:env.STRATA_RENEWAL_PROOF_LOGIN,proofOid:Number(env.STRATA_RENEWAL_PROOF_OID),
   loginOid:Number(env.STRATA_RENEWAL_DELIVERY_OID)});
 const {prepareRenewalProofHost}=await import(entry.href);
 const proof=await direct(pin.proofLogin,env.STRATA_DATABASE_CA_CERT,()=>env.STRATA_RENEWAL_PROOF_PASSWORD);
 const input=lines(process.stdin);
 let ready;
 try{
   ready=await prepareRenewalProofHost(proof,pin);
   check(ready.kind==='AWAITING_REVIEW'&&ready.authority==='NONE');
   await send(process.stdout,['PIN',deployment,sha,manifest,ready.spki].join(' '));
   const instruction=await input.read(180000);
   const plan=instruction.split(' ')[2];
   check(digest(plan)&&instruction==='OBSERVE '+ready.spki+' '+plan);
   const outcome=await ready.observe(ready.spki,plan,()=>send(process.stdout,'LISTENING '+plan));
   check(outcome.status==='OBSERVATION_ONLY'&&outcome.authority==='NONE');
   await send(process.stdout,'OBSERVATION_ONLY');
 }finally{
   input.close();
   try{await ready?.close()}finally{await proof.end()}
 }
}
main().catch(()=>{process.stderr.write('renewal_observer_unavailable\n');process.exitCode=1});
