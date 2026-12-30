// Private terminal only. Never register a route or launch this with the API.
// The operator verifies the live provider pins independently before use.
import {readFileSync,realpathSync} from 'node:fs';
import {createHash,randomUUID} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {createInterface} from 'node:readline/promises';
import {fileURLToPath} from 'node:url';
import {join} from 'node:path';
import {check,digest,direct,privateFile,revision,stopped,uuid} from './renewal-host.mjs';
import {once,preview,inspect} from './stopped-operator.review.mjs';

const root=fileURLToPath(new URL('../../',import.meta.url));
const hash=b=>createHash('sha256').update(b).digest('hex');
const sha=()=>execFileSync('git',['rev-parse','HEAD'],{cwd:root,encoding:'utf8',env:{PATH:process.env.PATH}}).trim();
function exactBuild(cfg){
 const git=(...args)=>execFileSync('git',args,{cwd:root,encoding:'utf8',env:{PATH:process.env.PATH}}).trim();
 const dir=join(root,'artifacts/api-server/dist');
 const manifest=JSON.parse(readFileSync(join(dir,'direct-owner-private-manifest.json'),'utf8'));
 const b=manifest.build;
 check(manifest.version==='STRATA_DIRECT_REVIEW_BUNDLE_V1'&&manifest.target==='private-owner'&&
  b.dirty===false&&b.provenance==='git-at-build'&&b.executionAuthority==='NONE'&&revision(b.revision)&&
  b.revision===cfg.backendRevision&&b.revision===cfg.issuerRevision&&b.revision===sha()&&
  b.tree===git('rev-parse','HEAD^{tree}')&&b.tree===cfg.tree&&
  git('status','--porcelain','--untracked-files=normal')===''&&
  digest(b.sourceSha256)&&b.sourceSha256===cfg.issuerSource&&
  hash(readFileSync(join(dir,'direct-owner-private.cjs')))===manifest.bundleSha256);
 return b;
}
const privateJson=f=>JSON.parse(readFileSync(privateFile(f),'utf8'));
function pins(cfg,build) {
 const {account,backendDeployment,backendRevision,issuerDeployment,issuerRevision,issuerSource,publicDigest,until}=cfg;
 check(typeof account==='string'&&/^strata-account-[0-9a-f]{24}$/.test(account)&&
  uuid(backendDeployment)&&uuid(issuerDeployment)&&backendDeployment!==issuerDeployment&&digest(publicDigest)&&
  typeof until==='string'&&new Date(until).toISOString()===until);
 return Object.freeze({account,revision:build.revision,source:build.sourceSha256,deployment:backendDeployment,
  issuerDeployment,backendDeployment,backendRevision,issuerRevision,issuerSource,publicDigest,until});
}
export async function enrollment(reader,cfg,build){
 const pin=pins(cfg,build);
 check(pin.revision===pin.backendRevision&&pin.revision===pin.issuerRevision&&pin.source===pin.issuerSource&&
  digest(pin.source)&&revision(pin.revision));
 const r=await reader.query(`SELECT b.spki,c.id AS old,c.valid_until AS expired,
  encode(sha256(convert_to(c.service_binding::text,'UTF8')),'hex') AS previous
  FROM private.stopped_signer_boot_v1 b CROSS JOIN private.strata_direct_review_custody_v1 c
  WHERE b.deployment=$1 AND b.revision=$2 AND b.created_at BETWEEN clock_timestamp()-interval '30 minutes' AND clock_timestamp()
    AND c.account_id=$3 AND c.revoked_at IS NULL AND c.valid_until<=clock_timestamp()
    AND c.valid_until=date_trunc('milliseconds',c.valid_until) AND $4::timestamptz>clock_timestamp()
    AND NOT EXISTS(SELECT FROM private.stopped_prepare_v1 p WHERE p.deployment=b.deployment)
    AND NOT EXISTS(SELECT FROM private.stopped_signer_request_v1 q WHERE q.deployment=b.deployment)
  LIMIT 2`,[pin.deployment,pin.revision,pin.account,pin.until]);
 check(r.rowCount===1);
 const {spki,old,expired,previous}=r.rows[0];
 check(hash(Buffer.from(spki,'hex'))===pin.publicDigest&&uuid(old)&&digest(previous)&&expired instanceof Date);
 return Object.freeze({...pin,spki,old,previous,expired:expired.toISOString(),next:randomUUID()});
}
let stage='private_operator_prerequisites_required';
async function main(){
 const [action,file,plan]=process.argv.slice(2);
 check((action==='renew'&&process.argv.length===4||action==='inspect'&&process.argv.length===5&&digest(plan))&&
  process.stdin.isTTY===true&&process.stdout.isTTY===true&&process.stderr.isTTY===true);
 stopped(process.env);
 check(!Object.keys(process.env).some(k=>/^(STRATA_RENEWAL_|RAILWAY_)/.test(k)));
 privateFile(process.env.PGPASSFILE);
 const cfg=privateJson(file);
 check(Object.keys(cfg).sort().join(',')==='account,backendDeployment,backendRevision,ca,issuerDeployment,issuerRevision,issuerSource,journal,publicDigest,tree,until');
 const build=exactBuild(cfg),pin=pins(cfg,build);
 const ca=readFileSync(privateFile(cfg.ca),'utf8');
 let writer,reader;
 try{
  stage='authenticated_operator_session_required';
  reader=await direct('postgres',ca);
  if(action==='inspect'){
   stage='independent_confirmation_unavailable';
   const {p}=privateJson(join(cfg.journal,plan+'.decision'));
   check(p.plan===plan&&Object.entries(pin).every(([key,v])=>v===p[key]));
   return await inspect(reader,cfg.journal,p);
  }
  writer=await direct('postgres',ca);
  stage='enrollment_or_preview_refused';
  const request=await enrollment(reader,cfg,build);
  const row=await preview(writer,request);
  stage='explicit_confirmation_required';
  const terminal=createInterface({input:process.stdin,output:process.stdout,terminal:true});
  let confirmation;
  try{
   console.log('Private technical renewal only. Execution stays disabled. No owner approval is issued.');
   console.log(JSON.stringify({...row,tree:build.tree,previousSlot:request.old,replacementSlot:request.next}));
   confirmation=await terminal.question('Enter RENEW STOPPED followed by one space and this exact plan digest to proceed.\n',
     {signal:AbortSignal.timeout(120000)});
  }finally{terminal.close()}
  check(confirmation==='RENEW STOPPED '+row.plan);
  exactBuild(cfg);
  stage='inspect_only_do_not_repeat';
  return (await once(writer,reader,cfg.journal,request,row,confirmation)).result;
 }finally{await Promise.allSettled([reader?.end(),writer?.end()])}
}
if(process.argv[1]&&realpathSync(process.argv[1])===fileURLToPath(import.meta.url)){
 try{
  const result=await main();
  if(result.status==='PREPARATION_UNCONFIRMED'||result.status==='OBSERVATION_RECORDED_UNVERIFIED'){
   console.error(result.status,result.phase??'INSPECTION_ONLY');
   process.exitCode=1;
  }else{
   check(result.status==='CONFIRMED_STOPPED'&&result.execution==='NONE'&&!result.ownerApprovalIssued&&!result.ordersSubmitted);
   console.log('CONFIRMED_STOPPED');
  }
 }catch{console.error(stage);process.exitCode=1}
}

