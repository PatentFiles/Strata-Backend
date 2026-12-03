#!/usr/bin/env python3
"""Explicitly invoked, read-only capture. Never imports the trading application.
Only a separately supplied, provider-verified read-only key is accepted. No .env
loading, account balances, orders, key creation, database access or deployment.
"""
from __future__ import annotations
import argparse
import asyncio
import base64
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import time
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timezone
from typing import Any

API = 'https://external-api.kalshi.com/trade-api/v2'
WS = 'wss://external-api-ws.kalshi.com/trade-api/ws/v2'
BTC = 'https://api.exchange.coinbase.com/products/BTC-USD/ticker'
SOURCE = 'COINBASE_EXCHANGE_BTC_USD_TICKER'
CHAMPION_HASH = '314e7b49f5cd9782175dbb88fb7a05bbf80bb4c5e1458d0d48a15348b35f6161'
WINDOW_MS = 900_000
MAX_BODY = 2_000_000
TICKER = re.compile(r'^KXBTC15M-[A-Z0-9-]{1,90}$')
KEY_ID_ENV = 'STRATA_RESEARCH_KALSHI_KEY_ID'
KEY_FILE_ENV = 'STRATA_RESEARCH_KALSHI_PRIVATE_KEY_FILE'
ROOT = Path(__file__).resolve().parents[2]

def now_ms() -> int:
    return time.time_ns() // 1_000_000

def canonical(value: Any) -> str:
    return json.dumps(value, sort_keys=True, separators=(',', ':'), ensure_ascii=False, allow_nan=False)

def digest(value: Any) -> str:
    return hashlib.sha256(canonical(value).encode('utf-8')).hexdigest()

def iso_ms(value: Any) -> int:
    if not isinstance(value, str) or len(value) > 64:
        raise ValueError('SOURCE_TIMESTAMP_INVALID')
    parsed = datetime.fromisoformat(value.replace('Z', '+00:00'))
    if parsed.tzinfo is None:
        raise ValueError('SOURCE_TIMEZONE_REQUIRED')
    return int(parsed.timestamp() * 1000)

def source_commit() -> str:
    result = subprocess.run(['git', '-C', str(ROOT), 'rev-parse', 'HEAD'], check=True,
                            capture_output=True, text=True, timeout=10)
    return result.stdout.strip()

class CaptureError(Exception):
    """Only fixed, non-secret error codes may escape the capture boundary."""

class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        raise CaptureError('HTTP_REDIRECT_DENIED')

def allowed_get(url: str, authenticated: bool = False) -> None:
    parsed = urllib.parse.urlsplit(url)
    if parsed.username or parsed.password or parsed.fragment or parsed.scheme != 'https':
        raise CaptureError('URL_NOT_ALLOWLISTED')
    if authenticated:
        if url != API + '/api_keys':
            raise CaptureError('AUTHENTICATED_PATH_DENIED')
        return
    if url == BTC:
        return
    if parsed.netloc != 'external-api.kalshi.com':
        raise CaptureError('HOST_NOT_ALLOWLISTED')
    path = parsed.path
    if path == '/trade-api/v2/markets':
        query = urllib.parse.parse_qs(parsed.query)
        if query.get('series_ticker') != ['KXBTC15M'] or set(query) - {'series_ticker','min_close_ts','max_close_ts','limit','cursor'}:
            raise CaptureError('DISCOVERY_SCOPE_DENIED')
        return
    if path == '/trade-api/v2/series/KXBTC15M' and not parsed.query:
        return
    match = re.fullmatch(r'/trade-api/v2/(markets|events)/(KXBTC15M-[A-Z0-9-]{1,90})', path)
    if match and (not parsed.query or match[1] == 'events' and parsed.query == 'with_nested_markets=true'):
        return
    raise CaptureError('PATH_NOT_ALLOWLISTED')

