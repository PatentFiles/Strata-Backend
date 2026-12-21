import test from "node:test";
import assert from "node:assert/strict";
import { routerReviewedRelease } from "./routerReleaseIdentity";

const champion = {
  repository: "carrolldbrady-hub/btc-kalshi-v13",
  branch: "release/c52-53-brit",
  commit: "03376f2cc125ed649858f19d9aa910e9ff9a57c8",
  championId: "v13-champion-2-c52-confirm53",
  parameterHash: "314e7b49f5cd9782175dbb88fb7a05bbf80bb4c5e1458d0d48a15348b35f6161",
  entryPolicyVersion: "v13-first-qualifying-cross-v2",
  entryPolicyRuntimeApproved: true,
  entryPolicyLiveBlocked: false,
  entryPolicyBlockReason: null,
  entryPolicyRuntimeEnvName: "V13_ENTRY_POLICY_RUNTIME_APPROVED",
  entryPolicyRuntimeExpectedValue: "v13-first-qualifying-cross-v2",
  entryPolicyRuntimeConfiguredState: "MATCH",
  entryPolicyRuntimeConfiguredValue: "v13-first-qualifying-cross-v2",
  entryPolicyRuntimeConfiguredLength: 29,
  entryPolicyRuntimeHasLeadingOrTrailingWhitespace: false,
  entryPolicyRuntimeDiagnosticReason: null,
  deployedGitSha: "7581c3c0b45d11695b77ebfd12d34d58c7eb9ea0",
};

test("Router release keeps the Router SHA and Champion C52 policy approval", async () => {
  const release = await routerReviewedRelease(
    "https://existing-champion.example/",
    async (url) => {
      assert.equal(String(url), "https://existing-champion.example/api/strata/release");
      return new Response(JSON.stringify(champion), { status: 200, headers: { "content-type": "application/json" } });
    },
    "667915ff92e90d1c1a2dabb875cc7e54925dd908",
  );
  assert.equal(release.deployedGitSha, "667915ff92e90d1c1a2dabb875cc7e54925dd908");
  assert.equal(release.entryPolicyRuntimeApproved, true);
  assert.equal(release.entryPolicyLiveBlocked, false);
  assert.equal(release.entryPolicyRuntimeConfiguredState, "MATCH");
  assert.notEqual(release.deployedGitSha, champion.deployedGitSha);
});

test("Router release refuses an unverified Champion policy payload", async () => {
  await assert.rejects(
    () => routerReviewedRelease(
      "https://existing-champion.example/",
      async () => new Response(JSON.stringify({ ...champion, commit: "0".repeat(40) }), { status: 200 }),
      "667915ff92e90d1c1a2dabb875cc7e54925dd908",
    ),
    /champion_release_unverified/,
  );
});
