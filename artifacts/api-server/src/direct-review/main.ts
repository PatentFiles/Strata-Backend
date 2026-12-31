import {startPortalIssuer} from './portalIssuer';
import {planFlexOwnerConnection,readFlexOwnerConnection} from './flexOwnerConnection';
import {serviceReadiness,mountPrivateReadiness,waitingForCustody,awaitOwnerScope} from './readiness';
import {Pool} from "pg";
import {planDirectionProbe,readDirectionProfile} from "./directionProbePreflight";
import {once} from "node:events";
import {BUILD_PROVENANCE} from "../lib/buildProvenance";
import {remoteJwks} from "../lib/strata/supabaseAuth";
import {configuration} from "./config";
import {stagedService} from "./stagedService";
import {preflight,reviewApp} from "./service";

declare const __STRATA_PRIVATE_OWNER_BUILD__:boolean;

async function main() {
  const [mode,...extra]=process.argv.slice(2);
  if (extra.length) throw Error();
  const config=configuration(process.env,BUILD_PROVENANCE,mode);
  // The staged one-shot service cannot be turned into a listener by
  // adding a variable or replacing the start command.
  const b=config.scope.binding;
  const privateBuild=typeof __STRATA_PRIVATE_OWNER_BUILD__!=="undefined"&&__STRATA_PRIVATE_OWNER_BUILD__;
  if((mode!=="--preflight"&&mode!=="--service-preflight"&&!privateBuild)||b.serviceId!==stagedService.serviceId||
      b.projectId!==stagedService.projectId||b.environmentId!==stagedService.environmentId||
      b.authIssuer!==stagedService.authIssuer||BUILD_PROVENANCE?.dirty===true)throw Error();
  const flexConnection=planFlexOwnerConnection(process.env,mode,config.db,config.scope);
  const direction=planDirectionProbe(process.env,mode,config.db,config.scope);
  const db=new Pool(config.db);
  db.on("error",()=>console.error("direct_review_connection_closed"));
  let serving=false;
  try {
    const managed=mode==='--service-preflight'||mode==='--serve-managed';
    let check=managed?await serviceReadiness(db,config.scope):await preflight(db,config.scope);
    console.info(JSON.stringify(managed?{...check,reviewRecorded:false,executionAuthority:"NONE"}:{ok:check.ok,reason:check.reason,reviewRecorded:false,executionAuthority:"NONE"}));
    if (!check.ok) { process.exitCode=1; return; }
    const allowStandby=process.env.STRATA_DIRECT_PRIVATE_STANDBY_ENABLED==="true";
    if(mode==="--service-preflight"&&process.env.STRATA_DIRECT_HELD_CASH_SHA!==undefined){
      // Healthy infrastructure alone cannot admit a held editor deployment.
      // Read only. Never load a writer, start a listener or rebind custody here.
      const ownerReady="ownerReviewReady" in check && check.ownerReviewReady===true &&
        "ownerReviewReason" in check && check.ownerReviewReason==="issuer_preflight_only";
      // An explicit private standby selection admits only the health host.
      // All image, configuration and database checks still apply to it.
      const standby=allowStandby && "ownerReviewReady" in check && waitingForCustody(check);
      if(flexConnection||(!ownerReady&&!standby)||
          process.env.STRATA_DIRECT_HELD_CASH_ENABLED!=="true"||
          process.env.STRATA_DIRECT_HELD_CASH_SHA!==b.issuerRevision||
          process.env.STRATA_DIRECT_OWNER_REVIEW_ENABLED!=="true"||
          !process.env.STRATA_DIRECT_OWNER_PUBLISHABLE_KEY){
        console.error("private_held_preflight_refused");
        process.exitCode=1;
      }else if(direction){
        // The ordinary issuer and current custody must pass first. No standby
        // shortcut, listener, held queue or private action is admitted here.
        if(!ownerReady || standby)throw Error("direction_current_issuer_required");
        const probe=new Pool(direction);
        probe.on("error",()=>console.error("private_direction_connection_closed"));
        try{
          const profile=await readDirectionProfile(probe);
          console.info(JSON.stringify(profile));
        }finally{await probe.end();}
      }else if(standby){
        console.info(JSON.stringify({event:"direct_review_standby_preflight",ownerReviewReady:false,
          portalReady:false,heldEditorReady:false,executionAuthority:"NONE",tradingAuthorized:false}));
      }
      return;
    }
    if(flexConnection){
      const dedicated=new Pool(flexConnection.poolConfig);
      dedicated.on("error",()=>console.error("flex_owner_readiness_connection_closed"));
      try{
        const readiness=await readFlexOwnerConnection(dedicated,flexConnection.revision);
        console.info(JSON.stringify(readiness));
        if(!readiness.ok)process.exitCode=1;
      }finally{await dedicated.end();}
      return;
    }
    if (mode!=="--serve"&&mode!=="--serve-managed") return;
    const publishable=process.env.STRATA_DIRECT_OWNER_PUBLISHABLE_KEY;
    if(!publishable)throw Error("owner_client_configuration_required");
    const held=process.env.STRATA_DIRECT_HELD_CASH_SHA!==undefined;
    if(held&&(!managed||!privateBuild||!check.ok||!("ownerReviewReady" in check)||
      process.env.STRATA_DIRECT_HELD_CASH_ENABLED!=="true"||process.env.STRATA_DIRECT_HELD_CASH_SHA!==b.issuerRevision))
      throw Error("private_held_service_not_ready");
    if(held && 'ownerReviewReady' in check && check.ownerReviewReady!==true){
      if(!allowStandby||!waitingForCustody(check))throw Error('private_held_service_not_ready');
      const stopping=new AbortController();
      const stop=()=>stopping.abort();
      process.once('SIGTERM',stop);
      process.once('SIGINT',stop);
      try{
        check=await awaitOwnerScope(db,config.scope,config.port,check,stopping.signal);
        if(stopping.signal.aborted)return;
      }catch(error){
        if(stopping.signal.aborted)return;
        throw error;
      }finally{
        process.off('SIGTERM',stop);
        process.off('SIGINT',stop);
      }
    }
    // Never construct the writer or portal without verified current scope.
    if(held&&(!check.ok||!('ownerReviewReady' in check)||check.ownerReviewReady!==true||
        !('ownerReviewReason' in check)||check.ownerReviewReason!=='issuer_preflight_only'))
      throw Error('private_held_service_not_ready');
    // The launcher's separate manifest check covers this fixed sibling artifact.
    // The one-shot and ordinary owner service never load the stake writer.
    const app:ReturnType<typeof reviewApp>=held?
      await require("./direct-held-private.cjs").createQueuedReviewApp(db,config.scope,publishable):
      reviewApp(db,config.scope,remoteJwks(config.origin),publishable);
    if(managed)mountPrivateReadiness(app,db,config.scope);
    const server=app.listen(config.port,"127.0.0.1");
    await once(server,"listening");
    serving=true;

    let portal:Awaited<ReturnType<typeof startPortalIssuer>>|undefined;
    let closing=false;
    const close=()=>{
      if(closing)return;
      closing=true;
      void (portal?.close()??Promise.resolve()).finally(()=>server.close(()=>void db.end()));
    };
    process.once("SIGINT",close);
    process.once("SIGTERM",close);
    if(managed){
      // Railway cannot reach a deliberately loopback-only review listener.
      // Verify its real HTTP path from the process without opening new ingress.
      try{
        const response=await fetch('http://127.0.0.1:'+config.port+'/healthz',{redirect:'error',signal:AbortSignal.timeout(20000)});
        const health=await response.json() as Record<string,unknown>;
        if(response.status!==200||health.ok!==true||health.revision!==BUILD_PROVENANCE?.revision||
           health.reviewRecorded!==false||health.tradingAuthorized!==false)throw Error('private_health_refused');
        if(process.env.STRATA_C52_OWNER_PORTAL_ENABLED==='true'){
          if(!privateBuild||!held||health.ownerReviewReady!==true||health.sourceDigest!==b.issuerSourceDigest||closing)
            throw Error('private_portal_not_ready');
          portal=await startPortalIssuer(config.scope,config.port,publishable);
          if(closing){await portal.close();return}
        }
        console.info(JSON.stringify({event:'direct_review_listening',portalReady:!!portal,revision:BUILD_PROVENANCE?.revision,
         privateLoopback:true,privateHealthVerified:true,heldEditorReady:held,ownerReviewReady:health.ownerReviewReady,
         ownerReviewReason:health.ownerReviewReason,executionAuthority:'NONE',workerStarted:false}));
      }catch(error){close();throw error;}
    }
  } finally {
    if (!serving) await db.end();
  }
}
main().catch(()=>{
  console.error("direct_review_startup_refused");
  process.exitCode=1;
});
