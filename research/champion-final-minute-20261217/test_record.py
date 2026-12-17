"""Offline capture boundary tests. No real credentials, DNS or exchange calls."""
import asyncio
import ast
import hashlib
import json
import os
from pathlib import Path
import socket
import sys
import tempfile
import types
import unittest
from unittest.mock import patch
import record as c

OPEN=1797508800000
CLOSE=OPEN+900000
MARKET='KXBTC15M-SYNTHETIC-00'

def plan():
    return {'version':'CHAMPION_FINAL_MINUTE_V1','id':'fixture','datasetKind':'SYNTHETIC','baseCommit':'a'*40,
     'championParameterHash':c.base.CHAMPION_HASH,'registeredAtMs':OPEN-10000,'captureStartMs':OPEN,'captureEndMs':CLOSE,
     'settlementGraceMs':1000,'stakeMicros':'15000000','initialCashMicros':'100000000','latencyMs':[0,250,1000],
     'liquidityHaircutPpm':500000,'decisionCadenceMs':1000,'finalWindowMs':30000,'finalMaxPriceTick':5300,'feeModes':['REVIEWED','DURABLE']}

def reference(channel='cfbenchmarks_value_5hz',t=OPEN,seq=1,sid=2):
    return {'type':channel,'sid':sid,'seq':seq,'sending_ts_ms':t+2,'secret':'NEVER_RETAIN',
      'msg':{'index_id':'BRTI','received_at':t+1,'data':json.dumps({'id':'BRTI','type':'value','time':t,'value':'50000.00','user_id':'NEVER_RETAIN'}),
             'source_ts_ms':t,'value_usd':'50000.00000000','subaccount':'NEVER_RETAIN'}}

