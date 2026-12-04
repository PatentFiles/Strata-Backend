"""Offline collector tests: no credentials or provider requests are used."""
import asyncio, base64, hashlib, json, os, tempfile, unittest
from pathlib import Path
from unittest.mock import patch
from types import SimpleNamespace
import capture as c
OPEN = 1_796_256_000_000
OPEN -= OPEN % c.WINDOW_MS
MARKET = 'KXBTC15M-CAPTURE-FIXTURE'
def experiment():
    return {'schemaVersion':1,'id':'synthetic-python-fixture','datasetKind':'SYNTHETIC',
      'baseCommit':'a'*40,'championParameterHash':c.CHAMPION_HASH,'registeredAtMs':OPEN-2000,
      'captureStartMs':OPEN,'captureEndMs':OPEN+c.WINDOW_MS,'holdoutStartMs':OPEN,
      'settlementGraceMs':10000,'stakeMicros':'5000000','initialCashMicros':'25000000',
      'latencyMs':[0,250,1000],'liquidityHaircutPpm':500000,'primaryVariant':'RETAIN_ALL',
      'minimumHoldoutMarkets':1,'minimumHoldoutDays':1}
class SecurityTests(unittest.TestCase):
    def test_only_dedicated_credentials_are_considered(self):
        with patch.dict(os.environ, {'KALSHI_API_KEY':'not-a-research-key','DATABASE_URL':'must-not-read'}, clear=True):
            with self.assertRaisesRegex(c.CaptureError,'DEDICATED_READ_ONLY_CREDENTIALS_MISSING'):
                c.ReadOnlyAuthentication.from_environment()
    def test_read_scope_is_exact_and_failed_recheck_revokes_verified_state(self):
        auth=c.ReadOnlyAuthentication('synthetic-key-id',None)
        auth.verify_payload({'api_keys':[{'api_key_id':'synthetic-key-id','scopes':['read']}]})
        self.assertTrue(auth.verified)
        for scopes in ([],['write'],['read','write'],['read','read'],None):
            with self.assertRaises(c.CaptureError):
                auth.verify_payload({'api_keys':[{'api_key_id':'synthetic-key-id','scopes':scopes}]})
            self.assertFalse(auth.verified)
        with self.assertRaises(c.CaptureError):auth.verify_payload({'api_keys':[{'api_key_id':'other','scopes':['read']}]})
    def test_signing_denies_orders_and_unverified_websocket(self):
        auth=c.ReadOnlyAuthentication('synthetic-key-id',None)
        for path in ('/trade-api/v2/portfolio/orders','/trade-api/v2/api_keys?x=1','/trade-api/ws/v2'):
            with self.assertRaises(c.CaptureError):auth.headers(path)
    def test_rsa_and_ed25519_signatures_use_exact_get_path(self):
        from cryptography.hazmat.primitives.asymmetric import rsa,ed25519,padding
        from cryptography.hazmat.primitives import hashes
        for key in [rsa.generate_private_key(public_exponent=65537,key_size=2048),ed25519.Ed25519PrivateKey.generate()]:
            auth=c.ReadOnlyAuthentication('synthetic-key-id',key)
            with patch.object(c,'now_ms',return_value=OPEN):headers=auth.headers('/trade-api/v2/api_keys')
            message=(str(OPEN)+'GET/trade-api/v2/api_keys').encode('ascii')
            signature=base64.b64decode(headers['KALSHI-ACCESS-SIGNATURE'])
            if isinstance(key,rsa.RSAPrivateKey):
                key.public_key().verify(signature,message,padding.PSS(mgf=padding.MGF1(hashes.SHA256()),salt_length=32),hashes.SHA256())
            else:key.public_key().verify(signature,message)
    def test_network_allowlist_rejects_exfiltration_and_account_paths(self):
        for url in [c.BTC,c.API+'/markets/'+MARKET,c.API+'/series/KXBTC15M',c.API+'/markets?series_ticker=KXBTC15M&limit=100']:c.allowed_get(url)
        for url in ['http://external-api.kalshi.com/trade-api/v2/markets/'+MARKET,
                    'https://external-api.kalshi.com.evil.test/trade-api/v2/markets/'+MARKET,
                    c.API+'/portfolio/balance',c.API+'/portfolio/orders',c.API+'/api_keys',
                    c.API+'/markets?series_ticker=OTHER',c.BTC+'?private=1']:
            with self.assertRaises(c.CaptureError):c.allowed_get(url)
        with self.assertRaises(c.CaptureError):c.allowed_get(c.BTC,authenticated=True)
        c.allowed_get(c.API+'/api_keys',authenticated=True)
    def test_http_redirect_never_reuses_authentication(self):
        with self.assertRaisesRegex(c.CaptureError,'HTTP_REDIRECT_DENIED'):
            c.NoRedirect().redirect_request(None,None,302,'',{},'https://evil.test/')
    def test_public_frames_remove_order_and_account_metadata(self):
        raw={'type':'orderbook_delta','seq':3,'sid':1,'sending_ts_ms':OPEN,'headers':'secret',
             'msg':{'market_ticker':MARKET,'clock':4,'price_dollars':'0.5200','delta_fp':'-0.01',
                    'side':'yes','ts_ms':OPEN,'client_order_id':'private','subaccount':5,'user_id':'private'}}
        value=c.public_frame(raw);text=c.canonical(value)
        for field in ('secret','private','client_order_id','subaccount','user_id'):self.assertNotIn(field,text)
        self.assertEqual(value['msg']['delta_fp'],'-0.01')
        with self.assertRaises(c.CaptureError):c.public_frame({'type':'fill','msg':{}})
    def test_experiment_validation_and_canonical_hash(self):
        self.assertEqual(c.canonical({'b':[True,1],'a':'x'}),'\x7b"a":"x","b":[true,1]\x7d')
        with tempfile.TemporaryDirectory() as directory:
            path=Path(directory)/'experiment.json';valid=experiment();path.write_text(c.canonical(valid),encoding='utf-8')
            self.assertEqual(c.load_experiment(path),valid)
            for changed in ({'extra':1},{'stakeMicros':'5000001'},{'latencyMs':[0,0]},
                            {'registeredAtMs':OPEN},{'holdoutStartMs':OPEN+1},{'championParameterHash':'0'*64}):
                path.write_text(c.canonical({**valid,**changed}),encoding='utf-8')
                with self.assertRaises(c.CaptureError):c.load_experiment(path)
