/** Orders-disabled fixture transport. PostgreSQL TLS remains end-to-end through this outer tunnel.
 * Network policy must never allow a launcher to connect directly to the database service. */
import assert from 'node:assert/strict';
import tls from 'node:tls';
import net from 'node:net';
import {constants} from 'node:fs';
import {lstat,open,realpath} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {createHash,X509Certificate} from 'node:crypto';
import {kindTransportContext} from './kind_transport_v2.mjs';
const hostOnly=host=>net.isIPv4(host)&&/^(127\.0\.0\.1$|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(host);
const pin=der=>createHash('sha256').update(der).digest('hex');
const leafSocket=socket=>pin(socket.getPeerCertificate().raw);

export function retainBootDbLeaseOnce(directory){
  assert.equal(directory,resolve(directory));
  return async ({boot,leaf,key,expiresAtMs},signal)=>{
    assert.equal(await realpath(directory),directory);
    const stat=await lstat(directory);
    assert(stat.uid===process.getuid()&&stat.isDirectory()&&(stat.mode&0o077)===0);
    const flags=constants.O_NOFOLLOW|constants.O_CREAT|constants.O_EXCL|constants.O_WRONLY;
    const sha=/^[a-f0-9]{64}$/;
    assert(sha.test(leaf)&&sha.test(key)&&Number.isSafeInteger(expiresAtMs));
    // Persist partial attempts fail-closed, including loss of the relay process.
    for(const name of ['key-'+key,'boot-'+pin(boot.bootId)]){
      signal.throwIfAborted();
      let file;
      try{file=await open(join(directory,name),flags,0o600);}catch(e){if(e.code==='EEXIST')return false;throw e;}
      try{await file.writeFile(JSON.stringify({boot,leaf,key,expiresAtMs})+'\n');await file.sync();}
      finally{await file.close();}
      const dir=await open(directory,constants.O_NOFOLLOW|constants.O_DIRECTORY|constants.O_RDONLY);
      try{await dir.sync();}finally{await dir.close();}
    }
    signal.throwIfAborted();return true;
  };
}
export function makeBootDbRelay({listenHost,upstreamHost,upstreamPort=5432,serverTls,scope,observeBoot,retain,clock=Date.now,pollMs=100}) {
  assert(hostOnly(listenHost)&&hostOnly(upstreamHost)&&Number.isInteger(upstreamPort)&&upstreamPort>0&&upstreamPort<=65535);
  assert(typeof observeBoot==='function'&&typeof retain==='function'&&Number.isInteger(pollMs)&&pollMs>=25&&pollMs<=1000);
  assert.deepEqual(Object.keys(scope).sort(),['databaseFixtureId','feeMode','namespace','runId']);
  const fixed=Object.freeze({...scope});
  let lease;
  const seenBoots=new Set(),seenKeys=new Set();
  let closed=false,issuing=false;
  const stop=current=>{
    if (lease===current) lease=undefined;
    clearInterval(current.monitor);
    for (const socket of current.sockets) socket.destroy();
    current.sockets.clear();
  };
  async function live(current) {
    if (closed || lease!==current || clock()>=current.expiresAtMs) return false;
    try {
      const observed=await observeBoot(current.context.boot,AbortSignal.timeout(1000));
      assert.deepEqual(observed,current.context.boot);
      return !closed && lease===current && clock()<current.expiresAtMs;
    } catch {return false;}
  }
  const server=tls.createServer({...serverTls,minVersion:'TLSv1.3',maxVersion:'TLSv1.3',
    requestCert:true,rejectUnauthorized:true,ALPNProtocols:['strata-pr450-db-fixture/1'],
    handshakeTimeout:2000}, async client=>{
    client.on('error',()=>client.destroy());
    client.pause();
    const current=lease;
    if (!current || !client.authorized || client.alpnProtocol!=='strata-pr450-db-fixture/1' ||
        leafSocket(client)!==current.leaf || !(await live(current))) {client.destroy();return;}
    if (client.destroyed) return;
    const remote=net.createConnection({host:upstreamHost,port:upstreamPort});
    current.sockets.add(client);current.sockets.add(remote);
    function end(){current.sockets.delete(client);current.sockets.delete(remote);client.destroy();remote.destroy();}
    client.once('close',end);remote.once('close',end);remote.on('error',end);
    // Bound the dial, not idle PostgreSQL sessions. Recovery deliberately
    // parks a client between transactions while the supervisor collects evidence.
    // The independent boot monitor and absolute relay lease still close every socket.
    const dialDeadline=setTimeout(end,2000);
    dialDeadline.unref();
    remote.once('close',()=>clearTimeout(dialDeadline));
    remote.once('connect',()=>{
      clearTimeout(dialDeadline);
      if (lease!==current || clock()>=current.expiresAtMs) {end();return;}
      client.pipe(remote).pipe(client);client.resume();
    });
  });
  server.on('close',()=>{closed=true;if(lease)stop(lease);});
  return Object.freeze({
    server,
    async admit({expected,clientCertificate,expiresAtMs},signal) {
      const context=kindTransportContext(expected);
      signal.throwIfAborted();
      for(const f of Object.keys(fixed))assert.equal(context.boot[f],fixed[f],'fixture relay scope mismatch');
      assert(!closed&&!issuing&&!lease&&context.slot!=='restart','DB relay requires an exclusive original or replacement boot');
      assert(Number.isSafeInteger(expiresAtMs)&&clock()<expiresAtMs&&expiresAtMs<=clock()+60_000);
      const cert=new X509Certificate(clientCertificate);
      const leaf=pin(cert.raw),key=pin(cert.publicKey.export({type:'spki',format:'der'}));
      assert(!cert.ca&&!seenBoots.has(context.boot.bootId)&&!seenKeys.has(key),'boot or client key already used');
      issuing=true;
      try {
        const observed=await observeBoot(context.boot,AbortSignal.any([signal,AbortSignal.timeout(1000)]));
        assert.deepEqual(observed,context.boot);
        assert.equal(await retain({boot:context.boot,leaf,key,expiresAtMs},signal),true,'boot capability not durably recorded');
        signal.throwIfAborted();
        assert(!closed&&clock()<expiresAtMs);
        seenBoots.add(context.boot.bootId);seenKeys.add(key);
        const current={context,leaf,expiresAtMs,sockets:new Set()};
        lease=current;
        let checking=false;
        current.monitor=setInterval(async()=>{
          if (checking) return;
          checking=true;
          try{if(!(await live(current)))stop(current);}finally{checking=false;}
        },pollMs);
        current.monitor.unref();
        return Object.freeze({boot:context.boot,clientCertificateSha256:leaf,expiresAtMs});
      }finally{issuing=false;}
    },
    revoke(boot) {
      if(lease&&lease.context.boot.bootId===boot.bootId)stop(lease);
    },
  });
}

/** Launcher's process-local tunnel. Do not mount a reusable private client key on the Pod.
 * The remote port accepts only the ephemeral client certificate retained for this exact boot. */
export function makeBootDbClient({relayHost,relayPort,relayServername,relayLeaf,clientTls,expected}) {
  const context=kindTransportContext(expected);
  assert(context.slot!=='restart'&&hostOnly(relayHost)&&Number.isInteger(relayPort)&&relayPort>0&&relayPort<=65535);
  assert(/^[a-f0-9]{64}$/.test(relayLeaf));
  const sockets=new Set();
  const server=net.createServer(local=>{
    local.pause();
    const remote=tls.connect({...clientTls,host:relayHost,port:relayPort,servername:relayServername,
      rejectUnauthorized:true,minVersion:'TLSv1.3',maxVersion:'TLSv1.3',ALPNProtocols:['strata-pr450-db-fixture/1']});
    sockets.add(local);sockets.add(remote);
    function end(){sockets.delete(local);sockets.delete(remote);local.destroy();remote.destroy();}
    local.on('error',end);remote.on('error',end);local.once('close',end);remote.once('close',end);
    remote.once('secureConnect',()=>{
      if(!remote.authorized||remote.alpnProtocol!=='strata-pr450-db-fixture/1'||leafSocket(remote)!==relayLeaf){end();return;}
      local.pipe(remote).pipe(local);local.resume();
    });
  });
  return {bind(port=0){return new Promise((resolve,reject)=>{
    server.once('error',reject);server.listen(port,'127.0.0.1',()=>resolve(server.address().port));
  });},close(){for(const s of sockets)s.destroy();return new Promise(resolve=>server.close(resolve));}};
}