def get_json(url: str, headers: dict[str, str] | None = None) -> tuple[dict, int, int]:
    allowed_get(url, authenticated=bool(headers))
    request_at = now_ms()
    request = urllib.request.Request(url, headers={'User-Agent':'Strata-orders-off-research/1', **(headers or {})}, method='GET')
    with urllib.request.build_opener(NoRedirect()).open(request, timeout=3.5) as response:
        body = response.read(MAX_BODY + 1)
        received = now_ms()
        if len(body) > MAX_BODY:
            raise CaptureError('RESPONSE_TOO_LARGE')
        value = json.loads(body)
        if not isinstance(value, dict):
            raise CaptureError('RESPONSE_OBJECT_REQUIRED')
        return value, request_at, received

class ReadOnlyAuthentication:
    def __init__(self, key_id: str, private_key: Any):
        self._key_id = key_id
        self._key = private_key
        self.verified = False

    @classmethod
    def from_environment(cls):
        # Deliberately ignore every trading credential and all application .env files.
        key_id, key_file = os.environ.get(KEY_ID_ENV), os.environ.get(KEY_FILE_ENV)
        if not key_id or not key_file:
            raise CaptureError('DEDICATED_READ_ONLY_CREDENTIALS_MISSING')
        if not re.fullmatch(r'[A-Za-z0-9-]{16,128}', key_id):
            raise CaptureError('RESEARCH_KEY_ID_INVALID')
        path = Path(key_file).expanduser().resolve(strict=True)
        if path.is_relative_to(ROOT) or not path.is_file() or path.stat().st_size > 16_384:
            raise CaptureError('PRIVATE_KEY_MUST_BE_A_SMALL_FILE_OUTSIDE_REPOSITORY')
        if os.name != 'nt' and path.stat().st_mode & 0o077:
            raise CaptureError('PRIVATE_KEY_FILE_PERMISSIONS_TOO_BROAD')
        from cryptography.hazmat.primitives.serialization import load_pem_private_key
        return cls(key_id, load_pem_private_key(path.read_bytes(), password=None))

    def headers(self, path: str) -> dict[str, str]:
        if path not in ('/trade-api/v2/api_keys', '/trade-api/ws/v2'):
            raise CaptureError('SIGNING_PATH_DENIED')
        if path.endswith('/ws/v2') and not self.verified:
            raise CaptureError('READ_ONLY_SCOPE_NOT_VERIFIED')
        from cryptography.hazmat.primitives import hashes
        from cryptography.hazmat.primitives.asymmetric import padding, rsa, ed25519
        timestamp = str(now_ms())
        message = (timestamp + 'GET' + path).encode('ascii')
        if isinstance(self._key, ed25519.Ed25519PrivateKey):
            signature = self._key.sign(message)
        elif isinstance(self._key, rsa.RSAPrivateKey) and self._key.key_size >= 2048:
            signature = self._key.sign(message, padding.PSS(mgf=padding.MGF1(hashes.SHA256()), salt_length=32), hashes.SHA256())
        else:
            raise CaptureError('RESEARCH_KEY_ALGORITHM_UNSUPPORTED')
        return {'KALSHI-ACCESS-KEY':self._key_id, 'KALSHI-ACCESS-TIMESTAMP':timestamp,
                'KALSHI-ACCESS-SIGNATURE':base64.b64encode(signature).decode('ascii')}

    def verify_payload(self, payload: dict) -> None:
        self.verified = False
        keys = payload.get('api_keys')
        matches = [k for k in keys if isinstance(k, dict) and k.get('api_key_id') == self._key_id] if isinstance(keys, list) else []
        if len(matches) != 1 or matches[0].get('scopes') != ['read']:
            raise CaptureError('DEDICATED_READ_ONLY_SCOPE_REQUIRED')
        # Never print or persist this response; it contains other key identities.
        self.verified = True

    async def verify(self):
        payload, _, _ = await asyncio.to_thread(get_json, API + '/api_keys', self.headers('/trade-api/v2/api_keys'))
        self.verify_payload(payload)

