/**
 * Disposable PG only. Never reads DATABASE_URL or connects to an existing DB.
 * Run from a trusted checkout: STRATA_PG_REPLAY_MAJOR=16 node --test this file.
 * Docker uses no network or published port for the fixture container.
 */
import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import {execFileSync,spawn} from 'node:child_process';
import {once} from 'node:events';
import {setTimeout as pause} from 'node:timers/promises';
import test from 'node:test';

const major=process.env.STRATA_PG_REPLAY_MAJOR;
if (!/^(16|17)$/.test(major??'')) throw Error('select disposable Postgres major 16 or 17');
const box='strata-replay-'+randomUUID();
const role='replay_reader_a';
const release='a'.repeat(40), otherRelease='b'.repeat(40);
const owner='owner-a', account='account-a';
const uuid=n=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0');
const [source,intent,receipt,backdated,newBoundaryNotInWindow,lost]=[1,2,3,4,5,6].map(uuid);
const low=1000, high=2000, max=20;
const jsonSql=v=>"'"+JSON.stringify(v).replaceAll("'","''")+"'";
const sqlArgs=['exec','-i',box,'psql','-U','postgres','-Atq','-v','ON_ERROR_STOP=1','-d','postgres'];
function docker(args,options={}){
  return execFileSync('docker',args,{encoding:'utf8',stdio:['ignore','pipe','pipe'],timeout:90_000,...options}).trim();
}
function sql(statement){return docker(sqlArgs,{input:statement,stdio:['pipe','pipe','pipe'],timeout:8000});}
function read(query){return sql('SET ROLE '+role+';\nBEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;\n'+query+'\nCOMMIT;');}
async function until(fn){
  const until=Date.now()+15_000;
  do{
    try{const v=fn();if(v)return v;}catch{/* fixture startup/restart only */}
    await pause(125);
  }while(Date.now()<until);
  throw Error('fixture postgres readiness timed out');
}
function readWindow(){
  const rowset=JSON.parse(read('SELECT coalesce(jsonb_agg(to_jsonb(q) ORDER BY q.at_ms,q.id),\'[]\'::jsonb) FROM ('+
    ' SELECT id,kind,ref,at_ms FROM replay_source.evidence'+
    " WHERE owner_id='"+owner+"' AND account_id='"+account+"' AND release_sha='"+release+"'"+
    ' AND at_ms>='+low+' AND at_ms<'+high+' ORDER BY at_ms,id LIMIT '+(max+1)+') q;'));
  if(rowset.length>max)throw Error('window exceeds bound; no checkpoint');
  const ids=new Map(rowset.map(r=>[r.id,r]));
  for(const r of rowset){
    const parent=ids.get(r.ref);
    if(r.kind==='ENTRY_INTENT' && parent?.kind!=='QUALIFICATION')throw Error('scope lacks exact source');
    if(r.kind==='ORDER_RECEIPT' && parent?.kind!=='ENTRY_INTENT')throw Error('scope lacks exact intent');
  }
  return rowset;
}
function acknowledge(rows,forceRollback=false){
  const ordered=[...rows].sort((a,b)=>a.id.localeCompare(b.id));
  const marker=createHash('sha256').update(JSON.stringify(ordered)).digest('hex');
  const input=jsonSql(ordered);
  const manifestSql="jsonb_to_recordset("+input+"::jsonb) AS r(id uuid,kind text,ref uuid,at_ms bigint)";
  // This sink is synthetic and separate from the fixture sources. It is never
  // an insert into an application's live decision, intent or receipt tables.
  const script=[
   'BEGIN;',
   // Serialize only on the fixture consumer's own per-scope marker. The
   // reader NEVER locks source rows; another scope would use a different row.
   "INSERT INTO replay_sink.marker(scope_key,manifest_sha,rows,coverage) VALUES ('fixture','',0,'UNACKNOWLEDGED') ON CONFLICT DO NOTHING;",
   "SELECT scope_key FROM replay_sink.marker WHERE scope_key='fixture' FOR UPDATE;",
   'INSERT INTO replay_sink.seen(id,kind,ref,at_ms) SELECT * FROM '+manifestSql+' ON CONFLICT (id) DO NOTHING;',
   'DO $$ BEGIN IF EXISTS (SELECT 1 FROM replay_sink.seen s LEFT JOIN '+manifestSql+
      ' ON (s.id,s.kind,s.ref,s.at_ms) IS NOT DISTINCT FROM (r.id,r.kind,r.ref,r.at_ms) WHERE r.id IS NULL)'+
      " THEN RAISE EXCEPTION 'checkpoint conflicts with already retained evidence'; END IF; END $$;",
   "UPDATE replay_sink.marker SET manifest_sha='"+marker+"',rows="+rows.length+",coverage='INCOMPLETE_FOR_UNEVIDENCED_INTERVALS'"+
      " WHERE scope_key='fixture' AND (manifest_sha,rows,coverage) IS DISTINCT FROM ('"+marker+"',"+rows.length+",'INCOMPLETE_FOR_UNEVIDENCED_INTERVALS');",
   forceRollback ? "DO $$ BEGIN RAISE EXCEPTION 'simulated consumer crash before commit'; END $$;" : '',
   'COMMIT;',
  ].join('\n');
  sql(script);return marker;
}
function evidence(id,kind,at,reference=null,w=owner,a=account,sha=release){
  return "('"+id+"','"+kind+"',"+(reference===null?'NULL':"'"+reference+"'")+","+at+",'"+w+"','"+a+"','"+sha+"')";
}

