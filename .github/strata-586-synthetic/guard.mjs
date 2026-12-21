import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import net from 'node:net';
import {fileURLToPath} from 'node:url';
const allowed = new Set('PATH HOME HOSTNAME TERM LANG LC_ALL USER LOGNAME PWD SHLVL _ TZ PGTZ NODE_VERSION YARN_VERSION DEBIAN_FRONTEND'.split(' '));
// Fail before stripping the environment. No diagnostic includes a name or value.
export function names(keys) {
 if (!keys.length || keys.some(k => !allowed.has(k))) throw Error('unrecognized_build_environment');
}
export function network(interfaces, routes4, routes6) {
 const devices = Object.keys(interfaces);
 if (devices.length !== 1 || devices[0] !== 'lo' || !interfaces.lo.length ||
     interfaces.lo.some(x=> !x.internal || !['127.0.0.1','::1'].includes(x.address)) ||
     !interfaces.lo.some(x=>x.address==='127.0.0.1')) throw Error('not_loopback_only');
 const nonempty=x=>x.split('\n').map(y=>y.trim()).filter(Boolean);
 const ipv4=nonempty(routes4);
 if(!ipv4.length || !/^Iface\s/.test(ipv4[0]) ||
    ipv4.slice(1).some(r=> r.split(/\s+/)[0]!=='lo') ||
    nonempty(routes6).some(r=> r.split(/\s+/).at(-1)!=='lo')) throw Error('external_route');
}
if (process.argv[1] === fileURLToPath(import.meta.url)) {
 names(Object.keys(process.env));
 assert.equal(process.platform,'linux');
 assert.notEqual(process.getuid(),0);
 for(const f of ['/var/run/docker.sock','/run/secrets','/run/postgresql/.s.PGSQL.5432','/q/.env','/home/node/.pgpass','/home/node/.netrc','/home/node/.ssh'])
   if(fs.existsSync(f)) throw Error('unexpected_mount_or_identity');
 if (process.argv[2] === 'fixture') {
   network(os.networkInterfaces(), fs.readFileSync('/proc/net/route','utf8'), fs.readFileSync('/proc/net/ipv6_route','utf8'));
   const code=await new Promise((ok,bad)=>{
     const c=net.createConnection({host:'192.0.2.1',port:9});
     c.once('connect',()=>{c.destroy();bad(Error('external_socket_possible'))});
     c.setTimeout(500,()=>{c.destroy();bad(Error('ambiguous_egress'))});
     c.once('error',err=>ok(err.code));
   });
   if(!['ENETUNREACH','EPERM','EACCES'].includes(code))throw Error('no_network_not_proven');
   console.log(JSON.stringify({kernelIsolation:'lo-only',externalSocket:code,ambientCredentials:false}));
 } else assert.equal(process.argv[2],'inputs');
}
