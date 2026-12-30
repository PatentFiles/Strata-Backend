"""Systematic time coverage while the sequential archive is still downloading."""
import hashlib
import sys
from archive import Public, db_at, persist_candles, stamp

def stratified(db):
    # One deterministic market per UTC day, independent of price and outcome.
    days={}
    for row in db.execute("select t,opened,closed,tier from markets where result in ('yes','no') order by opened"):
        day=row[1]//86400
        days.setdefault(day,[]).append(row)
    api=Public(1)
    for i,(day,rows) in enumerate(sorted(days.items())):
        idx=int(hashlib.sha256(str(day).encode()).hexdigest(),16)%len(rows)
        t,a,b,tier=rows[idx]
        if db.execute('select count(*) from candles where t=?',(t,)).fetchone()[0]==15:
            continue
        path='/historical' if tier=='historical' else '/series/KXBTC15M'
        data,info=api.get(path+'/markets/'+t+'/candlesticks',start_ts=a,end_ts=b,period_interval=1)
        if data['ticker']!=t:
            raise ValueError('ticker mismatch')
        persist_candles(db,[rows[idx]],{'markets':[{'market_ticker':t,'candlesticks':data['candlesticks']}]},info)
        if i%30==0:
            print(stamp(),i,len(days),flush=True)

if __name__=='__main__':
    stratified(db_at(sys.argv[1]))
