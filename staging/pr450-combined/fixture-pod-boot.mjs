// Orders-disabled staging envelope. The app bundle is never imported by a restart observer.
import net from 'node:net';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createInterface} from 'node:readline';
import {pathToFileURL} from 'node:url';
import Module from 'node:module';
import {makeBootDbClient} from './kind_boot_db_relay.mjs';
const role=process.env.FIXTURE_REVISION;
assert(['original','replacement'].includes(role));
const signal=AbortSignal.timeout(85000);
const socket=net.createConnection({path:'/fixture-control/worker.sock'});
socket.on('error',()=>process.exit(91));
const io=createInterface({input:socket});
const frames=io[Symbol.asyncIterator]();
const send=(message)=>socket.write(JSON.stringify(message)+'\n');
const get=async()=>{const next=await frames.next();assert(!next.done&&next.value.length<1048576);return JSON.parse(next.value);};
await once(socket,'connect',{signal});
send({kind:'hello',role,podUid:process.env.FIXTURE_POD_UID});
const first=await get();
if(first.kind==='observe-only'){
  assert.deepEqual(Object.keys(first),['kind']);
  send({kind:'observed-no-db',pid:process.pid,dbEnvironment:!!process.env.DATABASE_URL});
  await once(socket,'close',{signal});
  await new Promise(()=>{setInterval(()=>{},5000);});
}
assert.equal(first.kind,'authorize');
assert(first.expected.slot===role && first.expected.boot.podUid===process.env.FIXTURE_POD_UID);
assert(!process.env.DATABASE_URL&&!process.env.KALSHI_API_KEY);
const proxy=net.createServer(local=>{
  const remote=net.createConnection({path:'/fixture-control/outer-tls.sock'});
  local.on('error',()=>remote.destroy());remote.on('error',()=>local.destroy());
  local.on('close',()=>remote.destroy());remote.on('close',()=>local.destroy());
  local.pipe(remote).pipe(local);
});
proxy.listen(0,'127.0.0.1');await once(proxy,'listening',{signal});
const tunnel=makeBootDbClient({relayHost:'127.0.0.1',relayPort:proxy.address().port,relayServername:'fixture-relay.invalid',
 relayLeaf:first.relayLeaf,clientTls:first.clientTls,expected:first.expected});
const fixtureUrl=new URL(first.databaseURL);
assert(fixtureUrl.hostname==='127.0.0.1'&&fixtureUrl.username==='v13_test'&&/^\/v13_disposable_\d+$/.test(fixtureUrl.pathname));
const localPort=await tunnel.bind(Number(fixtureUrl.port));
assert.equal(localPort,Number(fixtureUrl.port));
for(const [key,value] of Object.entries(first.env)){
 assert(/^(NODE_ENV|NODE_PATH|RAILWAY_GIT_COMMIT_SHA|STRATA_[A-Z0-9_]+|V13_COORDINATED_[A-Z0-9_]+|PGOPTIONS|TZ|PGTZ)$/.test(key));
 process.env[key]=value;
}
Module._initPaths();
process.env.V13_DISPOSABLE_DATABASE_URL=process.env.DATABASE_URL=fixtureUrl.href;
process.argv=[process.execPath,'/fixture-code/acceptance.cjs',first.mode,first.publicKey];
process.send=(message)=>send({kind:'app',message});
Object.defineProperty(process,'connected',{get:()=>!socket.destroyed});
Object.defineProperty(process,'disconnect',{value:()=>socket.destroy()});
void (async()=>{for await(const row of frames){
 const msg=JSON.parse(row);
 if(msg.kind==='crash')process.kill(process.pid,'SIGKILL');
 else if(msg.kind==='app')process.emit('message',msg.message);
 else throw Error('unexpected coordinator command');
}})().catch(()=>process.exit(92));
await import(pathToFileURL('/fixture-code/acceptance.cjs').href);
