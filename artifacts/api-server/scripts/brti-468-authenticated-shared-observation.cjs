'use strict';

const assert = require('node:assert/strict');
const {spawnSync} = require('node:child_process');
const {createHash} = require('node:crypto');
const {readFileSync} = require('node:fs');
const {basename, join} = require('node:path');
const {setTimeout: delay} = require('node:timers/promises');

const SHA = '074bddc028344b8077a9c1eb0951ea0f88b9e796';
const SAFE_SYSTEM_CODES = new Set(['EACCES','EAGAIN','EBADF','EINVAL','EISDIR','EIO','ENOBUFS','ENOENT','EPIPE','ETIMEDOUT','ERR_INVALID_ARG_VALUE','ERR_UNKNOWN_SIGNAL']);
let stage = 'bootstrap';
function systemCode(error) { return SAFE_SYSTEM_CODES.has(error?.code) ? error.code.toLowerCase() : 'failed'; }
const channel = 'cfbenchmarks_value_5hz';
const host = 'wss://external-feeds.kalshi.com/trade-api/v2/external-feeds';
const allowedInputs = new Set([
  'reader.ts', 'brtiDecisionEvents.ts', 'brtiDecisionFeed.ts', 'brtiDecisionPublisher.ts',
  'cfBenchmarksFastReference.ts', 'cfBenchmarksSettlement.ts', 'deployedGitSha.ts',
  'kalshiBrtiShadowStream.ts', 'forwardFeedReadScope.ts', 'protectivePreparationDeadline.ts', 'kalshiMemberReadBudget.ts',
]);
class ProbeRefusal extends Error {}
function refuse(code) { throw new ProbeRefusal(code); }
function digest(contents) { return createHash('sha256').update(contents).digest('hex'); }

function verifyBundle(metaFile) {
  const meta = JSON.parse(readFileSync(metaFile, 'utf8'));
  const outputs = Object.values(meta.outputs);
  assert.equal(outputs.length,1,'unapproved_output_count');
  const out = outputs[0];
  const names = Object.keys(out.inputs).map(basenameSafe);
  assert.deepEqual(new Set(names), allowedInputs, 'unapproved_reader_source');
  assert.equal(names.length, allowedInputs.size, 'duplicate_reader_source');
  for(const imp of out.imports) {
    assert.ok(imp.external && ['node:crypto','node:async_hooks'].includes(imp.path), 'unapproved_reader_external');
  }
}
function basenameSafe(name) { return basename(name); }

function installTransportFence() {
  const Native = globalThis.WebSocket;
  if (typeof Native !== 'function') refuse('native_ws_unavailable');
  const allowed = new Set([
    JSON.stringify({id:1,cmd:'subscribe',params:{channels:['cfbenchmarks_value'],index_ids:['BRTI']}}),
    JSON.stringify({id:3,cmd:'subscribe',params:{channels:[channel],index_ids:['BRTI']}}),
  ]);
  let websocketConnections = 0;
  let refusedCalls = 0;
  function deny() { refusedCalls++; refuse('probe_transport_refused'); }
  class MarketDataWebSocket extends Native {
    constructor(url, options) {
      if (url !== host || Object.keys(options ?? {}).join() !== 'headers' ||
        Object.keys(options?.headers ?? {}).sort().join() !==
          'KALSHI-ACCESS-KEY,KALSHI-ACCESS-SIGNATURE,KALSHI-ACCESS-TIMESTAMP') deny();
      super(url, options);
      websocketConnections++;
    }
    send(raw) {
      if (typeof raw !== 'string' || !allowed.has(raw)) {
        const {id,cmd,params,...extras} = typeof raw === 'string' ? JSON.parse(raw) : {};
        if (Object.keys(extras).length || ![2,4].includes(id) || cmd !== 'update_subscription' ||
            Object.keys(params ?? {}).sort().join() !== 'action,sid' ||
            params.action !== 'indexlist' || !Number.isSafeInteger(params.sid) || params.sid < 1) deny();
      }
      return super.send(raw);
    }
  }
  Object.defineProperty(globalThis, 'WebSocket', {value:MarketDataWebSocket, writable:false, configurable:false});
  Object.defineProperty(globalThis, 'fetch', {value:deny, writable:false, configurable:false});
  return () => ({websocketConnections, refusedCalls});
}

async function readSigner() {
  // spawnSync gives the child a socket-backed fd; a nonblocking read may EAGAIN.
  // Let the stream wait for readiness, and bound the input before decoding.
  const chunks = [];
  let length = 0;
  let input;
  try {
    for await (const chunk of process.stdin) {
      length += chunk.length;
      if (length > 16000) { chunk.fill(0); refuse('read_only_signer_input_too_large'); }
      chunks.push(chunk);
    }
    input = Buffer.concat(chunks, length);
  } finally { for (const chunk of chunks) chunk.fill(0); }
  if (input.length < 1000) { input.fill(0); refuse('read_only_signer_missing_or_invalid'); }
  const parts = input.toString().split('\0');
  input.fill(0);
  if (parts.length !== 3 || parts[2] !== '' || !/^[-\w]{8,128}$/.test(parts[0]) ||
      !/^-----BEGIN (?:RSA )?PRIVATE KEY-----/.test(parts[1].trim().replaceAll('\\n','\n'))) {
    refuse('read_only_signer_missing_or_invalid');
  }
  return [parts[0],parts[1]];
}

