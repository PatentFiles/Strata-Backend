import {test} from 'node:test';
import {deepEqual,equal} from 'node:assert/strict';
import {hostedConfigAllowed,startHostedReader} from './hostedReaderMain';
const env={STRATA_HOSTED_MARKET_READER_MODE:'private-market-reader-hosted-v1',
 STRATA_READER_PRIVATE_SERVICE:'isolated-reader',LIVE_EXECUTION_ENABLED:'false',
 V13_PRODUCTION_EXECUTION_ENABLED:'false',FORWARD_TEST_PRODUCTION_WORKER_ENABLED:'false'};
const role='strata_private_market_reader_runtime_v1';
const narrow={me:role,authenticated:role,rolsuper:false,rolbypassrls:false,rolcreaterole:false,
 rolcreatedb:false,rolinherit:false,rolreplication:false,private_usage:true,scoped_policies:10,
 isolated_roles:true,does_not_own_tables:true,protected_tables:3,no_direct_grant_access:true,no_direct_source_access:true,approved_gates:5};
function ports(row=narrow){
  return {releaseSha:'b'.repeat(40),expectedDbRole:role,providerIssuerBinding:'a'.repeat(64),
    supabaseUrl:'https://isolated-fixture.invalid',jwks:async()=>{throw Error('not called')},
    pool:{query:async()=>({rows:[row]})},
    socketPath:'/no-start-test',brokerDirectory:'/none',signerDirectory:'/none',
    stateIntegrityKey:Buffer.alloc(32,5),encryptedVolumeMasterKey:Buffer.alloc(32,6),
    verifyBoundProvisionerPreflight:async()=>false,authorizeProviderOwnerIntent:async()=>null,
    checkPersistedProviderIntent:async()=>false,readIndependentlyReviewedAssociation:async()=>null,
    isPrivateOwnerScopeCurrent:()=>false,resolveTrustedExactTarget:()=>null};
}
test('default off even with enable profile when no private wiring',async()=>{
  deepEqual(await startHostedReader({}),{ok:false,reason:'market_reader_private_composition_unavailable'});
  deepEqual(await startHostedReader(env),{ok:false,reason:'market_reader_private_composition_unavailable'});
  equal(hostedConfigAllowed({...env,LIVE_EXECUTION_ENABLED:'true'}),false);
});
test('powerful/shared/nonexact database role refused before proof or credential access',async()=>{
  let n=0;
  const protectedEnv=new Proxy(env,{get:(target,key,receiver)=>{
    if(String(key).startsWith('KALSHI_')){n++;throw Error('forbidden read')}
    return Reflect.get(target,key,receiver)
  }});
  for(const changes of [{rolinherit:true},{rolreplication:true},{private_usage:false},{scoped_policies:0},{scoped_policies:9},
    {rolsuper:true},{rolbypassrls:true},{isolated_roles:false},{protected_tables:2},
    {authenticated:'other-role'},{does_not_own_tables:false},{no_direct_grant_access:false},{no_direct_source_access:false},{approved_gates:3},{approved_gates:4}]){
    const p=ports({...narrow,...changes});let calls=0;p.verifyBoundProvisionerPreflight=async()=>{calls++;return true};
    deepEqual(await startHostedReader(protectedEnv,p as any),{ok:false,reason:'market_reader_restricted_db_role_required'});
    equal(calls,0);
  }
  equal(n,0);
});
test('provider preflight must be exact boolean and anchored before credential lookup',async()=>{
  let n=0;const edge={...env,STRATA_PRIVATE_READER_PROVIDER_ENROLLMENT:'explicit-owner-read-only-v1'};
  const guarded=new Proxy(edge,{get:(target,key,receiver)=>{
    if(String(key).startsWith('KALSHI_'))n++;
    return Reflect.get(target,key,receiver)
  }});
  deepEqual(await startHostedReader(guarded,ports() as any),{ok:false,reason:'market_reader_provider_scope_preflight_required'});equal(n,0);
  const p=ports();p.verifyBoundProvisionerPreflight=async (binding?:string,build?:string)=>{
    equal(binding,'a'.repeat(64));equal(build,'b'.repeat(40));return true;
  };
  deepEqual(await startHostedReader(guarded,p as any),{ok:false,reason:'market_reader_provisioner_not_configured'});
  equal(n,2); // exact named pair only after the independently authenticated preflight
});
