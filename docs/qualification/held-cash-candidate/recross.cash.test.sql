-- Pure PostgreSQL SELECT. Expected cases = passed = 80.
WITH samples AS (select x,bad from unnest(array[500,1500,2000,2500,3000,3333,4500,2500000]) x
  CROSS JOIN unnest(array['none','short','capital','entry','preset','receipt','source','stale','one-micro-over','fee']) bad),
  checks as (select x,bad,(
    p.entry_limit_source='DIRECT_CHAMPION_IOC_V2:SCOUT=520000:CONFIRM=530000:NATIVE_ZERO=1'
     AND p.strategy_parameter_set_id='v13-champion-2-c52-confirm53'
     AND p.max_entry_stake_cents BETWEEN 500 AND 2500000
     AND p.capital_limit_cents=p.max_entry_stake_cents AND p.max_entry_all_in_cents=p.max_entry_stake_cents
     AND p.max_daily_loss_cents=p.capital_limit_cents AND p.max_total_loss_cents=p.capital_limit_cents
     AND stake.configured_stake_cents=p.max_entry_stake_cents AND stake.risk_capital_cents=p.capital_limit_cents
     AND stake.risk_preset_id='strata-cash-all-in-no-loss-v1' AND stake.risk_preset_revision=1
     AND stake.revision>=1 AND cr.evidence @> jsonb_build_object(
       'entryCents',p.max_entry_stake_cents,'capitalCents',p.capital_limit_cents,
       'presetId',stake.risk_preset_id,'presetRevision',1,'stakeRevision',stake.revision,
       'hold','HOLD_TO_SETTLEMENT_V1','feeDigest',a.fee_artifact_digest,
       'stakeConsent','APPROVE_HELD_CHAMPION_CASH_ALL_IN_V1')
    AND a.cash_micros>=p.max_entry_stake_cents::bigint*10000
    AND c->'approvedCashCents'=to_jsonb(p.max_entry_stake_cents)
    AND candidate.reserved_micros BETWEEN 1 AND
      CASE WHEN NOT (c?'approvedCashCents') THEN 15000000::bigint
       WHEN jsonb_typeof(c->'approvedCashCents')='number'
        AND candidate.decision->'configuredStakeCents'=c->'approvedCashCents'
        AND candidate.decision->>'riskPresetId'='strata-cash-all-in-no-loss-v1'
       THEN (c->>'approvedCashCents')::bigint*10000 END
  ) IS TRUE valid
  from samples CROSS JOIN LATERAL (select x max_entry_stake_cents,x max_entry_all_in_cents,x capital_limit_cents,
   x max_daily_loss_cents,x max_total_loss_cents,'DIRECT_CHAMPION_IOC_V2:SCOUT=520000:CONFIRM=530000:NATIVE_ZERO=1'::text entry_limit_source,
   'v13-champion-2-c52-confirm53'::text strategy_parameter_set_id) p
  CROSS JOIN LATERAL (select x::bigint*10000-(bad='short')::int cash_micros,'fee'::text fee_artifact_digest) a
  CROSS JOIN LATERAL (select x+(bad='entry')::int configured_stake_cents, x+(bad='capital')::int risk_capital_cents,
    case when bad='preset' then 'other' else 'strata-cash-all-in-no-loss-v1' end risk_preset_id, 1 risk_preset_revision,7+(bad='stale')::int as revision) stake
  CROSS JOIN LATERAL (select jsonb_build_object('entryCents',x+(bad='receipt')::int,'capitalCents',x,
    'presetId','strata-cash-all-in-no-loss-v1','presetRevision',1,'stakeRevision',7,'hold','HOLD_TO_SETTLEMENT_V1',
    'feeDigest',case when bad='fee' then 'different' else 'fee' end,
    'stakeConsent','APPROVE_HELD_CHAMPION_CASH_ALL_IN_V1') evidence) cr
  CROSS JOIN LATERAL (select jsonb_build_object('approvedCashCents',x+(bad='source')::int) c) cls
  CROSS JOIN LATERAL (select jsonb_build_object('configuredStakeCents',x,'riskPresetId','strata-cash-all-in-no-loss-v1') decision,
    x::bigint*10000+(bad='one-micro-over')::int reserved_micros) candidate)
 SELECT count(*) cases,count(*) filter(where valid=(bad='none')) passed from checks;
