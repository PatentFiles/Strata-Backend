import {createServer,request} from 'node:http';
import net from 'node:net';
import {constants,verify,generateKeyPairSync,randomBytes} from 'node:crypto';
import {join} from 'node:path';
import {equal,deepEqual} from 'node:assert/strict';
import {configuredPurposeLockedProvider} from './source/artifacts/api-server/src/direct-review/market-reader/providerOnePostBootstrap';
import {startPrivateReaderService} from './source/artifacts/api-server/src/direct-review/market-reader/privateReaderService.mjs';
import {rm} from 'node:fs/promises';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {createHash,randomUUID} from 'node:crypto';
import {generateKeyPair,SignJWT} from 'jose';
import {readFileSync} from 'node:fs';
import {Pool} from 'pg';
import {verifyNarrowConnection,startHostedReader} from './source/artifacts/api-server/src/direct-review/market-reader/hostedReaderMain';
import {bindReaderOwnerAuthorization} from './source/artifacts/api-server/src/direct-review/market-reader/ownerGrantBinding';
const file=(p:string)=>readFileSync(p,'utf8'),role='strata_private_market_reader_runtime_v1';
const reader='./src/direct-review/market-reader/',drizzle='../../lib/db/drizzle/';
const release=JSON.parse(file('dist/build-manifest.json'));
assert.equal(release.tree,'f46e336e09aca5835bd961e2cb3dfe82ac34e2d8');assert.equal(release.provenance,'git-at-build');
const scenario=process.argv[2];assert.ok(['rollover','cold','gap','stale'].includes(scenario));
let statusGets=0,activationFrames=0,socketAt=0,ackAt=0,groupAt=0,statusAt=0,servedAt=0;
const align=ms=>new Promise(ok=>setTimeout(ok,Math.max(ms-Date.now(),0)));
assert.equal(release.executionAuthority,'NONE');assert.equal(release.dirty,false);
assert.equal(release.revision,'2c7929fc256515415dd68e06ffc694a7b1e2a764');
assert.equal(process.env.PGDATABASE,'v13_disposable_586');
assert.equal(process.env.LIVE_EXECUTION_ENABLED,'false');
assert.equal(process.env.STRATA_OFFLINE_ORDERS_DISABLED,'true');
const pool=new Pool({user:role,max:3,options:'-c search_path=pg_catalog -c row_security=on'}),cust=new Pool({user:'v13_test',max:1});
const sha=(s:string)=>createHash('sha256').update(s).digest('hex');
const binder='c'.repeat(64),ticker='KXBTC15M-TESTX-00',url='https://synthetic.invalid',expires=new Date(Date.now()+180000);
const {publicKey,privateKey}=await generateKeyPair('ES256');
const binding=bindReaderOwnerAuthorization({pool,keys:async()=>publicKey,supabaseUrl:url,buildSha:release.revision,issuerBinding:binder});
const q=(sql:string,args?:any[])=>cust.query(sql,args);
async function seed(){
 const owner=randomUUID(),session=randomUUID(),fa=randomUUID(),conn=randomUUID(),acc='fixture-'+randomUUID(),order=sha(randomUUID()),readerFp=sha(randomUUID());
 const ref=sha(JSON.stringify([owner,acc])),sd=sha(JSON.stringify([owner,url+'/auth/v1',session]));
 await q('INSERT INTO auth.users(id) VALUES($1)',[owner]);
 await q("INSERT INTO public.financial_accounts(id,user_id,provider) VALUES($1,$2,'kalshi')",[fa,owner]);
 await q('INSERT INTO private.provider_connections(id,financial_account_id) VALUES ($1,$2)',[conn,fa]);
 await q("WITH v AS (INSERT INTO vault.secrets DEFAULT VALUES RETURNING id) INSERT INTO private.kalshi_connection_credentials(owner_user_id,financial_account_id,provider_connection_id,role,vault_secret_id,key_fingerprint,verified_at,verification_reason) SELECT $1,$2,$3,'restricted_execution',v.id,$4,now()-interval '5s','credential_verified' FROM v",[owner,fa,conn,order]);
 await q('INSERT INTO public.v13_production_account(id,owner_user_id,kalshi_connection_id,subaccount,exchange_index,key_fingerprint,cash_micros,initial_cash_micros) VALUES($1,$2,$3,1,2,$4,0,0)',[acc,owner,fa,order]);
 for(const n of ['enrollment','probe'])await q('INSERT INTO private.strata_reader_'+n+'_grants_v1 VALUES($1,$2,$3,$4,$5,$6,1,2,$7,$8,true,$9)',[ref,owner,acc,sd,release.revision,ticker,order,'KALSHI_MARKET_READER_'+n.toUpperCase(),expires]);

 return {owner,session,fa,conn,acc,order,readerFp,ref,sd};
}
let svc,server,pem,upgrades=0,requests=0,posts=0,subscriptions=0,observedClaim=false;const sockets=new Set();
const dir=process.env.PGHOST,socketPath=dir+'/reader.sock';
const dates=[];
try{
 console.log('Joined source',release.revision,release.tree);
 await q('create role anon; create role authenticated; create role service_role;');
 await q(file('src/lib/strata/fixtures/ownerUnknownRecoveryPlatform.sql'));
 for(const m of ['0000_reviewed_release_schema','0004_c52_entry_policy_and_configured_stake','0009_v13_user_scoped_execution','0012_kalshi_connection_credentials'])await q(file(drizzle+m+'.sql'));
 for(const s of ['reader-probe-grants','providerOnePost','restrictedReaderProbeGate','restrictedEnrollAndPostGates','restrictedProviderReadGuard'])await q(file(reader+s+'.review-only.sql'));

 assert.throws(()=>net.connect({host:'egress.invalid',port:443}),/external_network_forbidden/);
 await q(file(reader+'fixtures/readerScopeRls.disposable.sql'));
 const a=await seed(),b=await seed();
 const ps={ownerId:a.owner,accountId:a.acc,sessionDigest:a.sd,releaseSha:release.revision,subaccount:1,exchangeIndex:2,orderFingerprint:a.order,ticker,issuerBinding:binder};
 const exact=scope=>!!scope&&Object.keys(ps).every(k=>scope[k]===ps[k]);
 const key='synthetic-venue-key-id',provision='synthetic-provision-demo';
 const matching=await verifyNarrowConnection(pool,role);equal(matching,true);
 const transition=Math.floor(Date.now()/1000)*1000+3500-500;
 const windowMs=scenario==='rollover'?transition:transition-60000;
 const access=x=>new SignJWT({session_id:x.session,role:'authenticated',aal:'aal2'}).setProtectedHeader({alg:'ES256'}).setIssuer(url+'/auth/v1').setAudience('authenticated').setSubject(x.owner).setExpirationTime('90s').sign(privateKey);
 const authA=await access(a), authB=await access(b);
 const provisioner=generateKeyPairSync('rsa',{modulusLength:2048});
 const verifySig=(headers,method,path)=>{
   const h=Object.fromEntries(Object.entries(headers).map(([k,v])=>[k.toLowerCase(),v]));
   equal(h['kalshi-access-key'],method==='GET'?key:provision);
   equal(verify('sha256',Buffer.from(h['kalshi-access-timestamp']+method+path),
     {key:method==='GET'?pem:provisioner.publicKey,padding:constants.RSA_PKCS1_PSS_PADDING,saltLength:32},Buffer.from(h['kalshi-access-signature'],'base64')),true);
 };
 const createExactReadKey=configuredPurposeLockedProvider({
    env:{STRATA_READER_PRIVATE_SERVICE:'isolated-reader', LIVE_EXECUTION_ENABLED:'false',V13_PRODUCTION_EXECUTION_ENABLED:'false',
         FORWARD_TEST_PRODUCTION_WORKER_ENABLED:'false',STRATA_PRIVATE_READER_PROVIDER_ENROLLMENT:'explicit-owner-read-only-v1',
         KALSHI_PROVISIONING_API_KEY_ID:provision,KALSHI_PROVISIONING_PRIVATE_KEY:provisioner.privateKey.export({type:'pkcs8',format:'pem'}).toString()},
    db:pool,releaseSha:release.revision,issuerBinding:binder,
    transport:async(url,op)=>{
     assert.equal(url,'https://external-api.kalshi.com/trade-api/v2/api_keys');
     assert.equal(op.method,'POST');verifySig(op.headers,'POST','/trade-api/v2/api_keys');
     const body=JSON.parse(op.body);assert.deepEqual(body.scopes,['read']);assert.equal(body.subaccount,1);
     assert.equal(body.name,'strata-reader-'+a.ref.slice(0,24));pem=body.public_key;
     const claimed=(await q('SELECT outcome_unknown_at IS NOT NULL AS yes FROM private.strata_reader_provider_one_post_v1 WHERE request_ref=$1 AND key_fingerprint=$2',[a.ref,sha(pem)])).rows;
     assert.equal(claimed.length,1);observedClaim=claimed[0].yes;assert.equal(observedClaim,true);posts++;
     return {url,status:201,redirected:false,headers:new Headers(),body:new Response(JSON.stringify({api_key_id:key})).body};
    }
 });
 assert.equal(typeof createExactReadKey,'function');
  server=createServer();
  server.on('upgrade',(req,io)=>{
   sockets.add(io);io.on('close',()=>sockets.delete(io));io.on('error',()=>{});
   equal(req.url,'/trade-api/ws/v2');equal(req.method,'GET');verifySig(req.headers,'GET',req.url);upgrades++;socketAt=Date.now();
   const accept=createHash('sha1').update(req.headers['sec-websocket-key']+'258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
   io.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: '+accept+'\r\n\r\n');
   let rest=Buffer.alloc(0),id=0;
   const send=frame=>{
     const b=Buffer.from(JSON.stringify(frame));
     const h=b.length<126?Buffer.from([0x81,b.length]):Buffer.from([0x81,126,b.length>>8,b.length&255]);
     io.write(Buffer.concat([h,b]));
   };
   io.on('data',chunk=>{
    rest=Buffer.concat([rest,chunk]);
    while(rest.length>5){
     const op=rest[0]&15;let length=rest[1]&127,off=2;
     if(length===126){if(rest.length<8)return;length=rest.readUInt16BE(2);off=4;}
     if(length===127)throw Error('fixture frame too large');
     if(rest.length<off+4+length)return;
     const mask=rest.subarray(off,off+4),body=Buffer.from(rest.subarray(off+4,off+4+length));rest=rest.subarray(off+4+length);
     for(let i=0;i<body.length;i++)body[i]^=mask[i%4];
     if(op===8){io.end(Buffer.from([0x88,0]));return}
     equal(op,1);
     const cmd=JSON.parse(body);id++;subscriptions++;
     deepEqual(cmd,id===1?{id:1,cmd:'subscribe',params:{channels:['market_lifecycle_v2']}}:
       {id:2,cmd:'subscribe',params:{channels:['orderbook_delta'],market_ticker:ticker}});
     send({id,type:'subscribed',msg:{channel:id===1?'market_lifecycle_v2':'orderbook_delta',sid:10+id}});
     if(id===2){
       ackAt=Date.now();
       // No activated event. Only the book arrives following the new open.
       setTimeout(()=>{
       const now=Date.now();groupAt=now;
       send({type:'orderbook_snapshot',sid:12,seq:10,sending_ts_ms:now-6,msg:{market_ticker:ticker,
         clock:1,yes_dollars_fp:[['0.4700','30.00']],no_dollars_fp:[['0.4800','30.00']]}});
       send({type:'orderbook_delta',sid:12,seq:scenario==='gap'?12:11,sending_ts_ms:now-2,msg:{market_ticker:ticker,clock:2,ts_ms:now-2,
         side:'no',price_dollars:'0.4800',delta_fp:'1.00'}});
       },Math.max(0,windowMs+35-Date.now()));
     }
    }
   });
  });

 await new Promise((ok,no)=>server.once('error',no).listen(0,'127.0.0.1',ok));
 globalThis.allowLocalPort(server.address().port);
 const authority=Object.freeze({...ps,scopes:['read'],approved:true,requestReference:a.ref,expiresMs:expires.getTime()});
 const options={mode:'private-reader-orders-disabled',socketPath,timeLimitMs:1500,
    resolveExactTarget:(t,exchangeIndex)=>t===ticker&&exchangeIndex===ps.exchangeIndex?
      {ticker,exchangeIndex,openMs:windowMs,closeMs:windowMs+900000,strike:25000,side:'YES',limitTicks:5200,contracts:27}:null,
    ...binding,
    approveProviderEnrollment:async req=>req.ownerId===a.owner&&req.reference===a.ref&&req.ticker===ticker?authority:null,
    socketFactory:(url,headers)=>{
      equal(url,'wss://api.elections.kalshi.com/trade-api/ws/v2');
      return new WebSocket('ws://127.0.0.1:'+server.address().port+'/trade-api/ws/v2',{headers});
    },
    inventoryFetch:async(url,op)=>{
      if(url==='https://api.elections.kalshi.com/trade-api/v2/markets/'+ticker){
        equal(op.method,'GET');equal(op.cache,'no-store');equal(op.redirect,'error');
        verifySig(op.headers,'GET','/trade-api/v2/markets/'+ticker);
        equal(++statusGets,1);statusAt=Date.now();
        servedAt=Math.floor(statusAt/1000)*1000-(scenario==='stale'?6000:0);
        return {ok:true,status:200,url,redirected:false,headers:new Headers({date:new Date(servedAt).toUTCString(),age:'0'}),
          body:new Response(JSON.stringify({market:{ticker,event_ticker:'KXBTC15M-TESTX',market_type:'binary',exchange_index:2,
            open_time:new Date(windowMs).toISOString(),close_time:new Date(windowMs+900000).toISOString(),
            status:'active',result:'',strike_type:'greater_or_equal',floor_strike:25000}})).body};
      }
      equal(url,'https://api.elections.kalshi.com/trade-api/v2/api_keys');
      verifySig(op.headers,'GET','/trade-api/v2/api_keys');requests++;
      return {ok:true,url,headers:new Headers(),body:new Response(JSON.stringify({api_keys:[{
        key_type:'rsa',api_key_id:key,subaccount:1,scopes:['read'],
      }]})).body};
    },
    brokerConfig:{profile:'private-market-reader-orders-disabled',brokerDirectory:join(dir,'broker'),signerDirectory:join(dir,'keys'),
      integrityKey:randomBytes(32),volumeMasterKey:randomBytes(32),timeoutMs:1400,isOwnerScopeCurrent:exact,
      enrollment:{checkExactOwnerIntent:async(approval,pins)=>{
        if(approval!==authority||!exact(pins.scope)||pins.id!==a.ref)return false;
        const p=await q('INSERT INTO private.strata_reader_provider_one_post_v1 VALUES($1,$2,$3,$4,$5,$6,$7,1,2,$8)',[a.ref,pins.fingerprint,binder,a.owner,a.acc,a.sd,release.revision,expires]);
        return p.rowCount===1;
      },createExactReadKey,readIndependentlyReviewedAssociation:async req=>{
       if(!observedClaim||req.requestReference!==a.ref||!exact(req.scope)||req.publicFingerprint!==sha(pem))return null;
       return {scope:ps,requestReference:a.ref,venueKeyRef:key,reviewDigest:sha('synthetic association only'),publicFingerprint:sha(pem)}
      }}}};
 svc=await startPrivateReaderService(options);
 function call(route,token=authA,body={id:a.ref,ticker}){
   return new Promise((ok,bad)=>{
     const req=request({socketPath,path:'/reader/'+route,method:'POST',headers:{'Content-Type':'application/json',authorization:'Bearer '+token}},res=>{
       const chunks=[];res.on('data',d=>chunks.push(d));res.on('end',()=>ok([res.statusCode,JSON.parse(Buffer.concat(chunks).toString())]));
     });req.on('error',bad);req.end(JSON.stringify(body));
   });
 }
 equal((await call('enroll',authB))[0],403);
 deepEqual(await call('enroll'),[202,{ok:true,registrationVerified:false,reconcileOnly:true}]);
 equal(posts,1);assert.ok(observedClaim);
 await svc.close();svc=await startPrivateReaderService(options);
 equal((await call('enroll'))[0],403);equal(posts,1);
 equal((await call('reconcile',authB))[0],403);
 deepEqual(await call('reconcile'),[200,{ok:true,registrationVerified:true,executionAuthority:'NONE'}]);
 equal((await call('verify-pair',authB))[0],403);
 // Explicitly record phase: this is a deterministic fixture, not sampled live latency.
 await align(transition-(scenario==='rollover'?105:520));
 const begin=performance.now();
 const result=await Promise.all([call('verify-pair'),call('verify-pair')]);
 const elapsed=+(performance.now()-begin).toFixed(2);
 console.log('synthetic concurrent pair',result,elapsed);
 const expected=scenario==='cold'||scenario==='rollover';
 console.log(JSON.stringify({scenario,elapsed,activationFrames,statusGets,socketRelativeOpen:socketAt-windowMs,
  bothAckRelativeOpen:ackAt-windowMs,completedClockRelativeOpen:groupAt-windowMs,
  statusRelativeOpen:statusAt?statusAt-windowMs:null,servedRelativeOpen:servedAt?servedAt-windowMs:null}));
 if(scenario==='rollover')assert.ok(ackAt<windowMs&&groupAt>windowMs);
 if(scenario==='gap')deepEqual(result.map(x=>x[0]).sort(),[403,409]);
 else {
 deepEqual(result.map(x=>x[0]).sort(),[200,403]);
 deepEqual(result.find(x=>x[0]===200),[200,{ok:true,paired:true,observationsVerified:expected}]);
 }
 equal(statusGets,scenario==='gap'?0:1);
 equal((await call('verify-pair'))[0],403);
 await svc.close();svc=await startPrivateReaderService(options);
 equal((await call('verify-pair'))[0],403);
 const intents=(await q("SELECT count(*)::int n FROM public.v13_production_intent")).rows[0].n;
 equal(intents,0);equal(requests,2);equal(upgrades,1);equal(posts,1);equal(subscriptions,2);
 console.log(JSON.stringify({testOnly:true,coverage:'decoder_socket_only_synthetic_authority',scenario,statusGets,duplicate:403,restartReplay:403,postsToMock:posts,verifiedSyntheticInventoryGets:requests,localSignedWebsocketUpgrades:upgrades,subscriptions,elapsed,intents,executionAuthority:'NONE',externalNetwork:'denied',productionUse:false}));
}finally{
 await svc?.close();for(const s of sockets)s.destroy();if(server)await new Promise(ok=>server.close(ok));await pool.end();await cust.end();
 for(const d of ['broker','keys'])await rm(join(dir,d),{force:true,recursive:true});
}
