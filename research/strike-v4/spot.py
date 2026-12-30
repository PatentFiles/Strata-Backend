"""Independent Coinbase BTC-USD context. Cannot supply the settlement label."""
import hashlib
import json
import sys
import time
from archive import Public, db_at, pack, page, stamp

def collect(db):
    db.execute("""create table if not exists spot(opened integer primary key,
                page integer not null, raw blob not null)""")
    api=Public(1)
    first,last=db.execute("select min(opened),max(closed) from markets where result in ('yes','no')").fetchone()
    end=last
    while end>first:
        start=max(first,end-290*900)
        if db.execute('select count(*) from spot where opened>=? and opened<?',(start,end)).fetchone()[0] < (end-start)//900:
            for n in range(5):
                time.sleep(2**n)
                try:
                    r=api.http.get('https://api.exchange.coinbase.com/products/BTC-USD/candles',
                        params={'start':start,'end':end,'granularity':900},timeout=(5,20),allow_redirects=False)
                except OSError:
                    if n==4:
                        raise
                    continue
                if r.status_code==200:
                    break
                if r.status_code!=429 and r.status_code<500:
                    r.raise_for_status()
            if r.status_code!=200:
                raise RuntimeError('Coinbase read exhausted')
            rows=json.loads(r.content,parse_float=str)
            with db:
                pid=page(db,(stamp(),r.url,hashlib.sha256(r.content).hexdigest()),len(rows))
                for candle in rows:
                    if len(candle)!=6 or candle[0]%900 or not 0<float(candle[1])<=float(candle[4])<=float(candle[2]):
                        raise ValueError('Coinbase OHLCV schema')
                    if start<=candle[0]<end:
                        db.execute('insert or ignore into spot values(?,?,?)',(candle[0],pid,pack(candle)))
        end=start
    print(db.execute('select count(*),min(opened),max(opened) from spot').fetchone())

if __name__=='__main__':
    collect(db_at(sys.argv[1]))
