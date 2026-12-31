import type { HistoryMappingDiagnostic } from "../../strata/personalHistoryMappingDiagnostic";

/** Fixed categories only: never include provider bodies or signing material. */
export class StrikeHistoryReadError extends Error {
  constructor(reason:string,readonly diagnostic:HistoryMappingDiagnostic|null){super(reason);}
}
export function strikeHistoryFailureFacts(error:unknown):Record<string,number|string|boolean|null>{
 const d=error instanceof StrikeHistoryReadError?error.diagnostic:null;
 return d?{historyMappingStage:d.stage,historyOrderRows:d.orderRows,historyFillRows:d.fillRows,
  historyPositionRows:d.positionRows,historySettlementRows:d.settlementRows}:{};
}
