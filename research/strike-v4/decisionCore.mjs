import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const api = resolve(here, '../../artifacts/api-server');
const require = createRequire(join(api, 'package.json'));
const sha = value => createHash('sha256').update(value).digest('hex');
const hashed = ['spec', 'market', 'models', 'economics', 'engine', 'lifecycle', 'production']
  .map(name => `src/lib/strike/v4_0/${name}.ts`);

let cached = null;

function bundle(buildSync, entryPoints, out) {
  return buildSync({
    absWorkingDir: api, entryPoints, platform: 'node', format: 'cjs', bundle: true,
    outdir: out, outbase: 'src', outExtension: { '.js': '.cjs' }, metafile: true,
  });
}

/** Load the same TypeScript evaluate() path used by the production worker. */
export function loadDecisionCore() {
  if (cached) return cached;
  const { buildSync } = require('esbuild');
  const scratch = join(api, 'dist');
  mkdirSync(scratch, { recursive: true });
  const out = mkdtempSync(join(scratch, 'strike-recorder-'));
  try {
    const identityBuild = bundle(buildSync, hashed, out);
    const inputs = Object.keys(identityBuild.metafile.inputs).sort();
    for (const file of inputs) {
      if (!hashed.includes(file) && !/^src\/lib\/warren-value\/v3\/(fees|model|book|spec|implementation)\.ts$/.test(file))
        throw new Error(`Unexpected strategy dependency: ${file}`);
    }
    bundle(buildSync, ['src/lib/strike/v4/marketFeed.ts', 'src/lib/warren-value/v3/fees.ts'], out);
    const core = join(out, relative('src', 'src/lib/strike/v4_0'));
    const spec = require(join(core, 'spec.cjs'));
    const engine = require(join(core, 'engine.cjs'));
    const feed = require(join(out, relative('src', 'src/lib/strike/v4'), 'marketFeed.cjs'));
    const fees = require(join(out, 'lib/warren-value/v3/fees.cjs'));
    const implementationHash = spec.digest(inputs.map(file => [file.replace('/v4_0/', '/v4/'),
      sha(readFileSync(join(api, file), 'utf8').replaceAll('\r\n', '\n'))]));
    cached = {
      evaluate: engine.evaluate,
      buildMarketInput: feed.buildMarketInput,
      feeTermsDigest: fees.feeTermsDigest,
      fillCash: fees.fillCash,
      digest: spec.digest,
      STRIKE: spec.STRIKE,
      PARAMETER_HASH: spec.PARAMETER_HASH,
      implementationHash,
      strategyId: spec.STRIKE.id,
      version: spec.STRIKE.version,
      out,
    };
    return cached;
  } catch (error) {
    rmSync(out, { recursive: true, force: true });
    throw error;
  }
}
