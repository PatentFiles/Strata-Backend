-- Isolated review fixture. SELECT only, never installed. Exhaust the observed source-side
-- guard against the proposed direction check under synthetic locked inputs.
-- In the release fragment the policy, actual authority and grant must be separate
-- rows locked under the existing account lock. Caller JSON cannot supply those rows.
WITH scenarios AS (
  SELECT m,dir,contract,issue,cents,
   CASE WHEN m='CHAMPION_REVERSED_OWNER_V1' THEN
    CASE dir WHEN 'UP' THEN 'NO' WHEN 'DOWN' THEN 'YES' END
   ELSE CASE dir WHEN 'UP' THEN 'YES' WHEN 'DOWN' THEN 'NO' END END expected_side
  FROM unnest(ARRAY[NULL,'CHAMPION_ORIGINAL_OWNER_V1','CHAMPION_REVERSED_OWNER_V1','UNKNOWN']) m
  CROSS JOIN unnest(ARRAY['UP','DOWN','INVALID']) dir
  CROSS JOIN unnest(ARRAY['YES','NO']) contract
  CROSS JOIN unnest(ARRAY[500,1500,2000,2001]) cents
  CROSS JOIN unnest(ARRAY['none','revoked','old_revision','wrong_owner','wrong_account','old_policy',
    'wrong_request','no_mode_receipt','unfunded','extra_cent','spent','not_flat','changed_fee_side','old_epoch',
    'wrong_sha','no_review','other_mode','stopped','late_source','hold_changed']) issue
), sample AS (
  SELECT *,
   jsonb_build_object('source',jsonb_build_object('direction',dir),
    'directionChoice',CASE WHEN m IS NULL THEN NULL ELSE jsonb_build_object('side',contract,'mode',m,'observed',dir) END) decision,
   jsonb_build_object('mode',m,'account','A','owner','U','policy','P','revision',5,'epoch',9,'sha','S',
       'request','R','amount',cents,'hold','HOLD_TO_SETTLEMENT_V1') required,
   jsonb_build_object('mode',CASE WHEN issue='other_mode' THEN 'other' WHEN issue='no_mode_receipt' THEN NULL ELSE m END,
     'account',CASE WHEN issue='wrong_account' THEN 'B' ELSE 'A' END,
     'owner',CASE WHEN issue='wrong_owner' THEN 'V' ELSE 'U' END,
     'policy',CASE WHEN issue='old_policy' THEN 'Q' ELSE 'P' END,
     'revision',CASE WHEN issue='old_revision' THEN 4 ELSE 5 END,
     'epoch',CASE WHEN issue='old_epoch' THEN 8 ELSE 9 END,
     'sha',CASE WHEN issue='wrong_sha' THEN 'X' ELSE 'S' END,
     'request',CASE WHEN issue='wrong_request' THEN 'R2' ELSE 'R' END,
     'amount',CASE WHEN issue='extra_cent' THEN cents+1 ELSE cents END,
     'hold',CASE WHEN issue='hold_changed' THEN 'unknown' ELSE 'HOLD_TO_SETTLEMENT_V1' END) actual,
   CASE WHEN issue='changed_fee_side' THEN 'OTHER' ELSE contract END fee_side,
   CASE WHEN issue='wrong_request' THEN 'OTHER' ELSE contract END request_side
  FROM scenarios
), results AS (
 SELECT *, (contract=CASE decision#>>'{source,direction}' WHEN 'UP' THEN 'YES' WHEN 'DOWN' THEN 'NO' END) IS TRUE incumbent,
   (CASE WHEN m IS NULL THEN decision->'directionChoice'='null'::jsonb
       AND contract=CASE decision#>>'{source,direction}' WHEN 'UP' THEN 'YES' WHEN 'DOWN' THEN 'NO' END
    ELSE actual=required AND issue NOT IN ('revoked','unfunded','spent','not_flat','no_review','stopped','late_source')
     AND fee_side=contract AND request_side=contract
     AND decision#>>'{directionChoice,mode}'=m
     AND decision#>>'{directionChoice,observed}'=decision#>>'{source,direction}'
     AND decision#>>'{directionChoice,side}'=contract
     AND contract=CASE m
       WHEN 'CHAMPION_REVERSED_OWNER_V1' THEN CASE decision#>>'{source,direction}' WHEN 'DOWN' THEN 'YES' WHEN 'UP' THEN 'NO' END
       WHEN 'CHAMPION_ORIGINAL_OWNER_V1' THEN CASE decision#>>'{source,direction}' WHEN 'DOWN' THEN 'NO' WHEN 'UP' THEN 'YES' END
       END
    END) IS TRUE proposed
 FROM sample
)
SELECT count(*) cases,
 count(*) FILTER (WHERE proposed IS DISTINCT FROM ((
   (m IS NULL OR (m IN ('CHAMPION_ORIGINAL_OWNER_V1','CHAMPION_REVERSED_OWNER_V1') AND issue='none'))
   AND contract=expected_side) IS TRUE)) mismatches,
 count(*) FILTER (WHERE m IS NULL AND incumbent<>proposed) legacy_changes,
 count(*) FILTER (WHERE m='CHAMPION_REVERSED_OWNER_V1' AND issue='none' AND proposed AND NOT incumbent) opposite_refused_by_old_guard,
 count(*) FILTER (WHERE m IS NOT NULL AND issue<>'none' AND proposed) invalid_accepts
FROM results;