class AsyncCollectorTests(unittest.IsolatedAsyncioTestCase):
    async def test_exclusive_journal_and_exact_byte_digest(self):
        with tempfile.TemporaryDirectory() as directory:
            path=Path(directory)/'capture.jsonl';journal=c.Journal(path)
            journal.emit('START',{'ordersEnabled':False});journal.emit('BTC',{'source':c.SOURCE,'price':'100000.01','providerAtMs':c.now_ms()})
            await journal.close(True);lines=path.read_bytes().splitlines(keepends=True);end=json.loads(lines[-1])
            self.assertEqual(end['seq'],3);self.assertEqual(end['payload']['eventCount'],2)
            self.assertEqual(end['payload']['captureSha256'],hashlib.sha256(b''.join(lines[:-1])).hexdigest())
            with self.assertRaises(FileExistsError):c.Journal(path)
    async def test_queue_pressure_cannot_silently_drop(self):
        with tempfile.TemporaryDirectory() as directory:
            journal=c.Journal(Path(directory)/'capture.jsonl',queue_size=1);journal.emit('START',{'ordersEnabled':False})
            with self.assertRaisesRegex(c.CaptureError,'JOURNAL_BACKPRESSURE_DROP'):journal.emit('BTC',{})
            await journal.close(False);self.assertFalse(json.loads(journal.path.read_bytes().splitlines()[-1])['payload']['complete'])
    async def test_storage_budget_failure_is_explicit(self):
        with tempfile.TemporaryDirectory() as directory:
            journal=c.Journal(Path(directory)/'capture.jsonl',max_bytes=1)
            with self.assertRaisesRegex(c.CaptureError,'JOURNAL_STORAGE_BUDGET_EXCEEDED'):journal.emit('START',{})
            journal.max_bytes=10000;await journal.close(False)
    async def test_file_failure_never_certifies_completion(self):
        with tempfile.TemporaryDirectory() as directory:
            journal=c.Journal(Path(directory)/'capture.jsonl')
            with patch.object(journal,'_persist',side_effect=OSError('synthetic disk full')):
                journal.emit('START',{})
                with self.assertRaises(OSError):await journal.task
            with self.assertRaisesRegex(c.CaptureError,'JOURNAL_WRITER_FAILED'):await journal.close(True)
            self.assertTrue(journal.file.closed)
    async def test_ws_gap_requests_fresh_snapshot_not_repeat_subscribe(self):
        with tempfile.TemporaryDirectory() as directory:
            journal=c.Journal(Path(directory)/'capture.jsonl');auth=SimpleNamespace()
            async def verify():return None
            auth.verify=verify;auth.headers=lambda path:{'RESEARCH':'synthetic'}
            collector=c.Collector(experiment(),journal,auth)
            collector.markets={MARKET:{'open':c.now_ms()-1000,'close':c.now_ms()+900000,'settled':False}}
            frames=[{'type':'subscribed','msg':{'channel':'orderbook_delta','sid':1}},
                    {'type':'orderbook_snapshot','sid':1,'seq':1,'sending_ts_ms':c.now_ms(),'msg':{'market_ticker':MARKET}},
                    {'type':'orderbook_delta','sid':1,'seq':3,'sending_ts_ms':c.now_ms(),'msg':{'market_ticker':MARKET}}];sent=[]
            class FakeWs:
                async def send(self,message):sent.append(json.loads(message))
                async def recv(self):
                    frame=frames.pop(0)
                    if not frames:collector.stop.set()
                    return json.dumps(frame)
            class FakeConnect:
                def __init__(self,url,**kwargs):
                    assert url==c.WS and kwargs['proxy'] is None
                    assert isinstance(self.process_redirect(Exception()),c.CaptureError)
                async def __aenter__(self):return FakeWs()
                async def __aexit__(self,*args):return False
            with patch('websockets.asyncio.client.connect',FakeConnect):await asyncio.wait_for(collector.websocket(),timeout=3)
            await journal.close(False);self.assertEqual(sum(command['cmd']=='subscribe' for command in sent),1)
            self.assertGreaterEqual(sum(command['params'].get('action')=='get_snapshot' for command in sent),2)
            rows=[json.loads(line) for line in journal.path.read_text().splitlines()]
            self.assertTrue(any(row['kind']=='GAP' and row['payload']['reason']=='WS_SEQUENCE_GAP' for row in rows))
            self.assertTrue(all(command['cmd'] in ('subscribe','update_subscription') for command in sent))
    async def test_fee_export_preserves_original_clocks_and_rejects_synthetic_provenance(self):
        with tempfile.TemporaryDirectory() as directory:
            folder=Path(directory);journal=c.Journal(folder/'capture.jsonl');export=folder/'fees.json';row={k:0 for k in c.FEE_KEYS}
            row.update(market=MARKET,mode='REVIEWED',receiptId='fixture',publicationDigest='b'*64,
                       apiEvidenceDigest='c'*64,observedAtMs=1,marketVerifiedAtMs=1,validFromMs=1,validUntilMs=2,
                       entryRatePpm=70000,exitRatePpm=70000,entryMultiplierPpm=1000000,exitMultiplierPpm=1000000,
                       settlementFeeMicrosPerHundredth='0',rounding='CONSERVATIVE_CENTICONTRACT_CASH',provenance='SYNTHETIC')
            row['termsDigest']=c.digest({k:v for k,v in row.items() if k!='termsDigest'})
            export.write_text(json.dumps([row]),encoding='utf-8');collector=c.Collector(experiment(),journal,None,export)
            await collector.fees();row['provenance']='SUPPLIED_AUTHORITY_EXPORT';row['termsDigest']=c.digest({k:v for k,v in row.items() if k!='termsDigest'})
            export.write_text(json.dumps([row]),encoding='utf-8');await collector.fees();await collector.fees();await journal.close(False)
            fees=[json.loads(line) for line in journal.path.read_text().splitlines() if json.loads(line)['kind']=='FEE']
            self.assertEqual(len(fees),1);self.assertEqual(fees[0]['payload']['marketVerifiedAtMs'],1)
if __name__=='__main__':unittest.main(verbosity=2)
