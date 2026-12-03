#!/usr/bin/env python3
"""Call only in one orders-disabled checkout after applying the audited full-fill test overlay."""
from pathlib import Path
base=Path("artifacts/api-server/src/lib/strata")
fixture=base/"coordinatedHeldTransferRecovery.process.postgres.test.ts"
runner=Path("artifacts/api-server/scripts/run-v13-disposable-postgres-local-tap.mjs")
def replace(s,a,b):
    if s.count(a)!=1: raise AssertionError(f"fixture boundary changed: {a}")
    return s.replace(a,b,1)
s=fixture.read_text()
a='''          const child = fork(process.argv[1]!, ["--destination", publicKey], { execArgv: [] });
          const exited = once(child, "exit");
          const remoteReplacement = bootstrapCrash || lateOriginal || rollsBackFirstWork || delayedReplacementReply
            ? fork(process.argv[1]!, ["--recovery-destination", publicKey], { execArgv: [] }) : undefined;'''
s=replace(s,a,'''          assert(bootstrapCrash && process.env.FIXTURE_HOSTED_MODULE_URL?.startsWith("file:///"));
          const {createHostedFixture}=await import(process.env.FIXTURE_HOSTED_MODULE_URL);
          const hosted=await createHostedFixture({file:process.argv[1],publicKey,mode});
          const child=hosted.original as ReturnType<typeof fork>;
          const exited=once(child,"exit");
          const remoteReplacement=hosted.replacement as ReturnType<typeof fork>;''')
s=replace(s,'          const failure = deferred<never>();','''          const failure = deferred<never>();
          child.on("error",failure.reject);
          remoteReplacement.on("error",failure.reject);''')
a='''          try {
            const { pid, backendPid, destinationId } = await waitFor(ready.promise);'''
s=replace(s,a,'''          try {
            await hosted.start();
            const { pid, backendPid, destinationId } = await waitFor(ready.promise);''')
s=replace(s,'            console.info(JSON.stringify({ mode, scenario, incumbentPid: process.pid, successorPid: pid,','''            await hosted.proof({mockProtectivePosts:exchange.summary().posts,newEntryIntents:(await entryIntentIds()).length-seededEntries.length,flat:exchange.summary().quantity===0});
            console.info(JSON.stringify({ mode, scenario, incumbentPid: process.pid, successorPid: pid,''')
s=replace(s,'            await recovery.quiesce?.();','''            try { await recovery.quiesce?.(); }
            finally { await hosted.close(); }''')
fixture.write_text(s)
s=runner.read_text()
a='''  TZ: "UTC", PGTZ: "UTC",
  STRATA_FINAL_PUBLIC_METADATA_PREFETCH_ENABLED'''
s=replace(s,a,'''  TZ: "UTC", PGTZ: "UTC",
  FIXTURE_REHEARSAL_AUTH: process.env.FIXTURE_REHEARSAL_AUTH,
  FIXTURE_REHEARSAL_CFG: process.env.FIXTURE_REHEARSAL_CFG,
  FIXTURE_HOSTED_MODULE_URL: process.env.FIXTURE_HOSTED_MODULE_URL,
  STRATA_FINAL_PUBLIC_METADATA_PREFETCH_ENABLED''')
runner.write_text(s)
