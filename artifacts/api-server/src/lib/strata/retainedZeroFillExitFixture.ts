import {digest,type Snapshot,type Request} from '../v13-production/types';
import {reconciliationObservation} from '../v13-production/reconciliationObservation';
import {ZERO_FILL_EXIT_ARCHIVE_KIND} from './retainedZeroFillOrderEvidence';
/** Synthetic, offline-only captured zero-fill EXIT and its real filled parent. */
export function zeroFillExitFixture(owner='11111111-1111-4111-8111-111111111111',account='archive-exit-test'){
 const at=Date.now()-60000,identity={subaccount:1,exchangeIndex:2,keyFingerprint:'f'.repeat(64)};
 const parentRequest:Request={clientOrderId:'v13p-filled-parent',market:'KXBTC15M-TEST-ARCHIVE',action:'BUY',side:'NO',contracts:3,limitMicros:500000,reduceOnly:false,timeInForce:'IOC'};
 const request:Request={clientOrderId:'v13p-zero-exit',market:parentRequest.market,action:'SELL',side:'NO',quantityVersion:'EXIT_HUNDREDTHS_V1',quantityHundredths:'300',limitMicros:420000,reduceOnly:true,timeInForce:'IOC'};
 const parent={id:'filled-parent',account_id:account,kind:'ENTRY',parent_id:null,state:'TERMINAL',terminal:true,filled_hundredths:'300',reserved_micros:'0',cancel_attempted:false,exchange_order_id:'venue-parent',request:parentRequest,decision:{identity},market:request.market,side:request.side,client_order_id:parentRequest.clientOrderId,created_at:new Date(at-1000),dispatch_at:new Date(at-900),policy_hash:'c'.repeat(64),fee_fingerprint:'d'.repeat(64),capability_digest:''};
 parent.capability_digest=digest({id:parent.id,request:parent.request,decision:parent.decision,policyHash:parent.policy_hash,fee:parent.fee_fingerprint});
 const intent={...parent,id:'zero-exit',kind:'EXIT',parent_id:parent.id,filled_hundredths:'0',exchange_order_id:'venue-zero-exit',request,decision:{identity,parentId:parent.id},client_order_id:request.clientOrderId,created_at:new Date(at-500),dispatch_at:new Date(at-400),capability_digest:''};
 intent.capability_digest=digest({id:intent.id,request,decision:intent.decision,policyHash:intent.policy_hash,fee:intent.fee_fingerprint});
 const snapshot:Snapshot={identity,observedAtMs:at,historyFromMs:0,authenticated:true,complete:true,cashExact:true,cashMicros:'23450000',unexplainedCashActivity:false,positions:[{market:request.market,side:'NO',quantityHundredths:'300'}],settlements:[],
  orders:[{orderId:intent.exchange_order_id,request,terminal:true,filledHundredths:'0'},{orderId:parent.exchange_order_id,request:parentRequest,terminal:true,filledHundredths:'300'}],
  fills:[{id:'entry-fill',orderId:parent.exchange_order_id,clientOrderId:parentRequest.clientOrderId,market:request.market,side:'NO',action:'BUY',quantityHundredths:'300',priceMicros:500000,grossMicros:'1500000',feeMicros:'50000',occurredAtMs:at-800}]};
 const summary=reconciliationObservation(snapshot);
 const source={id:'source-exit-summary',account_id:account,kind:'RECONCILIATION',payload:summary,digest:digest(summary),observed_at:new Date(at+10)};
 const payload={version:1,intentId:intent.id,parentIntentId:parent.id,ownerId:owner,accountId:account,authority:'OPERATOR_HISTORY_RECOVERY_ONLY',tradingAuthorized:false,sourceObservationId:source.id,sourceObservationDigest:source.digest,sourceSnapshotDigest:summary.fullSnapshotDigest,snapshot};
 const receipt={id:'archive-exit-proof',account_id:account,kind:ZERO_FILL_EXIT_ARCHIVE_KIND,payload,digest:digest(payload),observed_at:new Date(at+100)};
 return {owner,account,parent,intent,request,snapshot,source,receipt};
}
