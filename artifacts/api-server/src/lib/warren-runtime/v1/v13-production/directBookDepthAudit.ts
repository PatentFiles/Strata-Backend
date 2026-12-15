/** Bounded shape-only diagnostics; never treat an empty or malformed side as a price. */
export function directBookDepthAudit(book:unknown,msToClose:number) {
 const row=book!==null&&typeof book==="object"?book as Record<string,unknown>:{};
 const count=(side:unknown)=>Array.isArray(side)?Math.min(side.length,1001):null;
 return {bookYesBidLevelCount:count(row.yesBids),bookNoBidLevelCount:count(row.noBids),
  bookMsToClose:Number.isFinite(msToClose)?Math.max(-900000,Math.min(900000,Math.trunc(msToClose))):null};
}
