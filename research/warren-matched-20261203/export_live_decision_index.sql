-- Read only. Run out of band; do not include in the worker/order path.
-- Required psql values: account_id, from_utc, to_utc, release_sha.
-- Output contains market observations, not secrets, account credentials, or balances.
-- An empty output does not certify completeness; check signed single-build coverage.
with bounds as (
 select :'account_id'::text account_id, :'from_utc'::timestamptz lo,
        :'to_utc'::timestamptz hi, :'release_sha'::text release_sha
), decision as (
 select d.market_ticker, d.observed_at, d.recorded_at, d.stage, d.signal,
        d.direction, d.outcome, d.reason_code, d.direct_source_id,
        jsonb_build_object(
          'btcSpot',(d.facts::jsonb)->'btcPrice','target',(d.facts::jsonb)->'target',
          'providerAgeMs',(d.facts::jsonb)->'btcProviderAgeMs',
          'receiveAgeMs',(d.facts::jsonb)->'btcReceiveAgeMs',
          'entryOffer',(d.facts::jsonb)->'entryOffer') evidence
 from private.strata_live_decision_log_v1 d cross join bounds b
 where d.execution_account_id=b.account_id and d.release_commit_sha=b.release_sha
   and b.hi>b.lo and b.hi-b.lo<=interval '2 hours'
   and d.observed_at>=b.lo and d.observed_at<b.hi
   and d.market_ticker like 'KXBTC15M-%'
   and d.stage in ('OBSERVATION','DISPATCH')
 order by d.observed_at,d.id limit 10001
)
select row_to_json(decision)::text from decision;
-- No depth or fee authority is inferred here. Join eligibility only after
-- verifying both fee modes, publisher and receipt clocks, and book continuity.
