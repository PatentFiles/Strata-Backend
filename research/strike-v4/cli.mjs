import { readFile } from 'node:fs/promises';
import { checkJsonPrecision } from './cash.mjs';
import { validateStudy } from './validate.mjs';

async function json(path) {
  return JSON.parse((await readFile(path, 'utf8')).replace(/^\uFEFF/, ''), checkJsonPrecision);
}

async function main() {
  const paths = process.argv.slice(2);
  if (paths.length < 2 || paths.length > 4) {
    throw new Error('usage: node cli.mjs plan.json observations.json [outcomes.json [executions.json]]');
  }
  const [plan, observations, outcomes, executions] = await Promise.all(paths.map(json));
  const report = validateStudy({ plan, observations, outcomes, executions });
  console.log(JSON.stringify(report, null, 2));
}

if (import.meta.main) await main().catch(error => {
  console.error(error instanceof SyntaxError ? 'Invalid JSON input' : error.message);
  process.exitCode = 1;
});
