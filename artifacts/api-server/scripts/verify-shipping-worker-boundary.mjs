import assert from "node:assert/strict";
import {readFile, readdir} from "node:fs/promises";
import {spawnSync} from "node:child_process";
import {build} from "esbuild";

const shipping = (await readdir("dist")).filter(name => name.endsWith(".mjs"));
assert.ok(shipping.includes("index.mjs") && shipping.includes("paperWorkerMain.mjs") &&
  shipping.includes("telemetryArchiveWorkerMain.mjs"));
const forbidden = /disposable-signed-lifecycle|signed_fixture_outside_disposable_runner|fixture:offline-vm-policy|paper_fixture_outside_disposable_runner|snapshot_wiring_external_io_denied|offline_wiring_fence_missing|offline_worker_fence_missing|assertOffline\(\)|__snapshotWiringFixture/;
for (const name of shipping) {
  const code = await readFile("dist/"+name,"utf8");
  assert.doesNotMatch(code, forbidden);
  const map = JSON.parse(await readFile("dist/"+name+".map","utf8"));
  const ownSources = map.sources.filter(file => file.includes("/src/lib/") && !file.includes("/node_modules/"));
  assert.deepEqual(ownSources.filter(file => /\/fixtures\/|\.fixture\.|\.test\./.test(file)), []);
  if (name === "index.mjs") {
    assert.ok(ownSources.some(file => file.endsWith("/v13-production/liveEmergencyPolicy.ts")));
    assert.match(code, /brti_live_emergency_policy_unset/);
  }
}
const outside = spawnSync(process.execPath, ["scripts/brti-fixture-build.mjs",
  "src/lib/strata/directDispatchTimingReplay.postgres.test.ts","dist/invalid-fixture.cjs"], {encoding:"utf8"});
assert.equal(outside.status, 1);
assert.match(outside.stderr, /signed_fixture_build_requires_disposable_runner/);
const outsidePaper = spawnSync(process.execPath, ["scripts/brti-fixture-build.mjs",
  "src/lib/paperWorkerProcess.postgres.test.ts","dist/invalid-paper-fixture.cjs"], {encoding:"utf8"});
assert.equal(outsidePaper.status,1);
assert.match(outsidePaper.stderr,/paper_fixture_requires_disposable_runner/);
const outsideWorker = spawnSync(process.execPath, ["scripts/run-offline-held-worker.mjs","../worker"], {encoding:"utf8"});
assert.equal(outsideWorker.status,1);
assert.match(outsideWorker.stderr,/unsupported_offline_worker_test/);
console.log("Verified ordinary shipping policy, excluded fixture code/mappings, refused standalone fixture build.");

const outfile = "dist/shipping-worker-policy.test.cjs";
await build({entryPoints:["src/lib/v13-production/liveEmergencyPolicy.test.ts"], outfile,
  bundle:true, platform:"node",format:"cjs",external:["pg-native","pdfjs-dist","pino","pino-pretty"]});
const result = spawnSync(process.execPath, ["--test",outfile], {stdio:"inherit"});
assert.equal(result.status,0);
