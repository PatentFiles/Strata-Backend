// Offline SQL generator. No database client, network, secrets, activation or automatic changes.
import {readFileSync} from "node:fs";
import {createHash} from "node:crypto";
import {fileURLToPath} from "node:url";
import {resolve} from "node:path";
const root=fileURLToPath(new URL("../../../",import.meta.url));
const read=name=>readFileSync(resolve(root,"docs/qualification/"+name+".sql"),"utf8").replaceAll("\r\n","\n");
const hash=x=>createHash("sha256").update(x).digest("hex");
const [mode,revision,source,slot,until,...extra]=process.argv.slice(2);
const gate=read("direct-rounding-custody");
const body=gate.split("$gate$")[1];
const digest=hash(body);
if(digest!=="4a4eb5808e9e9e1997181b0d92852b935db5f7acbce990b29a39ea550028427a"||gate.split("BEGIN;").length!==2||gate.split("COMMIT;").length!==2)
  throw Error("unexpected_owner_gate");
const assemble=read("direct-review-install")
  .replace("-- @@AUDIT@@",()=>read("direct-rounding-review-audit"))
  .replace("-- @@GATE@@",()=>gate.slice(gate.indexOf("BEGIN;")+6,gate.lastIndexOf("COMMIT;")))
  .replace("@@GATE_DIGEST@@",digest);
const installDigest=hash(assemble);
const schema=assemble.replaceAll("@@INSTALL_DIGEST@@",installDigest);
if(mode==="schema"&&revision===undefined){
  process.stdout.write(schema);
}else if(mode==="binding"&&extra.length===0&&/^[a-f0-9]{40}$/.test(revision)&&/^[a-f0-9]{64}$/.test(source)&&
    /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(slot)&&
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(until)&&new Date(until).toISOString()===until){
  const diagnostic=JSON.parse(gate.match(/service_binding->'diagnostic'='([^']+)'::jsonb/)[1]);
  const documentationPolicyDigest=gate.match(/service_binding->>'documentationPolicyDigest'='([a-f0-9]{64})'/)[1];
  const binding={mode:"OWNER_ONLY",projectId:"e254aec8-5b93-4938-b344-1020d5f854b4",
    environmentId:"76dec66a-693b-41b3-9a28-70278bad6a8f",serviceId:"264f8ac0-fceb-44ce-89ca-febcf35ba30b",
    authIssuer:"https://wqsmfbzfbiilhtzpqbrb.supabase.co/auth/v1",issuerRevision:revision,
    issuerSourceDigest:source,diagnostic,documentationPolicyDigest};
  process.stdout.write(read("direct-review-bind").replace("@@INSTALL_DIGEST@@",installDigest)
    .replace("@@BINDING@@",()=>JSON.stringify(binding)).replace("@@SLOT@@",slot).replace("@@UNTIL@@",until));
}else throw Error("expected schema or binding <revision> <issuer-source-digest> <technical-id> <UTC-deadline>");
