import type {PoolClient} from "@workspace/db";
import {GTB_ID,GTB_SPLIT_HASH,GTB_LEGACY_HASH} from "./identity";
import {requireProof} from "../v13-production/types";

/** The venue reports a signed net position. Consume exact opposite inventory
 * for GTB only. Each matched pair releases $1. The event reconciler separately
 * verifies signed cash, fills and all remaining quantities before commit. */
export async function netGtbFill(tx:PoolClient,account:string,market:string,id:string,side:string){
  const rows=(await tx.query(`SELECT p.id,p.side,p.quantity_hundredths q,p.basis_micros basis,
    i.gtb_source_id,i.decision FROM v13_production_position p JOIN v13_production_intent i
    ON i.account_id=p.account_id AND i.id=p.id WHERE p.account_id=$1 AND p.market=$2
    AND p.quantity_hundredths>0 ORDER BY p.id FOR UPDATE OF p`,[account,market])).rows;
  requireProof(rows.every(r=>r.gtb_source_id&&r.decision?.strategyId===GTB_ID&&
    (r.decision.parameterHash===GTB_SPLIT_HASH||r.decision.parameterHash===GTB_LEGACY_HASH)&&r.decision.sourceId===r.gtb_source_id),"gtb_mixed_inventory");
  const added=rows.find(r=>r.id===id&&r.side===side);
  requireProof(added&&rows.length<=2,"gtb_inventory_ambiguous");
  const other=rows.find(r=>r.id!==id);
  if(!other)return {payout:0n,profit:0n};
  const aq=BigInt(added.q),oq=BigInt(other.q);
  requireProof(added.side!==other.side,"gtb_multiple_entries_same_side");
  const qty=aq<oq?aq:oq;
  const ac=BigInt(added.basis)*qty/aq,oc=BigInt(other.basis)*qty/oq;
  const payout=qty*10000n,profit=payout-ac-oc;
  for(const [row,cost,realized] of [[added,ac,0n],[other,oc,profit]] as const){
    const r=await tx.query(`UPDATE v13_production_position SET quantity_hundredths=quantity_hundredths-$3,
      basis_micros=basis_micros-$4,realized_pnl_micros=realized_pnl_micros+$5
      WHERE id=$1 AND account_id=$2 AND quantity_hundredths>=$3 AND basis_micros>=$4`,
      [row.id,account,String(qty),String(cost),String(realized)]);
    requireProof(r.rowCount===1,"gtb_netting_raced");
  }
  return {payout,profit};
}
