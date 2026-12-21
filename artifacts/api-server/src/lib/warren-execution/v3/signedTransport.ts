import {constants,createPrivateKey,createSign} from 'node:crypto';
import {dedicatedSignerFingerprint} from '../../strata/commissioning';
import {readKalshiV2OrderAcknowledgment} from '../../v13-production/postAcknowledgment';
import {requireThat,ticker} from '../../warren-value/v3/spec';
import {WarrenV3NativeExecution} from './native';
import type {NativeScope,NativeTransport,NativeWireGate,WireRequest} from './contracts';

const ORDER_PATH='/trade-api/v2/portfolio/events/orders';
const ORDER_ID=/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
type Material={keyId:string;privateKey:string};

/** Owner-bound server-side RSA-PSS transport. A pure reducer effect, request
 * body, callback, env flag or DB claim alone cannot open this transport.
 * Only a currently active coordinator fence under its locked transaction can.
 * It never retries POST/DELETE and never returns accounting authority. */
export class OwnerSignedV3Transport implements NativeTransport {
 readonly #key:ReturnType<typeof createPrivateKey>;
 readonly #keyId:string;
 readonly #spent=new WeakSet<NativeWireGate>();
 constructor(readonly scope:NativeScope,material:Material,
             readonly fetchImpl:typeof fetch=fetch,readonly now:()=>number=Date.now){
  this.scope=Object.freeze({...scope});
  requireThat(typeof material.keyId==='string'&&material.keyId.trim().length>0&&
   dedicatedSignerFingerprint(material.keyId,material.privateKey)===scope.keyFingerprint,
   'native_signer_fingerprint_mismatch');
  const pem=material.privateKey.trim().replaceAll('\\n','\n')
   .replace(/(-----BEGIN [A-Z ]+-----)\s*/,'$1\n').replace(/\s*(-----END [A-Z ]+-----)/,'\n$1');
  this.#key=createPrivateKey(pem);this.#keyId=material.keyId.trim();
  requireThat(['rsa','rsa-pss'].includes(this.#key.asymmetricKeyType??'')&&
   (this.#key.asymmetricKeyDetails?.modulusLength??0)>=2048,'native_signer_key_type_invalid');
 }
 async execute(request:WireRequest,lastCheck:NativeWireGate):Promise<{orderId?:string}>{
  requireThat(WarrenV3NativeExecution.isActiveWireCheck(lastCheck,this.scope,request)&&!this.#spent.has(lastCheck),
   'native_opaque_wire_fence_required');
  const checkTransport=()=>requireThat(process.env.NODE_ENV==='production'&&process.env.LIVE_EXECUTION_ENABLED==='true'&&
   process.env.V13_PRODUCTION_EXECUTION_ENABLED==='true'&&process.env.KALSHI_API_ENVIRONMENT==='production'&&
   process.env.NODE_TLS_REJECT_UNAUTHORIZED!=='0','native_production_transport_disabled');
  checkTransport();
  requireThat(ticker(request.market),'native_wire_market_invalid');
  const submit=request.operation==='SUBMIT';
  requireThat(submit||request.operation==='CANCEL','native_wire_operation_invalid');
  let path=ORDER_PATH,body:string|undefined;
  if(submit){
   const b=request.body;
   requireThat(b.ticker===request.market&&typeof b.client_order_id==='string'&&
    /^wv3-[a-f0-9-]{36}$/.test(b.client_order_id)&&['bid','ask'].includes(String(b.side))&&
    typeof b.count==='string'&&/^\d+\.\d{2}$/.test(b.count)&&Number(b.count)>0&&
    typeof b.price==='string'&&/^0\.\d{4}$/.test(b.price)&&Number(b.price)>0&&
    typeof b.reduce_only==='boolean'&&b.subaccount===1&&b.exchange_index===2&&
    b.self_trade_prevention_type==='taker_at_cross'&&b.cancel_order_on_pause===true&&
    ((b.time_in_force==='immediate_or_cancel'&&b.post_only===false&&b.expiration_time===undefined)||
     (b.time_in_force==='good_till_canceled'&&b.post_only===true&&b.reduce_only===false&&
      Number.isSafeInteger(b.expiration_time)&&Number(b.expiration_time)*1000>this.now())),
    'native_order_wire_invalid');
   body=JSON.stringify(b);
  }else{
   requireThat(request.orderId&&ORDER_ID.test(request.orderId),'native_cancel_id_invalid');
   path+='/'+encodeURIComponent(request.orderId)+'?market_ticker='+encodeURIComponent(request.market)+'&subaccount=1&exchange_index=2';
  }
  const method=submit?'POST':'DELETE',timestamp=String(this.now()),signer=createSign('sha256');
  signer.update(timestamp+method+path.split('?')[0]);signer.end();
  const signature=signer.sign({key:this.#key,padding:constants.RSA_PKCS1_PSS_PADDING,saltLength:32}).toString('base64');
  // Burn before the first possible irreversible I/O. No redirect may carry
  // authorization headers to another origin; errors reveal no secret/body.
  this.#spent.add(lastCheck);
  const options:RequestInit={method,redirect:'error',headers:{'Content-Type':'application/json',
   'KALSHI-ACCESS-KEY':this.#keyId,'KALSHI-ACCESS-TIMESTAMP':timestamp,'KALSHI-ACCESS-SIGNATURE':signature},
   ...(body===undefined?{}:{body}),signal:AbortSignal.timeout(10000)};
  const response=await lastCheck(()=>{
   checkTransport();
   requireThat(!options.signal!.aborted,'native_transport_deadline_expired');
   return this.fetchImpl('https://external-api.kalshi.com'+path,options);
  });
  requireThat(response.ok,'native_exchange_response_unproven');
  if(!submit)return {};
  const ack=await readKalshiV2OrderAcknowledgment(response,String(request.body.client_order_id));
  requireThat(ack?.orderId,'native_exchange_ack_unproven');return {orderId:ack.orderId};
 }
}
