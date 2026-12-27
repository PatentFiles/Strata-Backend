// Called by the private managed host after its independent identity check.
// No server listen, enrollment, worker connection or fallback to the public API.
import {BUILD_PROVENANCE} from '../../../artifacts/api-server/src/lib/buildProvenance.ts';
import {checkIssuerRoles} from '../../../artifacts/api-server/src/direct-review/preflight.ts';
import {stagedService} from '../../../artifacts/api-server/src/direct-review/stagedService.ts';
import type {Pool} from 'pg';
import type {IssuerScope} from '../../../artifacts/api-server/src/direct-review/config.ts';
import {reviewApp} from '../../../artifacts/api-server/src/direct-review/service.ts';
import * as auth from '../../../artifacts/api-server/src/lib/strata/supabaseAuth.ts';
import {connectHeldOwnerActions,verifyInstallation,type Host} from './heldOwnerGate.ts';

export async function createHeldReviewApp(db:Pool,scope:IssuerScope,publishableKey:string,host:Host){
 const b=scope.binding;
 if(BUILD_PROVENANCE?.dirty!==false||BUILD_PROVENANCE.provenance!=='git-at-build'||
    !/^[a-f0-9]{40}$/.test(BUILD_PROVENANCE.tree??'')||b.issuerRevision!==BUILD_PROVENANCE.revision||
    b.issuerSourceDigest!==BUILD_PROVENANCE.sourceSha256||process.env.RAILWAY_GIT_BRANCH!=='main'||
    b.issuerRevision!==process.env.RAILWAY_GIT_COMMIT_SHA||b.issuerRevision!==process.env.STRATA_DIRECT_HELD_CASH_SHA||
    b.authIssuer!==stagedService.authIssuer||b.projectId!==stagedService.projectId||
    b.environmentId!==stagedService.environmentId||b.serviceId!==stagedService.serviceId||
    b.projectId!==process.env.RAILWAY_PROJECT_ID||b.environmentId!==process.env.RAILWAY_ENVIRONMENT_ID||
    b.serviceId!==process.env.RAILWAY_SERVICE_ID||process.env.NODE_ENV!=='production'||
    process.env.STRATA_DIRECT_OWNER_REVIEW_ENABLED!=='true'||!scope.runMode||scope.binding.mode!=='OWNER_ONLY'||!publishableKey||
    !Object.isFrozen(scope)||!Object.isFrozen(scope.binding)||
    ![host.approved,host.refresh,host.refreshPreview].every(fn=>typeof fn==='function'))
   throw Error('private_held_host_unavailable');
 // Never advertise a stake editor on the old installation. All requests repeat
 // the installation checks on their own caller and transaction, including save.
 const guarded:Host=Object.freeze({
  approved:async(c:Parameters<Host["approved"]>[0],s:Parameters<Host["approved"]>[1])=>
   b.issuerRevision===process.env.STRATA_DIRECT_HELD_CASH_SHA&&await checkIssuerRoles(c,true,true)&&await host.approved(c,s),
  refresh:host.refresh.bind(host),refreshPreview:host.refreshPreview.bind(host),
 });
 const conn=await db.connect();
 let clean=false;
 try{
  await conn.query('BEGIN ISOLATION LEVEL SERIALIZABLE READ ONLY');
  await verifyInstallation(conn,scope,guarded);
  await conn.query('ROLLBACK');
  clean=true;
 }finally{conn.release(!clean)}
 const origin=new URL(scope.binding.authIssuer).origin;
 const keys=auth.remoteJwks(origin);
 const endpoints=connectHeldOwnerActions(db,scope,keys,auth,guarded);
 return reviewApp(db,scope,keys,publishableKey,undefined,endpoints);
}
