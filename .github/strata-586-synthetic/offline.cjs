const net=require('node:net');
const deny=()=>{throw Error('external_connections_disabled')};
net.Socket.prototype.connect=deny;
net.Server.prototype.listen=deny;
globalThis.fetch=deny;
