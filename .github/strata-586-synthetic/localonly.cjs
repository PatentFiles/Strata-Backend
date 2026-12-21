const net=require('node:net');
const conn=net.Socket.prototype.connect,listen=net.Server.prototype.listen,dir=process.env.PGHOST;
let port=-1;
globalThis.allowLocalPort=n=>{if(port!==-1||!Number.isSafeInteger(n)||n<1024)throw Error('unknown port');port=n;};
const deny=()=>{throw Error('external_network_forbidden')};
net.Socket.prototype.connect=function(...args){
 const opt=Array.isArray(args[0])?args[0][0]:args[0], path=typeof opt==='string'?opt:opt?.path;
 if(path!==dir+'/.s.PGSQL.'+process.env.PGPORT&&path!==dir+'/reader.sock'
   && !(opt.host==='127.0.0.1'&&+opt.port===port&&port>0))return deny();
 return conn.apply(this,args)
};
net.Server.prototype.listen=function(...args){
 if(args[0]!==dir+'/reader.sock'&&!(args[0]===0&&args[1]==='127.0.0.1'))return deny();
 return listen.apply(this,args);
};
globalThis.fetch=deny;
