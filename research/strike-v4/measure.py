"""Score public quotes and separately supplied contemporaneous forecasts.
Never links a quote to an order or interprets historical pricing as a fill.
Uses only the standard library plus archive.py dependencies.
"""
import json
import math
import re
import statistics as st
import sys
import collections as co
from decimal import Decimal
from pathlib import Path
from datetime import datetime, timezone
from archive import db_at, unpack, stamp

def iso(ts):
    return datetime.fromtimestamp(ts, timezone.utc).isoformat()

def mean(values):
    return st.fmean(values) if values else None

def metrics(pairs):
    if not pairs:
        return None
    p,y = zip(*pairs)
    loss = [-math.log(max(1e-12, a if b else 1-a)) for a,b in pairs]
    bins = co.defaultdict(list)
    for a,b in pairs:
        bins[min(9,int(a*10))].append(b-a)
    return dict(n=len(pairs),pred=mean(p),rate=mean(y),
                brier=mean([(a-b)**2 for a,b in pairs]),logLoss=mean(loss),
                ece=sum(abs(sum(x)) for x in bins.values())/len(pairs))

def quote(c):
    def field(k):
        o=c[k]
        v=o.get('close_dollars',o.get('close'))
        return None if v is None else float(v)
    bid,ask=field('yes_bid'),field('yes_ask')
    if bid is None or ask is None or not 0<=bid<=ask<=1 or ask-bid>=1:
        return None
    return bid,ask

def compare(samples,weights=(0,.25,.5,.75)):
    """One observation per market per horizon. Chronological embargo by market.
    Fixed convex blend grid, fit on train, only advance if both proper scores
    improve on validation. Held-out results never select the weight.
    """
    keys=sorted(set(s[0] for s in samples))
    if len(keys)<10:
        return {'insufficient':len(keys)}
    a,b=keys[int(.6*len(keys))],keys[int(.8*len(keys))]
    train=[r for r in samples if r[0]<a]
    validation=[r for r in samples if a<=r[0]<b]
    test=[r for r in samples if r[0]>=b]
    def score(rows,w):
        return metrics([((1-w)*p+w*q,y) for t,p,q,y in rows])
    def better(rows,w):
        x,z=score(rows,0),score(rows,w)
        return x['brier']>z['brier'] and x['logLoss']>z['logLoss']
    fit=min(weights,key=lambda w:score(train,w)['brier'])
    candidate=fit if better(validation,fit) else 0
    result={'fit':fit,'candidate':candidate,'validationStart':iso(a),'testStart':iso(b)}
    for k,rows in [('train',train),('validation',validation),('test',test)]:
        result[k]={'markets':len(set(r[0] for r in rows)),'baseline':score(rows,0),
                   'anchor':score(rows,1),'blend':score(rows,fit)}
    # Paired differences are averaged within each contract before computing
    # uncertainty, so many correlated observations do not inflate the sample.
    paired=co.defaultdict(list)
    for ts,p,q,y in test:
        paired[ts].append(((1-fit)*p+fit*q-y)**2-(p-y)**2)
    changes=[mean(v) for v in paired.values()]
    result['marketMeanBrierDelta']=mean(changes)
    result['marketSE']=st.stdev(changes)/math.sqrt(len(changes)) if len(changes)>1 else None
    return result