class Journal:
    """Bounded queue, one writer, exclusive-create and a terminal byte digest.
    Queue/disk failure aborts collection; a truncated journal never qualifies.
    """
    def __init__(self, path: Path, queue_size: int = 4096, max_bytes: int = 4_000_000_000):
        path.parent.mkdir(parents=True, exist_ok=True)
        self.file = path.open('xb')
        self.path = path
        self.queue: asyncio.Queue[bytes | None] = asyncio.Queue(queue_size)
        self.sha = hashlib.sha256()
        self.seq = 0
        self.bytes = 0
        self.max_bytes = max_bytes
        self.max_write_ms = 0.0
        self.failure: BaseException | None = None
        self.first_clock = (now_ms(), time.monotonic_ns())
        self.task = asyncio.create_task(self._write())

    def emit(self, kind: str, payload: dict, received: int | None = None, requested: int | None = None):
        if self.failure:
            raise CaptureError('JOURNAL_WRITER_FAILED')
        available, mono = now_ms(), time.monotonic_ns()
        if abs((available - self.first_clock[0]) - (mono - self.first_clock[1]) / 1_000_000) > 250:
            raise CaptureError('CAPTURE_CLOCK_JUMP')
        self.seq += 1
        event = {'schemaVersion':1,'seq':self.seq,'kind':kind,'availableAtMs':available,
                 'receivedAtMs':available if received is None else received,'monotonicNs':str(mono),'payload':payload}
        if requested is not None:
            event['requestStartedAtMs'] = requested
        line = (canonical(event) + '\n').encode('utf-8')
        if len(line) > MAX_BODY:
            raise CaptureError('JOURNAL_EVENT_TOO_LARGE')
        self.bytes += len(line)
        if self.bytes > self.max_bytes:
            raise CaptureError('JOURNAL_STORAGE_BUDGET_EXCEEDED')
        try:
            self.queue.put_nowait(line)
        except asyncio.QueueFull:
            raise CaptureError('JOURNAL_BACKPRESSURE_DROP') from None

    def _persist(self, batch: list[bytes]):
        started = time.monotonic_ns()
        for line in batch:
            self.file.write(line)
            self.sha.update(line)
        self.file.flush()
        os.fsync(self.file.fileno())
        self.max_write_ms = max(self.max_write_ms, (time.monotonic_ns() - started) / 1_000_000)

    async def _write(self):
        try:
            while True:
                first = await self.queue.get()
                if first is None:
                    self.queue.task_done()
                    return
                batch = [first]
                while len(batch) < 256 and not self.queue.empty():
                    item = self.queue.get_nowait()
                    if item is None:
                        raise CaptureError('JOURNAL_CLOSE_ORDER_INVALID')
                    batch.append(item)
                await asyncio.to_thread(self._persist, batch)
                for _ in batch:
                    self.queue.task_done()
        except BaseException as error:
            self.failure = error
            raise

    async def close(self, complete: bool):
        try:
            if self.failure:
                raise CaptureError('JOURNAL_WRITER_FAILED')
            await asyncio.wait_for(self.queue.join(), timeout=30)
            self.emit('END', {'complete':complete,'eventCount':self.seq,'captureSha256':self.sha.hexdigest(),
                              'maximumPersistBatchMs':round(self.max_write_ms,3),'ordersEnabled':False})
            await asyncio.wait_for(self.queue.join(), timeout=30)
            await self.queue.put(None)
            await self.task
        finally:
            self.file.close()

EXPERIMENT_KEYS = {'schemaVersion','id','datasetKind','baseCommit','championParameterHash',
    'registeredAtMs','captureStartMs','captureEndMs','holdoutStartMs','settlementGraceMs',
    'stakeMicros','initialCashMicros','latencyMs','liquidityHaircutPpm','primaryVariant',
    'minimumHoldoutMarkets','minimumHoldoutDays'}
