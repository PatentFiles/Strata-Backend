// Operator-only, outside the API process. This relay has no signing facility.
// An independent controller must already have attested the cold process and
// enforced the freeze. A CLI response or a boot message cannot replace it.
import childProcess from 'node:child_process'
import {createHash, createPublicKey, verify} from 'node:crypto'
import {homedir} from 'node:os'
import {join} from 'node:path'
import {checkServerIdentity} from 'node:tls'

const uuid = v => typeof v === 'string' &&
  /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(v)
const hex = (v, size) => typeof v === 'string' && v.length === size && /^[a-f0-9]+$/.test(v)
const exact = (o, keys) => o && typeof o === 'object' && !Array.isArray(o) &&
  Object.keys(o).length === keys.length && keys.every(k => Object.hasOwn(o,k))
const scopeKeys = ['project','environment','service','deployment','replica','boot','windowId',
  'generation','bridge','target','bridgeTree','targetTree']
const uploaders = new WeakSet()
class Refusal extends Error {}
function requireThat(ok, reason) {
  if (!ok) throw new Refusal(reason)
}
function scopeOK(s) {
  return exact(s,scopeKeys) && scopeKeys.slice(0,7).every(k => uuid(s[k])) &&
    typeof s.generation === 'string' && /^[1-9][0-9]{0,18}$/.test(s.generation) &&
    BigInt(s.generation) <= 9223372036854775807n &&
    scopeKeys.slice(8).every(k => hex(s[k],40)) &&
    s.bridge !== s.target && s.bridgeTree !== s.targetTree
}

// One flat object, with a single array of UUIDs. Use the same sorted keys
// as canonical() without importing the worker or a database singleton.
function verifyEnvelope(plan, publicKey, document) {
  const {scope,previous,spkiSha256} = plan
  requireThat(scopeOK(scope) && uuid(previous) && previous !== scope.deployment &&
    hex(spkiSha256,64), 'pins_refused')
  requireThat(typeof document === 'string' && Buffer.byteLength(document) <= 4096,
    'document_refused')
  const message = JSON.parse(document)
  // Require a compact, unique-key encoding, including for the signed body.
  requireThat(exact(message,['payload','signature']) && JSON.stringify(message) === document,
    'encoding_refused')
  const {payload:p, signature} = message
  requireThat(exact(p,[...scopeKeys,'id','version','observedAtMs','activeReplicas',
    'processes','previousReplicasDrained','deploymentFrozen']) &&
    p.version === 'STRATA_DRAIN_INVENTORY_V1' && uuid(p.id) &&
    scopeKeys.every(k => p[k] === scope[k]) &&
    Array.isArray(p.activeReplicas) && p.activeReplicas.length === 1 && p.activeReplicas[0] === scope.replica &&
    p.processes === 1 && p.previousReplicasDrained === true && p.deploymentFrozen === true &&
    Number.isSafeInteger(p.observedAtMs) && p.observedAtMs > 0, 'attestation_refused')
  requireThat(typeof publicKey === 'string' && publicKey.length === 60 && typeof signature === 'string' &&
    signature.length === 88,'key_encoding_refused')
  const der = Buffer.from(publicKey,'base64')
  requireThat(der.length === 44 && der.toString('base64') === publicKey &&
    createHash('sha256').update(der).digest('hex') === spkiSha256, 'untrusted_key')
  const key = createPublicKey({key:der,format:'der',type:'spki'})
  const bytes = Buffer.from(signature,'base64')
  requireThat(key.asymmetricKeyType === 'ed25519' && bytes.length === 64 &&
    bytes.toString('base64') === signature &&
    verify(null,Buffer.from(JSON.stringify(p,Object.keys(p).sort())),key,bytes), 'signature_refused')
  return p
}

// Only validated UUIDs reach this fixed GraphQL operation. The CLI uses its
// own authenticated profile. No inherited app variables, input or shell.
// Only the boot challenge is requested, never an unfiltered log stream.
function inventory(s, prior, timeout) {
  const query = [
    'query { serviceInstance(serviceId:"'+s.service+'",environmentId:"'+s.environment+'"){',
    'serviceId environmentId cronSchedule source{repo} latestDeployment{id}',
    'activeDeployments{id projectId environmentId serviceId status deploymentStopped instances{id status} meta}}',
    'previous:deployment(id:"'+prior+'"){id serviceId environmentId projectId status deploymentStopped}',
    'deploymentTriggers(projectId:"'+s.project+'",serviceId:"'+s.service+'",environmentId:"'+s.environment+'",first:1)',
    '{edges{node{id}} pageInfo{hasNextPage}}',
    'deploymentLogs(deploymentId:"'+s.deployment+'",filter:"awaiting_signed_inventory",limit:2)',
    '{message tags{projectId environmentId serviceId deploymentId deploymentInstanceId}} }'
  ].join(' ')
  return new Promise((resolve,reject) => {
    const home = homedir()
    childProcess.execFile(join(home,'.local','bin','railway'),['api',query,'--compact'],{
      cwd:home,env:{HOME:home,PATH:'/usr/bin:/bin'},timeout,maxBuffer:262144,encoding:'utf8'
    },(error,stdout,stderr) => {
      try {
        if (error || stderr) throw Error()
        const r = JSON.parse(stdout)
        if (r.errors || !r.data) throw Error()
        resolve(r.data)
      } catch { reject(new Refusal('provider_unavailable')) }
    })
  })
}

