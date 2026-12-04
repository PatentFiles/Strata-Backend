/**
 * Offline, no-order reconciliation model for #416/#242.
 * This is not a runtime writer, authorization check, or database importer.
 * Supply already permission-scoped snapshots; the checks here are defense in
 * depth and do not turn an operator-supplied scope into proof of identity.
 */
const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const SHA = /^[a-f0-9]{40}$/;
const MAX_ROWS = 4096;
const MAX_WINDOW_MS = 3_600_000;
const ACCOUNT = /^[A-Za-z0-9._:-]{1,200}$/;
const TICKER = /^KXBTC15M[A-Za-z0-9._-]{1,100}$/;
const STAGES = new Set(['OBSERVATION','ENTRY_GATE','PREPARE','DISPATCH']);
const matches = (pattern,value) => typeof value==='string' && pattern.test(value);
const DIRECTIONS = new Set(['UP','DOWN']);
const STRATEGY_SIGNALS = new Set(['SCOUT','CONFIRM']);

export function reconcileTelemetryWindow(scope, snapshots) {
  const {ownerId, accountId, releaseSha, fromMs, throughMs} = scope;
  if (!matches(UUID,ownerId) || !matches(ACCOUNT,accountId) || !matches(SHA,releaseSha) ||
    !Number.isSafeInteger(fromMs) || fromMs<=0 || !Number.isSafeInteger(throughMs) ||
    throughMs<=fromMs || throughMs-fromMs>MAX_WINDOW_MS) throw Error('invalid_replay_scope');
  const {qualifications, intents, advisory} = snapshots;
  function own(rows){
    if(!Array.isArray(rows)||rows.length>MAX_ROWS) throw Error('replay_input_exceeds_bound');
    return rows.filter(r=>r!==null && typeof r==='object' &&
      r.ownerId===ownerId && r.accountId===accountId && r.releaseSha===releaseSha);
  }
  function unique(rows) {
    const seen = new Map();
    for(const r of rows) {
      // Compare the allowlisted projection only; no raw provider or user fields.
      if (!matches(UUID,r.id)) throw Error('invalid_evidence_uuid');
      const k=JSON.stringify(r);
      if(seen.has(r.id) && seen.get(r.id).key!==k) throw Error('conflicting_evidence_uuid');
      seen.set(r.id,{key:k,row:r});
    }
    return [...seen.values()].map(x=>x.row);
  }
  function inWindow(ms) {return Number.isSafeInteger(ms)&&ms>=fromMs&&ms<throughMs;}
  const qs = unique(own(qualifications).filter(r=>inWindow(r.atMs)).map(r=>{
    if(!matches(TICKER,r.market)||!DIRECTIONS.has(r.direction)||!STRATEGY_SIGNALS.has(r.signal))
      throw Error('invalid_durable_qualification');
    return {id:r.id,atMs:r.atMs,market:r.market,direction:r.direction,signal:r.signal};
  }));
  const sourceById = new Map(qs.map(r=>[r.id,r]));
  const is = unique(own(intents).filter(r=>r.kind==='ENTRY'&&inWindow(r.atMs)).map(r=>{
    if(!matches(UUID,r.sourceId)||!matches(TICKER,r.market)) throw Error('invalid_durable_intent');
    return {id:r.id,sourceId:r.sourceId,atMs:r.atMs,market:r.market};
  }));
  const as = unique(own(advisory).filter(r=>inWindow(r.atMs)).map(r=>{
    if((r.sourceId!==null&&!matches(UUID,r.sourceId))||!STAGES.has(r.stage))
      throw Error('invalid_advisory_evidence');
    return {id:r.id,sourceId:r.sourceId,atMs:r.atMs,stage:r.stage};
  }));
  const intentBySource = new Map(), advisoryBySource = new Map();
  for(const i of is) {
    const q=sourceById.get(i.sourceId);
    if(!q) continue; // May refer to a source outside this supplied window.
    if(i.market!==q.market||i.atMs<q.atMs) throw Error('durable_intent_source_mismatch');
    if(intentBySource.has(q.id)) throw Error('multiple_entry_intents_for_source');
    intentBySource.set(q.id,i.id);
  }
  for(const a of as) {
    if(a.sourceId===null||!sourceById.has(a.sourceId)) continue;
    const matches=advisoryBySource.get(a.sourceId)??[];
    matches.push(a);advisoryBySource.set(a.sourceId,matches);
  }
  return {
    // Existing immutable UUIDs only. Never fabricate a decision UUID or turn a
    // prepared intent into a transport attempt, fill, P&L, or missed trade.
    qualifications:qs.sort((a,b)=>a.atMs-b.atMs||a.id.localeCompare(b.id)).map(q=>{
      const matched=(advisoryBySource.get(q.id)??[]).sort((a,b)=>a.atMs-b.atMs||a.id.localeCompare(b.id));
      return {sourceId:q.id,atMs:q.atMs,market:q.market,direction:q.direction,signal:q.signal,
        durableIntentId:intentBySource.get(q.id)??null,existingAdvisoryIds:matched.map(a=>a.id),
        observationEvidence:matched.some(a=>a.stage==='OBSERVATION')?'EXISTING_ADVISORY_LINKED':'DURABLE_SOURCE_ONLY',
        dispatchAdvisoryLinked:matched.some(a=>a.stage==='DISPATCH')};
    }),
    // Not a census: if an uncommitted PASS, refusal, or error had no durable
    // source, there is no recoverable row or count for that part of the window.
    windowCoverage:'INCOMPLETE_FOR_UNEVIDENCED_ACTIVITY',
    materializedAdvisoryRows:0,
  };
}
