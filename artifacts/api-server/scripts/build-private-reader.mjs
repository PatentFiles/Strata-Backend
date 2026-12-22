import { build } from 'esbuild';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { captureBuildMetadata } from '../../../scripts/build-metadata.mjs';
import { reviewedHostBodies } from './reader-host-pins.mjs';

if (process.argv.length !== 2) throw Error('unexpected_reader_arguments');
const root = fileURLToPath(new URL('../../../', import.meta.url));
const api = 'artifacts/api-server/',
  dir = api + 'src/direct-review/market-reader/';
// The reader shares the replay decoder and pinned strategy constants only.
// Every workspace import outside the reader directory is explicit and hashed.
const shared = [
  api + 'src/lib/strategies/matchedReplay/book.ts',
  api + 'src/lib/strategies/matchedReplay/schema.ts',
  'lib/v13-strategy/src/index.ts',
  'lib/v13-strategy/src/parameters.ts',
  'lib/v13-strategy/src/entryPolicy.ts',
  'lib/v13-strategy/src/release.ts',
  api + 'src/lib/strata/supabaseAuth.ts',
];
const files = [
  dir,
  ...shared,
  api + 'scripts/build-private-reader.mjs',
  api + 'scripts/reader-host-pins.mjs',
  api + 'package.json',
  'scripts/build-metadata.mjs',
  'pnpm-lock.yaml',
];
const release = captureBuildMetadata(root, files);
if (release.provenance !== 'git-at-build' || release.dirty !== false || release.executionAuthority !== 'NONE')
  throw Error('clean_reader_source_required');
const gates = reviewedHostBodies(resolve(root, dir));
const result = await build({
  absWorkingDir: root,
  entryPoints: [dir + 'privateReaderProcess.ts'],
  platform: 'node',
  format: 'esm',
  target: 'node24',
  bundle: true,
  write: false,
  external: ['pg-native'],
  metafile: true,
  banner: {
    js: 'import {createRequire as requireFrom} from "node:module";const require=requireFrom(import.meta.url);',
  },
  define: { __READER_RELEASE__: JSON.stringify(release), __READER_BODY_PINS__: JSON.stringify(gates) },
});
for (const path of Object.keys(result.metafile.inputs)) {
  if (
    path.includes('node_modules/') ||
    path.startsWith('<define:') ||
    shared.includes(path)
  )
    continue;
  if (!path.startsWith(dir) || /test|fixture/i.test(path)) throw Error('unexpected_private_reader_input');
}
const out = resolve(root, api, 'dist');
const bundle = result.outputFiles[0].contents;
const manifest = {
  component: 'private-market-reader',
  build: release,
  bundleDigest: createHash('sha256').update(bundle).digest('hex'),
};
await mkdir(out, { recursive: true });
await writeFile(resolve(out, 'private-reader.mjs'), bundle);
await writeFile(resolve(out, 'private-reader-manifest.json'), JSON.stringify(manifest) + '\n');
console.log(JSON.stringify(manifest));
