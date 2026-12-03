/** Post-admission identity translation for a separate Kind-only fixture envelope.
 * This does not fabricate Railway environment variables or fall back to Railway validation. */
import assert from 'node:assert/strict';
import {createHash,createPublicKey,X509Certificate} from 'node:crypto';
import {isIP} from 'node:net';
export const KIND_CANDIDATE='e1be91ad26046e6320d8d6050fe5f1db402aaf7f';
export const KIND_TREE='3af8a9ecfe010e4c8af841fad365aa493be55e1d';
const id=/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const hash=x=>createHash('sha256').update(x).digest('hex');
const hex=/^[a-f0-9]{64}$/;
const fixtureSecret=/^fixture_[A-Za-z0-9_-]{43}$/;
const sameKeys=(obj,fields)=>assert.deepEqual(Object.keys(obj).sort(),fields.sort());
const privateIp=ip=>isIP(ip)===4 && /^(10\.|172\.(1[6-9]|2\d|3[01])\.|192\.168\.)/.test(ip);

/** Called exclusively inside the trusted native-unseal callback. No secret export/logging.
 * PostgreSQL sees exactly the same restricted run-specific role as the Railway fixture. */
export function validateKindRun({plan,admission,manifest,credential,restriction,now=Date.now()}){
 const {scope}=plan;
 assert(plan.provider==='kind-native-fixture' && scope.candidateSha===KIND_CANDIDATE &&
   scope.candidateTree===KIND_TREE && scope.ordersDisabled===true && ['original','replacement'].includes(scope.slot) &&
   ['reviewed','durable'].includes(scope.feeMode) && id.test(scope.databaseFixtureId) && id.test(scope.runId) &&
   scope.databaseFixtureId!==scope.runId && hex.test(scope.bundleSha256) && /^sha256:[a-f0-9]{64}$/.test(scope.imageDigest) &&
   id.test(plan.podUid) && id.test(plan.replicaSetUid) && id.test(plan.boot.bootId) && /^containerd:\/\/[a-f0-9]{64}$/.test(plan.containerId));
 assert.deepEqual([admission.provider,admission.scope,admission.boot,admission.podUid,admission.replicaSetUid,admission.containerId],
  [plan.provider,scope,plan.boot,plan.podUid,plan.replicaSetUid,plan.containerId]);
 assert(Number.isSafeInteger(admission.expiry)&&now<admission.expiry);
 sameKeys(manifest,['wrapperSha256','coordinatorPublicKey','challenge','certificate']);
 assert(hex.test(manifest.wrapperSha256)&&manifest.wrapperSha256===plan.wrapperSha256 &&
   Buffer.isBuffer(credential) && fixtureSecret.test(credential.toString('ascii')) &&
   fixtureSecret.test(manifest.challenge) && manifest.challenge!==credential.toString('ascii') &&
   privateIp(plan.databaseHost));
 const suffix=scope.databaseFixtureId.replaceAll('-','');
 const user='held_worker_'+suffix;
 assert(restriction===user && plan.databaseRole===user,'restricted native fixture role changed');
 const cert=new X509Certificate(manifest.certificate);
 assert(cert.issuer===cert.subject && cert.verify(cert.publicKey) && !cert.ca &&
   cert.checkIP(plan.databaseHost) && hash(cert.raw)===plan.databaseCertificateSha256,'fixture endpoint certificate changed');
 const der=Buffer.from(manifest.coordinatorPublicKey,'base64');
 const coordinator=createPublicKey({key:der,format:'der',type:'spki'});
 assert(coordinator.asymmetricKeyType==='ed25519' && coordinator.export({format:'der',type:'spki'}).toString('base64')===manifest.coordinatorPublicKey);
 const binding=Object.freeze({
   provider:'kind-native-fixture',namespace:plan.namespace,podUid:plan.podUid,replicaSetUid:plan.replicaSetUid,
   containerId:plan.containerId,candidateSha:scope.candidateSha,candidateTree:scope.candidateTree,
   imageDigest:scope.imageDigest,runId:scope.runId,databaseFixtureId:scope.databaseFixtureId,bundleSha256:scope.bundleSha256,
   feeMode:scope.feeMode,role:scope.slot==='original'?'destination':'recovery-destination',bootId:plan.boot.bootId,
 });
 return Object.freeze({identity:binding,wrapperSha256:manifest.wrapperSha256,coordinatorKeySha256:hash(der),
   coordinatorPemBase64:Buffer.from(coordinator.export({format:'pem',type:'spki'})).toString('base64'),
   database:Object.freeze({database:'held_fixture_'+suffix,user,host:plan.databaseHost,port:5432,challenge:manifest.challenge,
   certificate:manifest.certificate,certificateSha256:plan.databaseCertificateSha256,password:credential.toString('ascii')})});
}

/** Coordinator receives the authenticated witness result and exact typed boot from the admitted launcher. */
export function bindKindTaggedBoot({identity,expected,observer}){
 assert(identity?.provider==='kind-native-fixture' && identity.candidateSha===KIND_CANDIDATE &&
   identity.candidateTree===KIND_TREE && observer?.provider==='kind-kube-api-cri-v1');
 assert.deepEqual(identity,expected);
 for(const key of ['podUid','replicaSetUid','containerId','imageDigest']) assert.equal(observer[key],identity[key]);
 return Object.freeze({...identity});
}

/** The disposable DB owner seeds this exact non-secret binding; both authorized
 * boots share the fixture but must not share database admission authority. */
export function kindDatabaseSentinelBinding(run){
 const {identity:i,database:d}=run;
 assert(i.provider==='kind-native-fixture'&&i.candidateSha===KIND_CANDIDATE&&i.candidateTree===KIND_TREE);
 return {provider:i.provider,namespace:i.namespace,candidateSha:i.candidateSha,candidateTree:i.candidateTree,
  runId:i.runId,databaseFixtureId:i.databaseFixtureId,bundleSha256:i.bundleSha256,feeMode:i.feeMode,
  challenge:d.challenge,certificateSha256:d.certificateSha256,coordinatorKeySha256:run.coordinatorKeySha256};
}
