"""Offline only. Public-market fixtures cannot reach a network or an order path."""
import sqlite3
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch
import archive as a
import measure as m

T = 'KXBTC15M-TEST'
CUT = {'trades_created_ts': '1970-01-01T01:00:00Z'}

class Pages:
    def __init__(self, *pages):
        self.pages = iter(pages)
        self.calls = []

    def get(self, path, **params):
        self.calls.append((path, params))
        data = next(self.pages)
        if isinstance(data, Exception):
            raise data
        return data, (a.stamp(), path, 'a'*64)

def trade(uid, n='0.10'):
    return {'trade_id':uid, 'ticker':T, 'created_time':'1970-01-01T00:01:03.123456Z',
            'yes_price_dollars':'0.4123','no_price_dollars':'0.5877','count_fp':n}

def candle(ts):
    return {'end_period_ts':ts,'price':{}, 'yes_bid':{'close_dollars':'0.60'},
            'yes_ask':{'close_dollars':'0.61'}}

class Research(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.db = a.db_at(self.root)
        self.addCleanup(self.db.close)
        self.q = self.db.execute
        self.q("insert into markets values(?,0,900,901,'yes','historical',1,?)",(T,a.pack({})))
        self.db.commit()

    def ingest(self, api, limit=None):
        with patch('archive.shutil.disk_usage', return_value=SimpleNamespace(free=100*1024**3)):
            a.trades(self.db,api,CUT,self.root,limit)

    def test_resume_under_page_limit(self):
        first=Pages({'trades':[trade('one')],'cursor':'next'})
        self.ingest(first,1)
        self.assertEqual(len(first.calls),1)
        self.assertEqual(first.calls[0][0],'/historical/trades')
        last=Pages({'trades':[trade('one'),trade('two')],'cursor':''})
        self.ingest(last)
        self.assertEqual(last.calls[0][1]['cursor'],'next')
        self.ingest(Pages())
        self.assertEqual(self.q('select count(*) from prints').fetchone()[0],2)
        self.assertEqual(a.unpack(self.q("select raw from prints where id='one'").fetchone()[0]),trade('one'))

    def test_cutover_reads_both_tiers_once(self):
        api=Pages({'trades':[trade('one')],'cursor':''},{'trades':[trade('one')],'cursor':''})
        with patch('archive.shutil.disk_usage',return_value=SimpleNamespace(free=20*1024**3)):
            a.trades(self.db,api,{'trades_created_ts':'1970-01-01T00:03:00Z'},self.root)
        self.assertEqual([p for p,_ in api.calls],['/historical/trades','/markets/trades'])
        self.assertEqual(self.q('select count(*) from prints').fetchone()[0],1)

    def test_conflicting_duplicate_rolls_back_page_and_cursor(self):
        api=Pages({'trades':[trade('one')],'cursor':'next'},
                  {'trades':[trade('two'),trade('one','1.00')],'cursor':''})
        with self.assertRaisesRegex(ValueError,'conflicting'):
            self.ingest(api)
        self.assertEqual(self.q('select cursor,finished from progress').fetchone(),('next',0))
        self.assertEqual(self.q('select count(*) from prints').fetchone(),(1,))
        self.assertEqual(self.q('select count(*) from pages').fetchone(),(1,))

    def test_repeated_cursor_rejected(self):
        data={'trades':[trade('one')],'cursor':'again'}
        with self.assertRaises(sqlite3.IntegrityError):
            self.ingest(Pages(data,data))
        self.assertEqual(self.q('select count(*) from pages').fetchone(),(1,))

    def test_low_space_does_not_read(self):
        with patch('archive.shutil.disk_usage',return_value=SimpleNamespace(free=1)):
            a.trades(self.db,Pages(),CUT,self.root)
        self.assertIsNone(self.q('select * from progress').fetchone())

    def test_404_gap_retry_partial_then_complete(self):
        a.candles(self.db,Pages(ValueError('missing: HTTP 404')))
        self.assertTrue(a.pending(self.db))
        a.candles(self.db,Pages({'ticker':T,'candlesticks':[candle(0),candle(60),candle(960)]}))
        self.assertEqual(self.q('select count(*) from candles').fetchone(),(1,))
        self.assertTrue(a.pending(self.db))
        a.candles(self.db,Pages({'ticker':T,'candlesticks':[candle(i*60) for i in range(1,16)]}))
        self.assertFalse(a.pending(self.db))
        self.assertIsNone(self.q('select * from gaps').fetchone())

    def test_no_coercion_of_malformed_sources(self):
        with self.assertRaises(ValueError):
            a.epoch('2026-12-01T12:00:00')
        with self.assertRaises(ValueError):
            a.candles(self.db,Pages({'ticker':T,'candlesticks':[candle(60),candle(60)]}))
        self.assertIsNone(self.q('select * from candles').fetchone())
        with self.assertRaises(ValueError):
            self.ingest(Pages({'trades':[trade('x','-1')],'cursor':''}))
        self.assertIsNone(self.q('select * from prints').fetchone())

    def test_out_of_order_books_rejected(self):
        c = candle(60)
        self.assertEqual(m.quote(c),(.60,.61))
        c['yes_ask']['close_dollars']='0.59'
        self.assertIsNone(m.quote(c))

    def test_holdout_cannot_choose_weight(self):
        samples=[(ts,.2,.8,1) for ts in range(20) for _ in range(3)]
        base=m.compare(samples)
        changed=m.compare([(t,p,q,0 if t>=16 else y) for t,p,q,y in samples])
        self.assertEqual(base['test']['markets'],4)
        self.assertEqual(base['candidate'],changed['candidate'])
        self.assertNotEqual(base['test'],changed['test'])
        rejected=m.compare([(t,p,q,0 if 12<=t<16 else y) for t,p,q,y in samples])
        self.assertEqual(rejected['candidate'],0)

if __name__=='__main__':
    unittest.main()