async function boot() {
  if (process.env.RAILWAY_GIT_COMMIT_SHA !== SHA ||
      process.env.LIVE_EXECUTION_ENABLED !== 'false' || process.env.V13_PRODUCTION_EXECUTION_ENABLED !== 'false' ||
      Object.keys(process.env).some(name => /TOKEN|KEY|PROXY|DATABASE|SUPABASE|CLERK/i.test(name))) refuse('unsafe_boot_environment');
  stage = 'boot_signer_input';
  const [id,pem] = await readSigner();
  stage = 'boot_transport_setup';
  const getTransportCounts = installTransportFence();
  stage = 'boot_load_exact_reader';
  // The production module writes informational entitlement/tick lines to stdout.
  // This child reserves stdout for exactly one redacted protocol record.
  console.info = () => {};
  console.log = () => {};
  console.warn = () => {};
  console.error = () => {};
  const reader = require('./reader.cjs');
  const read = reader.createDecisionBrtiReader();
  stage = 'boot_start_authenticated_feed';
  const monitor = reader.startKalshiBrtiShadowFeed({
    NODE_ENV:'production', KALSHI_API_ENVIRONMENT:'production',
    STRATA_CF_BRTI_SHADOW_ENABLED:'true', STRATA_CF_BRTI_5HZ_SHADOW_ENABLED:'true',
    KALSHI_INDEX2_API_KEY_ID:id, KALSHI_INDEX2_PRIVATE_KEY:pem,
  });
  try {
    // No alternate transport or feed; wait boundedly for authorized continuous ticks.
    stage = 'boot_wait_publisher';
    const expires = Date.now() + 16000;
    let status;
    while (Date.now() < expires && !reader.readDecisionBrtiPublisherProof()) {
      status = reader.readKalshiBrtiShadowStatus();
      if (status.state === 'CONFIG_MISSING') refuse('read_only_signer_configuration_refused');
      if (status.state === 'NO_ENTITLEMENT' || status.fastState === 'UNAVAILABLE') refuse('provider_5hz_entitlement_refused');
      await delay(100);
    }
    if (!reader.readDecisionBrtiPublisherProof()) refuse('authenticated_5hz_publisher_timeout');
    stage = 'boot_wait_reader';
    const requestedAt = Date.now();
    const ticker = 'KXBTC15M-REHEARSAL-ONLY';
    let btcReads = 0, marketReads = 0, received;
    const feeds = {
      btc: signal => { btcReads++; return read(signal); },
      market: async (selected, signal) => {
        signal.throwIfAborted();
        if (selected !== ticker) refuse('exact_held_scope_mismatch');
        marketReads++;
        return Object.freeze({ticker, scope:'FIXTURE_ONLY'});
      },
    };
    try {
      const result = await reader.readForwardCycleFeeds(feeds,ticker,undefined,AbortSignal.timeout(5000),undefined,true);
      if (btcReads !== 1 || marketReads !== 1 || result.market?.ticker !== ticker ||
          result.market.scope !== 'FIXTURE_ONLY') refuse('exact_held_scope_mismatch');
      received = result.btc;
    } catch { refuse('authenticated_5hz_shared_read_timeout_or_continuity_loss'); }
    stage = 'boot_verify_matched_receipt';
    const brti = received.brti;
    const proof = reader.readDecisionBrtiPublisherProof();
    const observedAt = Date.now();
    if (!proof || !brti || brti.indexId !== 'BRTI' ||
        brti.source !== 'KALSHI_CF_BENCHMARKS_5HZ' || proof.channel !== channel ||
        brti.sourceTimestampMs <= requestedAt || brti.sourceTimestampMs > brti.upstreamReceivedAtMs ||
        brti.upstreamReceivedAtMs > brti.receivedAtMs || brti.receivedAtMs > observedAt ||
        observedAt-brti.sourceTimestampMs > 3000 ||
        proof.releaseSha !== SHA || proof.providerAtMs !== brti.sourceTimestampMs ||
        proof.receivedAtMs !== brti.receivedAtMs || proof.upstreamAtMs !== brti.upstreamReceivedAtMs ||
        proof.generation !== brti.generation || proof.continuity !== brti.continuity ||
        proof.sid !== brti.sid || proof.seq !== brti.seq ||
        !reader.isCurrentDecisionBrti(brti) || proof.tradingAuthority !== false || proof.accountWorkerConsumptionProven !== false ||
        proof.bootedAtMs > requestedAt || proof.bootedAtMs >= proof.providerAtMs) refuse('publisher_reader_proof_mismatch');
    const transport = getTransportCounts();
    if (transport.refusedCalls !== 0 || transport.websocketConnections !== 1) refuse('nonexclusive_transport');
    return {pid:process.pid, ...proof, requestedAtMs:requestedAt, sharedObservationConsumed:true, marketScope:"FIXTURE_ONLY", btcReads, marketReads, ...transport};
  } finally { monitor.stop(); }
}

