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
    def test_receipt_gap_without_source_or_sequence_gap(self):
        for channel, cadence, limit in [(c.CHANNELS[0],1000,1500),(c.CHANNELS[1],200,1000)]:
            for interval in (limit,limit+1):
                with self.subTest(channel=channel,interval=interval):
                    cursor=c.StreamCursor()
                    def observe(seq,elapsed):
                        source=OPEN+cadence*(seq-1)
                        return cursor.check(c.public_reference(reference(channel,source,seq)),channel,OPEN+20+elapsed)
                    self.assertFalse(observe(1,0))
                    self.assertEqual(observe(2,interval),interval>limit)
                    self.assertFalse(observe(3,max(interval,2*cadence)))
    def test_receipt_history_is_subscription_and_connection_local(self):
        cursor=c.StreamCursor()
        slow,fast=c.CHANNELS[:2]
        self.assertFalse(cursor.check(c.public_reference(reference(slow,OPEN,1,1)),slow,OPEN+5))
        self.assertFalse(cursor.check(c.public_reference(reference(fast,OPEN+1800,1,2)),fast,OPEN+1810))
        self.assertTrue(cursor.check(c.public_reference(reference(slow,OPEN+1000,2,1)),slow,OPEN+1811))
        self.assertFalse(cursor.check(c.public_reference(reference(fast,OPEN+2000,2,2)),fast,OPEN+2010))
        self.assertFalse(c.StreamCursor().check(c.public_reference(reference(slow,OPEN+5000,1,1)),slow,OPEN+5010))
    def test_receipt_guard_keeps_provider_and_stale_checks(self):
        cursor=c.StreamCursor()
        slow=c.CHANNELS[0]
        self.assertFalse(cursor.check(c.public_reference(reference(slow,OPEN,1,1)),slow,OPEN+1200))
        self.assertTrue(cursor.check(c.public_reference(reference(slow,OPEN+2000,2,1)),slow,OPEN+2010))
        with self.assertRaisesRegex(c.CaptureError,'REFERENCE_CLOCK_INVALID'):
            cursor.check(c.public_reference(reference(slow,OPEN+3000,3,1)),slow,OPEN+6001)
    def test_scout11_plan_requires_both_modes_and_explicit_selection(self):
        p={**plan(), 'feeModes':['REVIEWED','DURABLE'], 'scoutChallengerUsd':11}
        self.assertEqual(c.validate_plan(p),p)
        for change in ({'scoutChallengerUsd':10},{'scoutChallengerUsd':None},{'scoutChallengerUsd':True},{'feeModes':['DURABLE']}):
            with self.subTest(change=change),self.assertRaisesRegex(c.CaptureError,'PLAN_SCOUT_COMPARISON_INVALID'):
                c.validate_plan({**p,**change})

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
    def test_lifecycle_invalidation_scope_and_global_ordering_before_filter(self):
        cursor=c.StreamCursor()
        def packet(seq,ticker):
            return {'type':'event_fee_update','sid':4,'seq':seq,'msg':{'event_ticker':ticker,'fee_multiplier_override':3}}
        self.assertEqual(c.lifecycle_notice(cursor,packet(1,'OTHER-TEST'),OPEN),(True,False,None))
        self.assertEqual(c.lifecycle_notice(cursor,packet(2,'KXBTC15M-TEST'),OPEN+200),(False,False,'KXBTC15M-TEST'))
        self.assertEqual(c.lifecycle_notice(cursor,packet(4,'OTHER-TEST'),OPEN+400),(False,True,None))
        with self.assertRaisesRegex(c.CaptureError,'EVENT_IDENTITY_INVALID'):
            c.lifecycle_notice(cursor,packet(5,''),OPEN+600)
        with self.assertRaisesRegex(c.CaptureError,'STREAM_SEQUENCE_INVALID'):
            c.lifecycle_notice(cursor,{'type':'event_fee_update','sid':4},OPEN+800)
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
    def test_profile_is_explicit_single_slot_and_bound_to_digest(self):
        p=plan()
        q=c.validate_plan({**p,'journalProfile':'DEPTH_768M_V1'})
        self.assertNotEqual(c.base.digest(p),c.base.digest(q))
        self.assertEqual(c.validate_plan(p),p)
        for change in ({'journalProfile':None},{'journalProfile':True},{'journalProfile':'unbounded'},
                       {'captureEndMs':CLOSE+900000},{'settlementGraceMs':180001},{'maxBytes':800000000}):
            with self.subTest(change=change), self.assertRaises(c.CaptureError):
                c.validate_plan({**q,**change})
        for free in [13267999999,13268000000]:
            with patch.object(c.shutil,'disk_usage',return_value=types.SimpleNamespace(free=free)):
                if free<13268000000:
                    with self.assertRaisesRegex(c.CaptureError,'DISK_HEADROOM'):c.check_depth_capacity(Path('x'))
                else:c.check_depth_capacity(Path('x'))

    async def test_capacity_refusal_writes_only_an_incomplete_trailer(self):
        for code in ('STORAGE','EVENT'):
            with self.subTest(reason=code), tempfile.TemporaryDirectory() as directory:
                path=Path(directory)/'journal'
                j=c.DepthJournal(path)
                self.assertEqual(j.max_bytes,768000000-4096)
                j.emit('START',{'ordersEnabled':False})
                if code=='STORAGE':j.max_bytes=j.bytes+238
                with patch.object(c,'EVENT_LIMIT',2 if code=='EVENT' else 2000000):
                    with self.assertRaisesRegex(c.CaptureError,'JOURNAL_'+code+'_BUDGET_EXCEEDED'):
                        j.emit('WS',{'f':'a'*400})
                with self.assertRaisesRegex(c.CaptureError,'REFUSED'):j.emit('WS',{})
                with self.assertRaisesRegex(c.CaptureError,'REFUSED'):await j.close(True)
                start,end=path.read_bytes().splitlines(keepends=True)
                row=json.loads(end);self.assertEqual(row['seq'],2)
                self.assertEqual(row['kind'],'END');self.assertLessEqual(len(end),c.END_RESERVE)
                self.assertFalse(row['payload']['complete']);self.assertFalse(row['payload']['ordersEnabled'])
                self.assertEqual(row['payload']['eventCount'],1)
                self.assertEqual(row['payload']['captureSha256'],hashlib.sha256(start).hexdigest())

    async def test_passive_file_io_drains_cancel_and_propagates_disk_errors(self):
        import threading
        from passive_io import file_operation, write_line
        loop=asyncio.get_running_loop()
        started=asyncio.Event()
        finish=threading.Event()
        def blocked():
            loop.call_soon_threadsafe(started.set)
            if not finish.wait(3):
                raise TimeoutError('test worker not released')
            raise OSError('test flush failure')
        task=asyncio.create_task(file_operation(blocked))
        try:
            await asyncio.wait_for(started.wait(),2)
            task.cancel()
            await asyncio.sleep(0)
            self.assertFalse(task.done())
        finally:
            finish.set()
        with self.assertRaisesRegex(OSError,'test flush failure'):
            await task
        with self.assertRaisesRegex(OSError,'short observation write'):
            await file_operation(write_line,types.SimpleNamespace(write=lambda line:0),'event')
    async def test_passive_file_io_preserves_order_and_flush(self):
        from passive_io import file_operation, write_line
        calls=[]
        def append(line):
            calls.append(line)
            return len(line)
        stream=types.SimpleNamespace(write=append,flush=lambda:calls.append('flush'))
        for line in ('first','second'):
            await file_operation(write_line,stream,line)
        self.assertEqual(calls,['first','flush','second','flush'])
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
                        channel=msg['params']['channels'][0];sid={'cfbenchmarks_value':1,'cfbenchmarks_value_5hz':2,'orderbook_delta':3,'market_lifecycle_v2':4}[channel]
                        return json.dumps({'id':msg['id'],'type':'subscribed','msg':{'channel':channel,'sid':sid}})
                if not self.queue and not self.done:
                    self.done=True
                    self.queue=[{'type':'event_fee_update','sid':4,'seq':1,'msg':{'event_ticker':'UNRELATED-TEST','fee_multiplier_override':99}},
                     {'type':'event_fee_update','sid':4,'seq':2,'msg':{'event_ticker':'KXBTC15M-SYNTHETIC','fee_multiplier_override':99}},reference('cfbenchmarks_value',OPEN-500,1,1),reference(t=OPEN-500,seq=1,sid=2),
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
            try:await asyncio.wait_for(collector.websocket(),timeout=2)
            except asyncio.CancelledError:pass
        initial=[x for x in sent if x['cmd']=='subscribe'];self.assertEqual({x['params']['channels'][0] for x in initial},set(c.CHANNELS))
        for m in initial:
            if m['params']['channels'][0]=='orderbook_delta':self.assertEqual(m['params']['update_interval_ms'],0);self.assertIs(m['params']['use_yes_price'],False)
            elif m['params']['channels'][0]=='market_lifecycle_v2':self.assertEqual(m['params'],{'channels':['market_lifecycle_v2']})
            else:self.assertEqual(m['params']['index_ids'],['BRTI']);self.assertNotIn('market_tickers',m['params'])
        self.assertEqual([e[1] for e in events if e[0]=='FEE_LIFECYCLE'],[{'action':'READY'},{'action':'OVERRIDE','eventTicker':'KXBTC15M-SYNTHETIC'}])
        self.assertEqual(sum(e[0]=='REFERENCE' for e in events),2);self.assertEqual(sum(e[0]=='WS' for e in events),1)
        self.assertFalse(any(x['cmd'] not in ('subscribe','update_subscription') for x in sent))


def authority_rows(now=OPEN):
    """Synthetic validation fixture, never a provider or financial attestation."""
    rows=[]
    for mode in ('REVIEWED','DURABLE'):
        row={'market':MARKET,'mode':mode,'receiptId':'fixture-'+mode,'publicationDigest':'a'*64,'apiEvidenceDigest':'b'*64,
             'observedAtMs':now,'marketVerifiedAtMs':now,'validFromMs':now-1000,'validUntilMs':now+60000,
             'entryRatePpm':70000,'exitRatePpm':70000,'entryMultiplierPpm':1000000,'exitMultiplierPpm':1000000,
             'settlementFeeMicrosPerHundredth':'0','rounding':'CONSERVATIVE_CENTICONTRACT_CASH','provenance':'SUPPLIED_AUTHORITY_EXPORT'}
        rows.append({**row,'termsDigest':c.base.digest(row)})
    return rows

def rehash(row):
    row['termsDigest']=c.base.digest({k:v for k,v in row.items() if k!='termsDigest'})
    return row

class ReadinessTests(unittest.TestCase):
    def test_current_original_fee_rows_pass_without_retimestamping_or_writes(self):
        with tempfile.TemporaryDirectory() as d:
            p=Path(d)/'fees.json';p.write_text(c.base.canonical(authority_rows()),encoding='utf-8');before=p.read_bytes()
            self.assertEqual(c.fee_export_preflight(p,['REVIEWED','DURABLE'],OPEN),p.resolve())
            self.assertEqual(p.read_bytes(),before)
    def test_stale_and_cross_market_modes_do_not_claim_matched_fee_readiness(self):
        with tempfile.TemporaryDirectory() as d:
            p=Path(d)/'fees.json';rows=authority_rows();p.write_text(c.base.canonical(rows),encoding='utf-8')
            with self.assertRaisesRegex(c.CaptureError,'CURRENT_MATCHED_FEE_MODES_REQUIRED'):c.fee_export_preflight(p,['REVIEWED','DURABLE'],OPEN+5001)
            rows[1]['market']='KXBTC15M-DIFFERENT-00';rehash(rows[1]);p.write_text(c.base.canonical(rows),encoding='utf-8')
            with self.assertRaisesRegex(c.CaptureError,'CURRENT_MATCHED_FEE_MODES_REQUIRED'):c.fee_export_preflight(p,['REVIEWED','DURABLE'],OPEN)
    def test_split_fresh_receipts_on_same_market_do_not_count_as_a_pair(self):
        with tempfile.TemporaryDirectory() as d:
            p=Path(d)/'fees.json'
            for name,value in (('marketVerifiedAtMs',OPEN-1),('apiEvidenceDigest','e'*64),('receiptId','fixture-REVIEWED')):
                rows=authority_rows()
                rows[1][name]=value
                rehash(rows[1])
                p.write_text(c.base.canonical(rows),encoding='utf-8')
                with self.subTest(name=name), self.assertRaisesRegex(c.CaptureError,'CURRENT_MATCHED_FEE_MODES_REQUIRED'):
                    c.fee_export_preflight(p,['REVIEWED','DURABLE'],OPEN)
    def test_poller_never_backdates_late_pair_or_emits_a_partial_pair(self):
        with tempfile.TemporaryDirectory() as d:
            p=Path(d)/'fees.json'; events=[]; gaps=[]
            fake=types.SimpleNamespace(fee_file=p,exp=plan(),markets={MARKET:{}},fee_seen=set(),
                        journal=types.SimpleNamespace(emit=lambda kind,row:events.append((kind,row))),gap=gaps.append)
            p.write_text(c.base.canonical(authority_rows(OPEN)[:1]))
            with patch.object(c.base,'now_ms',return_value=OPEN):
                asyncio.run(c.FinalMinuteCollector.fees(fake))
            self.assertEqual(events,[])
            self.assertEqual(gaps,['FEE_EXPORT_UNAVAILABLE'])
            p.write_text(c.base.canonical(authority_rows(OPEN+1000)))
            with patch.object(c.base,'now_ms',return_value=OPEN+1000):
                asyncio.run(c.FinalMinuteCollector.fees(fake))
                asyncio.run(c.FinalMinuteCollector.fees(fake))
            self.assertEqual(len(events),2)
            self.assertEqual({r['marketVerifiedAtMs'] for _,r in events},{OPEN+1000})
    def test_future_malformed_or_unverified_terms_are_not_accepted_by_preflight(self):
        with tempfile.TemporaryDirectory() as d:
            p=Path(d)/'fees.json'
            changes=[{'observedAtMs':OPEN+1},{'entryRatePpm':True},{'entryRatePpm':1000001},
                     {'provenance':'SYNTHETIC'},{'settlementFeeMicrosPerHundredth':'-1'},
                     {'validFromMs':OPEN+1},{'receiptId':'bad\nidentity'},{'rounding':'GUESSED'}]
            for change in changes:
                rows=authority_rows();rows[0].update(change);rehash(rows[0]);p.write_text(c.base.canonical(rows),encoding='utf-8')
                with self.subTest(change=change),self.assertRaises(c.CaptureError):c.fee_export_preflight(p,['REVIEWED'],OPEN)
            rows=authority_rows();rows[0]['termsDigest']='f'*64;p.write_text(c.base.canonical(rows),encoding='utf-8')
            with self.assertRaisesRegex(c.CaptureError,'FEE_EXPORT_DIGEST_INVALID'):c.fee_export_preflight(p,['REVIEWED'],OPEN)
    def test_fee_mode_names_and_missing_exports_are_explicit(self):
        for modes in ([],['LIVE'],['DURABLE','DURABLE']):
            with self.assertRaisesRegex(c.CaptureError,'PLAN_FEE_MODES_INVALID'):c.fee_export_preflight(None,modes,OPEN)
        with self.assertRaisesRegex(c.CaptureError,'INDEPENDENT_FEE_EXPORT_REQUIRED'):c.fee_export_preflight(None,['REVIEWED'],OPEN)
    def test_all_missing_local_prerequisites_report_together_with_no_network(self):
        with patch.dict(os.environ,{},clear=True),patch.object(c.subprocess,'run',return_value=types.SimpleNamespace(stdout='')), \
             patch('importlib.metadata.version',side_effect=RuntimeError('not installed')):
            r=c.local_readiness()
        self.assertFalse(r['localPrerequisitesReady']);self.assertEqual(r['networkRequests'],0)
        self.assertEqual(set(r['blockers']),{'ISOLATED_PINNED_DEPENDENCIES_REQUIRED','DEDICATED_READ_ONLY_CREDENTIALS_MISSING','INDEPENDENT_FEE_EXPORT_REQUIRED'})
        self.assertFalse(r['readOnlyScopeVerified']);self.assertFalse(r['feedEntitlementsVerified'])
    def test_ready_local_files_do_not_claim_provider_scope_or_feed_entitlement(self):
        pins={'websockets':'17.4','cryptography':'51.0.0','cffi':'2.1.1','pycparser':'3.12'}
        with tempfile.TemporaryDirectory() as d:
            p=Path(d)/'fees.json';p.write_text(c.base.canonical(authority_rows()),encoding='utf-8')
            with patch.dict(os.environ,{c.base.KEY_ID_ENV:'never-output-this-id',c.base.KEY_FILE_ENV:'never-output-this-path'},clear=True), \
                 patch.object(c.subprocess,'run',return_value=types.SimpleNamespace(stdout='')), \
                 patch('importlib.metadata.version',side_effect=lambda name:pins[name]), \
                 patch.object(c.ReadOnlyAuthentication,'from_environment',return_value=object()),patch.object(c.base,'now_ms',return_value=OPEN):
                r=c.local_readiness(p)
            self.assertTrue(r['localPrerequisitesReady']);self.assertEqual(r['blockers'],[])
            self.assertFalse(r['readOnlyScopeVerified']);self.assertFalse(r['feedEntitlementsVerified']);self.assertFalse(r['captureRun'])
            self.assertNotIn('never-output',json.dumps(r));self.assertEqual(r['ordersSubmitted'],0)
    def test_secret_bearing_key_exceptions_do_not_escape_readiness(self):
        with patch.dict(os.environ,{c.base.KEY_ID_ENV:'hidden-id',c.base.KEY_FILE_ENV:'hidden-path'},clear=True), \
             patch.object(c.subprocess,'run',return_value=types.SimpleNamespace(stdout='')), \
             patch.object(c.ReadOnlyAuthentication,'from_environment',side_effect=ValueError('PRIVATE KEY hidden-path hidden-id')):
            r=c.local_readiness()
        self.assertIn('DEDICATED_READ_ONLY_KEY_FILE_INVALID',r['blockers'])
        for forbidden in ('PRIVATE KEY','hidden-path','hidden-id'):self.assertNotIn(forbidden,json.dumps(r))

class StudyPreflightTests(unittest.IsolatedAsyncioTestCase):
    async def test_stale_fees_stop_one_command_before_provider_verification_or_output_creation(self):
        import run_study as runner
        from unittest.mock import AsyncMock
        auth=types.SimpleNamespace(verify=AsyncMock(side_effect=AssertionError('NO_PROVIDER_CALL_ALLOWED')))
        with tempfile.TemporaryDirectory() as d:
            p=Path(d)/'fees.json';p.write_text(c.base.canonical(authority_rows()),encoding='utf-8');out=Path(d)/'should-not-exist'
            args=types.SimpleNamespace(fee_export=str(p),fee_modes='REVIEWED,DURABLE',directory=str(out),id='test',start=None,markets=1)
            with patch.object(c.ReadOnlyAuthentication,'from_environment',return_value=auth),patch.object(c.base,'now_ms',return_value=OPEN+5001):
                with self.assertRaisesRegex(c.CaptureError,'CURRENT_MATCHED_FEE_MODES_REQUIRED'):await runner.run(args)
            auth.verify.assert_not_awaited();self.assertFalse(out.exists())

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