FEE_KEYS = {'market','mode','receiptId','publicationDigest','apiEvidenceDigest','observedAtMs',
    'marketVerifiedAtMs','validFromMs','validUntilMs','entryRatePpm','exitRatePpm',
    'entryMultiplierPpm','exitMultiplierPpm','settlementFeeMicrosPerHundredth',
    'rounding','provenance','termsDigest'}

def load_experiment(path: Path) -> dict:
    if path.stat().st_size > 16_384:
        raise CaptureError('EXPERIMENT_TOO_LARGE')
    x = json.loads(path.read_text(encoding='utf-8'))
    return validate_experiment(x)

def validate_experiment(x: Any) -> dict:
    if not isinstance(x, dict) or set(x) != EXPERIMENT_KEYS:
        raise CaptureError('EXPERIMENT_FIELDS_INVALID')
    if x['schemaVersion'] != 1 or x['datasetKind'] not in ('EMPIRICAL','SYNTHETIC') or x['championParameterHash'] != CHAMPION_HASH:
        raise CaptureError('EXPERIMENT_IDENTITY_INVALID')
    if not re.fullmatch(r'[a-f0-9]{40}', x['baseCommit']) or not re.fullmatch(r'[A-Za-z0-9._:-]{1,128}', x['id']):
        raise CaptureError('EXPERIMENT_IDENTITY_INVALID')
    for key in ('registeredAtMs','captureStartMs','captureEndMs','holdoutStartMs','settlementGraceMs',
                'liquidityHaircutPpm','minimumHoldoutMarkets','minimumHoldoutDays'):
        if type(x[key]) is not int or x[key] < 0:
            raise CaptureError('EXPERIMENT_INTEGER_INVALID')
    start, end = x['captureStartMs'], x['captureEndMs']
    if not 0 < x['registeredAtMs'] < start <= x['holdoutStartMs'] < end or end - start > 7*86_400_000:
        raise CaptureError('EXPERIMENT_WINDOW_INVALID')
    if start % WINDOW_MS or end % WINDOW_MS or x['holdoutStartMs'] % WINDOW_MS or x['settlementGraceMs'] > 3_600_000:
        raise CaptureError('EXPERIMENT_WINDOW_INVALID')
    for key in ('stakeMicros','initialCashMicros'):
        if not isinstance(x[key], str) or not re.fullmatch(r'(0|[1-9][0-9]{0,15})', x[key]):
            raise CaptureError('RESEARCH_CASH_LIMIT_INVALID')
    if not 0 < int(x['stakeMicros']) <= 5_000_000 or not int(x['stakeMicros']) <= int(x['initialCashMicros']) <= 1_000_000_000:
        raise CaptureError('RESEARCH_CASH_LIMIT_INVALID')
    if not 1 <= x['liquidityHaircutPpm'] <= 1_000_000 or not 1 <= x['minimumHoldoutMarkets'] <= 10_000 or not 1 <= x['minimumHoldoutDays'] <= 365:
        raise CaptureError('EXPERIMENT_THRESHOLD_INVALID')
    if x['primaryVariant'] not in ('RETAIN_ALL','CLEAR_ALL','RETAIN_CONFIRM_ONLY','CLEAR_CONFIRM_ONLY'):
        raise CaptureError('PRIMARY_VARIANT_INVALID')
    latency = x['latencyMs']
    if not isinstance(latency, list) or not 1 <= len(latency) <= 8 or any(type(v) is not int or not 0 <= v <= 10_000 for v in latency) or len(set(latency)) != len(latency):
        raise CaptureError('LATENCY_SCENARIOS_INVALID')
    return x

