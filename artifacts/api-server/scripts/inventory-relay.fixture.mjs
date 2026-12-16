// Only the disposable scheduler fixture loads this file. No provider access.
import assert from 'node:assert/strict'
import childProcess from 'node:child_process'
import {randomUUID,sign,generateKeyPairSync,createHash} from 'node:crypto'
import {relayOnce} from './inventory-relay.mjs'

export async function testRelay(t, {scope, signer, canonical, pool, operator, port, count}) {
  assert.equal(process.env.STRATA_OFFLINE_ORDERS_DISABLED,'true')
  const mode=process.env.STRATA_DISPOSABLE_HANDOFF
  assert.ok(['relay','relay-uncertain'].includes(mode))
  const key = signer.publicKey.export({format:'der',type:'spki'})
  const pub = key.toString('base64')
  const other = generateKeyPairSync('ed25519')
  const otherPub = other.publicKey.export({format:'der',type:'spki'}).toString('base64')
  const plan = {scope, previous:randomUUID(), host:'localhost', port:Number(port),
    spkiSha256:createHash('sha256').update(key).digest('hex')}
  const base = {projectId:scope.project,environmentId:scope.environment,serviceId:scope.service}
  const repo = 'PatentFiles/Strata-Backend'
  const boot = {status:'awaiting_signed_inventory',boot:scope.boot,executionAuthority:'NONE'}
  function packet(override={}, privateKey=signer.privateKey) {
    const payload = {id:randomUUID(),version:'STRATA_DRAIN_INVENTORY_V1',observedAtMs:Date.now(),
      ...scope, activeReplicas:[scope.replica], processes:1, previousReplicasDrained:true, deploymentFrozen:true, ...override}
    return JSON.stringify({payload,signature:sign(null,Buffer.from(canonical(payload)),privateKey).toString('base64')})
  }
  let alter = () => {}, calls=0
  const mock = t.mock.method(childProcess,'execFile',(file,args,options,done) => {
    calls++
    assert.ok(file.endsWith('/railway'))
    assert.equal(args[0],'api')
    assert.equal(args[2],'--compact')
    assert.ok(!args[1].includes('mutation') && args[1].includes(scope.deployment) &&
      args[1].includes(scope.service) && args[1].includes(plan.previous) &&
      args[1].includes('deploymentInstanceId') && args[1].includes('awaiting_signed_inventory'))
    assert.deepEqual(Object.keys(options.env).sort(),['HOME','PATH'])
    assert.ok(options.timeout>0 && options.timeout<=5000)
    const deploy = {...base,id:scope.deployment,status:'SUCCESS',deploymentStopped:false,
      instances:[{id:randomUUID(),status:'REMOVED'},{id:scope.replica,status:'RUNNING'}],
      meta:{repo,branch:'main',commitHash:scope.bridge}}
    const i = {environmentId:scope.environment,serviceId:scope.service,source:{repo},
      cronSchedule:null,activeDeployments:[deploy],latestDeployment:{id:scope.deployment}}
    const event = {tags:{...base,deploymentId:scope.deployment,deploymentInstanceId:scope.replica},
      message:'STRATA_SHARED_DRAIN '+JSON.stringify(boot)}
    const data = {previous:{...base,id:plan.previous,status:'REMOVED',deploymentStopped:true},
      serviceInstance:i,deploymentTriggers:{edges:[],pageInfo:{hasNextPage:false}},deploymentLogs:[event]}
    const response = {data}
    const delay = alter({response,data,event,i,deploy})
    setTimeout(()=>done(null,JSON.stringify(response),''),Number(delay)||0)
  })
  t.after(()=>mock.mock.restore())
  async function once(doc, pins=plan, publicKey=pub, transaction=false) {
    const c=await pool.connect()
    try {
      if (transaction) await c.query('BEGIN')
      return await relayOnce(c,pins,publicKey,doc)
    } finally { c.release(true) }
  }
  const original = await count()
  if(mode==='relay') {
  await t.test('untrusted, unsigned, duplicate keys, altered token, expired, unsafe scope or wrong identity fail before provider access', async()=>{
    const good=packet(), parsed=JSON.parse(good)
    for(const bad of ['{}', good.slice(0,-1), ' '.repeat(4097), JSON.stringify({payload:parsed.payload}),
      good.replace('{"payload":','{"payload":null,"payload":'),
      JSON.stringify({...parsed,payload:{...parsed.payload,id:randomUUID()}}),packet({},other.privateKey)])
      await assert.rejects(once(bad))
    for (const name of Object.keys(scope)) await assert.rejects(once(packet({[name]:'foreign'})),/attestation_refused/)
    for(const bad of [{processes:2},{previousReplicasDrained:false},{deploymentFrozen:false},
      {activeReplicas:[scope.replica,randomUUID()]},{observedAtMs:Date.now()-5000},
      {observedAtMs:Date.now()+30000},{extra:true},{boot:randomUUID()}])
      await assert.rejects(once(packet(bad)),/deadline_refused|attestation_refused/)
    await assert.rejects(once(packet({},other.privateKey),plan,otherPub),/untrusted_key/)
    await assert.rejects(once(packet(),{...plan,host:'mismatched.invalid'}),/uploader_refused/)
    await assert.rejects(once(packet(),plan,pub,true),/uploader_refused/)
    const c=await operator.connect()
    try {await assert.rejects(relayOnce(c,plan,pub,packet()),/uploader_refused/)}finally{c.release()}
    assert.equal(calls,0)
    assert.equal(await count(),original)
  })
  await t.test('fresh signature still requires current provider facts and corroborating labelled boot',async()=>{
    for(const f of [
      ({response})=>{response.errors=[{message:'denied'}]},
      ({data})=>{data.previous.deploymentStopped=false},
      ({data})=>{data.deploymentTriggers.pageInfo.hasNextPage=true},
      ({data})=>{data.deploymentTriggers.edges.push({node:{id:randomUUID()}})},
      ({i})=>{i.cronSchedule='* * * * *'},
      ({i})=>{i.latestDeployment.id=randomUUID()},
      ({i})=>{i.activeDeployments.push({id:randomUUID()})},
      ({deploy})=>{deploy.projectId=randomUUID()},
      ({deploy})=>{deploy.meta.commitHash=scope.target},
      ({deploy})=>{deploy.meta.repo='unrelated'},
      ({deploy})=>{deploy.meta.branch='other'},
      ({deploy})=>{deploy.status='QUEUED'},
      ({deploy})=>{deploy.instances[0].status='RUNNING'},
      ({deploy})=>{deploy.instances[1].status='RESTARTING'},
      ({deploy})=>{deploy.instances[1].id=randomUUID()},
      ({event})=>{event.tags.deploymentInstanceId=randomUUID()},
      ({event})=>{event.message=event.message.replace(boot.boot,randomUUID())},
      ({event})=>{event.message=event.message.replace('NONE','other')},
      ({data})=>{data.deploymentLogs=[]},
      ({data,event})=>{data.deploymentLogs.push(event)}
    ]){
      alter=f
      await assert.rejects(once(packet()),/provider_unavailable|deployment_refused|replica_refused|boot_origin_refused|boot_mismatch/)
    }
    alter=()=>180
    await assert.rejects(once(packet({observedAtMs:Date.now()-4900})),/deadline_refused/)
    alter=()=>{}
    assert.equal(await count(),original)
  })
  await t.test('reject excessive uploader privileges and incomplete provider read',async()=>{
    const before=calls
    for (const privilege of [
      'SELECT ON private.strata_inventory_inbox_v1',
      'CREATE ON SCHEMA private',
      'UPDATE ON private.kalshi_account_worker_lease',
      'EXECUTE ON FUNCTION private.strata_drain_scope_v1()',
      'INSERT(document) ON private.strata_inventory_inbox_v1'
    ]) {
      const delegation=privilege.startsWith('INSERT')
      await operator.query('GRANT '+privilege+' TO strata_inventory_uploader'+(delegation?' WITH GRANT OPTION':''))
      try {await assert.rejects(once(packet()),/role_refused/)}
      finally {await operator.query('REVOKE '+(delegation?'GRANT OPTION FOR ':'')+privilege+' FROM strata_inventory_uploader')}
      assert.equal(calls,before)
    }
    alter=({response})=>{delete response.data}
    await assert.rejects(once(packet()),/provider_unavailable/)
    alter=()=>{}
    assert.equal(await count(),original)
  })
  }
  let payload
  // Synthetic provider latency, charged against the original signed timestamp.
  alter=()=>1200
  if(mode==='relay-uncertain'){
    await t.test('lost acknowledgment after committed insert is uncertain, never resubmitted', async()=>{
      const c=await pool.connect(), doc=packet()
      payload=JSON.parse(doc).payload
      const query=c.query.bind(c)
      let submitted=0
      const fault=t.mock.method(c,'query',async statement=>{
        const r=await query(statement)
        if(r.command==='INSERT'){
          submitted++
          throw new Error('simulated_reply_loss')
        }
        return r
      })
      try {
        await assert.rejects(relayOnce(c,plan,pub,doc),/^Error: delivery_uncertain_read_back_do_not_retry$/)
        assert.equal(submitted,1)
        assert.equal(calls,1)
      } finally {fault.mock.restore();c.release(true)}
      assert.equal(await count(),original+1)
      assert.equal((await operator.query("SELECT 1 FROM private.strata_inventory_inbox_v1 WHERE id=$1 AND document=$2",
        [payload.id,doc])).rowCount,1)
    })
  }else await t.test('one upload on verified TLS and a replay from a fresh connection is refused',async()=>{
    const doc=packet()
    payload=JSON.parse(doc).payload
    const receipt=await once(doc)
    assert.equal(receipt.status,'submitted')
    assert.equal(receipt.envelopeId,payload.id)
    assert.equal(receipt.executionAuthority,'NONE')
    assert.equal(await count(),original+1)
    alter=()=>{}
    // New physical operator session, same request. PostgreSQL retains the ID.
    await assert.rejects(once(doc),/uncertain_read_back_do_not_retry/)
    assert.equal(await count(),original+1)
  })
  assert.ok(payload)
  return payload
}