class CaptureTests(unittest.TestCase):
    def test_plan_fixed_terms_and_no_silent_policy_expansion(self):
        self.assertEqual(c.validate_plan(plan()),plan())
        for change in ({'stakeMicros':'15000001'},{'finalWindowMs':60000},{'captureStartMs':OPEN+1},{'registeredAtMs':OPEN},
          {'feeModes':['DURABLE','DURABLE']},{'latencyMs':[True]},{'initialCashMicros':'100'},{'newAuthority':True}):
            with self.subTest(change=change),self.assertRaises(c.CaptureError):c.validate_plan({**plan(),**change})
    def test_dedicated_credentials_never_fall_back_to_trading_keys(self):
        with patch.dict(os.environ,{'KALSHI_INDEX2_API_KEY_ID':'live','KALSHI_INDEX2_PRIVATE_KEY':'secret','DATABASE_URL':'must-not-read'},clear=True):
            with self.assertRaisesRegex(c.CaptureError,'DEDICATED_READ_ONLY_CREDENTIALS_MISSING'):c.ReadOnlyAuthentication.from_environment()
    def test_exact_read_only_scope_and_no_order_signing(self):
        auth=c.ReadOnlyAuthentication('dedicated-fixture-key',None)
        for scopes in (['write'],['read','write'],[],None):
            with self.assertRaises(c.CaptureError):auth.verify_payload({'api_keys':[{'api_key_id':'dedicated-fixture-key','scopes':scopes}]})
            self.assertFalse(auth.verified)
        auth.verify_payload({'api_keys':[{'api_key_id':'dedicated-fixture-key','scopes':['read']}]});self.assertTrue(auth.verified)
        for path in ('/trade-api/v2/portfolio/orders','/trade-api/v2/portfolio/balance','/trade-api/v2/api_keys?x=1'):
            with self.assertRaises(c.CaptureError):auth.headers(path)
    def test_no_private_raw_fields_or_authentication_are_recorded(self):
        frame=c.public_reference(reference());self.assertNotIn('NEVER_RETAIN',c.base.canonical(frame));self.assertEqual(json.loads(frame['msg']['data'])['value'],'50000.00')
        self.assertNotIn('subaccount',frame['msg']);self.assertNotIn('secret',frame)
    def test_raw_and_parsed_fast_price_and_clock_must_match(self):
        for change in ({'value_usd':'50001.00'},{'source_ts_ms':OPEN+1},{'index_id':'ETHUSD_RTI'},{'data':'not-json'}):
            raw=reference();raw['msg'].update(change)
            with self.assertRaises((c.CaptureError,ValueError)):c.public_reference(raw)
    def test_control_and_private_events_cannot_be_used_as_reference_ticks(self):
        for kind in ('fill','ticker','user_order','cfbenchmarks_value_indexlist'):
            with self.assertRaises(c.CaptureError):c.public_reference({'type':kind,'msg':{}})
    def test_sequence_cursors_are_per_subscription(self):
        cursor=c.StreamCursor();self.assertFalse(cursor.check(c.public_reference(reference(seq=1,sid=2)),'cfbenchmarks_value_5hz',OPEN+5))
        self.assertFalse(cursor.check(c.public_reference(reference('cfbenchmarks_value',seq=100,sid=1)),'cfbenchmarks_value',OPEN+5))
        self.assertFalse(cursor.check(c.public_reference(reference(t=OPEN+200,seq=2,sid=2)),'cfbenchmarks_value_5hz',OPEN+205))
        self.assertTrue(cursor.check(c.public_reference(reference(t=OPEN+400,seq=4,sid=2)),'cfbenchmarks_value_5hz',OPEN+405))
        self.assertFalse(cursor.check(c.public_reference(reference('cfbenchmarks_value',t=OPEN+1000,seq=101,sid=1)),'cfbenchmarks_value',OPEN+1005))
    def test_duplicate_silent_gap_and_future_provider_clock(self):
        for at,seq in ((OPEN,2),(OPEN+2000,2),(OPEN+200,1)):
            cursor=c.StreamCursor();cursor.check(c.public_reference(reference()),'cfbenchmarks_value_5hz',OPEN+5)
            self.assertTrue(cursor.check(c.public_reference(reference(t=at,seq=seq)),'cfbenchmarks_value_5hz',at+5))
        with self.assertRaises(c.CaptureError):c.StreamCursor().check(c.public_reference(reference()),'cfbenchmarks_value_5hz',OPEN-1)
    def test_1hz_averages_are_preserved_and_5hz_never_substitutes_them(self):
        r=reference('cfbenchmarks_value',t=CLOSE-30000,sid=1)
        r['msg']['last_60s_windowed_average_15min']={'value':'50000.25','window_size':30,'window_start_ts_ms':CLOSE-60000,'window_end_ts_exclusive':CLOSE-30000,'arbitrary':'secret'}
        out=c.public_reference(r);self.assertEqual(out['msg']['last_60s_windowed_average_15min']['window_size'],30);self.assertNotIn('arbitrary',str(out))
    def test_no_external_reference_or_rest_book_fallback(self):
        tree=ast.parse(Path(c.__file__).read_text(encoding='utf-8'))
        calls=[n for n in ast.walk(tree) if isinstance(n,ast.Call) and isinstance(n.func,ast.Attribute)]
        self.assertFalse(any(n.func.attr in ('btc','get_balance','post','create_order','execute_sql') for n in calls))
        with self.assertRaisesRegex(c.CaptureError,'COINBASE_DISABLED'):asyncio.run(c.FinalMinuteCollector(plan(),None,None).btc())
        for path in (c.base.API+'/markets/'+MARKET+'/orderbook',c.base.API+'/portfolio/orders'):
            with self.assertRaises(c.CaptureError):c.base.allowed_get(path)

