import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync,readdirSync} from 'node:fs';

const read=(path)=>readFileSync(new URL('../'+path,import.meta.url),'utf8');
const pkg=JSON.parse(read('package.json'));

test('no executable legacy simulation worker is shipped or started',()=>{
 assert.equal(Object.hasOwn(pkg.scripts,'start:paper'),false);
 const entry=read('src/paperWorkerMain.ts');
 assert.match(entry,/throw new Error\("LEGACY_SIMULATION_RETIRED"\)/);
 assert.doesNotMatch(entry,/startServerForwardTestWorker|DATABASE_URL|@workspace\/db|import .*forwardTestWorker/);
 const api=read('src/index.ts');
 assert.doesNotMatch(api,/startServerForwardTestWorker|startForwardTestWorker\(/);
});

test('both authentication surfaces retire legacy simulation reads while BRTI remains available',()=>{
 for(const path of ['src/routes/strataRouter.ts','src/routes/forwardTest.ts']){
  const source=read(path);
  assert.match(source,/LEGACY_SIMULATION_RETIRED/);
  assert.match(source,/status\(410\)/);
  assert.match(source,/forward-test\/settlement-reference/);
 }
 const src=read('src/routes/strataRouter.ts');
 for(const route of ['forward-test/status','forward-test/history','forward-test/adaptive-shadow-research','forward-test/market-triangulation']){
  assert.ok(src.includes(route),'retired endpoint not fenced: '+route);
 }
});

test('an existing versioned DB migration makes production simulated-trade writes impossible',()=>{
 const migrationFiles=readdirSync(new URL('../../../supabase/migrations/',import.meta.url))
  .filter(file=>file.endsWith('_retire_legacy_simulation_writes.sql'));
 assert.equal(migrationFiles.length,1);
 const sql=readFileSync(new URL('../../../supabase/migrations/'+migrationFiles[0],import.meta.url),'utf8');
 for(const table of ['paper_history','forward_test_positions','forward_test_evaluations','forward_test_windows',
                     'forward_test_btc_points','forward_test_book_snapshots','forward_test_engine']){
  assert.ok(sql.includes("'"+table+"'"),table+' must be covered');
 }
 assert.match(sql,/BEFORE INSERT OR UPDATE OR DELETE OR TRUNCATE/i);
 assert.match(sql,/NOLOGIN/);
 assert.match(sql,/RAISE EXCEPTION/);
});