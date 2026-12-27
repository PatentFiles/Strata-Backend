import {test} from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync, sign, randomUUID, createHash} from 'node:crypto';
import {previewSql,issueSql,redemption,confirmReadback} from './stopped-signer-operator.mjs';
const {publicKey,privateKey}=generateKeyPairSync('ed25519');
const bytes=publicKey.export({type:'spki',format:'der'});
const revision='a'.repeat(40),source='b'.repeat(64),deployment=randomUUID(),plan='e'.repeat(64),scope='d'.repeat(64);
const p={account:'strata-account-'+'a'.repeat(24),revision,source,deployment,
  issuerDeployment:randomUUID(),backendDeployment:deployment,backendRevision:revision,issuerRevision:revision,issuerSource:source,
  old:randomUUID(),previous:'c'.repeat(64),expired:'2026-01-01T00:00:00.000Z',next:randomUUID(),until:'2026-01-02T00:00:00.000Z',
  spki:bytes.toString('hex'),publicDigest:createHash('sha256').update(bytes).digest('hex'),
  plan,scope,confirmation:'RENEW STOPPED '+plan};
const r={nonce:randomUUID(),plan,scope,revision,deployment,createdMs:'1767225600000',observed:'1767225600041',
  history:'8'.repeat(64),snapshot:'9'.repeat(64)};
const signature=sign(null,Buffer.from(JSON.stringify(['STRATA_OWNER_FLAT_V1',r.nonce,plan,revision,deployment,
  scope,r.observed,r.history,r.snapshot])),privateKey).toString('hex');
const signed={...r,signature};
test('reviewed metadata binds evidence to a single enrollment and a single approved technical decision',()=>{
 assert.match(previewSql(p),/READ ONLY/);
 for(const mismatch of [{publicDigest:'1'.repeat(64)},{backendDeployment:randomUUID()},{issuerRevision:'1'.repeat(40)},
  {issuerSource:'1'.repeat(64)},{confirmation:''},{plan:'2'.repeat(64)},{account:p.account+"'"}]){
   assert.throws(()=>issueSql({...p,...mismatch}));
 }
 const sql=issueSql(p);
 assert.match(sql,/INSERT INTO private.stopped_signer_request_v1/);
 assert.doesNotMatch(sql,/UPDATE public.v13_production_account/);
});
test('a different signature, clock, history, account scope or deployment cannot redeem the proof',()=>{
 for(const mismatch of [{signature:'0'.repeat(128)},{history:'1'.repeat(64)},{snapshot:'2'.repeat(64)},{observed:'1767225605001'},
   {createdMs:'1767225600042'},{plan:'1'.repeat(64)},{scope:'7'.repeat(64)},{nonce:randomUUID()},
   {deployment:randomUUID()},{revision:'0'.repeat(40)}])assert.throws(()=>redemption(p,{...signed,...mismatch}));
});
test('claim precedes stopped binder, readback matches original signed observation and claim',()=>{
 const {write,claimant,inspect}=redemption(p,signed);
 assert.match(write,/INSERT INTO private.stopped_signer_claim_v1[\s\S]*COMMIT;[\s\S]*UPDATE public.v13_production_account/);
 assert.match(write,/SET execution_enabled=false,kill_switch=true/);
 assert.match(write,/custody_renewal_not_stopped/);
 assert.match(write,/signed_scope_expired/);
 assert.doesNotMatch(write,/SET execution_enabled=true|SET kill_switch=false|INSERT INTO private.strata_owner_sha_approvals|UPDATE public.strata_configured_stake/);
 assert.match(inspect,/CONFIRMED_STOPPED/);
 assert.doesNotMatch(inspect,/\b(UPDATE|DELETE|INSERT)\b/i);
 const result={...signed,claimant,kind:'CONFIRMED_STOPPED'};
 assert.equal(confirmReadback(p,result,claimant).execution,'NONE');
 for(const patch of [{claimant:'0'.repeat(64)},{kind:'PENDING'},{signature:'a'.repeat(128)}])
   assert.throws(()=>confirmReadback(p,{...result,...patch},claimant));
});
