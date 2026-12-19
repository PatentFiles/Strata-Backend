import {test} from 'node:test';import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {Script} from 'node:vm';
import ts from 'typescript';
import {CommittedPublicMetadataCoordinator} from './committedPublicMetadata';
import {FinalPublicMetadataPhases} from './finalPublicMetadataPhases';
import {ProtectivePreparationInterrupted} from './protectivePreparationDeadline';
const market='KXBTC15M-FIXTURE-000',event='KXBTC15M-FIXTURE';
const source={evaluationId:'evaluation-fixture',marketTicker:market,evaluatedAtMs:1000,btcProviderAgeMs:0,btcReceiveAgeMs:0,marketAgeMs:0};
const scope={accountId:'account-fixture',ownerId:'owner-fixture',holderId:'holder-fixture',releaseSha:'a'.repeat(40),fence:'1',policyHash:'b'.repeat(64)};
const context=()=>({intentId:'11111111-1111-4111-8111-111111111111',invocation:Symbol('test'),source});
function fixture(){let now=1100,allowed=true;const calls:string[]=[];const fetcher=(async(url)=>{const path=String(url).replace('https://external-api.kalshi.com/trade-api/v2','');calls.push(path);return Response.json(path===`/markets/${market}`?{market:{ticker:market,event_ticker:event,exchange_index:2}}:{});}) as typeof fetch;const coordinator=new CommittedPublicMetadataCoordinator(fetcher,()=>now,()=>0);const bound={...scope};const phases=new FinalPublicMetadataPhases(coordinator,()=>bound,()=>allowed);return {phases,coordinator,calls,bound,set now(n:number){now=n;},hold(){allowed=false;}};}
const settle=async()=>{for(let i=0;i<100;i++)await Promise.resolve();};
test('A and B use different fresh bodies/timestamps, release actual drained slots and never replay',async()=>{const f=fixture(),c=context();f.phases.start('FINAL_MARKET',c);await settle();let a:any;await f.phases.finalMarket(c,async()=>{const metadata=f.phases.consumeFinalMarket(market)!;await metadata.read(`/markets/${market}`);a=metadata.capture();});await settle();assert.equal(f.coordinator.diagnostics().accounts,0);f.now=1200;f.phases.start('WIRE_FEE',c);await settle();const b=f.phases.consumeWire('v13p-'+c.intentId,market)!;await b.read(`/markets/${market}`);assert.ok(b.capture().records.every(r=>r.requestStartedAtMs>=1200));assert.ok(a.records.every((r:any)=>r.requestStartedAtMs===1100));assert.equal(f.calls.length,10);assert.throws(()=>f.phases.consumeWire('v13p-'+c.intentId,market),/consumed/);f.phases.finish(c.intentId,c.invocation);await settle();assert.equal(f.coordinator.diagnostics().accounts,0);});
test('no-op concurrent invocation cannot cancel active attempt; wrong consumer and scope fail closed',async()=>{const f=fixture(),c=context(),other=context();f.phases.start('FINAL_MARKET',c);f.phases.finish(c.intentId,other.invocation);assert.equal(f.coordinator.diagnostics().accounts,1);await assert.rejects(f.phases.finalMarket(other,async()=>f.phases.consumeFinalMarket(market)),/invocation/);assert.equal(f.coordinator.diagnostics().accounts,1);assert.throws(()=>f.phases.consumeWire('v13p-'+c.intentId,market),/consumer/);f.bound.fence='2';await assert.rejects(f.phases.finalMarket(c,async()=>{const m=f.phases.consumeFinalMarket(market)!;await m.read(`/markets/${market}`);}),/scope/);await settle();assert.equal(f.coordinator.diagnostics().accounts,0);});
test('held state starts zero reads; hold after start refuses consumption and drains',async()=>{const f=fixture(),c=context();f.hold();f.phases.start('FINAL_MARKET',c);await settle();assert.equal(f.calls.length,0);const g=fixture();g.phases.start('WIRE_FEE',c);g.hold();assert.throws(()=>g.phases.consumeWire('v13p-'+c.intentId,market),/authority_hold/);g.phases.discardAll();await settle();assert.equal(g.coordinator.diagnostics().accounts,0);});
test('unknown wire identity cannot take another intent capture',async()=>{const f=fixture(),c=context();f.phases.start('WIRE_FEE',c);assert.throws(()=>f.phases.consumeWire('v13p-22222222-2222-4222-8222-222222222222',market),/intent_mismatch/);f.phases.discardAll();await settle();});
import {readPublicMetadataPrefetchConfig} from './publicMetadataPrefetchConfig';
test('final phase rollout is independently exact-true/default-OFF at actual constructor',()=>{for(const value of [undefined,'false','TRUE','1',true,null])assert.equal(readPublicMetadataPrefetchConfig(value).enabled,false);assert.equal(readPublicMetadataPrefetchConfig('true').enabled,true);const source=readFileSync('src/lib/strata/sharedPersonalTradingControls.ts','utf8');assert.match(source,/readPublicMetadataPrefetchConfig\(process\.env\.STRATA_FINAL_PUBLIC_METADATA_PREFETCH_ENABLED\)/);assert.match(source,/finalPublicMetadataPrefetch:finalPublicMetadataPrefetch\.enabled/);const supervisor=readFileSync('src/lib/strata/personalExecutionSupervisor.ts','utf8');assert.match(supervisor,/\(apiSource\|\|durableSource\)&&options\.finalPublicMetadataPrefetch===true/);});

