"""Public KXBTC15M research store. Python 3.11+, requests. No exchange credentials.
One process per collection lane. Page commits are atomic with their cursor.
Store raw fixed-point strings, including sub-second timestamps, without float casts.
"""
import argparse
import datetime as dt
import hashlib
import json
import random
import re
import shutil
import sqlite3
import time
import zlib
from decimal import Decimal
from pathlib import Path


BASE = 'https://external-api-read.kalshi.com/trade-api/v2'
SERIES = 'KXBTC15M'
CHECK = re.compile(r'KXBTC15M-[0-9A-Z-]+')
def stamp():
    return dt.datetime.now(dt.timezone.utc).isoformat()

def epoch(t):
    v = dt.datetime.fromisoformat(t)
    if v.tzinfo is None:
        raise ValueError('missing offset')
    return int(v.timestamp())

def pack(x):
    return zlib.compress(json.dumps(x, separators=(',', ':'), sort_keys=True).encode(), 4)

def unpack(x):
    return json.loads(zlib.decompress(x))

class Public:
    def __init__(self, rate=4):
        import requests
        self.http = requests.Session()
        self.http.trust_env = False  # no netrc credentials
        self.rate = rate
        self.last = 0

    def get(self, path, **params):
        import requests
        for attempt in range(6):
            time.sleep(max(0, self.last + 1 / self.rate - time.monotonic()))
            self.last = time.monotonic()
            retry = 0
            try:
                r = self.http.get(BASE + path, params=params, timeout=(5, 25), allow_redirects=False)
                if r.status_code == 200:
                    data = json.loads(r.content, parse_float=str)
                    if not isinstance(data, dict):
                        raise ValueError('unexpected response')
                    return data, (stamp(), r.url, hashlib.sha256(r.content).hexdigest())
                if r.status_code not in (408, 429, 500, 502, 503, 504):
                    raise ValueError(f'{path}: HTTP {r.status_code}')
                retry = int(r.headers.get('Retry-After') or 0)
            except (requests.ConnectionError, requests.Timeout, requests.exceptions.ChunkedEncodingError):
                pass
            if retry > 90 or attempt == 5:
                raise RuntimeError('read budget exhausted: ' + path)
            time.sleep(max(retry, 2**attempt + random.random()))

def db_at(folder):
    folder = Path(folder)
    folder.mkdir(exist_ok=True, parents=True)
    db = sqlite3.connect(folder / 'archive.sqlite', timeout=20)
    db.execute('pragma journal_mode=WAL')
    db.executescript("""
    create table if not exists pages(id integer primary key, fetched text, url text, sha256 text, n integer);
    create table if not exists metadata(path text, page integer primary key, raw blob);
    create table if not exists markets(t text primary key, opened integer, closed integer, settled integer,
      result text, tier text, page integer, raw blob);
    create table if not exists candles(t text, ending integer, page integer, raw blob, primary key(t,ending)) without rowid;
    create table if not exists progress(job text primary key,cursor text,finished integer);
    create table if not exists seen(job text, token text, primary key(job,token)) without rowid;
    create table if not exists prints(id blob primary key, t text, page integer, raw blob) without rowid;
    create table if not exists gaps(t text, kind text, detail text, primary key(t,kind));
    create table if not exists books(t text, page integer primary key, requested text, raw blob);
    """)
    return db

def page(db, info, n):
    return db.execute('insert into pages(fetched,url,sha256,n) values(?,?,?,?)', (*info, n)).lastrowid

def meta(db, api, path, **params):
    data, info = api.get(path, **params)
    with db:
        db.execute('insert into metadata values(?,?,?)', (path, page(db, info, 1), pack(data)))
    return data

def paginate(db, api, path, params, job, key, save, refresh=False, before_read=None):
    mark = db.execute('select cursor,finished from progress where job=?', (job,)).fetchone()
    if mark and mark[1]:
        if not refresh:
            return
        with db:
            db.execute('delete from seen where job=?', (job,))
            db.execute('delete from progress where job=?', (job,))
        mark = None
    cursor = mark[0] if mark else ''
    while True:
        if before_read:
            before_read()
        data, info = api.get(path, **params, limit=1000, cursor=cursor or None)
        rows, nxt = data[key], data['cursor']
        if not isinstance(rows, list) or not isinstance(nxt, str) or (nxt and not rows):
            raise ValueError('invalid page')
        with db:
            if nxt:
                db.execute('insert into seen values(?,?)', (job, nxt))
            pid = page(db, info, len(rows))
            save(rows, pid)
            db.execute('insert or replace into progress values(?,?,?)', (job, nxt, int(not nxt)))
        if not nxt:
            return
        cursor = nxt

