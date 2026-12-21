// Classify only the failed disposable process. Never emit a command, line,
// environment value, path, database message, request or response.
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
const milestones=[
  [/^The files belonging to this database system/m,'initdb'],
  [/^Success\. You can now start/m,'start'],
  [/^server started/m,'createdb'],
  [/drizzle\.config\.ts|Pulling schema from database/,'schema'],
  [/Changes applied/,'bundle'],
  [/acceptance\.cjs\s+\d|Done in \d+ms/,'load'],
  [/^\{"fixtureRelease":/m,'test'],
  [/^ℹ fail 0$/m,'stop'],
];
const causes=[
  [/timedOut=true|ERR_TEST_TIMEOUT/,'timeout'],
  [/dirty_fixture_checkout|not a git repository|dubious ownership/,'checkout'],
  [/offline_external_|ENETUNREACH|EAI_AGAIN/,'network'],
  [/ECONNREFUSED|EADDRINUSE|EADDRNOTAVAIL/,'local_socket'],
  [/ERR_PNPM_|Cannot find matching keyid/,'package'],
  [/Cannot find (?:module|package)|ERR_MODULE_NOT_FOUND|MODULE_NOT_FOUND/,'dependency'],
  [/Could not resolve|Build failed with|✘ \[ERROR\]/,'compile'],
  [/\b42501\b|permission denied for (?:schema|table|function)/,'sql_permission'],
  [/\b(?:42P01|42703|42883)\b|does not exist at character/,'sql_object'],
  [/\b(?:23505|23503|23514|23502)\b/,'sql_constraint'],
  [/\b(?:55P03|40P01|57014)\b/,'sql_wait'],
  [/EACCES|EPERM|Permission denied/,'access'],
  [/ENOENT|No such file or directory/,'missing'],
  [/ERR_ASSERTION|AssertionError/,'assertion'],
  [/FATAL:|PANIC:/,'postgres'],
];
export function report(kind,raw) {
  if (!['reader','flex'].includes(kind)) throw Error('unexpected_pair_component');
  let stage='bootstrap';
  for (const [re,label] of milestones) if(re.test(raw)) stage=label;
  if (/Disposable test command failed .*\/createdb$/m.test(raw)) stage='createdb';
  const cause=causes.find(([re])=>re.test(raw))?.[1]??'unknown';
  return 'STRATA_PAIR_FAILURE '+kind+' '+stage+' '+cause;
}
if (process.argv[1]===fileURLToPath(import.meta.url)) {
  const [, ,kind]=process.argv;
  console.log(report(kind,readFileSync(0,'utf8')));
}
