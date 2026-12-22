// No application import, request body, token, external listener or TCP fallback.
import { createServer, request } from 'node:http';
import { chmod, lstat, mkdtemp, realpath, rmdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { once } from 'node:events';
import { join } from 'node:path';

export const owned = (st, uid, socket) =>
  (socket ? st.isSocket() : st.isDirectory()) && st.uid === uid &&
  (st.mode & 0o7777) === (socket ? 0o600 : 0o700);

export function failure(stage, error) {
  const code = { EPERM:'eperm', EACCES:'eacces', EROFS:'readonly',
    EADDRINUSE:'inuse', EAFNOSUPPORT:'unsupported', ETIMEDOUT:'timeout' };
  const known = ['identity','directory','listen','mode','connect','close','cleanup'];
  const kind = typeof error?.code === 'string' && Object.hasOwn(code, error.code)
    ? code[error.code] : error === null ? 'scope' : 'other';
  return 'STRATA_UNIX node ' + (known.includes(stage) ? stage : 'unknown') + ' ' + kind;
}

export async function probe() {
  let dir, server, result, stage = 'identity';
  try {
    const uid = process.getuid();
    if (uid === 0 || process.geteuid() !== uid || process.umask() !== 0o077 ||
        process.versions.node.split('.')[0] !== '24') throw null;
    stage = 'directory';
    dir = await mkdtemp('/tmp/reader-int-');
    const root = await realpath(dir);
    if (!owned(await lstat(dir),uid,false) || !owned(await lstat(root),uid,false)) throw null;
    const socketPath = join(root,'reader.sock');
    // Same number of opens and closes as the owner's restart fixture.
    for (let i = 0; i < 3; i++) {
      stage = 'listen';
      server = createServer({maxHeaderSize:4096,requestTimeout:1500,headersTimeout:1500}, (req,res) => {
        res.writeHead(req.method === 'GET' && req.url === '/synthetic' ? 204 : 404);
        res.end();
      });
      const ready = once(server,'listening');
      server.listen(socketPath);
      await ready;
      stage = 'mode';
      await chmod(socketPath,0o600);
      if (!owned(await lstat(socketPath),uid,true)) throw null;
      stage = 'connect';
      await new Promise((ok,bad) => {
        const req = request({socketPath,agent:false,method:'GET',path:'/synthetic'},res => {
          res.once('error',bad);
          res.once('end',()=>res.statusCode === 204 ? ok() : bad(null));
          res.resume();
        });
        req.once('error',bad);
        req.setTimeout(1500,()=>req.destroy(Object.assign(new Error(),{code:'ETIMEDOUT'})));
        req.end();
      });
      stage = 'close';
      await new Promise((ok,bad)=>server.close(err=>err?bad(err):ok()));
      server = undefined;
    }
    result = 'STRATA_UNIX node pass ok';
  } catch (error) {
    result = failure(stage,error);
  } finally {
    if (server?.listening) {
      server.closeAllConnections();
      await new Promise(ok=>server.close(ok));
    }
    if (dir) {
      try { await rmdir(dir); }
      catch (err) { if (result === 'STRATA_UNIX node pass ok') result = failure('cleanup',err); }
    }
  }
  return result;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const result = await probe();
  console.log(result);
  if (result !== 'STRATA_UNIX node pass ok') process.exitCode = 1;
}