def inventory(db, api):
    cut = meta(db, api, '/historical/cutoff')
    for field in ('market_settled_ts', 'trades_created_ts'):
        epoch(cut[field])
    meta(db, api, '/series/' + SERIES)
    meta(db, api, '/series/fee_changes', series_ticker=SERIES)
    for tier in ('historical', 'recent'):
        def save(rows, pid):
            for m in rows:
                t = m['ticker']
                start, end = epoch(m['open_time']), epoch(m['close_time'])
                if not CHECK.fullmatch(t) or not m['event_ticker'].startswith(SERIES+'-') or end <= start:
                    raise ValueError('invalid market')
                ts = m.get('settlement_ts')
                result = m.get('result') if m['status']=='finalized' else None
                old = db.execute('select result from markets where t=?', (t,)).fetchone()
                if old and old[0] in ('yes','no') and old[0] != result:
                    raise ValueError('final outcome changed: '+t)
                db.execute('insert or replace into markets values(?,?,?,?,?,?,?,?)',
                           (t, start, end, epoch(ts) if ts else None, result, tier, pid, pack(m)))
        path = '/historical/markets' if tier=='historical' else '/markets'
        paginate(db, api, path, {'series_ticker':SERIES}, path, 'markets', save, True)
        print(stamp(), tier, db.execute('select count(*),min(opened),max(closed) from markets where tier=?',(tier,)).fetchone(), flush=True)
    return cut

def pending(db):
    return db.execute("""select t,opened,closed,tier from markets m where result in ('yes','no')
      and (select count(*) from candles c where c.t=m.t)<(closed-opened)/60
      order by closed desc""").fetchall()

def persist_candles(db, rows, data, info):
    by_id = {r['market_ticker']: r['candlesticks'] for r in data['markets']}
    if set(by_id) - {r[0] for r in rows} or len(by_id)!=len(data['markets']):
        raise ValueError('unexpected ticker')
    with db:
        pid = page(db,info,sum(len(v) for v in by_id.values()))
        for t, start, end, tier in rows:
            items = by_id.get(t, [])
            valid = set()
            for c in items:
                ts = c['end_period_ts']
                if not start < ts <= end:
                    continue  # batch can include a post-close or pre-open bucket
                if type(ts) is not int or ts in valid or ts%60 or not {'yes_bid','yes_ask','price'} <= c.keys():
                    raise ValueError('invalid candle')
                valid.add(ts)
                db.execute('insert or replace into candles values(?,?,?,?)',(t,ts,pid,pack(c)))
            if len(valid)*60 != end-start:
                db.execute('insert or replace into gaps values(?,?,?)',(t,'candles',str(len(valid))))
            else:
                db.execute('delete from gaps where t=? and kind=?',(t,'candles'))

def candles(db, api, recent_only=False):
    waiting = [r for r in pending(db) if not recent_only or r[3]=="recent"]
    def single(row):
        t,a,b,tier = row
        path = '/historical' if tier=='historical' else '/series/'+SERIES
        try:
            data,info = api.get(path+'/markets/'+t+'/candlesticks', start_ts=a,end_ts=b,period_interval=1)
        except ValueError as exc:
            if not str(exc).endswith(': HTTP 404'):
                raise
            # The cutoff can move during a long backfill. Keep this row
            # incomplete for the next inventory pass, without inventing OHLC.
            with db:
                db.execute('insert or replace into gaps values(?,?,?)',(t,'candles',str(exc)))
            return
        if data['ticker']!=t:
            raise ValueError('candle ticker mismatch')
        persist_candles(db,[row],{'markets':[{'market_ticker':t,'candlesticks':data['candlesticks']}]},info)
    i = 0
    while i < len(waiting):
        group = waiting[i:i+24]
        while len(group)>1 and (group[0][2]-group[-1][1])*len(group)>600000:
            group.pop()
        if len(group)==1:
            single(group[0])
        else:
            data,info = api.get('/markets/candlesticks', market_tickers=','.join(r[0] for r in group),
                start_ts=group[-1][1],end_ts=group[0][2],period_interval=1)
            persist_candles(db,group,data,info)
            for row in group:
                if db.execute("select 1 from gaps where t=? and kind='candles'",(row[0],)).fetchone():
                    single(row)
        i += len(group)
        if i%240<24 or i==len(waiting):
            print(stamp(), 'checked',i,'of',len(waiting),flush=True)

