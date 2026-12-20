import { mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { collectOutcomes } from './outcomes.mjs';

async function main() {
  const args = process.argv.slice(2);
  if (args.length > 1 || (args.length && !/^\d{1,3}$/.test(args[0]))) {
    throw new Error('usage: node collect.mjs [limit:1..100]');
  }
  const { outcomes, skipped } = await collectOutcomes(args.length ? Number(args[0]) : undefined);
  const dir = new URL('./tmp/', import.meta.url); // ignored by the backend
  await mkdir(dir, { recursive: true });
  const file = new URL(`outcomes-${outcomes[0].receivedMs}.json`, dir);
  await writeFile(file, JSON.stringify(outcomes, null, 2) + '\n', { flag: 'wx' });
  console.log(JSON.stringify({ finalized: outcomes.length, skipped, file: fileURLToPath(file) }));
}

if (import.meta.main) await main().catch(error => {
  console.error(error.message, error.cause?.code ?? '');
  process.exitCode = 1;
});
