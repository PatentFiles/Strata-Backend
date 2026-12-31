import unittest
from trade_check import volumes


class Tape:
    def __init__(self, repeat=False):
        self.repeat = repeat

    def get(self, path, **kwargs):
        assert path == '/historical/trades'
        page = kwargs.get('cursor')
        def trade(key, sec, px):
            return dict(ticker='ABC', trade_id=key, count_fp='4.00',
                        created_time=f'2026-01-01T00:00:0{sec}.510Z',
                        no_price_dollars=px)
        first = trade('1',1,'.02')
        if not page or self.repeat:
            return {'trades':[first,trade('before',0,'.01')],'cursor':'more'}, None
        return {'trades':[first,trade('2',1,'.03'),trade('3',5,'.01')]}, None


class PrintVolume(unittest.TestCase):
    signal = dict(ticker='ABC',entryTime=1767225600000,side='NO',px=20000)

    def test_separate_seconds_and_unique_ids(self):
        row = volumes(Tape(),1800000000,self.signal)
        self.assertEqual(row[4],[4,0,0,0,4])
        self.assertEqual(row[5],[8,0,0,0,4])

    def test_cursor_loop_fails(self):
        with self.assertRaises(ValueError):
            volumes(Tape(True),1800000000,self.signal)
