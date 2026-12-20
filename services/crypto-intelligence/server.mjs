// Separate process; never imported by the prediction-market runtime.
import {createServer} from 'node:http';
import {timingSafeEqual} from 'node:crypto';
import {pathToFileURL} from 'node:url';
import {createProviders,ProviderError} from './providers.mjs';

export function makeServer({providers=createProviders(),token=process.env.CRYPTO_INTERNAL_TOKEN,clock=Date.now}={}){
  if(typeof token!=='string'||token.length<32)throw Error('CRYPTO_INTERNAL_TOKEN must be at least 32 characters');
  let busy=false,lastRequest=-Infinity;
  const auth=(value)=>{
    if(typeof value!=='string')return false;
    const a=Buffer.from(value),b=Buffer.from('Bearer '+token);
    return a.length===b.length&&timingSafeEqual(a,b);
  };
  const routes=new Map([
    ['/v1/market',(q)=>providers.market()],
    ['/v1/top-traders',(q)=>providers.topTraders(q.get('mint'))],
    ['/v1/wallet-activity',(q)=>providers.walletActivity(q.get('wallet'))],
    ['/v1/social',(q)=>providers.social(q.get('mint'))],
    ['/v1/round-trip',(q)=>providers.roundTrip(q.get('mint'),q.get('amount'))]
  ]);
  return createServer(async(req,res)=>{
    const send=(status,data)=>{res.writeHead(status,{'Content-Type':'application/json','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});res.end(JSON.stringify(data));};
    if(req.method!=='GET')return send(405,{error:'GET only'});
    let url;try{url=new URL(req.url,'http://localhost');}catch{return send(400,{error:'invalid URL'});}
    if(url.pathname==='/health')return send(200,{service:'strata-crypto-intelligence',mode:'research-only',execution:false});
    if(!auth(req.headers.authorization))return send(401,{error:'unauthorized'});
    const route=routes.get(url.pathname);
    if(!route)return send(404,{error:'not found'});
    // Global concurrency/credit bound. No public proxy or arbitrary provider URL.
    if(busy||clock()-lastRequest<1000)return send(429,{error:'research rate limit'});
    busy=true;lastRequest=clock();
    try{const data=await route(url.searchParams);return send(200,{execution:false,data});}
    catch(e){return send(e instanceof ProviderError&&e.source==='input'?400:503,{error:e instanceof ProviderError?e.message:'research unavailable'});}
    finally{busy=false;}
  });
}
if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){
  const server=makeServer();
  const port=Number(process.env.PORT??8787);
  if(!Number.isSafeInteger(port)||port<1||port>65535)throw Error('Invalid port');
  server.listen(port,process.env.CRYPTO_BIND_HOST??'127.0.0.1',()=>console.log('Crypto intelligence ready; research only'));
}
