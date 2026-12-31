"""Optional print-volume stress. A trade at a price cannot establish queue access."""
import argparse
from decimal import Decimal
import json
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'strike-v4'))
from archive import Public, epoch


def volumes(api, cut, signal):
    ticker, ms, side, px = [signal[k] for k in ('ticker','entryTime','side','px')]
    start = ms//1000
    path = '/historical/trades' if start < cut else '/markets/trades'
    volume, total = [Decimal(0)]*5, [Decimal(0)]*5
    cursor = ''
    seen = set()
    cursors = set()
    while True:
        if cursor in cursors:
            raise ValueError('repeated print cursor')
        cursors.add(cursor)
        data, _ = api.get(path, ticker=ticker, min_ts=start, max_ts=start+6,
                          limit=1000, **({'cursor':cursor} if cursor else {}))
        for trade in data['trades']:
            if trade['ticker'] != ticker:
                raise ValueError('wrong market')
            offset = epoch(trade['created_time'])-start
            if offset not in range(1,6) or trade['trade_id'] in seen:
                continue
            seen.add(trade['trade_id'])
            price = Decimal(trade[side.lower()+'_price_dollars'])*1000000
            amount = Decimal(trade['count_fp'])
            if not (0 < amount and 0 < price < 1000000):
                raise ValueError('bad print')
            total[offset-1] += amount
            if price <= px:
                volume[offset-1] += amount
        cursor = data.get('cursor')
        if not cursor:
            return [ticker,ms,side,px,list(map(float,volume)),list(map(float,total)),False]
        if not data['trades']:
            raise ValueError('unbounded print page')


def check(report, cache):
    signals = json.loads(report.read_text())['reversals']
    prior = {}
    if cache.exists():
        for row in cache.read_text().splitlines():
            record = json.loads(row)
            if not record[-1]:
                prior[tuple(record[:4])] = record[4]
    api = Public(rate=4)
    cut = epoch(api.get('/historical/cutoff')[0]['trades_created_ts'])
    for signal in signals:
        key = tuple(signal[k] for k in ('ticker','entryTime','side','px'))
        if key not in prior:
            row = volumes(api,cut,signal)
            prior[key] = row[4]
            with cache.open('a',encoding='utf8') as f:
                print(json.dumps(row),file=f)
        signal['volumes'] = prior[key]
    for sample in [signals, [t for t in signals if t['day'] >= '2026-11-01']]:
        for i in range(5):
            hits = [t for t in sample if t['volumes'][i] >= t['size']]
            print(len(sample),i+1,len(hits),sum(t['pnl']>0 for t in hits),sum(t['pnl'] for t in hits)/1e6)


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('report',type=Path)
    parser.add_argument('cache',type=Path)
    args=parser.parse_args()
    check(args.report,args.cache)
