/** Audit only: never grants dispatch or cancellation authority. */
const codes=["final_ask_above_sealed_limit","fee_comparison_refused","quote_stale_or_invalid",
 "fee_evidence_stale_or_invalid","reconciliation_stale_or_invalid","source_changed","source_stale_or_invalid"] as const;
export type EntryRefusalAuditCode=typeof codes[number];
const codesSet=new Set<unknown>(codes);
const marks=new WeakMap<Error,EntryRefusalAuditCode>();
export function isEntryRefusalAuditCode(value:unknown):value is EntryRefusalAuditCode{return codesSet.has(value);}
export function recordEntryRefusalAudit(error:unknown,code:EntryRefusalAuditCode):void{
 if(error instanceof Error)marks.set(error,code);
}
export function getEntryRefusalAudit(error:unknown):EntryRefusalAuditCode|undefined{
 return error instanceof Error?marks.get(error):undefined;
}
