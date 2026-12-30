"""Read-only KXBTC15M quote diagnostics. No simulated fills, model fitting or orders."""
import argparse
import collections
import datetime as dt
from decimal import Decimal, InvalidOperation
import json
import math
from pathlib import Path
import sqlite3
import zlib

ONE = 1_000_000
UTC = dt.timezone.utc
VALIDATE = int(dt.datetime(2026, 8, 1, tzinfo=UTC).timestamp())
HOLDOUT = int(dt.datetime(2026, 11, 1, tzinfo=UTC).timestamp())


def unpack(blob):
    return json.loads(zlib.decompress(blob), parse_float=Decimal)


def number(value):
    return Decimal(str(value).replace(",", ""))


def partition(opened):
    return "train" if opened < VALIDATE else "validation" if opened < HOLDOUT else "holdout"


def quote(candle, timestamp):
    """Require dollar units and the exact completed minute. Never forward fill."""
    if candle.get("end_period_ts") != timestamp:
        return None
    try:
        # The historical endpoint stores fixed-point dollar strings under
        # close. The recent endpoint calls the same units close_dollars.
        def price(side):
            if "close_dollars" in side:
                return number(side["close_dollars"]) * ONE
            raw = side["close"]
            if not isinstance(raw, str) or "." not in raw:
                raise InvalidOperation("ambiguous legacy price")
            return number(raw) * ONE
        bid, ask = (price(candle[k]) for k in ("yes_bid", "yes_ask"))
        if 0 < bid < ask < ONE and bid == int(bid) and ask == int(ask):
            return int(bid), int(ask)
    except (KeyError, InvalidOperation, TypeError):
        return None
    return None


def cost(ask):
    # One whole contract at the quote. Direct precision taker fee rounded up
    # to $0.0001, plus the production 4500 micros friction scenario.
    return ask + ((7 * ask * (ONE - ask) + 10**10 - 1) // 10**10) * 100 + 4500


def classify(pair):
    bid, ask = pair
    yes = bid + ask >= ONE
    return yes, ask if yes else ONE - bid


def summarize(rows):
    """Cluster residuals by UTC day. Future quote availability never filters a result."""
    n = len(rows)
    if not n:
        return {"n": 0}
    wins = sum(r[1] for r in rows)
    total = sum(r[2] for r in rows)
    net = (wins * ONE - total) / n
    blocks = collections.Counter()
    moves = []
    for day, win, debit, move in rows:
        blocks[day] += win * ONE - debit - net
        if move is not None:
            moves.append(move)
    days = len(blocks)
    se = math.sqrt(days / (days - 1) * sum(r*r for r in blocks.values())) / n if days > 1 else None
    return dict(n=n, days=days, winPct=round(wins * 100/n, 3), costCents=round(total/n/10000, 3),
                differenceCents=round(net/10000, 3), dayClusterSE=round(se/10000, 3) if se is not None else None,
                nextQuotes=len(moves), cheaperByCent=sum(m <= -10000 for m in moves),
                dearerByCent=sum(m >= 10000 for m in moves))


def analyze(db, context=None):
    counts = collections.Counter()
    markets = {}
    samples = collections.defaultdict(list)
    for ticker, opened, closed, result, raw in db.execute(
            "SELECT t,opened,closed,result,raw FROM markets WHERE result IN ('yes','no') ORDER BY opened"):
        m = unpack(raw)
        counts["settled"] += 1
        if (not ticker.startswith("KXBTC15M-") or closed - opened != 900 or closed % 900 or
                m.get("status") != "finalized" or m.get("strike_type") != "greater_or_equal" or
                "BRTI" not in m.get("rules_primary", "")):
            counts["terms"] += 1
            continue
        if not m.get("floor_strike") or not m.get("expiration_value"):
            counts["incomplete"] += 1
            continue
        if (number(m["expiration_value"]) >= number(m["floor_strike"])) != (result == "yes"):
            counts["label"] += 1
            continue
        counts[partition(opened)] += 1
        markets[ticker] = opened, result == "yes", {}
    for ticker, end, raw in db.execute("SELECT t,ending,raw FROM candles"):
        counts["bars"] += 1
        if ticker in markets:
            opened, _, quotes = markets[ticker]
            elapsed = end - opened
            if elapsed in (300, 360, 600, 660, 780, 840):
                quotes[elapsed] = quote(unpack(raw), end)
    for opened, outcome, quotes in markets.values():
        for sec in (300, 600, 780):
            if not quotes.get(sec):
                continue
            yes, ask = classify(quotes[sec])
            # Subsequent ask is a separate movement statistic, always on the
            # original side even when the favorite flips. Never select by it.
            nxt = quotes.get(sec + 60)
            move = (nxt[1] if yes else ONE - nxt[0]) - ask if nxt else None
            row = opened // 86400, yes == outcome, cost(ask), move
            key = f"{partition(opened)}-{sec//60}min"
            samples[key + "-all"].append(row)
            # Price-only screen. Do not convert quoted size to assumed fills.
            if ask <= 800000:
                samples[key + "-through80"].append(row)
            if 850000 <= ask < 950000:
                samples[key + "-85to95"].append(row)
            if 670000 <= ask < 950000:
                samples[key + "-67to95"].append(row)
                if context is not None and sec == 600:
                    # Timestamp is the OPEN of the completed five-minute spot bar.
                    bar = context.execute("SELECT op,cl FROM bars WHERE t=?", (opened + 300,)).fetchone()
                    if bar:
                        group = "aligned" if (bar[1] >= bar[0]) == yes else "opposed"
                        samples[key + "-" + group].append(row)
    return {"counts": counts, "quotes": {k: summarize(v) for k, v in samples.items()}}


def readonly(path):
    return sqlite3.connect(Path(path).resolve().as_uri() + "?mode=ro", uri=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("archive")
    parser.add_argument("--context", help="Optional five-minute BTC-USD SQLite bars(t,op,cl) in UTC seconds")
    args = parser.parse_args()
    print(json.dumps(analyze(readonly(args.archive), readonly(args.context) if args.context else None),
                     sort_keys=True, indent=2))