test('bounded scoped catch-up after real PostgreSQL crash/restart', {timeout:200_000}, async()=>{
  docker(['run','--detach','--network','none','--name',box,'--env','POSTGRES_HOST_AUTH_METHOD=trust','postgres:'+major]);
  let pending;
  try{
    const version=await until(()=>{ const a=sql("SELECT CASE WHEN current_setting('listen_addresses')<>'' THEN current_setting('server_version_num') ELSE '' END;"); return a||false; });
    assert.equal(Math.floor(Number(version)/10000),Number(major));console.log('Disposable PG server_version_num='+version);
    sql([
     'CREATE SCHEMA replay_source; CREATE SCHEMA replay_sink;',
     'CREATE ROLE '+role+' NOLOGIN; CREATE ROLE replay_reader_b NOLOGIN;',
     'GRANT USAGE ON SCHEMA replay_source TO '+role+',replay_reader_b;',
     'CREATE TABLE replay_source.evidence (id uuid PRIMARY KEY,kind text NOT NULL,ref uuid,at_ms bigint NOT NULL,owner_id text NOT NULL,account_id text NOT NULL,release_sha text NOT NULL);',
     'ALTER TABLE replay_source.evidence ENABLE ROW LEVEL SECURITY;',
     'GRANT SELECT ON replay_source.evidence TO '+role+',replay_reader_b;',
     'CREATE POLICY reader_a ON replay_source.evidence FOR SELECT TO '+role+" USING (owner_id='"+owner+"' AND account_id='"+account+"' AND release_sha='"+release+"');",
     "CREATE POLICY reader_b ON replay_source.evidence FOR SELECT TO replay_reader_b USING (owner_id='owner-b' AND account_id='account-b' AND release_sha='"+release+"');",
     'CREATE TABLE replay_sink.seen (id uuid PRIMARY KEY,kind text NOT NULL,ref uuid,at_ms bigint NOT NULL);',
     'CREATE TABLE replay_sink.marker (scope_key text PRIMARY KEY,manifest_sha text NOT NULL,rows int NOT NULL,coverage text NOT NULL);',
     'INSERT INTO replay_source.evidence VALUES '+[
       evidence(source,'QUALIFICATION',1500),evidence(intent,'ENTRY_INTENT',1501,source),
       evidence(receipt,'ORDER_RECEIPT',1502,intent),evidence(newBoundaryNotInWindow,'QUALIFICATION',high),
       evidence(uuid(8),'QUALIFICATION',1499,null,'owner-b',account,release),
       evidence(uuid(9),'QUALIFICATION',1499,null,owner,'account-b',release),
       evidence(uuid(10),'QUALIFICATION',1499,null,owner,account,otherRelease),
       evidence(uuid(11),'QUALIFICATION',1499,null,'owner-b','account-b',release),
     ].join(',')+';',
    ].join('\n'));
    assert.equal(read("SELECT count(*) FROM replay_source.evidence;"),"4");
    assert.equal(sql("SET ROLE replay_reader_b; SELECT id FROM replay_source.evidence;"),uuid(11));
    assert.throws(()=>read("SELECT * FROM replay_sink.marker;"),/permission denied/);
    assert.throws(()=>read("UPDATE replay_source.evidence SET at_ms=1000;"),/read-only transaction|permission denied/);
    const baseline=readWindow();assert.deepEqual(baseline.map(r=>r.id),[source,intent,receipt]);
    assert.throws(()=>acknowledge(baseline,true),/simulated consumer crash before commit/);
    assert.equal(sql("SELECT count(*) FROM replay_sink.seen;"),"0");
    const marker=acknowledge(baseline);assert.equal(acknowledge(baseline),marker);
    // Pending uncommitted qualification simulates an event never durably admitted.
    pending=spawn('docker',sqlArgs,{stdio:['pipe','ignore','ignore']});
    const ended=once(pending,'exit');
    pending.stdin.end("SET application_name='strata_fixture_pending'; BEGIN; INSERT INTO replay_source.evidence VALUES "+evidence(lost,'QUALIFICATION',1600)+"; SELECT pg_sleep(60); COMMIT;");
    await until(()=>sql("SELECT EXISTS(SELECT FROM pg_stat_activity WHERE application_name='strata_fixture_pending' AND wait_event='PgSleep');")==='t');
    assert.equal(sql("SELECT count(*) FROM replay_source.evidence WHERE id='"+lost+"';"),"0");
    // Commit an older observation after the first checkpoint. A strict event
    // timestamp high-watermark would lose it on restart.
    sql('INSERT INTO replay_source.evidence VALUES '+evidence(backdated,'QUALIFICATION',1450)+';');
    docker(['kill','--signal=KILL',box]);await ended;
    docker(['start',box]);
    await until(()=>sql("SELECT current_setting('listen_addresses')<>'';")==='t');
    const after=readWindow();
    assert.deepEqual(after.map(r=>r.id),[backdated,source,intent,receipt]);
    assert.equal(sql("SELECT count(*) FROM replay_source.evidence WHERE id='"+lost+"';"),"0");
    assert.equal(sql("SELECT manifest_sha FROM replay_sink.marker;"),marker);
    const recovered=acknowledge(after);
    assert.notEqual(recovered,marker);
    assert.equal(acknowledge(after),recovered);
    assert.equal(sql("SELECT count(*) FROM replay_sink.seen;"),"4");
    assert.equal(sql("SELECT coverage FROM replay_sink.marker;"),"INCOMPLETE_FOR_UNEVIDENCED_INTERVALS");
    assert.throws(()=>acknowledge(baseline),/checkpoint conflicts/); // stale reader cannot rewind checkpoint
    assert.throws(()=>acknowledge(after.map(r=>r.id===source?{...r,at_ms:1400}:r)),/checkpoint conflicts/);
    assert.equal(sql("SELECT manifest_sha FROM replay_sink.marker;"),recovered);
    const overflow=Array.from({length:max},(_,j)=>evidence(uuid(j+101),'QUALIFICATION',1700+j));
    sql('INSERT INTO replay_source.evidence VALUES '+overflow.join(',')+';');
    assert.throws(()=>readWindow(),/window exceeds bound/);
    assert.equal(sql("SELECT manifest_sha FROM replay_sink.marker;"),recovered);
  } finally {
    if(pending && pending.exitCode===null)pending.kill();
    try{docker(['rm','--force','--volumes',box]);}catch{/* isolated fixture cleanup */}
  }
});