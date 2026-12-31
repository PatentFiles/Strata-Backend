"""Build a separate public BTC-USD context cache. No private endpoints or keys."""
import argparse
import hashlib
from pathlib import Path
import sqlite3
import time

from bars import read_only


def collect(archive, output):
    import requests
    start, end = read_only(archive).execute(
        "select min(opened),max(closed) from markets where result in ('yes','no')"
    ).fetchone()
    if not start or not end:
        raise ValueError('settled inventory required')
    db = sqlite3.connect(output)
    db.execute('create table if not exists bars(t integer primary key, lo real,hi real,op real,cl real,vol real,src text)')
    db.execute('create table if not exists pages(ts integer primary key,url text,sha text)')
    with requests.Session() as http:
        http.trust_env = False
        step = 295 * 60
        for a in range(start - 3600, end, step):
            b = min(a + step, end)
            url = 'https://api.exchange.coinbase.com/products/BTC-USD/candles'
            req = requests.Request('GET', url, params={'start':a, 'end':b, 'granularity':60}).prepare()
            if db.execute('select 1 from pages where ts=? and url=?', (a,req.url)).fetchone():
                continue
            for attempt in range(5):
                time.sleep(.25)
                try:
                    response = http.send(req, timeout=20, allow_redirects=False)
                    if response.status_code == 200:
                        break
                    if response.status_code != 429 and response.status_code < 500:
                        raise ValueError('unavailable: ' + str(response.status_code))
                except requests.RequestException:
                    if attempt == 4:
                        raise
                time.sleep(2 ** attempt)
            else:
                raise ValueError('context unavailable')
            digest = hashlib.sha256(response.content).hexdigest()
            rows = [z+[digest] for z in response.json()
                    if a <= z[0] < b and z[0] % 60 == 0 and
                    0 < z[1] <= z[4] <= z[2] and z[1] <= z[3] <= z[2] and z[5] > 0]
            with db:
                db.execute("insert or replace into pages values (?,?,?)",(a,req.url,digest))
                db.executemany("insert or replace into bars values(?,?,?,?,?,?,?)", rows)
    print(db.execute('select count(*),min(t),max(t) from bars').fetchone())


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('archive',type=Path)
    parser.add_argument('output',type=Path)
    args = parser.parse_args()
    if args.archive.resolve() == args.output.resolve():
        parser.error('use separate archive and context paths')
    collect(args.archive,args.output)
