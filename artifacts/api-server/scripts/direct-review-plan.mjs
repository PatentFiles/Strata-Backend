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
const validSlot=value=>/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(value);
const validUTC=value=>/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)&&
  Number.isFinite(Date.parse(value))&&new Date(value).toISOString()===value;
const validDigest=value=>/^[a-f0-9]{64}$/.test(value);
const [oldSlot,oldDigest,oldUntil]=extra;
const replacement=extra.length===3&&validSlot(oldSlot)&&oldSlot!==slot&&
  validDigest(oldDigest)&&validUTC(oldUntil)&&
  ((mode==="renew"&&oldUntil<until)||(mode==="rebind"&&oldUntil===until));
if(mode==="schema"&&revision===undefined){
  process.stdout.write(schema);
}else if(((mode==="binding"&&extra.length===0)||replacement)&&/^[a-f0-9]{40}$/.test(revision)&&
    validDigest(source)&&validSlot(slot)&&validUTC(until)){
  const diagnostic=JSON.parse(gate.match(/service_binding->'diagnostic'='([^']+)'::jsonb/)[1]);
  const documentationPolicyDigest=gate.match(/service_binding->>'documentationPolicyDigest'='([a-f0-9]{64})'/)[1];
  const binding={mode:"OWNER_ONLY",projectId:"e254aec8-5b93-4938-b344-1020d5f854b4",
    environmentId:"76dec66a-693b-41b3-9a28-70278bad6a8f",serviceId:"264f8ac0-fceb-44ce-89ca-febcf35ba30b",
    authIssuer:"https://wqsmfbzfbiilhtzpqbrb.supabase.co/auth/v1",issuerRevision:revision,
    issuerSourceDigest:source,diagnostic,documentationPolicyDigest};
  let plan=read("direct-review-bind");
  if(replacement){
    // Keep the ordinary binder's owner, receipt and new-slot checks verbatim.
    // A changed fragment must fail planning, never degrade to first install.
    const once=(text,anchor,replacement)=>{
      if(text.split(anchor).length!==2)throw Error("unexpected_custody_template");
      return text.replace(anchor,()=>replacement);
    };
    const start=plan.indexOf("  SELECT * INTO existing FROM private.strata_direct_review_custody_v1");
    const end=plan.indexOf("EXCEPTION WHEN no_data_found");
    if(start<0||end<=start)throw Error("unexpected_custody_template");
    const insert=plan.slice(start,end);
    const linked=once(insert,"row_data.verification,clock_timestamp(),deadline","row_data.verification,cutover,deadline");
    const template=mode==="rebind"?"direct-review-rebind":"direct-review-renew";
    const change=once(read(template),"-- @@BIND_SLOT@@",linked.trimEnd().replaceAll("\n","\n  "));
    plan=once(plan,insert,change).replace("@@OLD_SLOT@@",oldSlot).replace("@@OLD_DIGEST@@",oldDigest)
      .replace("@@OLD_UNTIL@@",oldUntil);
  }
  const result=plan.replace("@@INSTALL_DIGEST@@",installDigest)
    .replace("@@BINDING@@",()=>JSON.stringify(binding)).replace("@@SLOT@@",slot).replace("@@UNTIL@@",until);
  if(result.includes("@@"))throw Error("unexpected_custody_template");
  process.stdout.write(result);
}else throw Error("expected schema | binding <revision> <issuer-source-digest> <technical-id> <UTC-deadline> | renew or rebind <revision> <issuer-source-digest> <technical-id> <UTC-deadline> <old-id> <old-binding-digest> <old-UTC-deadline> (rebind requires identical deadlines)");
