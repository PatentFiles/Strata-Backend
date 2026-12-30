import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkJsonPrecision } from './cash.mjs';
import { validateStudy } from './validate.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const api = resolve(here, '../../artifacts/api-server');
const require = createRequire(join(api, 'package.json'));
const { buildSync } = require('esbuild');
const dir = 'src/lib/strike/v4_0';
const activeDir = 'src/lib/strike/v4';
const files = ['spec', 'market', 'models', 'economics', 'engine', 'lifecycle', 'production'].map(name => `${dir}/${name}.ts`);
const [command, ...args] = process.argv.slice(2);
const load = path => JSON.parse(readFileSync(path, 'utf8'), checkJsonPrecision);
const emit = x => process.stdout.write(`${JSON.stringify(x)}\n`);
const sha = x => createHash('sha256').update(x).digest('hex');
const scratch = join(api, 'dist');
mkdirSync(scratch, { recursive: true });
const out = mkdtempSync(join(scratch, 'strike-'));
const bundle = (entryPoints, external = []) => buildSync({
  absWorkingDir: api, entryPoints, platform: 'node', format: 'cjs', bundle: true, external,
  outdir: out, outbase: 'src', outExtension: { '.js': '.cjs' }, metafile: true,
});
try {
  const { metafile } = bundle(files);
  const inputs = Object.keys(metafile.inputs).sort();
  for (const f of inputs) {
    if (!files.includes(f) && !/^src\/lib\/warren-value\/v3\/(fees|model|book|spec|implementation)\.ts$/.test(f))
      throw new Error(`Unexpected strategy dependency: ${f}`);
  }
  const core = join(out, relative('src', dir));
  const { STRIKE, PARAMETER_HASH, digest } = require(join(core, 'spec.cjs'));
  const { evaluate } = require(join(core, 'engine.cjs'));
  const implementationHash = digest(inputs.map(f => [f.replace('/v4_0/', '/v4/'), sha(readFileSync(join(api, f), 'utf8').replaceAll('\r\n', '\n'))]));
  const identity = { strategyId: STRIKE.id, version: STRIKE.version, parameterHash: PARAMETER_HASH, implementationHash };
  if (command === 'active-identity') {
    bundle([activeDir + '/spec.ts', activeDir + '/implementationIdentity.ts']);
    const active = join(out, relative('src', activeDir));
    const spec = require(join(active, 'spec.cjs'));
    const versioned = require(join(active, 'implementationIdentity.cjs'));
    const liveHash = versioned.strikeImplementationHash();
    if (!liveHash) throw new Error('Missing STRIKE implementation inputs');
    emit({ strategyId: spec.STRIKE.id, version: spec.STRIKE.version,
      parameterHash: spec.PARAMETER_HASH, implementationHash: liveHash });
  } else if (command === 'identity') {
    emit({ ...identity, inputs, executionAuthority: STRIKE.executionAuthority });
  } else if (command === 'test') {
    bundle([`${activeDir}/engine.test.ts`, `${activeDir}/lifecycle.test.ts`, `${activeDir}/runtime.test.ts`, `${activeDir}/authenticatedMarketRead.test.ts`, `${activeDir}/strikeLiveDecision.test.ts`, `${activeDir}/liveBrtiBuffer.test.ts`, 'src/routes/strikeV4.test.ts'], ['express', 'pg', 'pg-native']);
    const child = spawnSync(process.execPath, ['--test', join(out, relative('src', activeDir), 'engine.test.cjs'),
      join(out, relative('src', activeDir), 'lifecycle.test.cjs'), join(out, relative('src', activeDir), 'runtime.test.cjs'), join(out, relative('src', activeDir), 'authenticatedMarketRead.test.cjs'), join(out, relative('src', activeDir), 'strikeLiveDecision.test.cjs'), join(out, relative('src', activeDir), 'liveBrtiBuffer.test.cjs'), join(out, 'routes/strikeV4.test.cjs'),
      join(here, 'validate.test.mjs'), join(here, 'recorder.test.mjs'),
      join(here, 'calibration.test.mjs'), join(here, 'qualification.test.mjs'),
      join(here, 'service.test.mjs'), join(here, 'brtiConsume.test.mjs'),
      join(here, 'marketEvaluation.test.mjs'), join(here, 'decisionCapture.test.mjs'),
      join(here, 'economicsAudit.test.mjs'), join(here, 'performance.test.mjs'),
      join(here, 'bookQuotes.test.mjs'), join(here, 'horizons.test.mjs'),
      join(here, 'evidence.test.mjs'), join(here, 'rejection.test.mjs'),
      join(here, 'complementary.test.mjs'), join(here, 'discovery.test.mjs'),
      join(here, 'edgeScan.test.mjs'), join(here, 'candidates.test.mjs')], { stdio: 'inherit', cwd: api });
    process.exitCode = child.status ?? 1;
  } else if (command === 'evaluate' && args.length === 1) {
    emit(evaluate(load(args[0]), implementationHash));
  } else if (command === 'study' && args.length >= 2 && args.length <= 4) {
    const [plan, snapshots, outcomes, executions] = args.map(load);
    if (Object.keys(identity).some(k => plan[k] !== identity[k])) throw new Error('Study identity mismatch');
    const observations = snapshots.map(x => evaluate(x, implementationHash).observation);
    emit(validateStudy({ plan, observations, outcomes, executions }));
  } else if (command === 'report' && args.length === 3) {
    const [path, releaseSha, dest] = args;
    if (!/^[a-f0-9]{40}$/.test(releaseSha)) throw new Error('Expected exact candidate SHA');
    const { estimate } = evaluate(load(path), implementationHash);
    if (!/^KXBTC15M-\d{2}(?:JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|OCT|NOV|DEC)(?:0[1-9]|[12]\d|3[01])(?:[01]\d|2[0-3])(?:00|15|30|45)(?:-(?:00|15|30|45))?$/.test(estimate.market))
      throw new Error('Report ticker is not publishable');
    const data = JSON.stringify({ parameterHash: PARAMETER_HASH, releaseSha, estimate, calibration: null });
    writeFileSync(dest, data, { flag: 'wx', mode: 0o600 });
    emit({ ...identity, sha256: sha(data), researchOnly: true });
  } else {
    throw new Error('Use identity | test | evaluate snapshot | study plan snapshots [outcomes [executions]] | report snapshot releaseSha newPath');
  }
} finally {
  rmSync(out, { recursive: true, force: true });
}