test('discard retains owning cancellation tombstone: no fresh fallback at either consumer',async()=>{for(const phase of ['FINAL_MARKET','WIRE_FEE'] as const){const f=fixture(),c=context();f.phases.start(phase,c);await settle();const before=f.calls.length;f.phases.discardAll();if(phase==='FINAL_MARKET')await assert.rejects(f.phases.finalMarket(c,async()=>{const data=f.phases.consumeFinalMarket(market);assert.ok(data);await data.read(`/markets/${market}`);}),/cancelled/);else {const data=f.phases.consumeWire('v13p-'+c.intentId,market);assert.ok(data);await assert.rejects(data.read(`/markets/${market}`),/cancelled/);}assert.equal(f.calls.length,before);f.phases.finish(c.intentId,c.invocation);await settle();assert.equal(f.coordinator.diagnostics().accounts,0);}});

const supervisorFile = 'src/lib/strata/personalExecutionSupervisor.ts';

function exactlyOne<T>(matches: readonly T[], description: string): T {
  assert.equal(matches.length, 1, `Expected one ${description}, found ${matches.length}`);
  return matches[0]!;
}

function extractSupervisorDisarms(source: string) {
  const tree = ts.createSourceFile(supervisorFile, source, ts.ScriptTarget.Latest);
  // The parser can recover a partial tree even when the source has syntax errors.
  const {parseDiagnostics} = tree as ts.SourceFile & {parseDiagnostics: readonly ts.Diagnostic[]};
  assert.deepEqual(parseDiagnostics.map(d => ts.flattenDiagnosticMessageText(d.messageText, '\n')), [],
    `Could not parse ${supervisorFile}`);
  const factory = exactlyOne(tree.statements.filter(ts.isFunctionDeclaration)
    .filter(node => node.name?.text === 'createProductionPersonalSession'), 'production session factory');
  assert.ok(factory.body, 'Expected a production session factory body');
  const supervisor = exactlyOne(factory.body.statements.filter(ts.isVariableStatement)
    .flatMap(node => node.declarationList.declarations)
    .filter(node => ts.isIdentifier(node.name) && node.name.text === 'supervisor'), 'production supervisor declaration');
  const call = supervisor.initializer;
  assert.ok(call && ts.isCallExpression(call) && ts.isIdentifier(call.expression)
    && call.expression.text === 'createTradingSupervisor', 'Expected the createTradingSupervisor call');
  const opener = call.arguments[0];
  assert.ok(opener && ts.isArrowFunction(opener) && ts.isBlock(opener.body), 'Expected a block-bodied worker opener');
  const heldBranch = exactlyOne(opener.body.statements.filter(ts.isIfStatement)
    .filter(node => node.expression.getText(tree).replace(/\s/g, '') === 'held&&transferred&&heldOpening'),
    'held-only worker branch');
  assert.ok(ts.isBlock(heldBranch.thenStatement), 'Expected a block-bodied held-only worker branch');

  function disarmFromReturn(block: ts.Block, path: string): Script {
    const {expression} = exactlyOne(block.statements.filter(ts.isReturnStatement), `${path} worker return`);
    assert.ok(expression && ts.isObjectLiteralExpression(expression), `Expected a ${path} worker object`);
    const properties = expression.properties;
    assert.ok(properties.every(({name}) => name && (ts.isIdentifier(name) || ts.isStringLiteral(name))),
      `Unsupported ${path} worker object property`);
    const property = exactlyOne(properties.filter(({name}) =>
      name && (ts.isIdentifier(name) || ts.isStringLiteral(name)) && name.text === 'disarm'), `${path} worker disarm property`);
    assert.ok(ts.isPropertyAssignment(property) && ts.isArrowFunction(property.initializer)
      && ts.isBlock(property.initializer.body), `Unsupported ${path} worker disarm callback syntax`);
    // Compile the entire extracted arrow verbatim; the wrapper supplies and observes the local latch.
    const callback = property.initializer.getText(tree);
    try {
      return new Script(`
        'use strict';
        let ownerDisarmRequestedLocally = false;
        ({disarm: (${callback}), readLatch: () => ownerDisarmRequestedLocally});
      `, {filename: supervisorFile});
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
      throw new SyntaxError(`Unsupported ${path} worker disarm callback syntax in ${supervisorFile}: ${error.message}`, {cause: error});
    }
  }

  return {normal: disarmFromReturn(opener.body, 'normal'), heldOnly: disarmFromReturn(heldBranch.thenStatement, 'held-only')};
}

