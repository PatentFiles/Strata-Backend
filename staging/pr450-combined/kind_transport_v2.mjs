/** Kind-only transport context and startup proof. The native v1 module is not edited. */
import assert from 'node:assert/strict';
import {createHash,createPublicKey,sign,verify} from 'node:crypto';
import {bindKindTaggedBoot,KIND_CANDIDATE,KIND_TREE} from './kind_runtime_identity.mjs';
const DOMAIN='STRATA_HELD_KIND_TRANSPORT_V2\0';
const keyNames=['provider','namespace','podUid','replicaSetUid','containerId','candidateSha','candidateTree','imageDigest','runId',
 'databaseFixtureId','bundleSha256','feeMode','role','bootId'];
const id=/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const hex=/^[a-f0-9]{64}$/;
const slots={original:'destination',restart:'destination',replacement:'recovery-destination'};
const fields=(x,keys)=>assert.deepEqual(Object.keys(x).sort(),[...keys].sort());
const hash=x=>createHash('sha256').update(x).digest('hex');
export function kindTransportContext(expected) {
 fields(expected,['channelId','slot','boot','ownerId','accountId']);
 assert(id.test(expected.channelId)&&id.test(expected.ownerId)&&/^[a-zA-Z0-9_-]{1,128}$/.test(expected.accountId)&&Object.hasOwn(slots,expected.slot));
 const {boot,slot}=expected;
 fields(boot,keyNames);
 assert(boot.provider==='kind-native-fixture' && boot.candidateSha===KIND_CANDIDATE && boot.candidateTree===KIND_TREE &&
   boot.role===slots[slot] && /^pr450-proof-[a-f0-9]{16}$/.test(boot.namespace) &&
   ['podUid','replicaSetUid','runId','databaseFixtureId','bootId'].every(k=>id.test(boot[k])) &&
   boot.runId!==boot.databaseFixtureId && /^containerd:\/\/[a-f0-9]{64}$/.test(boot.containerId) &&
   /^sha256:[a-f0-9]{64}$/.test(boot.imageDigest) && hex.test(boot.bundleSha256) && ['reviewed','durable'].includes(boot.feeMode));
 const tag=hash(JSON.stringify([DOMAIN,expected.channelId,slot,expected.ownerId,expected.accountId,keyNames.map(k=>boot[k])]));
 return Object.freeze({tag,slot,boot:Object.freeze({...boot}),ownerId:expected.ownerId,accountId:expected.accountId});
}
const checkKey=k=>assert(k?.type==='public'&&k.asymmetricKeyType==='ed25519');
/** Producer is the independent staging observer. readAllocation uses authenticated API+CRI;
 * readApproval verifies a previously spent provider/custody ticket and isolated network lease.
 * These readers are trusted controller imports, never exposed to the worker. */
export async function issueKindStartup({expected,readAllocation,readApproval,platformSigningKey,signal,clock=Date.now}){
 signal.throwIfAborted();
 checkKey(createPublicKey(platformSigningKey));
 const context=kindTransportContext(expected);
 const [allocation,approval]=await Promise.all([readAllocation(context,signal),readApproval(context,signal)]);
 const boot=context.boot;
 const {pod,cri,observedAtMs}=allocation;
 const status=pod.status?.containerStatuses;
 const pin=pod.metadata?.ownerReferences?.filter(r=>r.controller===true);
 assert(pod.metadata.namespace===boot.namespace && pod.metadata.uid===boot.podUid && !pod.metadata.deletionTimestamp &&
  pod.spec.automountServiceAccountToken===false && pin.length===1 && pin[0].kind==='ReplicaSet' && pin[0].uid===boot.replicaSetUid &&
  status.length===1 && status[0].containerID===boot.containerId && status[0].imageID?.endsWith('@'+boot.imageDigest) &&
  status[0].state?.running && status[0].restartCount===(context.slot==='restart'?1:0) &&
  cri.status.id===boot.containerId.slice(13) && cri.status.state==='CONTAINER_RUNNING' &&
  cri.status.labels?.['io.kubernetes.pod.uid']===boot.podUid,'Kind startup not bound to authenticated kube/CRI allocation');
 const now=clock();
 assert(Number.isSafeInteger(observedAtMs)&&observedAtMs<=now&&now-observedAtMs<3000);
 // Approval must already be replay-spent under the exact v2 context and be independently verified by reader.
 assert(approval.transportTag===context.tag && approval.ordersDisabled===true && approval.replaySpent===true &&
   approval.observeOnly===(context.slot==='restart') && hex.test(approval.approvalSha256) &&
   Number.isSafeInteger(approval.expiresAtMs)&&approval.expiresAtMs>now);
 const expiresAtMs=Math.min(approval.expiresAtMs,observedAtMs+5000);
 assert(expiresAtMs>now);
 signal.throwIfAborted();
 const body=JSON.stringify({tag:context.tag,slot:context.slot,boot,observer:{provider:'kind-kube-api-cri-v1',
   podUid:boot.podUid,replicaSetUid:boot.replicaSetUid,containerId:boot.containerId,imageDigest:boot.imageDigest},
   observeOnly:approval.observeOnly,approvalSha256:approval.approvalSha256,observedAtMs,expiresAtMs});
 return {body,signature:sign(null,Buffer.from(DOMAIN+body),platformSigningKey).toString('base64url')};
}

export function checkKindStartupPacket(context,packet,platformKey,now=Date.now()){
 checkKey(platformKey);
 fields(packet,['body','signature']);
 assert(typeof packet.body==='string' && Buffer.byteLength(packet.body)<8192 && /^[A-Za-z0-9_-]{86}$/.test(packet.signature) &&
   verify(null,Buffer.from(DOMAIN+packet.body),platformKey,Buffer.from(packet.signature,'base64url')),'unauthenticated Kind startup');
 const startup=JSON.parse(packet.body);
 fields(startup,['tag','slot','boot','observer','observeOnly','approvalSha256','observedAtMs','expiresAtMs']);
 assert(startup.tag===context.tag && startup.slot===context.slot && startup.observeOnly===(context.slot==='restart') &&
   hex.test(startup.approvalSha256) && Number.isSafeInteger(startup.observedAtMs) && startup.observedAtMs<=now &&
   Number.isSafeInteger(startup.expiresAtMs) && now<startup.expiresAtMs &&
   startup.expiresAtMs<=startup.observedAtMs+5000,'mixed provider or expired Kind startup');
 return bindKindTaggedBoot({identity:startup.boot,expected:context.boot,observer:startup.observer});
}

/** Separate fixture overlay wires real v1 native frame predicates, which are provider-neutral
 * after context authentication. The restarted container never gets a child/frame broker. */
export function bindKindTransportFrames(context,ready,packet,platformKey,{checkReady,transportFrames},now=Date.now()){
 checkKindStartupPacket(context,packet,platformKey,now);
 assert(context.slot!=='restart','observe-only restart cannot attach execution frames');
 checkReady(context,ready);
 return transportFrames(context,ready);
}
