// Offline managed operator. Preparation asks the signer to get ready. It
// creates no challenge, authority or approval. On an uncertain response use
// the corresponding readback, never another prepare or issue.
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {issueSql,previewSql} from './stopped-signer-operator.mjs';

function check(ok){if(!ok)throw Error('stopped_prepare_source_drift')}
for(const [file,pin] of [
 ['stopped-signer-operator.mjs','fb58da17c43ee434fa52dc4b8c7c0e8c5cbc17ae0ecff3406dd26a51d390904c'],
 ['stopped-signer-plan.mjs','7c03c83d41c365998f9c1044dac80a2e772bc25e5dfcc47d76f4dfce7f962721'],
])check(createHash('sha256').update(readFileSync(new URL(file,import.meta.url))).digest('hex')===pin);
function split(text,at){
 const pair=text.split(at);
 check(pair.length===2&&pair.every(Boolean));
 return pair;
}

// issueSql performs the original enrollment, explicit confirmation and
// binder checks. Capture its exact inventory once, including the immutable
// historical fee evidence and the original plan digest computation.
function reviewed(input){
 const p=Object.freeze({...input});
 const issue=issueSql(p);
 const [header,body]=split(issue,'\n INSERT INTO private.stopped_signer_request_v1\n');
 const [columns,query]=split(body,' FROM (SELECT s.*, ');
 check(columns===`   (plan,revision,deployment,spki,account,owner_id,epoch,policy,stake_revision,stake_cents,scope,old_id,next_id,valid_until)
 SELECT plan,'${p.revision}','${p.deployment}','${p.spki}',account,owner_id,epoch,policy,stake_revision,stake_cents,
   scope,'${p.old}','${p.next}','${p.until}'`);
 const [inventory]=split(query,`) t WHERE plan='${p.plan}'
 RETURNING nonce::text,plan,revision,deployment::text,scope,created_ms::text AS "createdMs";
 COMMIT;`);
 const key=`b.deployment='${p.deployment}' AND b.revision='${p.revision}' AND b.spki='${p.spki}'
   AND b.plan='${p.plan}' AND b.scope='${p.scope}' AND b.account='${p.account}'`;
 const spent=`EXISTS(SELECT FROM private.stopped_signer_request_v1 q
     WHERE q.deployment='${p.deployment}' OR q.spki='${p.spki}' OR q.plan='${p.plan}')`;
 return {p,issue,header,selected:'SELECT s.*, '+inventory,key,spent};
}
const now='floor(extract(epoch FROM clock_timestamp())*1000)::bigint';
const paired='private.stopped_prepare_v1 b JOIN private.stopped_prepare_ready_v1 r USING(deployment,plan,scope)';
const fresh=`r.ready_ms BETWEEN b.created_ms AND ${now} AND ${now}-b.created_ms BETWEEN 0 AND 20000`;
const same=`b.plan=t.plan AND b.scope=t.scope AND b.account=t.account AND b.owner_id=t.owner_id
   AND b.epoch=t.epoch AND b.policy=t.policy AND b.stake_revision=t.stake_revision AND b.stake_cents=t.stake_cents`;
const summary=`b.deployment::text,b.revision,b.plan,b.scope,b.created_ms::text AS "createdMs",r.ready_ms::text AS "readyMs"`;

export function prepareSql(input){
 const {p,header,selected,key,spent}=reviewed(input);
 return `${header}
 DO $prepare$ BEGIN
   INSERT INTO private.stopped_prepare_v1
     (deployment,revision,spki,plan,scope,account,owner_id,epoch,policy,stake_revision,stake_cents)
   SELECT '${p.deployment}','${p.revision}','${p.spki}',plan,scope,account,owner_id,epoch,policy,stake_revision,stake_cents
   FROM (${selected}) t WHERE plan='${p.plan}' AND scope='${p.scope}' AND NOT ${spent};
   IF NOT FOUND THEN RAISE EXCEPTION 'stopped_prepare_refused'; END IF;
 END $prepare$;
 COMMIT;
 BEGIN ISOLATION LEVEL READ COMMITTED READ ONLY;
 SET LOCAL search_path=pg_catalog;
 SET LOCAL statement_timeout='4900ms';
 DO $ready$ DECLARE started bigint; BEGIN
   SELECT b.created_ms INTO STRICT started FROM private.stopped_prepare_v1 b WHERE ${key};
   LOOP
     IF ${now}-started NOT BETWEEN 0 AND 4800
       THEN RAISE EXCEPTION 'prepare_unconfirmed_readback_only'; END IF;
     EXIT WHEN EXISTS(SELECT FROM ${paired} WHERE ${key} AND ${fresh});
     PERFORM pg_sleep(0.02);
   END LOOP;
 END $ready$;
 SELECT 'READY' AS kind,${summary} FROM ${paired}
 WHERE ${key} AND ${fresh} AND NOT ${spent};
 ROLLBACK;`;
}

export function timedIssueSql(input){
 const {issue,key}=reviewed(input);
 const marker='\n RETURNING nonce::text,plan,revision,deployment::text,scope,created_ms::text AS "createdMs";';
 const [before,after]=split(issue,marker);
 return before+`
   AND (SELECT count(*) FROM ${paired}
     WHERE ${key} AND ${same} AND ${fresh})=1`+marker+after;
}

function readHeader(p){
 return split(previewSql(p),'\n SELECT account,')[0];
}
export function prepareReadbackSql(input){
 const {p,selected,key,spent}=reviewed(input);
 return `${readHeader(p)}
 SELECT CASE WHEN ${spent} THEN 'ISSUED'
   WHEN ${now}-b.created_ms NOT BETWEEN 0 AND 20000 THEN 'EXPIRED'
   WHEN t.plan IS NULL THEN 'CHANGED' WHEN r.ready_ms IS NULL THEN 'PENDING'
   WHEN ${fresh} THEN 'READY' ELSE 'INVALID' END AS kind,${summary}
 FROM private.stopped_prepare_v1 b LEFT JOIN private.stopped_prepare_ready_v1 r USING(deployment,plan,scope)
 LEFT JOIN (${selected}) t ON ${same}
 WHERE ${key};
 ROLLBACK;`;
}
export function timedIssueReadbackSql(input){
 const {p,issue}=reviewed(input);
 const [,result]=split(issue,'\n END $wait$;');
 return readHeader(p)+result;
}