def public_frame(raw: Any) -> dict:
    if not isinstance(raw, dict) or raw.get('type') not in ('subscribed','unsubscribed','ok','error','orderbook_snapshot','orderbook_delta'):
        raise CaptureError('WS_MESSAGE_TYPE_UNEXPECTED')
    msg = raw.get('msg', {})
    if not isinstance(msg, dict):
        raise CaptureError('WS_MESSAGE_INVALID')
    # Never retain a client order identifier, subaccount, user ID, free-text
    # error, or unknown extension accidentally supplied by an upstream source.
    keep = {'market_ticker','clock','yes_dollars_fp','no_dollars_fp','price_dollars',
            'delta_fp','side','ts_ms','channel','sid','code','market_tickers'}
    return {**{k:raw[k] for k in ('type','sid','seq','sending_ts_ms') if k in raw},
            'msg':{k:v for k,v in msg.items() if k in keep}}

class Collector:
    def __init__(self, experiment: dict, journal: Journal, auth: ReadOnlyAuthentication,
                 fee_file: Path | None = None):
        self.exp, self.journal, self.auth, self.fee_file = experiment, journal, auth, fee_file
        self.stop = asyncio.Event()
        self.markets: dict[str, dict] = {}
        self.fee_seen: set[str] = set()
        self.deadline = experiment['captureEndMs'] + experiment['settlementGraceMs']

    def gap(self, reason: str, market: str | None = None):
        self.journal.emit('GAP', {'reason':reason, **({'market':market} if market else {})})

    async def cadence(self, seconds: float, operation):
        while not self.stop.is_set():
            started = time.monotonic()
            await operation()
            delay = max(0.01, seconds - (time.monotonic() - started))
            try:
                await asyncio.wait_for(self.stop.wait(), delay)
            except TimeoutError:
                pass

    async def btc(self):
        try:
            raw, requested, received = await asyncio.to_thread(get_json, BTC)
            provider = iso_ms(raw.get('time'))
            price = raw.get('price')
            if not isinstance(price, str) or not re.fullmatch(r'\d+(?:\.\d{1,8})?', price) or provider > received:
                raise CaptureError('BTC_RESPONSE_INVALID')
            self.journal.emit('BTC', {'source':SOURCE,'price':price,'providerAtMs':provider}, received, requested)
        except (urllib.error.URLError, TimeoutError, ValueError, CaptureError) as error:
            if isinstance(error, CaptureError) and str(error).startswith('JOURNAL_'):
                raise
            self.gap('BTC_READ_FAILED')

    async def discover(self):
        try:
            window = now_ms() // WINDOW_MS * WINDOW_MS
            query = urllib.parse.urlencode({'series_ticker':'KXBTC15M','min_close_ts':window//1000 + 1,
                                           'max_close_ts':window//1000 + 2700,'limit':100})
            raw, _, _ = await asyncio.to_thread(get_json, API + '/markets?' + query)
            if raw.get('cursor') or not isinstance(raw.get('markets'), list):
                raise CaptureError('DISCOVERY_INCOMPLETE')
            for market in raw['markets']:
                ticker = market.get('ticker') if isinstance(market, dict) else None
                if not isinstance(ticker, str) or not TICKER.fullmatch(ticker):
                    continue
                opened, closed = iso_ms(market.get('open_time')), iso_ms(market.get('close_time'))
                if closed-opened == WINDOW_MS and closed > now_ms() and opened < self.exp['captureEndMs']:
                    # Discovery supplies ROUTING ONLY, never observation evidence.
                    self.markets.setdefault(ticker, {'open':opened,'close':closed,'settled':False})
            for ticker, m in list(self.markets.items()):
                if m['close'] + self.exp['settlementGraceMs'] < now_ms() or m['settled']:
                    del self.markets[ticker]
            if len(self.markets) > 12:
                raise CaptureError('TOO_MANY_CAPTURE_MARKETS')
        except (urllib.error.URLError, TimeoutError, ValueError, CaptureError):
            self.gap('MARKET_DISCOVERY_FAILED')

    async def metadata(self):
        # At most three market detail calls at once, independent of BTC cadence.
        semaphore = asyncio.Semaphore(3)
        async def one(ticker: str):
            async with semaphore:
                try:
                    raw, requested, received = await asyncio.to_thread(get_json, API + '/markets/' + ticker)
                    market = raw.get('market')
                    if not isinstance(market, dict) or market.get('ticker') != ticker:
                        raise CaptureError('MARKET_IDENTITY_INVALID')
                    self.journal.emit('MARKET', {'source':'KALSHI_EXACT_MARKET','market':market}, received, requested)
                    if ticker in self.markets and market.get('status') == 'finalized':
                        self.markets[ticker]['settled'] = True
                except (urllib.error.URLError, TimeoutError, ValueError, CaptureError) as error:
                    if isinstance(error, CaptureError) and str(error).startswith('JOURNAL_'):
                        raise
                    self.gap('EXACT_MARKET_READ_FAILED', ticker)
        await asyncio.gather(*(one(ticker) for ticker in list(self.markets)))

    async def fees(self):
        # An external authority export must already contain BOTH fee legs,
        # effective periods and original verification clocks. Never re-stamp it.
        if self.fee_file is None:
            return
        try:
            if self.fee_file.stat().st_size > MAX_BODY:
                raise CaptureError('FEE_EXPORT_TOO_LARGE')
            values = json.loads(await asyncio.to_thread(self.fee_file.read_text, encoding='utf-8'))
            if not isinstance(values, list) or len(values) > 1000:
                raise CaptureError('FEE_EXPORT_INVALID')
            for row in values:
                if not isinstance(row, dict) or set(row) != FEE_KEYS:
                    raise CaptureError('FEE_EXPORT_FIELDS_INVALID')
                key = digest(row)
                if key in self.fee_seen:
                    continue
                if row['provenance'] != 'SUPPLIED_AUTHORITY_EXPORT' or row['termsDigest'] != digest({k:v for k,v in row.items() if k != 'termsDigest'}):
                    raise CaptureError('FEE_EXPORT_PROVENANCE_INVALID')
                if row['observedAtMs'] > now_ms() or row['marketVerifiedAtMs'] > row['observedAtMs']:
                    raise CaptureError('FEE_EXPORT_CLOCK_INVALID')
                self.journal.emit('FEE', row)
                self.fee_seen.add(key)
            if len(self.fee_seen) > 500_000:
                raise CaptureError('FEE_EXPORT_RETENTION_LIMIT')
        except (OSError, ValueError, CaptureError) as error:
            if isinstance(error, CaptureError) and str(error).startswith('JOURNAL_'):
                raise
            self.gap('FEE_EXPORT_UNAVAILABLE')

    async def websocket(self):
        from websockets.asyncio.client import connect
        class NoRedirectConnect(connect):
            def process_redirect(self, exc):
                return CaptureError('WS_REDIRECT_DENIED')
        connection, backoff = 0, 1
        while not self.stop.is_set():
            try:
                await self.auth.verify()
                async with NoRedirectConnect(WS, additional_headers=self.auth.headers('/trade-api/ws/v2'),
                        proxy=None, open_timeout=10, close_timeout=3, ping_interval=10,
                        ping_timeout=10, max_size=MAX_BODY, max_queue=64) as ws:
                    connection += 1
                    sid, command, sequence, last_snapshot = None, 0, None, 0.0
                    subscribed: set[str] = set()
                    async def send(action: str, tickers: set[str]):
                        nonlocal command
                        if not tickers:
                            return
                        command += 1
                        params = {'market_tickers':sorted(tickers)}
                        if action == 'subscribe':
                            params.update(channels=['orderbook_delta'], update_interval_ms=0)
                            cmd = 'subscribe'
                        else:
                            if sid is None:
                                return
                            params.update(sids=[sid], action=action)
                            cmd = 'update_subscription'
                        await ws.send(canonical({'id':command,'cmd':cmd,'params':params}))
                    while not self.stop.is_set():
                        desired = {t for t,m in self.markets.items() if m['close'] > now_ms()}
                        added = desired - subscribed
                        if added:
                            await send('subscribe' if sid is None else 'add_markets', added)
                            subscribed |= added
                        removed = subscribed - desired
                        if sid is not None and removed:
                            await send('delete_markets', removed)
                            subscribed -= removed
                        if sid is not None and subscribed and time.monotonic() - last_snapshot >= 2:
                            await send('get_snapshot', subscribed)
                            last_snapshot = time.monotonic()
                        try:
                            message = await asyncio.wait_for(ws.recv(), timeout=0.25)
                        except TimeoutError:
                            continue
                        received = now_ms()
                        frame = public_frame(json.loads(message))
                        if frame['type'] == 'error':
                            raise CaptureError('WS_PROVIDER_ERROR')
                        if frame['type'] == 'subscribed':
                            if frame['msg'].get('channel') != 'orderbook_delta':
                                raise CaptureError('WS_CHANNEL_UNEXPECTED')
                            sid = frame['msg'].get('sid')
                            if type(sid) is not int or sid < 1:
                                raise CaptureError('WS_SUBSCRIPTION_INVALID')
                        seq = frame.get('seq')
                        if seq is not None:
                            if type(seq) is not int or seq < 1:
                                raise CaptureError('WS_SEQUENCE_INVALID')
                            if sequence is not None and seq != sequence + 1:
                                self.gap('WS_SEQUENCE_GAP')
                                await send('get_snapshot', subscribed)
                            sequence = seq
                        self.journal.emit('WS', {'connection':str(connection),'frame':frame}, received)
                        backoff = 1
            except asyncio.CancelledError:
                raise
            except Exception as error:
                if isinstance(error, CaptureError) and (str(error).startswith('JOURNAL_') or str(error) == 'CAPTURE_CLOCK_JUMP'):
                    raise
                self.gap('WS_DISCONNECTED_REQUIRES_FRESH_SNAPSHOT')
                await asyncio.sleep(backoff)
                backoff = min(30, backoff * 2)

    async def run(self):
        self.journal.emit('START', {'experimentDigest':digest(self.exp),'sourceCommit':self.exp['baseCommit'],
             'btcSource':SOURCE,'datasetKind':self.exp['datasetKind'],'ordersEnabled':False})
        await self.discover()
        tasks = [asyncio.create_task(self.cadence(1, self.btc)),
                 asyncio.create_task(self.cadence(1, self.metadata)),
                 asyncio.create_task(self.cadence(5, self.discover)),
                 asyncio.create_task(self.cadence(1, self.fees)),
                 asyncio.create_task(self.websocket())]
        complete = False
        try:
            while now_ms() < self.deadline:
                if self.journal.failure:
                    raise CaptureError('JOURNAL_WRITER_FAILED')
                for task in tasks:
                    if task.done():
                        task.result()
                        raise CaptureError('CAPTURE_PRODUCER_STOPPED')
                await asyncio.sleep(0.1)
            complete = True
        finally:
            self.stop.set()
            for task in tasks:
                task.cancel()
            await asyncio.gather(*tasks, return_exceptions=True)
            await self.journal.close(complete)

def write_plan(args):
    registered = now_ms()
    start = iso_ms(args.start) if args.start else (registered // WINDOW_MS + 2) * WINDOW_MS
    if start <= registered or start % WINDOW_MS:
        raise CaptureError('PLAN_START_MUST_BE_FUTURE_MARKET_BOUNDARY')
    exp = {'schemaVersion':1,'id':args.id,'datasetKind':'EMPIRICAL','baseCommit':source_commit(),
           'championParameterHash':CHAMPION_HASH,'registeredAtMs':registered,'captureStartMs':start,
           'captureEndMs':start + (args.development_markets + args.holdout_markets)*WINDOW_MS,
           'holdoutStartMs':start + args.development_markets*WINDOW_MS,'settlementGraceMs':900_000,
           'stakeMicros':'5000000','initialCashMicros':str(args.cash_micros),'latencyMs':[0,250,1000],
           'liquidityHaircutPpm':500_000,'primaryVariant':args.primary,
           'minimumHoldoutMarkets':args.holdout_markets,'minimumHoldoutDays':2}
    validate_experiment(exp)
    with Path(args.output).open('x', encoding='utf-8', newline='\n') as file:
        file.write(canonical(exp) + '\n')
    load_experiment(Path(args.output))
    print(canonical({'ok':True,'experimentDigest':digest(exp),'ordersEnabled':False}))

async def main_async(args):
    if args.command == 'plan':
        write_plan(args)
        return
    auth = ReadOnlyAuthentication.from_environment()
    await auth.verify()
    if args.command == 'check':
        print(canonical({'ok':True,'scope':'read','ordersEnabled':False}))
        return
    experiment = load_experiment(Path(args.experiment))
    if experiment['datasetKind'] != 'EMPIRICAL' or experiment['baseCommit'] != source_commit():
        raise CaptureError('CAPTURE_EXACT_COMMIT_MISMATCH')
    if now_ms() >= experiment['captureStartMs']:
        raise CaptureError('CAPTURE_MUST_START_BEFORE_REGISTERED_WINDOW')
    dirty = subprocess.run(['git','-C',str(ROOT),'status','--porcelain'], check=True,
                           capture_output=True, text=True, timeout=10).stdout
    if dirty.strip():
        raise CaptureError('CAPTURE_REQUIRES_CLEAN_EXACT_BUILD')
    output = Path(args.output).resolve()
    if output.is_relative_to(ROOT):
        raise CaptureError('CAPTURE_OUTPUT_MUST_BE_OUTSIDE_REPOSITORY')
    fee_file = Path(args.fee_export).resolve() if args.fee_export else None
    journal = Journal(output)
    await Collector(experiment, journal, auth, fee_file).run()
    print(canonical({'ok':True,'complete':True,'events':journal.seq,'ordersEnabled':False}))

def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest='command', required=True)
    commands.add_parser('check', help='Verify dedicated read-only credential scopes without printing keys.')
    plan = commands.add_parser('plan', help='Pre-register a future experiment; performs no network requests.')
    plan.add_argument('--id', required=True)
    plan.add_argument('--output', required=True)
    plan.add_argument('--cash-micros', required=True, type=int, help='Hypothetical scenario cash, not an account balance.')
    plan.add_argument('--primary', required=True, choices=['RETAIN_ALL','CLEAR_ALL','RETAIN_CONFIRM_ONLY','CLEAR_CONFIRM_ONLY'])
    plan.add_argument('--start')
    plan.add_argument('--development-markets', type=int, default=96)
    plan.add_argument('--holdout-markets', type=int, default=192)
    capture = commands.add_parser('capture', help='Run foreground orders-off capture on the registered exact commit.')
    capture.add_argument('--experiment', required=True)
    capture.add_argument('--output', required=True)
    capture.add_argument('--fee-export', help='Continuously refreshed, independently produced authority-export JSON array.')
    args = parser.parse_args()
    try:
        asyncio.run(main_async(args))
    except KeyboardInterrupt:
        print(canonical({'ok':False,'code':'CAPTURE_INTERRUPTED','ordersEnabled':False}))
        raise SystemExit(130) from None
    except Exception as error:
        code = str(error) if isinstance(error, CaptureError) and re.fullmatch(r'[A-Z0-9_]+',str(error)) else 'CAPTURE_FAILED'
        print(canonical({'ok':False,'code':code,'ordersEnabled':False}))
        raise SystemExit(2) from None

if __name__ == '__main__':
    main()
