// Independent GitHub-hosted Kind fixture coordinator; never connected to a real venue.
import assert from 'node:assert/strict';
import net from 'node:net';
import {EventEmitter,once} from 'node:events';
import {execFile,execFileSync} from 'node:child_process';
import {promisify} from 'node:util';
import {createHash,randomUUID,X509Certificate} from 'node:crypto';
import {createInterface} from 'node:readline';
import {readFile,writeFile,copyFile,mkdir} from 'node:fs/promises';
import {join} from 'node:path';
import {setTimeout as pause} from 'node:timers/promises';
import {makeBootDbRelay,retainBootDbLeaseOnce} from './kind_boot_db_relay.mjs';
import {KIND_CANDIDATE,KIND_TREE} from './kind_runtime_identity.mjs';
const run=promisify(execFile),hash=b=>createHash('sha256').update(b).digest('hex');
function deferred(){return Promise.withResolvers();}
export async function createHostedFixture({file,publicKey,mode}){
 assert(process.platform==='linux'&&process.env.FIXTURE_REHEARSAL_AUTH==='HOSTED_KIND_ORDERS_DISABLED_V1');
 const cfg=JSON.parse(await readFile(process.env.FIXTURE_REHEARSAL_CFG,'utf8'));
 const {name,namespace,work,kubeconfig,operatorConfig,caFile,kubeServer,image}=cfg;
 assert(/^strata-pr450-[a-f0-9]+$/.test(name)&&/^pr450-proof-[a-f0-9]{16}$/.test(namespace)&&
   /^https:\/\/127\.0\.0\.1:[0-9]+$/.test(kubeServer)&&/^\/[^\n]+/.test(work)&&
   ['reviewed','durable'].includes(mode)&&image==='pr450-witness-inert:fixture');
 const env={PATH:'/usr/bin:/bin',HOME:process.env.HOME,LANG:'C',DOCKER_HOST:'unix:///var/run/docker.sock'};
 const tools={kubectl:'/usr/bin/kubectl',docker:'/usr/bin/docker',curl:'/usr/bin/curl',openssl:'/usr/bin/openssl'};
 const call=async(which,args,timeout=3500)=>(await run(tools[which],args,{env,timeout,maxBuffer:1048576})).stdout;
 const kube=async(...a)=>call('kubectl',['--kubeconfig',kubeconfig,'--context','kind-'+name,'-n',namespace,...a]);
 const node=name+'-control-plane';
 assert.equal((await call('docker',['inspect','--format','{{index .Config.Labels "io.x-k8s.kind.cluster"}}',node])).trim(),name);
 const idPattern=/^containerd:\/\/[a-f0-9]{64}$/;
 const cri=async id=>{assert(idPattern.test(id));return JSON.parse(await call('docker',['exec',node,'crictl','inspect',id.slice(13)]));};
 const kpods=async()=>JSON.parse(await kube('get','pod','-l','app=held-fixture','-o','json')).items;
 const marker='strata.example/rehearsal-revision';
 const open=await readFile(file);
 const bundleSha256=hash(open);
 await copyFile(file,join(work,'public','acceptance.cjs'));
 const runId=randomUUID(),databaseFixtureId=randomUUID(),ownerId=randomUUID(),accountId='mock-only';
 const proof={provider:'kind-hosted-orders-disabled',runId,mode,candidateSha:KIND_CANDIDATE,bundleSha256};
 const beforeClose=[];
 const attempts=[];
 const originalSlot=new EventEmitter(),replacementSlot=new EventEmitter();
 const slots={original:originalSlot,replacement:replacementSlot};
 for(const s of Object.values(slots)){s.exitCode=null;s.signalCode=null;s.phase='held';s.connected=true;}
 const observedRestart=deferred(),replacementAdmitted=deferred();
 let orig,restart,replacement,lastFatal,patchNonce;
 void observedRestart.promise.catch(()=>{});void replacementAdmitted.promise.catch(()=>{});
 function fatal(e){
  if(lastFatal)return;lastFatal=e;observedRestart.reject(e);replacementAdmitted.reject(e);
  originalSlot.emit('error',e);replacementSlot.emit('error',e);
 }
 originalSlot.on('error',e=>console.error('HOSTED_ORIGINAL_REFUSAL',String(e)));
 replacementSlot.on('error',e=>console.error('HOSTED_REPLACEMENT_REFUSAL',String(e)));
 async function find(podUid,role){
   const until=Date.now()+5500;
   do{
     const p=(await kpods()).find(p=>p.metadata.uid===podUid&&!p.metadata.deletionTimestamp);
     const s=p?.status.containerStatuses?.[0];
     if(!s?.state?.running||!idPattern.test(s.containerID??'')){await pause(125);continue;}
     const runtime=await cri(s.containerID),u=runtime.status;
     const imageDigest=s.imageID?.match(/sha256:[a-f0-9]{64}$/)?.[0];
     assert(imageDigest&&u.state==='CONTAINER_RUNNING'&&u.id===s.containerID.slice(13)&&u.labels?.['io.kubernetes.pod.uid']===podUid);
     assert(Number.isSafeInteger(runtime.info?.pid)&&runtime.info.pid>1);
     const owner=p.metadata.ownerReferences.filter(o=>o.controller&&o.kind==='ReplicaSet');
     assert.equal(owner.length,1);
     const observedAtMs=Date.now();
     const boot={provider:'kind-native-fixture',namespace,runId,databaseFixtureId,feeMode:mode,podUid,replicaSetUid:owner[0].uid,
      containerId:s.containerID,candidateSha:KIND_CANDIDATE,candidateTree:KIND_TREE,imageDigest,bundleSha256,
      role:role==='original'?'destination':'recovery-destination',bootId:randomUUID()};
     return {boot,p,s,runtime,observedAtMs};
   }while(Date.now()<until);
   throw Error('host did not confirm exact started fixture allocation');
 }
 const url=new URL(process.env.V13_DISPOSABLE_DATABASE_URL);
 assert(url.hostname==='127.0.0.1'&&url.username==='v13_test'&&/^\/v13_disposable_\d+$/.test(url.pathname));
 const root=join(work,'control');await mkdir(join(work,'journal'),{mode:0o700});
 const pki=join(work,'pki');await mkdir(pki,{mode:0o700});
 const o=(...a)=>call('openssl',a);
 const keypair=async(k,cn)=>{
  const f=join(pki,k);await o('req','-new','-newkey','ed25519','-nodes','-subj','/CN='+cn,'-keyout',f+'.key','-out',f+'.csr','-addext','subjectAltName=DNS:'+cn);
  await o('x509','-req','-in',f+'.csr','-CA',join(pki,'ca.crt'),'-CAkey',join(pki,'ca.key'),'-CAcreateserial','-days','1','-copy_extensions','copy','-out',f+'.crt');
  return {ca:(await readFile(join(pki,'ca.crt'),'utf8')),cert:(await readFile(f+'.crt','utf8')),key:(await readFile(f+'.key','utf8'))};
 };
 await o('req','-x509','-newkey','ed25519','-nodes','-days','1','-subj','/CN=Fixture Only','-keyout',join(pki,'ca.key'),'-out',join(pki,'ca.crt'));
 const serverTls=await keypair('relay','fixture-relay.invalid');
 const relayLeaf=hash(new X509Certificate(serverTls.cert).raw);
 const relay=makeBootDbRelay({listenHost:'127.0.0.1',upstreamHost:'127.0.0.1',upstreamPort:Number(url.port),serverTls,
   scope:{namespace,runId,databaseFixtureId,feeMode:mode},retain:retainBootDbLeaseOnce(join(work,'journal')),pollMs:500,
   async observeBoot(boot){
     const p=(await kpods()).find(p=>p.metadata.uid===boot.podUid&&!p.metadata.deletionTimestamp);
     assert(p?.status?.containerStatuses?.[0]?.containerID===boot.containerId&&p.status.containerStatuses[0].state?.running);
     return boot;
   }});
 const onListen=async(s,...args)=>{s.listen(...args);await once(s,'listening');};
 await onListen(relay.server,0,'127.0.0.1');
 const allSockets=new Set();
 function track(s){allSockets.add(s);s.on('close',()=>allSockets.delete(s));s.on('error',()=>s.destroy());return s;}
 const outer=net.createServer(a=>{
   track(a);
   const b=track(net.createConnection({host:'127.0.0.1',port:relay.server.address().port}));
   a.once('close',()=>b.destroy());b.once('close',()=>a.destroy());a.pipe(b).pipe(a);
 });
 await onListen(outer,join(root,'outer-tls.sock'));
 const ckey=Object.fromEntries(Object.entries(process.env).filter(([k])=>/^(NODE_ENV|RAILWAY_GIT_COMMIT_SHA|STRATA_[A-Z0-9_]+|V13_COORDINATED_[A-Z0-9_]+|PGOPTIONS|TZ|PGTZ)$/.test(k)));
 ckey.NODE_PATH='/fixture-repo/artifacts/api-server/node_modules';
 const control=net.createServer(async socket=>{
   track(socket);
   const send=x=>socket.write(JSON.stringify(x)+'\n');
   const io=createInterface({input:socket}),frames=io[Symbol.asyncIterator]();
   const receive=async()=>{const n=await frames.next();assert(!n.done&&n.value.length<1048576);return JSON.parse(n.value);};
   try{
     const hello=await receive();
     assert(hello.kind==='hello'&&['original','replacement'].includes(hello.role));
     const found=await find(hello.podUid,hello.role),role=hello.role,b=found.boot;
     const slot=slots[role];
     if(role==='original'&&orig){
       assert(!restart&&orig.boot.podUid===b.podUid&&b.replicaSetUid===orig.boot.replicaSetUid&&
         b.containerId!==orig.boot.containerId&&found.s.restartCount===1);
       // Kubelet and CRI can publish the previous exit after the next socket opens.
       let ended,last;
       for(let i=0;i<12;i++){
         const p=(await kpods()).find(p=>p.metadata.uid===b.podUid);
         const status=p?.status?.containerStatuses?.[0];
         assert.equal(status?.containerID,b.containerId);
         last=status.lastState?.terminated;
         ended=(await cri(orig.boot.containerId)).status;
         if(last?.containerID===orig.boot.containerId&&last.exitCode===137&&ended.id===orig.boot.containerId.slice(13)&&
            ended.state==='CONTAINER_EXITED'&&ended.exitCode===137&&ended.reason!=='OOMKilled')break;
         if(last?.exitCode!==undefined&&last.exitCode!==137)break;
         await pause(150);
       }
       const diag={old:orig.boot.containerId,next:b.containerId,last:{id:last?.containerID,code:last?.exitCode,reason:last?.reason},
         cri:{id:ended?.id,state:ended?.state,code:ended?.exitCode,reason:ended?.reason},crashRequested:orig.crashRequested??false};
       if(!(orig.crashRequested===true&&last?.containerID===orig.boot.containerId&&last.exitCode===137&&ended.id===orig.boot.containerId.slice(13)&&
           ended.state==='CONTAINER_EXITED'&&ended.exitCode===137&&ended.reason!=='OOMKilled')){
         console.error('INDEPENDENT_CRASH_REFUSAL',JSON.stringify(diag));
         // Read the immutable old container's CRI log, not the moving --previous pointer.
         const logPath=ended?.logPath;
         const safePath=typeof logPath==='string'&&logPath.startsWith('/var/log/pods/'+namespace+'_')&&
           /^\/[a-zA-Z0-9._\/-]+\/worker\/[0-9]+\.log$/.test(logPath)&&!logPath.includes('..');
         const worker=safePath?await call('docker',['exec',node,'tail','-n','36',logPath]).catch(e=>'CRI_LOG_READ_FAILED_'+(e.code??'UNKNOWN')):
           await kube('logs',found.p.metadata.name,'-c','worker','--previous','--tail=36').catch(e=>'KUBE_LOG_READ_FAILED_'+(e.code??'UNKNOWN'));
         const redacted=worker.replace(/(postgres(?:ql)?:\/\/)[^\s'"]+/gi,'$1[REDACTED]')
          .replace(/-----BEGIN[\s\S]*?-----END[^\n]*/g,'[REDACTED]')
          .replace(/(Bearer|password|token|authorization)\s*[:=]?\s*[^\s'"]+/gi,'$1 [REDACTED]');
         console.error('SYNTHETIC_WORKER_PREVIOUS',JSON.stringify({safePath,ready:orig.ready??false,lastMessage:orig.lastMessage??null,log:redacted.slice(-4200)}));
         throw Error('Kubelet and CRI did not prove the exact SIGKILL');
       }
       const endedAtMs=Date.parse(ended.finishedAt),startedAtMs=Date.parse(found.runtime.status.startedAt);
       assert(orig.observedAtMs<=endedAtMs&&endedAtMs<startedAtMs);
       relay.revoke(orig.boot);
       send({kind:'observe-only'});
       assert.deepEqual(await receive(),{kind:'observed-no-db',pid:1,dbEnvironment:false});
       restart={...found,endedAtMs,startedAtMs,completedAtMs:Date.now()};
       socket.end();observedRestart.resolve(restart);return;
     }
     if(role==='replacement'){
       assert(restart&&patchNonce&&found.p.metadata.annotations?.[marker]==='replacement'&&
         found.p.metadata.annotations?.['strata.example/rehearsal-run']===patchNonce &&
         b.podUid!==orig.boot.podUid && b.replicaSetUid!==orig.boot.replicaSetUid && b.containerId!==restart.boot.containerId &&
         b.imageDigest===orig.boot.imageDigest && found.s.restartCount===0);
       const raw=await call('docker',['exec',node,'cat','/var/log/strata-audit/apiserver.jsonl']);
       const object='/apis/apps/v1/namespaces/'+namespace+'/deployments/held-fixture';
       const patch=raw.trim().split('\n').map(x=>JSON.parse(x)).filter(x=>x.verb==='patch'&&x.requestURI===object&&
         x.stage==='ResponseComplete'&&x.level==='RequestResponse'&&x.user?.username==='system:serviceaccount:pr450-witness:fixture-operator'&&x.responseStatus?.code===200);
       assert.equal(patch.length,1);
       const [audit]=patch;
       assert.deepEqual(audit.requestObject,{spec:{template:{metadata:{annotations:{[marker]:'replacement'}}}}});
       assert.equal(audit.responseObject.metadata.uid,proof.deploymentUid);
       assert.equal(audit.responseObject.spec.template.metadata.annotations['strata.example/rehearsal-run'],patchNonce);
       assert.equal(audit.responseObject.spec.template.spec.containers[0].image,image);
       assert(Date.parse(audit.requestReceivedTimestamp)>=restart.completedAtMs&&
         Date.parse(audit.requestReceivedTimestamp)<Date.parse(found.runtime.status.startedAt));
       replacement=found;proof.auditId=audit.auditID;
     }else{
       assert.equal(found.s.restartCount,0);orig=found;
     }
     const clientTls=await keypair(role,role+'.fixture.invalid');
     const expected={slot:role,boot:b,ownerId,accountId,channelId:randomUUID()};
     const lease=await relay.admit({expected,clientCertificate:clientTls.cert,expiresAtMs:Date.now()+59000},AbortSignal.timeout(4500));
     assert.deepEqual(lease.boot,b);
     attempts.push({role,boot:b.bootId,containerId:b.containerId});
     slot.pid=found.runtime.info.pid;
     slot.socket=socket;
     slot.send=message=>send({kind:'app',message});
     send({kind:'authorize',expected,relayLeaf,clientTls,mode:role==='original'?'--destination':'--recovery-destination',publicKey,
       databaseURL:url.href,env:ckey});
     if(role==='replacement')replacementAdmitted.resolve(true);
     for await(const row of frames){
       const m=JSON.parse(row);
       assert(m.kind==='app'&&m.message?.type);
       found.lastMessage=m.message.type;
       if(m.message.type==='ready'){assert.equal(m.message.pid,1);m.message.pid=slot.pid;found.ready=true;}
       slot.emit('message',m.message);
     }
   }catch(e){fatal(e);socket.destroy();}
 });
 await onListen(control,join(root,'worker.sock'));
 for(const s of Object.values(slots))s.kill=()=>{
   if(s.exitCode!==null||s.signalCode!==null)return false;
   s.signalCode='SIGKILL';s.connected=false;
   if(s===originalSlot&&orig){
     try{
       orig.crashRequested=true;
       execFileSync(tools.docker,['exec',node,'ctr','-n','k8s.io','tasks','kill','--signal','SIGKILL',orig.boot.containerId.slice(13)],{env,timeout:3500,stdio:'ignore'});
     }catch(e){fatal(e);}
     void observedRestart.promise.then(async()=>{
       await rollout();
       s.emit('exit',null,'SIGKILL');
     }).catch(e=>{fatal(e);s.emit('exit',1,null);});
   }else{
     s.socket?.destroy();
     queueMicrotask(()=>s.emit('exit',null,'SIGKILL'));
   }
   return true;
 };
 const started=deferred();let launching=false;
 async function rollout(){
   const patch={spec:{template:{metadata:{annotations:{[marker]:'replacement'}}}}};
   await call('curl',['--config',operatorConfig,'--cacert',caFile,'--fail','--silent','--show-error',
     '-X','PATCH','-H','Content-Type: application/merge-patch+json','--data',JSON.stringify(patch),
     kubeServer+'/apis/apps/v1/namespaces/'+namespace+'/deployments/held-fixture']);
 }
 const launch=async()=>{
   assert(!launching);launching=true;
   patchNonce=randomUUID().replaceAll('-','');
   const deployment={apiVersion:'apps/v1',kind:'Deployment',metadata:{name:'held-fixture',namespace},spec:{
    selector:{matchLabels:{app:'held-fixture'}},strategy:{type:'Recreate'},replicas:1,template:{metadata:{
      labels:{app:'held-fixture'},annotations:{[marker]:'original','strata.example/rehearsal-run':patchNonce}},spec:{
      automountServiceAccountToken:false,terminationGracePeriodSeconds:1,
      containers:[{name:'worker',image,imagePullPolicy:'Never',workingDir:'/fixture-repo',command:['/fixture-code/node','/fixture-code/fixture-pod-boot.mjs'],
       securityContext:{runAsUser:cfg.uid,runAsGroup:cfg.gid,runAsNonRoot:true,allowPrivilegeEscalation:false,readOnlyRootFilesystem:true,
        capabilities:{drop:['ALL']},seccompProfile:{type:'RuntimeDefault'}},env:[
          {name:'FIXTURE_POD_UID',valueFrom:{fieldRef:{fieldPath:'metadata.uid'}}},
          {name:'FIXTURE_REVISION',valueFrom:{fieldRef:{fieldPath:"metadata.annotations['"+marker+"']"}}}],
       volumeMounts:[{name:'code',mountPath:'/fixture-code',readOnly:true},{name:'ctrl',mountPath:'/fixture-control',readOnly:true},
        {name:'workspace',mountPath:'/fixture-repo',readOnly:true}]}],volumes:[
          {name:'code',hostPath:{path:'/strata-probe/public',type:'Directory'}},
          {name:'ctrl',hostPath:{path:'/strata-probe/control',type:'Directory'}},
          {name:'workspace',hostPath:{path:'/strata-repo',type:'Directory'}}]}}}};
   const doc=join(work,'deployment.json');await writeFile(doc,JSON.stringify(deployment),{mode:0o600});
   const d=JSON.parse(await kube('create','-f',doc,'-o','json'));
   proof.deploymentUid=d.metadata.uid;
   started.resolve();
 };
 return {original:originalSlot,replacement:replacementSlot,start:launch,async proof(close){
   assert.deepEqual(close,{mockProtectivePosts:1,newEntryIntents:0,flat:true});
   assert(orig&&restart&&replacement&&proof.auditId&&attempts.length===2&&!lastFatal);
   const result={...proof,...close,result:'EXACT_WORKER_HOSTED_KIND_REPLACEMENT_SINGLE_CLOSE',ordersEnabled:false,
    original:orig.boot.containerId,restart:restart.boot.containerId,replacement:replacement.boot.containerId,
    observerDbGranted:false,admittedBoots:attempts};
   console.info(JSON.stringify(result));return result;
 },async close(){
   for(const s of allSockets)s.destroy();
   relay.revoke(orig?.boot??{});relay.revoke(replacement?.boot??{});
   await Promise.all([control,outer,relay.server].map(s=>new Promise(resolve=>s.close(resolve))));
 }};
}
