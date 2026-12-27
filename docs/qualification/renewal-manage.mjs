// Private managed terminal. Only stopped renewal or independent readback,
// never an owner decision, order path, credential installer or service endpoint.
import {readFileSync,writeFileSync,openSync,closeSync,fsyncSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
import {spawn} from 'node:child_process';
import {createInterface} from 'node:readline/promises';
import {check,digest,direct,lines,privateFile,release,scope,send,service,spki,uuid} from './renewal-host.mjs';

const env=process.env;
const accountName=x=>typeof x==='string'&&/^strata-account-[0-9a-f]{24}$/.test(x);
const utc=x=>typeof x==='string'&&Number.isFinite(Date.parse(x))&&new Date(x).toISOString()===x;
async function review(account,pin,proposal,plan,action){
 const terminal=createInterface({input:process.stdin,output:process.stdout,terminal:true});
 try{
   console.log('Account %s\nBuild %s\nTree %s\nIssuer %s\nObserver %s\nPublic key %s\nExpiry %s\nDigest %s',
     account,pin.revision,pin.tree,pin.source,pin.observerBundle,pin.spki,proposal.until,plan);
   console.log(action==='RENEW'?'One stopped technical renewal. The account remains fenced. No owner or order authority.':
     'Readback only. No second challenge or consumption.');
   const line=await terminal.question('Confirm the exact scope by entering '+action+' followed by a space and the digest above\n',
     {signal:AbortSignal.timeout(120000)});
   check(line===action+' '+plan);
 }finally{terminal.close()}
}
async function bind(db,account,plan){
 check(accountName(account)&&(!plan||digest(plan)));
 const q=await db.query("SELECT set_config('strata.direct_review_account',$1,false) AS account, "+
    "set_config('strata.reviewed_renewal_digest',$2,false) AS decision",[account,plan||'']);
 check(q.rowCount===1&&q.rows[0].account===account&&q.rows[0].decision===(plan||''));
}
async function proposal(db,account,m,until){
 const r=await db.query("SELECT id AS old,encode(sha256(convert_to(service_binding::text,'UTF8')),'hex') AS previous,"+
   "valid_until AS expired FROM private.strata_direct_review_custody_v1 WHERE account_id=$1 "+
   "AND revoked_at IS NULL AND valid_until<=clock_timestamp() AND valid_until=date_trunc('milliseconds',valid_until) "+
   "AND $2::timestamptz>clock_timestamp() LIMIT 2",[account,until]);
 check(r.rowCount===1);
 const {old,previous,expired}=r.rows[0];
 check(uuid(old)&&digest(previous)&&expired instanceof Date);
 return Object.freeze({revision:m.revision,source:m.source,next:randomUUID(),until,old,previous,expired:expired.toISOString()});
}
function connect(cfg){
 const {instance,deployment,revision,manifest}=cfg;
 check(uuid(instance)&&instance!==service&&uuid(deployment)&&instance!==deployment);
 // SSH configuration and host key must be enrolled independently. No shell,
 // host key acceptance, agent forwarding, environment forwarding or password prompt.
 const transport=spawn('/usr/bin/ssh',['-F','/dev/null','-T','-oBatchMode=yes','-oStrictHostKeyChecking=yes',
   '-oConnectTimeout=10','-oClearAllForwardings=yes','-oForwardAgent=no','-oForwardX11=no',
   instance+'@ssh.railway.com','node','docs/qualification/renewal-observe.mjs','once',revision,manifest,deployment],
   {env:{PATH:'/usr/bin:/bin',HOME:env.HOME,...(env.SSH_AUTH_SOCK?{SSH_AUTH_SOCK:env.SSH_AUTH_SOCK}:{})},
    stdio:['pipe','pipe','ignore']});
 transport.on('error',()=>transport.stdout.destroy());
 transport.stdin.on('error',()=>transport.stdout.destroy());
 const input=lines(transport.stdout);
 return {
   async pin(){
     const text=await input.read(25000);
     const key=text.split(' ')[4];
     check(spki(key)&&text===['PIN',deployment,revision,manifest,key].join(' '));
     return key;
   },
   async start(key,plan){
     check(spki(key)&&digest(plan));
     await send(transport.stdin,'OBSERVE '+key+' '+plan);
     check(await input.read(5000)==='LISTENING '+plan);
   },
   close(){input.close();transport.stdin.end();transport.kill()}
 };
}
function keep(directory,plan,record){
 const filename=directory+'/'+plan+'.scope';
 writeFileSync(filename,JSON.stringify(record),{flag:'wx',mode:0o600,flush:true});
 const fd=openSync(directory,'r');
 try{fsyncSync(fd)}finally{closeSync(fd)}
 check(readFileSync(privateFile(filename),'utf8')===JSON.stringify(record));
}
let status='renewal_configuration_refused';
async function run(){
 const [action,file,recovery]=process.argv.slice(2);
 check((action==='renew'&&process.argv.length===4||action==='readback'&&process.argv.length===5&&digest(recovery))&&
   !!process.stdin.isTTY&&!!process.stdout.isTTY&&!!process.stderr.isTTY&&
   !Object.keys(env).some(k=>/^(STRATA_RENEWAL_|RAILWAY_)/.test(k)));
 const cfg=JSON.parse(readFileSync(privateFile(file),'utf8'));
 const {account,until,journal:directory,revision,manifest,deployment}=cfg;
 check(accountName(account)&&utc(until)&&uuid(deployment)&&digest(manifest));
 const {m,entry}=release(revision,manifest,'managed');
 const base=scope(m,cfg);
 const {prepareStoppedRenewal,openRenewalJournal,readBackStoppedRenewal}=await import(entry.href);
 const journal=openRenewalJournal(directory);
 const ca=readFileSync(privateFile(cfg.ca),'utf8');
 let writer,reader,transport;
 try{
   status='renewal_direct_session_unavailable';
   reader=await direct('postgres',ca);
   if(action==='readback'){
     status='renewal_unconfirmed_readback_only';
     const saved=JSON.parse(readFileSync(privateFile(directory+'/'+recovery+'.scope'),'utf8'));
     check(saved.account===account&&saved.deployment===deployment&&saved.manifest===manifest&&saved.proposal.until===until&&
        spki(saved.spki)&&saved.digest===recovery&&saved.proposal.revision===revision&&saved.proposal.source===m.source);
     const pin=Object.freeze({...base,spki:saved.spki});
     const ref=journal.recover(recovery);
     await review(account,pin,saved.proposal,recovery,'READBACK');
     await bind(reader,account,recovery);
     return await readBackStoppedRenewal(reader,saved.proposal,pin,ref);
   }
   writer=await direct('postgres',ca);
   await bind(writer,account);
   const p=await proposal(writer,account,m,until);
   status='renewal_private_observer_unavailable';
   transport=connect(cfg);
   const pin=Object.freeze({...base,spki:await transport.pin()});
   status='renewal_preview_refused';
   const prepared=await prepareStoppedRenewal(writer,p,pin);
   const plan=prepared.digest;
   check(prepared.kind==='PREVIEW'&&prepared.authority==='NONE'&&digest(plan));
   status='renewal_review_not_confirmed';
   await review(account,pin,p,plan,'RENEW');
   await Promise.all([bind(writer,account,plan),bind(reader,account,plan)]);
   keep(directory,plan,{account,deployment,manifest,proposal:p,spki:pin.spki,digest:plan});
   status='renewal_observer_not_ready';
   await transport.start(pin.spki,plan);
   status='renewal_unconfirmed_readback_only';
   return await prepared.run(reader,plan,journal);
 }finally{
   transport?.close();
   await Promise.allSettled([writer?.end(),reader?.end()]);
 }
}
run().then(result=>{
 check(result.kind==='CONFIRMED_STOPPED'&&result.authority==='NONE');
 console.log('CONFIRMED_STOPPED');
}).catch(()=>{console.error(status);process.exitCode=1});