async function run() {
  stage = 'run_identity';
  const [gitWorkflowSha, runId, runAttempt] = process.argv.slice(3);
  if (!/^[a-f0-9]{40}$/.test(gitWorkflowSha) || !/^\d+$/.test(runId) ||
     !/^\d+$/.test(runAttempt) || gitWorkflowSha === SHA || process.getuid() === 0) refuse('unsafe_workflow_identity');
  stage = 'run_candidate_tree';
  const candidateTree = readFileSync(join(__dirname,'candidate-tree'),'utf8').trim();
  if (candidateTree !== '2cc14683b598228b9cc37b8485056b336e9b8efb') refuse('candidate_tree_mismatch');
  stage = 'run_signer_input';
  const [id,pem] = await readSigner();
  const credentials = Buffer.from(id+'\0'+pem+'\0');
  const boots = [];
  try {
    for (const i of [1,2]) {
      stage = 'run_boot_' + i;
      const startedAt = Date.now();
      const result = spawnSync(process.execPath,[__filename,'boot'],{
        input:credentials, encoding:'utf8', timeout:24000, maxBuffer:16384,
        env:{ NODE_NO_WARNINGS:'1', RAILWAY_GIT_COMMIT_SHA:SHA,
              LIVE_EXECUTION_ENABLED:'false', V13_PRODUCTION_EXECUTION_ENABLED:'false' },
      });
      const exitedAt = Date.now();
      if (result.status !== 0 || result.error || result.signal) {
        const safeError = /^BRTI_PROBE_REFUSED:([a-z0-9_]+)\s*$/.exec(result.stdout ?? '')?.[1];
        refuse(result.error ? 'child_spawn_' + systemCode(result.error) :
          safeError ? 'child_' + safeError : result.signal ? 'child_terminated' : 'child_unclassified_exit');
      }
      stage = 'run_verify_boot_' + i;
      const m = /^BRTI_BOOT_RECEIPT:(\{[^\r\n]*\})\n$/.exec(result.stdout);
      if (!m) refuse('boot_receipt_protocol_mismatch');
      const receipt = JSON.parse(m[1]);
      if (receipt.releaseSha !== SHA || receipt.sharedObservationConsumed !== true || receipt.marketScope !== "FIXTURE_ONLY" ||
          receipt.btcReads !== 1 || receipt.marketReads !== 1 ||
          receipt.bootedAtMs < startedAt || receipt.receivedAtMs > exitedAt ||
          (i === 2 && receipt.providerAtMs <= boots[0].exitedAtMs)) refuse('invalid_replacement_boot_evidence');
      boots.push({...receipt, ordinal:i, startedAtMs:startedAt, exitedAtMs:exitedAt});
    }
  } finally { credentials.fill(0); }
  if (boots[0].pid === boots[1].pid || boots[0].bootId === boots[1].bootId ||
      boots[0].generation === boots[1].generation) refuse('replacement_boot_not_distinct');
  console.log(JSON.stringify({
    scope:'GITHUB_HOSTED_AUTHENTICATED_SHARED_OBSERVATION_RESTART_ONLY',
    outcome:'PASS', codeSha:SHA, candidateTree, gitWorkflowSha, runId, runAttempt,
    readerBundleSha256:digest(readFileSync(join(__dirname,'reader.cjs'))),
    providerAuthenticated:true, boots,
    accountWorkerStarted:false, productionRestartProven:false,
    feeModesExercised:false, orderRequestsSent:0, tradingAuthority:false,
  }, null, 2));
}

async function main() {
  if (process.argv[2] === 'verify-bundle') return verifyBundle(process.argv[3]);
  if (process.argv[2] === 'boot') {
    const value = await boot();
    // WebSocket shutdown is asynchronous; flush redacted receipt before bounded exit.
    await new Promise(resolve => process.stdout.write('BRTI_BOOT_RECEIPT:'+JSON.stringify(value)+'\n',resolve));
    process.exit(0);
  }
  if (process.argv[2] === 'run') return run();
  refuse('unsupported_probe_mode');
}
main().catch(error => {
  const reason = error instanceof ProbeRefusal && /^[a-z0-9_]{1,85}$/.test(error.message) ? error.message : systemCode(error);
  process.stdout.write('BRTI_PROBE_REFUSED:'+stage+'_'+reason+'\n', () => process.exit(1));
});