function verifyProvider(s, previous, data) {
  const here = x => x?.projectId === s.project && x.environmentId === s.environment && x.serviceId === s.service
  const {serviceInstance:i, previous:old, deploymentTriggers:t, deploymentLogs:logs} = data
  const active = i?.activeDeployments
  const d = active?.[0]
  const repo = 'PatentFiles/Strata-Backend'
  requireThat(i?.environmentId === s.environment && i.serviceId === s.service &&
    i.source?.repo === repo && i.cronSchedule === null && i.latestDeployment?.id === s.deployment &&
    Array.isArray(active) && active.length === 1 && here(d) && d.id === s.deployment &&
    d.status === 'SUCCESS' && d.deploymentStopped === false &&
    d.meta?.repo === repo && d.meta.branch === 'main' && d.meta.commitHash === s.bridge &&
    here(old) && old.id === previous && old.deploymentStopped === true && old.status === 'REMOVED' &&
    Array.isArray(t?.edges) && !t.edges.length && t.pageInfo?.hasNextPage === false,
    'deployment_refused')
  requireThat(Array.isArray(d.instances) && d.instances.filter(x => x.id === s.replica).length === 1 &&
    d.instances.every(x => uuid(x.id) && x.status === (x.id === s.replica ? 'RUNNING' : 'REMOVED')),
    'replica_refused')
  // Corroboration only. Refuse conflicting boots, even on the same replica.
  const line = logs?.[0], prefix = 'STRATA_SHARED_DRAIN '
  requireThat(Array.isArray(logs) && logs.length === 1 && here(line?.tags) &&
    line.tags.deploymentId === s.deployment && line.tags.deploymentInstanceId === s.replica &&
    typeof line.message === 'string' && line.message.startsWith(prefix), 'boot_origin_refused')
  const body = line.message.slice(prefix.length)
  const e = JSON.parse(body)
  requireThat(exact(e,['status','boot','executionAuthority']) && JSON.stringify(e) === body &&
    e.status === 'awaiting_signed_inventory' && e.boot === s.boot && e.executionAuthority === 'NONE',
    'boot_mismatch')
}

