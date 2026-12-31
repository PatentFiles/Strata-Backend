"""Normalize settled KXBTC15M candles. A proxy price is never a settlement label."""
import argparse
from collections import Counter, defaultdict
from decimal import Decimal
import json
import math
import re
from pathlib import Path
import sqlite3
import zlib


def read_only(path):
    return sqlite3.connect(Path(path).resolve().as_uri() + "?mode=ro", uri=True)


def unpack(blob):
    return json.loads(zlib.decompress(blob), parse_float=Decimal)


def number(raw):
    s = str(raw)
    if not re.fullmatch(r"(?:[0-9]+|[0-9]{1,3}(?:,[0-9]{3})+)(?:[.][0-9]+)?", s):
        raise ValueError("invalid decimal term")
    return Decimal(s.replace(",", ""))


def quote(row, field):
    """Both historical decimal-dollar and current fixed point schemas."""
    try:
        def price(side):
            obj = row[side]
            value = Decimal(str(obj.get(field + "_dollars", obj.get(field)))) * 1000000
            if not value.is_finite() or value != int(value):
                raise ValueError("precision")
            return int(value)
        bid, ask = price("yes_bid"), price("yes_ask")
        if 0 < bid < ask < 1000000:
            return [ask, 1000000 - bid]
    except (ArithmeticError, KeyError, TypeError, ValueError):
        pass
    return None


def context(bars, start, end):
    """BTC-USD displacement since the pre-open minute. Only completed bars.
    Gaussian average-price approximation. Minute returns cannot recover ticks.
    """
    if not (start < end < start + 900 and (end - start) % 60 == 0):
        return None
    try:
        baseline = sum(bars[start - 60][:3]) / 3
        prices = [bars[t][2] for t in range(end - 13 * 60, end, 60)]
    except KeyError:
        return None
    moves = [b - a for a, b in zip(prices, prices[1:])]
    rms = math.sqrt(sum(m*m for m in moves) / len(moves))
    if not math.isfinite(rms) or rms <= 0:
        return None
    # Brownian variance of the mean over the last minute, with time in minutes.
    std = rms * math.sqrt((start + 900 - end) / 60 - 2/3)
    distance = prices[-1] - baseline + .005
    def p(d, sigma=std):
        return .5 * math.erfc(-d / (sigma * math.sqrt(2)))
    fair = p(distance)
    stress = max(1.25, abs(moves[-1]) / rms)
    uncertainty = min(1., .05 + max(abs(p(distance, std * factor) - fair)
                                    for factor in (stress, 1/stress)))
    # Sensitivity scenarios proportional to the last minute's net change.
    # These are not reconstructed one-second or 15-second observations.
    return [round(n, 8) for n in (fair, uncertainty, distance,
            fair-p(distance-moves[-1]/60), p(distance+moves[-1]/4)-fair)]


def real_frames(rows, start):
    frames = []
    for row in sorted(rows, key=lambda r: r[1]):
        _, ms, p, u, btc, target, y, n, yd, nd, yp, np = row
        if not (start*1000 <= ms < (start+900)*1000 and 0 < y < 1000000 and
                0 < n < 1000000 and y+n > 1000000 and 0 <= p <= 1 and 0 <= u <= 1):
            continue
        delta = btc - target
        prev = frames[-1] if frames and 10000 <= ms - frames[-1][0] <= 20000 else None
        last = ((yp - np) / 1e6 if yp is not None and np is not None else
                (p - prev[3][0])/15 if prev else 0)
        change = p - prev[3][0] if prev else 0
        frames.append([ms, [y,n], None, [p,u,delta,last,change], None, [yd,nd]])
    return frames


def prepare(db, btc, observations, out):
    counts = Counter()
    known = defaultdict(list)
    for r in observations:
        known[r[0]].append(r)
    spot = {t: (lo, hi, cl) for t, lo, hi, cl in btc.execute('select t,lo,hi,cl from bars')
            if t % 60 == 0 and 0 < lo <= cl <= hi and math.isfinite(hi)}
    counts["spotBars"] = len(spot)
    counts["archiveBars"] = db.execute('select count(*) from candles').fetchone()[0]
    q = """select t, opened, closed, result, raw from markets
           where result in ('yes','no') order by opened,t"""
    seen = set()
    for ticker, a, b, result, raw in db.execute(q):
        counts["settled"] += 1
        m = unpack(raw)
        if (not ticker.startswith("KXBTC15M-") or m.get("ticker") != ticker or
                b-a != 900 or b % 900 or m.get('status') != 'finalized' or
                m.get('result') != result or m.get("strike_type") != "greater_or_equal" or
                "BRTI" not in m.get('rules_primary','')):
            counts["otherTerms"] += 1
            continue
        if a in seen:
            raise ValueError("duplicate window: " + ticker)
        seen.add(a)
        # Official result is authoritative. Missing numeric metadata is flagged
        # separately and is never used to infer a target, a price or an outcome.
        verified = bool(m.get('floor_strike') and m.get('expiration_value'))
        if verified:
            if (number(m['expiration_value']) >= number(m['floor_strike'])) != (result == 'yes'):
                counts['inconsistent'] += 1
                continue
        else:
            counts['numericMetadataMissing'] += 1
        rows = {t:unpack(v) for t,v in db.execute(
            "select ending,raw from candles where t=? order by ending", (ticker,))}
        frames = []
        for t, v in rows.items():
            if t != v['end_period_ts'] or t % 60 or not a < t <= b:
                raise ValueError('misaligned bar')
            # A candle close makes a decision. Only the *following* open
            # can confirm its limit. The last minute close is never a signal.
            if t == b:
                continue
            after = quote(rows.get(t+60, {}),'open')
            prices = quote(v, 'close')
            value = context(spot, a, t)
            volume = float(v.get('volume_fp',v.get('volume')) or 0)
            if value and prices and volume > 0 and math.isfinite(volume):
                frames.append([t*1000,prices,after,value,volume,None])
        if len(rows)!=15:
            counts["shortBars"] += 1
        if frames:
            counts['priced'] += 1
        else:
            counts['noPrice'] += 1
        logged = real_frames(known.get(ticker, []), a)
        if logged:
            counts['observedMarkets'] += 1
            counts['observations'] += len(logged)
        out.write(json.dumps([ticker,a,int(result=='yes'),verified,frames,logged],
                             allow_nan=False,separators=(',',':')) + '\n')
    return counts


if __name__ == '__main__':
    p = argparse.ArgumentParser()
    p.add_argument('archive')
    p.add_argument('context')
    p.add_argument('output')
    p.add_argument('--observations')
    args = p.parse_args()
    marks = json.loads(Path(args.observations).read_text()) if args.observations else []
    with open(args.output, 'x', encoding='utf8') as f:
        summary = prepare(read_only(args.archive), read_only(args.context), marks, f)
    print(json.dumps(summary, sort_keys=True))
