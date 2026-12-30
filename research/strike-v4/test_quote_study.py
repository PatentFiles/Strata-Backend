import json
import sqlite3
import unittest
import zlib

from quote_study import analyze, classify, cost, partition, quote, summarize, VALIDATE, HOLDOUT


class QuoteStudyTest(unittest.TestCase):
    def test_direct_cost_and_complement(self):
        self.assertEqual(cost(500000), 522000)
        self.assertEqual(cost(970000), 976600)
        self.assertEqual(classify((200000, 230000)), (False, 800000))
        self.assertEqual(classify((890000, 900000)), (True, 900000))

    def test_clock_and_crossed_book(self):
        c = {"end_period_ts": 600, "yes_ask": {"close_dollars": "0.7000"},
             "yes_bid": {"close_dollars": "0.6900"}}
        self.assertIsNone(quote(c, 660))
        self.assertEqual(quote(c, 600), (690000, 700000))
        legacy = {"end_period_ts": 600, "yes_bid": {"close": "0.6900"}, "yes_ask": {"close": "0.7000"}}
        self.assertEqual(quote(legacy, 600), quote(c, 600))
        legacy["yes_bid"]["close"] = 69
        self.assertIsNone(quote(legacy, 600))
        c["yes_bid"]["close_dollars"] = "0.7000"
        self.assertIsNone(quote(c, 600))
        self.assertEqual(partition(VALIDATE - 900), "train")
        self.assertEqual(partition(VALIDATE), "validation")
        self.assertEqual(partition(HOLDOUT), "holdout")

    def test_future_quotes_do_not_select_or_switch_sides(self):
        db = sqlite3.connect(":memory:")
        self.addCleanup(db.close)
        db.executescript("""create table markets(t,opened,closed,result,raw);
                            create table candles(t,ending,raw);""")
        def pack(obj):
            return zlib.compress(json.dumps(obj).encode())
        def candle(end, bid, ask):
            return pack(dict(end_period_ts=end, yes_bid=dict(close_dollars=bid),
                             yes_ask=dict(close_dollars=ask)))
        for index, result in enumerate(["yes", "no", "yes"]):
            start = index * 900
            t = f"KXBTC15M-{index}"
            m = dict(rules_primary="BRTI", strike_type="greater_or_equal", status="finalized",
                     floor_strike="100", expiration_value="100" if index == 0 else "99")
            db.execute("insert into markets values(?,?,?,?,?)", (t, start, start+900, result, pack(m)))
            end = start + 600
            db.execute("insert into candles values(?,?,?)", (t, end, candle(end, ".10", ".11")))
            if index == 0:
                db.execute("insert into candles values(?,?,?)", (t, end+60, candle(end+60, ".95", ".96")))
            bid = ".20" if index == 0 else ".1999"
            db.execute("insert into candles values(?,?,?)", (t, start+300, candle(start+300, bid, ".21")))
        report = analyze(db)
        lower = report["quotes"]["train-5min-through80"]
        self.assertEqual((lower["n"], lower["winPct"]), (1, 0))
        self.assertEqual(lower["costCents"], cost(800000)/10000)
        self.assertEqual(report["counts"]["label"], 1)
        rows = report["quotes"]["train-10min-85to95"]
        self.assertEqual((rows["n"], rows["winPct"]), (2, 50))
        self.assertEqual((rows["nextQuotes"], rows["cheaperByCent"]), (1, 1))
        self.assertIsNone(rows["dayClusterSE"])
        self.assertAlmostEqual(summarize([(1, True, 500000, None), (2, False, 500000, None)])["dayClusterSE"], 50)