const roleCheck = `SELECT 1 FROM pg_catalog.pg_roles r
 WHERE session_user='strata_inventory_uploader' AND r.rolname=session_user AND current_user=session_user
 AND current_database()='postgres' AND current_setting('server_version_num')::int/10000=17
 AND current_setting('role')='none' AND current_setting('row_security')='on'
 AND current_setting('session_replication_role')='origin'
 AND current_setting('transaction_isolation')='read committed'
 AND r.rolcanlogin AND NOT (r.rolsuper OR r.rolinherit OR r.rolbypassrls OR r.rolcreatedb OR r.rolcreaterole OR r.rolreplication)
 AND NOT EXISTS (SELECT FROM pg_catalog.pg_auth_members m WHERE m.member=r.oid OR
    (m.roleid=r.oid AND (m.inherit_option OR m.set_option OR m.member<>'postgres'::regrole)))
 AND EXISTS (SELECT FROM pg_catalog.pg_stat_ssl WHERE pid=pg_backend_pid() AND ssl)
 AND has_column_privilege(r.oid,'private.strata_inventory_inbox_v1','document','INSERT')
 AND NOT has_column_privilege(r.oid,'private.strata_inventory_inbox_v1','document','INSERT WITH GRANT OPTION')
 AND NOT EXISTS (SELECT FROM pg_catalog.pg_namespace n WHERE n.nspname IN ('private','public','vault')
   AND has_schema_privilege(r.oid,n.oid,'CREATE'))
 AND NOT EXISTS (SELECT FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid=p.pronamespace
   WHERE n.nspname IN ('private','public','vault') AND has_function_privilege(r.oid,p.oid,'EXECUTE')
   AND (p.prosecdef OR (n.nspname='private' AND p.prorettype<>'trigger'::regtype)
      OR EXISTS (SELECT FROM aclexplode(p.proacl) x WHERE x.grantee=r.oid)))
 AND NOT EXISTS (SELECT FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
   WHERE n.nspname IN ('private','public','vault') AND c.oid<>'private.strata_inventory_inbox_v1'::regclass
   AND CASE WHEN c.relkind='S' THEN has_sequence_privilege(r.oid,c.oid,'SELECT,UPDATE,USAGE')
     WHEN c.relkind IN ('r','p','v','m','f') THEN
       has_any_column_privilege(r.oid,c.oid,'SELECT,UPDATE,INSERT,REFERENCES') OR
       has_table_privilege(r.oid,c.oid,'DELETE,TRUNCATE,TRIGGER,MAINTAIN') ELSE false END)
 AND NOT EXISTS (SELECT FROM pg_catalog.pg_attribute a
   WHERE a.attrelid='private.strata_inventory_inbox_v1'::regclass AND a.attnum>0 AND NOT a.attisdropped
   AND a.attname<>'document' AND has_column_privilege(r.oid,a.attrelid,a.attnum,'INSERT'))
 AND NOT has_function_privilege(r.oid,'private.strata_disable_shared_v1(uuid,text,text,bigint,uuid)','EXECUTE')
 AND NOT has_function_privilege(r.oid,'private.strata_hold_boot_v2(uuid,text)','EXECUTE')
 AND (SELECT count(*)=8 AND bool_and(c.relrowsecurity AND
   NOT has_any_column_privilege(r.oid,c.oid,'SELECT,UPDATE,REFERENCES') AND
   NOT has_table_privilege(r.oid,c.oid,'DELETE,TRUNCATE,TRIGGER,MAINTAIN') AND
   (c.relname='strata_inventory_inbox_v1' OR NOT has_any_column_privilege(r.oid,c.oid,'INSERT')))
   FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
   WHERE (n.nspname,c.relname) IN (('private','strata_inventory_inbox_v1'),('private','strata_drain_trust_v1'),
    ('private','strata_boot_hold_v2'),('private','strata_drain_plan_v1'),
    ('private','strata_drain_observation_v1'),('private','strata_disable_receipt_v1'),
    ('private','kalshi_connection_credentials'),('public','v13_production_account')))`

// Called once by a protected operator supervisor, never by Strata. The caller
// supplies a dedicated, already authenticated TLS client, immutable pins from
// its independent trust source and a signed envelope from a different channel.
// The caller must close this physical connection even on unknown outcomes.
export async function relayOnce(client, trustedPlan, publicKey, document) {
  let sent = false
  try {
    const start = performance.now()
    const plan = structuredClone(trustedPlan)
    requireThat(exact(plan,['scope','spkiSha256','previous','host','port']) &&
      typeof plan.host === 'string' && plan.host.length>0 &&
      Number.isInteger(plan.port) && plan.port>=1 && plan.port<=65535, 'plan_refused')
    const p = verifyEnvelope(plan,publicKey,document)
    const initial = Date.now() - p.observedAtMs
    function remaining() {
      const age = Date.now() - p.observedAtMs
      const elapsed = performance.now()-start
      const left = Math.floor(5000-Math.max(age,initial+elapsed))
      requireThat(initial >= 0 && age >= 0 && left > 0, 'deadline_refused')
      return left
    }
    remaining()
    const socket = client.connection.stream
    requireThat(client.user === 'strata_inventory_uploader' && client.database === 'postgres' &&
      plan.host && plan.host === client.host && plan.port === client.port &&
      client.ssl?.rejectUnauthorized === true && socket.encrypted && socket.authorized &&
      !checkServerIdentity(plan.host,socket.getPeerCertificate()) &&
      client.getTransactionStatus() === 'I' && !uploaders.has(client), 'uploader_refused')
    uploaders.add(client)
    const session = await client.query({text:roleCheck,query_timeout:remaining()})
    requireThat(session.rowCount === 1 && client.getTransactionStatus() === 'I', 'role_refused')
    const data = await inventory(plan.scope,plan.previous,remaining())
    verifyProvider(plan.scope,plan.previous,data)
    requireThat(client.getTransactionStatus() === 'I', 'session_changed')
    const timeout = remaining()
    sent = true
    const result = await client.query({
      text:'INSERT INTO private.strata_inventory_inbox_v1(document) VALUES ($1)',
      values:[document],query_timeout:timeout
    })
    requireThat(result.command === 'INSERT' && result.rowCount === 1 && client.getTransactionStatus() === 'I',
      'delivery_uncertain')
    remaining()
    return {status:'submitted',envelopeId:p.id,elapsedMs:Math.ceil(performance.now()-start),executionAuthority:'NONE'}
  } catch (error) {
    if (sent) throw new Error('delivery_uncertain_read_back_do_not_retry')
    throw new Error(error instanceof Refusal ? error.message : 'inventory_relay_refused')
  }
}
