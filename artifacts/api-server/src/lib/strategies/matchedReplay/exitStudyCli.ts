import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { parseExperiment, reject, digest } from "./schema";
import {
  EXIT_RULE,
  parseExitPlan,
  parseEntryManifest,
} from "./exitStudyPolicy";
import { ExitStudy } from "./exitStudy";
import { replayJournal } from "./journal";
const read = (p: string) => JSON.parse(readFileSync(resolve(p), "utf8"));
const write = (p: string, value: unknown) =>
  writeFileSync(resolve(p), JSON.stringify(value, null, 2) + "\n", {
    flag: "wx",
    mode: 0o600,
  });
async function main() {
  const args = process.argv.slice(2);
  if (args[0] === "register") {
    if (args.length !== 5)
      reject("EXPECTED_EXPERIMENT_POLICY_DIGEST_EXCLUSIONS_OUTPUT");
    const exp = parseExperiment(read(args[1]!));
    if (exp.baseCommit !== process.env.STRATA_RESEARCH_SOURCE_COMMIT)
      reject("REPLAY_BUILD_COMMIT_MISMATCH");
    const plan = parseExitPlan(
      {
        schemaVersion: 1,
        rule: EXIT_RULE,
        registeredAtMs: Date.now(),
        experimentDigest: digest(exp),
        baselineEntryPolicyDigest: args[2],
        regressionOnlyMarkets: read(args[3]!),
      },
      exp,
    );
    write(args[4]!, plan);
    return;
  }
  if (args[0] === "seal") {
    if (args.length !== 6)
      reject("EXPECTED_EXPERIMENT_CAPTURE_PLAN_FROZEN_INPUT_OUTPUT");
    const exp = parseExperiment(read(args[1]!));
    if (exp.baseCommit !== process.env.STRATA_RESEARCH_SOURCE_COMMIT)
      reject("REPLAY_BUILD_COMMIT_MISMATCH");
    const plan = parseExitPlan(read(args[3]!), exp),
      raw = read(args[4]!);
    if (!raw || Object.keys(raw).sort().join(",") !== "controls,entries")
      reject("FROZEN_INPUT_FIELDS_INVALID");
    const audit = await replayJournal(args[1]!, args[2]!);
    const body = {
      schemaVersion: 1,
      studyDigest: digest(plan),
      captureFileSha256: audit.captureFileSha256,
      entries: raw.entries,
      controls: raw.controls,
    };
    write(
      args[5]!,
      parseEntryManifest({ ...body, manifestDigest: digest(body) }, plan, exp),
    );
    return;
  }

  const [experimentFile, capture, planFile, manifestFile, out] = process.argv
    .slice(2)
    .map((p) => resolve(p));
  if (
    !experimentFile ||
    !capture ||
    !planFile ||
    !manifestFile ||
    !out ||
    process.argv.length !== 7
  )
    reject("EXPECTED_EXPERIMENT_CAPTURE_PLAN_MANIFEST_OUTPUT");
  const exp = parseExperiment(read(experimentFile)),
    plan = parseExitPlan(read(planFile), exp),
    manifest = parseEntryManifest(read(manifestFile), plan, exp);
  if (process.env.STRATA_RESEARCH_SOURCE_COMMIT !== exp.baseCommit)
    reject("REPLAY_BUILD_COMMIT_MISMATCH");
  const study = new ExitStudy(exp, plan, manifest),
    audit = await replayJournal(experimentFile, capture, (e) => study.push(e));
  if (manifest.captureFileSha256 !== audit.captureFileSha256)
    reject("EXIT_MANIFEST_CAPTURE_MISMATCH");
  const report = {
    ...study.finish(audit.coverage),
    dataset: exp.datasetKind,
    sourceCommit: exp.baseCommit,
    studyDigest: digest(plan),
    captureFileSha256: audit.captureFileSha256,
    captureWindow: [exp.captureStartMs, exp.captureEndMs],
    coverage: audit.coverage,
    missingMarketWindows: audit.missingMarketWindows,
    limitations: [
      "COUNTERFACTUAL_NOT_REALIZED",
      "FILL_COHORT_COMPLETENESS_REQUIRES_EXTERNAL_VERIFICATION",
      "FEE_AND_CONTROL_PROVENANCE_REQUIRES_EXTERNAL_VERIFICATION",
      "CLOSED_TRADE_DRAWDOWN_NOT_INTRATRADE",
    ],
  };
  writeFileSync(out, JSON.stringify(report, null, 2) + "\n", {
    flag: "wx",
    mode: 0o600,
  });
  console.log(
    JSON.stringify({
      dataset: exp.datasetKind,
      entries: manifest.entries.length,
      executionAuthority: "NONE",
    }),
  );
}
main().catch((e) => {
  console.error(
    e instanceof Error && /^[A-Z_]+$/.test(e.message)
      ? e.message
      : "EXIT_STUDY_FAILED",
  );
  process.exitCode = 2;
});
