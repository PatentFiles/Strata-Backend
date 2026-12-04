import json
import unittest
from capture_brti_sidecar import public_reference, CaptureError

def frame(seq=5, index='BRTI', ts=10_000):
    return {'type':'cfbenchmarks_value','sid':2,'seq':seq,'sending_ts_ms':10_100,
            'msg':{'index_id':index,'received_at':10_050,'extra':'do not persist',
                   'data':json.dumps({'id':index,'type':'value','time':ts,'value':'51741.33','private':'ignored'})}}

class Reference(unittest.TestCase):
    def test_three_clocks_and_scope(self):
        r=public_reference(frame(),2,4,9_000,10_150)
        self.assertEqual((r['publisherMs'],r['relayMs'],r['sendingMs']),(10_000,10_050,10_100))
        self.assertNotIn('data',r)
        self.assertNotIn('extra',r)
    def test_gap(self):
        with self.assertRaisesRegex(CaptureError,'SEQUENCE_GAP'):
            public_reference(frame(7),2,4,None,10_150)
    def test_wrong_index(self):
        with self.assertRaisesRegex(CaptureError,'IDENTITY'):
            public_reference(frame(index='ETH'),2,4,None,10_150)
    def test_older_or_future_evidence(self):
        for ts in (1_000,10_200):
            with self.assertRaisesRegex(CaptureError,'CLOCK'):
                public_reference(frame(ts=ts),2,4,None,10_150)
    def test_unverified_sid(self):
        with self.assertRaisesRegex(CaptureError,'SID_MISMATCH'):
            public_reference(frame(),9,4,None,10_150)