def trades(db, api, cut, folder, max_pages=None):
    """Walk newest to oldest, also sampling the oldest market first.
    Each ID is globally unique. Changes of tier after interruption restart the
    new tier at page one. Never assume the trades cutoff equals settlement.
    """
    boundary = epoch(cut['trades_created_ts'])
    markets = db.execute("""select t,opened,closed from markets where result in ('yes','no')
                           order by closed desc""").fetchall()
    # Cover both eras, oldest and most recent contracts, before the long tail.
    first = [markets[i] for i in (0,-1)] if markets else []
    first += [m for m in markets if m[2]<=boundary][:1]
    priority = priority_markets(folder)
    first += [m for m in markets if m[0] in priority]
    used = 0
    for t,a,b in dict.fromkeys(first+markets):
        for path in (['/historical/trades'] if b<boundary else
                     ['/markets/trades'] if a>=boundary else ['/historical/trades','/markets/trades']):
            def check_capacity():
                if (max_pages is not None and used>=max_pages) or shutil.disk_usage(folder).free < 10*1024**3:
                    raise StopIteration
            def save(rows, pid):
                nonlocal used
                for r in rows:
                    price = Decimal(r['yes_price_dollars'])
                    qty = Decimal(r['count_fp'])
                    if (not r['trade_id'] or r['ticker']!=t or not 0<=price<=1 or
                            price+Decimal(r['no_price_dollars'])!=1 or not qty.is_finite() or qty<=0):
                        raise ValueError('trade schema')
                    if not a <= epoch(r['created_time']) <= b:
                        raise ValueError('trade outside market window')
                    row = (r['trade_id'], t, pid, pack(r))
                    inserted = db.execute('insert or ignore into prints values(?,?,?,?)',row).rowcount
                    if not inserted:
                        old = db.execute('select raw from prints where id=?',(r['trade_id'],)).fetchone()
                        if any(unpack(old[0])[k]!=r[k] for k in
                               ('ticker','created_time','count_fp','yes_price_dollars','no_price_dollars')):
                            raise ValueError('conflicting trade ID')
                used += 1
                if used%100==0:
                    print(stamp(),used,t,flush=True)
            try:
                paginate(db,api,path,{'ticker':t},path+'/'+t,'trades',save,before_read=check_capacity)
            except StopIteration:
                print('Checkpointed at local page or free-space limit',used)
                return

def priority_markets(folder):
    f = Path(folder)/'priority.txt'
    return set(f.read_text(encoding='utf-8-sig').splitlines()) if f.exists() else set()

def books(db, api, count):
    """Independent public REST snapshots. Receipt clock is not a venue sequence."""
    for _ in range(count):
        data, info = api.get('/markets',series_ticker=SERIES,status='open',limit=20)
        for m in data['markets']:
            t = m['ticker']
            if not CHECK.fullmatch(t) or m['status']!='active':
                continue
            started = stamp()
            book, evidence = api.get('/markets/'+t+'/orderbook',depth=0)
            levels = book['orderbook_fp']
            for k in ('yes_dollars','no_dollars'):
                if not isinstance(levels[k], list):
                    raise ValueError('invalid book')
                for px,size in levels[k]:
                    if not 0<=Decimal(px)<=1 or not Decimal(size).is_finite() or not 0<Decimal(size):
                        raise ValueError('invalid depth')
            with db:
                db.execute('insert into books values(?,?,?,?)',(t,page(db,evidence,1),started,pack(book)))
        if _+1<count:
            time.sleep(5)

if __name__=='__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('folder',type=Path)
    parser.add_argument('job',choices=['inventory','candles','trades','books','all'])
    parser.add_argument('--max-pages',type=int)
    parser.add_argument('--samples',type=int,default=1)
    parser.add_argument('--recent-only',action='store_true',help='restrict the candles lane to recent inventory')
    args = parser.parse_args()
    if args.max_pages is not None and args.max_pages < 1:
        parser.error('--max-pages must be positive')
    db = db_at(args.folder)
    api = Public(2 if args.job in ('trades','books') else 4)
    if args.job=='books':
        books(db,api,args.samples)
    else:
        cut = inventory(db,api) if args.job in ('all','inventory') else meta(db,api,'/historical/cutoff')
        if args.job in ('all','candles'):
            candles(db,api,args.recent_only)
        if args.job in ('all','trades'):
            trades(db,api,cut,args.folder,args.max_pages)