class AsyncTests(unittest.IsolatedAsyncioTestCase):
    async def test_existing_journal_has_original_byte_hash_and_exclusive_creation(self):
        with tempfile.TemporaryDirectory() as directory:
            path=Path(directory)/'captured.ndjson';journal=c.Journal(path)
            journal.emit('START',{'ordersEnabled':False});journal.emit('REFERENCE',c.public_reference(reference()))
            await journal.close(True);lines=path.read_bytes().splitlines(keepends=True);end=json.loads(lines[-1]);self.assertEqual(end['payload']['captureSha256'],hashlib.sha256(b''.join(lines[:-1])).hexdigest());self.assertEqual(end['payload']['eventCount'],2)
            with self.assertRaises(FileExistsError):c.Journal(path)
    async def test_real_collector_subscribes_both_refs_and_real_time_book_on_one_socket(self):
        events=[];sent=[];state={'now':OPEN-1000};holder={}
        class Auth:
            async def verify(self):pass
            def headers(self,path):self.assertPath=path;return {'fixture':'not-a-real-secret'}
        class Journal:
            failure=None
            def emit(self,*args):events.append(args)
        class Socket:
            async def send(self,text):
                msg=json.loads(text);sent.append(msg);self.commands.append(msg)
            def __init__(self):self.commands=[];self.queue=[];self.done=False
            async def recv(self):
                if self.commands:
                    msg=self.commands.pop(0)
                    if msg['cmd']=='subscribe':
                        channel=msg['params']['channels'][0];sid={'cfbenchmarks_value':1,'cfbenchmarks_value_5hz':2,'orderbook_delta':3}[channel]
                        return json.dumps({'id':msg['id'],'type':'subscribed','msg':{'channel':channel,'sid':sid}})
                if not self.queue and not self.done:
                    self.done=True
                    self.queue=[reference('cfbenchmarks_value',OPEN-500,1,1),reference(t=OPEN-500,seq=1,sid=2),
                     {'type':'orderbook_snapshot','sid':3,'seq':1,'sending_ts_ms':OPEN-498,'msg':{'market_ticker':MARKET,'clock':1,'yes_dollars_fp':[['0.49','10.00']],'no_dollars_fp':[['0.50','10.00']]}}]
                    state['now']=OPEN-495
                if self.queue:return json.dumps(self.queue.pop(0))
                holder['collector'].stop.set();await asyncio.sleep(0);raise asyncio.CancelledError()
        socket=Socket()
        class Connect:
            def __init__(self,*args,**kwargs):self.kwargs=kwargs
            async def __aenter__(self):return socket
            async def __aexit__(self,*args):return False
        fake=types.ModuleType('websockets.asyncio.client');fake.connect=Connect
        collector=c.FinalMinuteCollector(plan(),Journal(),Auth());collector.markets={MARKET:{'open':OPEN,'close':CLOSE}};holder['collector']=collector
        with patch.dict(sys.modules,{'websockets':types.ModuleType('websockets'),'websockets.asyncio':types.ModuleType('websockets.asyncio'),'websockets.asyncio.client':fake}),patch.object(c.base,'now_ms',side_effect=lambda:state['now']):
            try:await collector.websocket()
            except asyncio.CancelledError:pass
        initial=[x for x in sent if x['cmd']=='subscribe'];self.assertEqual({x['params']['channels'][0] for x in initial},set(c.CHANNELS))
        for m in initial:
            if m['params']['channels'][0]=='orderbook_delta':self.assertEqual(m['params']['update_interval_ms'],0);self.assertIs(m['params']['use_yes_price'],False)
            else:self.assertEqual(m['params']['index_ids'],['BRTI']);self.assertNotIn('market_tickers',m['params'])
        self.assertEqual(sum(e[0]=='REFERENCE' for e in events),2);self.assertEqual(sum(e[0]=='WS' for e in events),1)
        self.assertFalse(any(x['cmd'] not in ('subscribe','update_subscription') for x in sent))

if __name__=='__main__':
    import sys
    # Prove even accidental networking from a fixture fails before socket IO.
    original_connect=socket.socket.connect
    def local_self_pipe_only(sock,address):
        if not isinstance(address,tuple) or address[0] not in ('127.0.0.1','::1'):
            raise AssertionError('OFFLINE_SOCKET_DENIED')
        return original_connect(sock,address)
    with patch.object(socket.socket,'connect',local_self_pipe_only):
        unittest.main()