test('supervisor STOP and KILL disarm the normal and held-only workers', async t => {
  const callbacks = extractSupervisorDisarms(readFileSync(supervisorFile, 'utf8'));
  const cases = [
    {path: 'normal', action: 'STOP', stage: 'stop', latched: true, calls: ['preparation', 'metadata', 'lease']},
    {path: 'normal', action: 'KILL', stage: 'kill', latched: false, calls: ['preparation', 'recovery', 'metadata', 'lease']},
    {path: 'heldOnly', action: 'STOP', stage: 'stop', latched: false, calls: ['preparation', 'lease']},
    {path: 'heldOnly', action: 'KILL', stage: 'kill', latched: false, calls: ['preparation', 'lease']},
  ] as const;
  for (const {path, action, stage, latched, calls: expected} of cases) for (const retryActive of [false,true]) {
    await t.test(`${path === 'heldOnly' ? 'held-only' : 'normal'} ${action}; retry ${retryActive?'active':'idle'}`, async () => {
      const calls: string[] = [];
      const protectivePreparationControl = new AbortController();
      const recoveryAbort = new AbortController();
      const retryController = retryActive ? new AbortController() : null;
      let retryAbortCalls = 0;
      const championAckRetryAbort = retryController ? {abort: () => {retryAbortCalls++; retryController.abort();}} : null;
      const db = Object.freeze({});
      const input = Object.freeze({userId: scope.ownerId, accountId: scope.accountId});
      const now = () => 1100;
      const result = {entriesBlocked: true, managingExposure: false};

      const worker: {disarm: (action: 'STOP' | 'KILL') => Promise<unknown>; readLatch: () => boolean} = callbacks[path].runInNewContext({
        protectivePreparationControl, ProtectivePreparationInterrupted, recoveryAbort, championAckRetryAbort, db, input, now,
        finalPublicMetadata: {discardAll: () => calls.push('metadata')},
        disarmWorkerLease: async (...args: unknown[]) => {
          assert.equal(args[0], db);
          assert.deepEqual(args.slice(1), [input.userId, input.accountId, action, new Date(now()).toISOString()]);
          assert.equal(worker.readLatch(), latched, 'local STOP latch at lease write');
          calls.push('lease');
          return result;
        },
      });
      let latchAtPreparationAbort: boolean | undefined;
      protectivePreparationControl.signal.addEventListener('abort', () => {
        latchAtPreparationAbort = worker.readLatch();
        calls.push('preparation');
      });
      recoveryAbort.signal.addEventListener('abort', () => calls.push('recovery'));
      let latchAtRetryAbort: boolean | undefined;
      retryController?.signal.addEventListener('abort', () => {
        latchAtRetryAbort = worker.readLatch();
        calls.push('ack-retry');
      });

      assert.equal(await worker.disarm(action), result);
      const abortsRetry = path==='normal'&&retryActive;
      assert.deepEqual(calls, abortsRetry ? [expected[0], 'ack-retry', ...expected.slice(1)] : expected);
      assert.equal(retryAbortCalls, abortsRetry?1:0);
      assert.equal(retryController?.signal.aborted??false, abortsRetry);
      assert.equal(latchAtRetryAbort, abortsRetry?latched:undefined, 'STOP latch before post-ACK retry abort');
      assert.equal(latchAtPreparationAbort, false, 'local STOP latch when protective preparation aborts');
      assert.equal(worker.readLatch(), latched);
      const reason: unknown = protectivePreparationControl.signal.reason;
      assert.ok(reason instanceof ProtectivePreparationInterrupted);
      assert.equal(reason.stage, stage);
    });
  }
});

test('an early FINAL capture whose prepared policy differs from the worker scope performs no reads',async()=>{
 const f=fixture(),c=context();
 f.phases.start('FINAL_MARKET',{...c,policyHash:'c'.repeat(64)});
 await settle();
 assert.equal(f.calls.length,0);
 assert.equal(f.coordinator.diagnostics().accounts,0);
});

test('early public FINAL does not start a public WIRE capture',async()=>{
 const f=fixture(),c=context();
 f.phases.start('FINAL_MARKET',c);
 await settle();
 assert.equal(f.calls.length,5);
 await f.phases.finalMarket(c,async()=>{
   const a=f.phases.consumeFinalMarket(market)!;
   await a.read(`/markets/${market}`);
   assert.equal(a.capture().records.length,5);
 });
 await settle();assert.equal(f.calls.length,5);
 f.now=1700;f.phases.start('WIRE_FEE',c);await settle();
 const b=f.phases.consumeWire('v13p-'+c.intentId,market)!;
 await b.read(`/markets/${market}`);
 assert.ok(b.capture().records.every(record=>record.requestStartedAtMs>=1700));
 assert.equal(f.calls.length,10);
 f.phases.finish(c.intentId,c.invocation);await settle();
 assert.equal(f.coordinator.diagnostics().accounts,0);
});

test('pre-commit FINAL capture cannot cross to a different committed policy',async()=>{
 const f=fixture(),c=context();
 f.phases.start('FINAL_MARKET',c);
 await settle();
 await assert.rejects(f.phases.finalMarket({...c,policyHash:'d'.repeat(64)},async()=>f.phases.consumeFinalMarket(market)),/policy_changed/);
 await settle();
 assert.equal(f.coordinator.diagnostics().accounts,0);
});
