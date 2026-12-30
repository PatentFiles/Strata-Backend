-- Read-only timing screen on recorded STRIKE prices. Adjacent checks may
-- overlap and include open positions. This cannot establish fills, P&L,
-- full runtime eligibility or whether a faster read would have helped.
WITH actual AS (
  SELECT execution_account_id, id, observed_at, market_ticker AS ticker, strategy_version AS v,
         (facts->>'remainingMs')::integer AS remaining,
         (facts->>'yesProbability')::double precision AS p,
         (facts->>'modelUncertainty')::double precision AS uncertainty,
         (facts->>'executableYesPriceMicros')::integer AS yes_ask,
         (facts->>'executableNoPriceMicros')::integer AS no_ask
  FROM private.strata_live_decision_log_v1
  WHERE observed_at >= '2026-12-22 00:00+00' AND observed_at < '2026-12-30 13:32+00'
    AND strategy_version LIKE '4.%' AND stage = 'OBSERVATION'
    AND facts->>'strategyId' = 'strike-quantitative-v4' AND facts->>'yesProbability' IS NOT NULL
), priced AS (
  SELECT *, CASE WHEN p >= 0.5 THEN yes_ask ELSE no_ask END AS px,
         p >= 0.5 AS side, greatest(p, 1-p) AS pr
  FROM actual WHERE remaining > 5000 AND remaining < 900000
    AND yes_ask > 0 AND no_ask > 0 AND yes_ask + no_ask > 1000000
), edge AS (
  SELECT *, floor((pr - uncertainty * 0.25)*1e6) - px
    - ceil(0.07*px*(1-px/1e6)/100)*100 - 4500 - 11112 AS margin
  FROM priced
), adjacent AS (
  SELECT *, lead(margin) OVER w AS next_margin, lead(px) OVER w AS next_px,
         lead(pr) OVER w AS next_probability, lead(side) OVER w AS next_side,
         extract(epoch FROM (lead(observed_at) OVER w - observed_at)) AS elapsed
  FROM edge WINDOW w AS (PARTITION BY execution_account_id, v, ticker ORDER BY observed_at, id)
), flags AS (
  SELECT *,
         pr >= 0.67 AND margin BETWEEN -20000 AND -10001 AND px <= 800000 AS extra_price,
         pr >= 0.65 AND pr < 0.67 AND margin >= 0 AND px <= 800000 AS near_probability,
         next_probability >= 0.67 AND side = next_side AND next_margin >= 0
           AND elapsed > 0 AND elapsed <= 4 AS clears_next
  FROM adjacent
)
SELECT CASE WHEN v='4.3.0' THEN '4.3' ELSE 'prior' END AS release_group,
       CASE WHEN extra_price THEN 'price' ELSE 'probability' END AS band,
       count(*) AS observations, count(DISTINCT ticker) AS markets,
       count(*) FILTER (WHERE clears_next) AS cleared,
       count(DISTINCT ticker) FILTER (WHERE clears_next) AS cleared_markets,
       count(*) FILTER (WHERE clears_next AND next_px < px) AS cheaper
FROM flags WHERE extra_price OR near_probability GROUP BY 1,2 ORDER BY 1,2;