def study(db, folder):
    q=db.execute
    markets=q("""select t,opened,closed,result,raw,tier,settled from markets
             where result in ('yes','no') order by closed,t""").fetchall()
    if not markets:
        raise ValueError('empty finalized inventory')
    labels={}
    reference_conflicts=[]
    display_rounding=0
    basis=[]
    divergence=[]
    spot={k:unpack(b) for k,b in q('select opened,raw from spot')} if q("select 1 from sqlite_master where type='table' and name='spot'").fetchone() else {}
    gaps=[]
    prev=None
    moves=[]
    rules=co.Counter()
    mismatch=[]
    unavailable=0
    hours=co.defaultdict(list)
    vols={}
    for t,o,e,r,raw,tier,settled in markets:
        m=unpack(raw)
        if prev is not None and prev!=o:
            gaps.append((iso(prev),iso(o),(o-prev)//900))
        prev=e
        labels[t]=(o,e,int(r=='yes'))
        rules[m.get('strike_type')]+=1
        v=m.get('volume_fp',m.get('volume'))
        if v is not None:
            hours[iso(o)[11:13]].append(float(v))
        if not m.get('expiration_value') or m.get('floor_strike') is None:
            unavailable+=1
            continue
        value=str(m['expiration_value'])
        if not re.fullmatch(r'(?:[0-9]+|[0-9]{1,3}(?:,[0-9]{3})+)(?:\.[0-9]+)?',value):
            unavailable+=1
            continue
        ref=Decimal(value.replace(',',''))
        threshold=Decimal(str(m['floor_strike']))
        if threshold<=0 or not ref.is_finite():
            unavailable+=1
            continue
        # Reject conflicting fields without guessing the scale or relabeling.
        title=re.search(r'\$([\d,]+(?:\.\d+)?)',m.get('yes_sub_title') or '')
        if title:
            diff=abs(Decimal(title.group(1).replace(',',''))-threshold)
            if diff>Decimal('0.01'):
                reference_conflicts.append(t)
                continue
            display_rounding+=int(diff>0)
        delta=ref-threshold
        if o in spot:
            close=Decimal(str(spot[o][4]))
            basis.append(float(close-ref))
            divergence.append((close>=threshold)!=(r=='yes'))
        if m.get('strike_type') in ('greater_or_equal','greater') and (
                (delta>=0 if m['strike_type']=='greater_or_equal' else delta>0)!=(r=='yes')):
            mismatch.append(t)
        # Regime is known at entry only if all prior settlement times precede
        # opening. Never assign the current market's realized move as a feature.
        prior=[x for s,x in moves[-25:] if s and s<o][-24:]
        if len(prior)==24:
            vols[t]=st.pstdev(prior)
        moves.append((settled,float(delta/threshold)*10000))
    yes=sum(x[2] for x in labels.values())
    report={'asOf':stamp(),'markets':len(markets),'yes':yes,'no':len(markets)-yes,
            'firstOpen':iso(markets[0][1]),'lastClose':iso(markets[-1][2]),
            'rules':rules,'referenceConflicts':reference_conflicts,'displayDiffAtMostCent':display_rounding,
            'matchedChanges':len(moves),'spotRows':len(spot),'pairedSpot':len(basis),
            'spotMedianAbsBasis':st.median(map(abs,basis)) if basis else None,
            'spotOppositeSide':sum(divergence),'referenceUnavailable':unavailable,'ruleMismatches':mismatch,
            'missingSlots':sum(x[2] for x in gaps),'discontinuities':gaps,
            'medianVolumeByOpenHourUtc':{k:st.median(v) for k,v in hours.items()},
            'realizedChangeBpsSD':st.pstdev([x for _,x in moves]) if len(moves)>1 else None,
            'absMoveAbove50bps':sum(abs(x)>50 for _,x in moves)}
    report['matchedMoveMedianAbsBps']=st.median([abs(x) for _,x in moves]) if moves else None
    report['tradeCoverage']=dict(q("select job,finished from progress where job like '%trades/%'"))
    report['missingMinutes']={t:[ts for ts in range(o+60,e+1,60)
        if not q('select 1 from candles where t=? and ending=?',(t,ts)).fetchone()]
        for t,o,e in q("select t,opened,closed from markets join gaps using(t) where kind='candles'")}
    report['sources']={path:unpack(raw) for path,raw in q(
        "select path,raw from metadata where path in ('/historical/cutoff','/series/fee_changes') order by page")}
    report['coverage']={k:q(sql).fetchone()[0] for k,sql in {
        'marketsListed':'select count(*) from markets',
        'candleRows':'select count(*) from candles',
        'full15':'select count(*) from (select t from candles group by t having count(*)=15)',
        'trades':'select count(*) from prints',
        'tradeEndpointsExhausted':"select count(*) from progress where job like '%trades/%' and finished=1",
        'distinctTradedMarkets':'select count(distinct t) from prints',
        'candleMarkets':'select count(distinct t) from candles',
        'snapshots':'select count(*) from books'}.items()}
    hist=co.defaultdict(list)
    spreads=co.defaultdict(list)
    series=co.defaultdict(dict)
    pricing=co.defaultdict(list)
    econ=co.defaultdict(list)
    bands=co.defaultdict(list)
    complete={t for t, in q("select t from candles group by t having count(*)=15")}
    daily={}
    for t,(o,e,y) in labels.items():
        daily.setdefault(o//86400,[]).append(t)
    import hashlib
    sample={ts[int(hashlib.sha256(str(day).encode()).hexdigest(),16)%len(ts)] for day,ts in daily.items()}
    report['utcDays']=len(daily)
    report['dailyComplete']=len(sample&complete)
    cuts=sorted(labels[t][1] for t in complete if t in labels)
    for t,end,blob in q('select t,ending,raw from candles'):
        if t not in labels or t not in complete:
            continue
        o,e,y=labels[t]
        left=e-end
        if left not in (840,600,360,300,240,120,60):
            continue
        book=quote(unpack(blob))
        if not book:
            continue
        bid,ask=book
        p=(bid+ask)/2
        series[t][left]=p
        key=str(left)
        hist[key].append((p,y))
        # Public midpoint against a bounded shrink toward 50%. A separate
        # diagnostic, never passed off as a contemporaneous STRIKE estimate.
        pricing[key].append((e,p,.5,y))
        spreads[key].append(ask-bid)
        if t in sample:
            hist[key+' systematic daily'].append((p,y))
        hist[key+' band '+str(min(9,int(p*10)))].append((p,y))
        if t in vols:
            hist[key+' regime '+('low' if vols[t]<10 else 'medium' if vols[t]<25 else 'high')].append((p,y))
        # Per-unit quadratic friction diagnostic only. Excludes rounding,
        # changes to fees, latency and queue effects. No trade is inferred.
        for side,offer,result in [('yes',ask,y),('no',1-bid,1-y)]:
            if 0<offer<1:
                cost=offer+.07*offer*(1-offer)
                rr=1/cost-1
                bucket='3+' if rr>=3 else '2-3' if rr>=2 else '1.5-2' if rr>=1.5 else '<1.5'
                label=key+' '+side+' '+bucket
                econ[label].append((cost,result))
                fold='train' if e<cuts[int(.60*len(cuts))] else ('validation' if e<cuts[int(.80*len(cuts))] else 'test')
                bands[label+' '+fold].append((cost,result))
    report['quotes']={k:metrics(v) for k,v in hist.items()}
    report['midpointCalibration']={k:compare(v,weights=(0,.05,.10,.15)) for k,v in pricing.items()}
    # Descriptive cohorts by horizon and contemporaneous midpoint. No entry,
    # exit, book depth or execution price can be inferred from these labels.
    report['fallingCohorts']={}
    for h in (360,240):
        for j in range(10):
            pairs=[(v[h], labels[t][2]) for t,v in series.items() if h in v and 600 in v
                   and min(9,int(10*v[h]))==j and v[h] <= v[600]-.10]
            report['fallingCohorts'][str(h)+' band '+str(j)]=metrics(pairs)
    report['meanSpread']={k:mean(v) for k,v in spreads.items()}
    report['unitCostVsFrequency']={k:metrics(v) for k,v in econ.items()}
    report['costByPeriod']={k:metrics(v) for k,v in bands.items()}
    report['reversals']={}
    for h in (600,300,120,60):
        directional=[(r[h]>.5,labels[t][2]) for t,r in series.items() if h in r and r[h]!=.5]
        report['reversals'][h]=[sum(p!=y for p,y in directional),len(directional)]
    for k,sgn in [('rising',1),('falling',-1)]:
        r=[(v[300],labels[t][2]) for t,v in series.items()
            if 300 in v and 600 in v and (v[300]-v[600])*sgn>.05]
        report[k]=metrics(r)
    f=folder/'forecasts.json'
    if f.exists():
        groups=co.defaultdict(list)
        diagnostics=co.defaultdict(list)
        included=set()
        for t,version,clock,p,ask,noask,remaining,u in sorted(json.loads(f.read_text(encoding='utf-8-sig')),key=lambda x:x[2]):
            if t not in labels:
                continue
            o,e,y=labels[t]
            if not o*1000<=clock<e*1000 or not 0<=1e6-noask<=ask<=1e6 or not 0<=p<=1:
                continue
            if not 0<=u<=1 or not 0<=remaining<=900000:
                continue
            horizon=min(2,remaining//300000)
            identity=(t,version,horizon)
            if identity in included:
                continue
            included.add(identity)
            mid=(ask+1e6-noask)/2e6
            for kind,value in [('probability',min(9,int(10*p))), ('horizon',horizon),
                               ('spreadCents',round((ask+noask-1e6)/10000, 1)),
                               ('uncertainty',min(9,int(10*u)))]:
                diagnostics[version+' '+kind+' '+str(value)].append((p,y))
            if t in vols:
                regime='low' if vols[t]<10 else 'medium' if vols[t]<25 else 'high'
                diagnostics[version+' volatility '+regime].append((p,y))
            row=(e,p,mid,y)
            groups[version].append(row)
            groups['all'].append(row)
            groups['horizon'+str(horizon)].append(row)
        report['forecastReliability']={k:metrics(v) for k,v in diagnostics.items()}
        report['forecasts']={k:compare(v) for k,v in groups.items()}
    return report

if __name__=='__main__':
    directory=Path(sys.argv[1])
    db=db_at(directory)
    db.execute('begin')
    result=study(db,directory)
    db.rollback()
    temporary=directory/'report.json.tmp'
    temporary.write_text(json.dumps(result,indent=2),encoding='utf8')
    temporary.replace(directory/'report.json')
    print(json.dumps({k:v for k,v in result.items() if k not in
          ('discontinuities','costByPeriod','midpointCalibration','forecastReliability','fallingCohorts','unitCostVsFrequency','quotes','forecasts','medianVolumeByOpenHourUtc','tradeCoverage','missingMinutes','referenceConflicts','ruleMismatches')}))
    for key,c in result.get('forecasts',{}).items():
        print(key,c['fit'],c['candidate'],c['test']) if 'test' in c else print(c)
