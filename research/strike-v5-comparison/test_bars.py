import sqlite3
import unittest
from io import StringIO
import json
import zlib
from bars import context, quote, real_frames, prepare, number


class DataTests(unittest.TestCase):
    def test_versions_and_cross(self):
        a = {'yes_bid':{'close':'.54'},'yes_ask':{'close_dollars':'.55'}}
        self.assertEqual(quote(a,'close'),[550000,460000])
        self.assertIsNone(quote(a,'open'))
        for bid in ['.55','.56','0','-1','NaN','.1234567']:
            a['yes_bid']['close'] = bid
            self.assertIsNone(quote(a,'close'))
        self.assertEqual(number('51,234.01'),number('51234.01'))
        with self.assertRaises(ValueError):
            number('5,04.00')

    def test_future_never_used(self):
        bars = {t:(100,103,101+t/6000) for t in range(-1200,900,60)}
        x = context(bars,0,600)
        self.assertIsNotNone(x)
        for t in range(600,900,60):
            bars[t] = (1,300,300)
        self.assertEqual(context(bars,0,600),x)
        del bars[540]
        self.assertIsNone(context(bars,0,600))
        self.assertIsNone(context(bars,0,900))

    def test_observation_order(self):
        row=['T',1000,.3,.05,31,30,350000,660000,None,None,None,None]
        rows=[row, row[:1]+[16000]+row[2:], row[:1]+[900000]+row[2:]]
        self.assertEqual([r[0] for r in real_frames(rows[::-1],0)],[1000,16000])

    def test_settlement_and_gaps(self):
        db=sqlite3.connect(':memory:')
        db.executescript('create table bars(t,lo,hi,cl); create table markets(t,opened,closed,result,raw); create table candles(t,ending,raw);')
        def pack(d):
            return zlib.compress(json.dumps(d).encode())
        m=dict(ticker='KXBTC15M-X',status='finalized',result='yes',strike_type='greater_or_equal',
               rules_primary='BRTI',floor_strike=15,expiration_value=14)
        db.execute('insert into markets values(?,0,900,?,?)',(m['ticker'],'yes',pack(m)))
        out=StringIO()
        self.assertEqual(prepare(db,db,[],out)['inconsistent'],1)
        self.assertEqual(out.getvalue(),'')
        m['expiration_value']=15
        db.execute('update markets set raw=?',(pack(m),))
        self.assertEqual(prepare(db,db,[],out)['noPrice'],1)
        self.assertEqual(json.loads(out.getvalue())[4],[])
        db.close()
