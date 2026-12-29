#!/usr/bin/env python3
"""Explicit read-only dual-BRTI capture. Reuses the existing journal, signer
scope verifier, public metadata/fee collector and order-book sanitizer. Never
loads the app, its .env, database, account balances, or order endpoints.
"""
from __future__ import annotations
import argparse
import asyncio
from decimal import Decimal, InvalidOperation
import importlib.util
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import time

ROOT = Path(__file__).resolve().parents[2]
LEGACY = ROOT / 'research/warren-matched-20261203/capture.py'
spec = importlib.util.spec_from_file_location('strata_readonly_capture', LEGACY)
base = importlib.util.module_from_spec(spec)
spec.loader.exec_module(base)
CaptureError, Journal, ReadOnlyAuthentication = base.CaptureError, base.Journal, base.ReadOnlyAuthentication
LIFECYCLE = 'market_lifecycle_v2'
CHANNELS = ('cfbenchmarks_value', 'cfbenchmarks_value_5hz', 'orderbook_delta', LIFECYCLE)
PLAN_KEYS = {'version', 'id', 'datasetKind', 'baseCommit', 'championParameterHash', 'registeredAtMs',
 'captureStartMs', 'captureEndMs', 'settlementGraceMs', 'stakeMicros', 'initialCashMicros', 'latencyMs',
 'liquidityHaircutPpm', 'decisionCadenceMs', 'finalWindowMs', 'finalMaxPriceTick', 'feeModes'}


# This optional profile is part of the plan digest and limited to a single
# market. Existing plans retain the original journal and replay limits.
DEPTH_PROFILE = 'DEPTH_768M_V1'
DEPTH_BYTES = 768_000_000
END_RESERVE = 4096
EVENT_LIMIT = 2_000_000

class DepthJournal(Journal):
    """Keep space for an explicit incomplete trailer on capacity refusal."""
    def __init__(self, path):
        self.refused = False
        self.closing = False
        super().__init__(path, max_bytes=DEPTH_BYTES - END_RESERVE)

    def emit(self, kind, payload, *args, **kwargs):
        if self.closing and kind == 'END':
            return super().emit(kind, payload, *args, **kwargs)
        before = self.seq, self.bytes
        try:
            if self.refused or self.closing or kind == 'END':
                raise CaptureError('JOURNAL_ALREADY_REFUSED_OR_CLOSED')
            if self.seq >= EVENT_LIMIT - 1:
                raise CaptureError('JOURNAL_EVENT_BUDGET_EXCEEDED')
            return super().emit(kind, payload, *args, **kwargs)
        except Exception:
            # The pinned base writer only raises before queue admission.
            self.seq, self.bytes = before
            self.refused = True
            raise

    async def close(self, complete):
        self.closing = True
        self.max_bytes = DEPTH_BYTES
        await super().close(complete and not self.refused)
        if complete and self.refused:
            raise CaptureError('JOURNAL_CAPTURE_REFUSED')

def check_depth_capacity(path):
    # Preserve free headroom even if the entire file is consumed.
    if shutil.disk_usage(path.parent).free < 12_500_000_000 + DEPTH_BYTES:
        raise CaptureError('JOURNAL_DISK_HEADROOM_REQUIRED')

def load_plan(path):
    if Path(path).stat().st_size > 16384:
        raise CaptureError('PLAN_TOO_LARGE')
    return validate_plan(json.loads(Path(path).read_text(encoding='utf-8')))

def validate_plan(p):
    if not isinstance(p, dict) or set(p) - {'journalProfile'} not in (PLAN_KEYS, PLAN_KEYS | {'scoutChallengerUsd'}) or p['version'] != 'CHAMPION_FINAL_MINUTE_V1':
        raise CaptureError('PLAN_FIELDS_INVALID')
    if (p['datasetKind'] not in ('EMPIRICAL', 'SYNTHETIC') or p['championParameterHash'] != base.CHAMPION_HASH
        or not isinstance(p['baseCommit'], str) or not re.fullmatch('[a-f0-9]{40}', p['baseCommit'])
        or not isinstance(p['id'], str) or not re.fullmatch(r'[A-Za-z0-9._:-]{1,128}', p['id'])):
        raise CaptureError('PLAN_IDENTITY_INVALID')
    for k in ('registeredAtMs', 'captureStartMs', 'captureEndMs', 'settlementGraceMs', 'liquidityHaircutPpm', 'decisionCadenceMs', 'finalWindowMs', 'finalMaxPriceTick'):
        if type(p[k]) is not int or not 0 <= p[k] < 2**53:
            raise CaptureError('PLAN_INTEGER_INVALID')
    start, end = p['captureStartMs'], p['captureEndMs']
    if 'journalProfile' in p and (p['journalProfile'] != DEPTH_PROFILE or end-start != 900000 or p['settlementGraceMs'] > 180000):
        raise CaptureError('PLAN_JOURNAL_PROFILE_INVALID')
    if (not 0 < p['registeredAtMs'] < start < end or start % 900000 or end % 900000 or end-start > 96*900000
        or p['settlementGraceMs'] > 1800000 or p['stakeMicros'] != '15000000' or p['finalWindowMs'] != 30000
        or not 200 <= p['decisionCadenceMs'] <= 5000 or not 100 <= p['finalMaxPriceTick'] <= 9900
        or not 1 <= p['liquidityHaircutPpm'] <= 1000000):
        raise CaptureError('PLAN_TERMS_INVALID')
    if (not isinstance(p['initialCashMicros'], str) or not re.fullmatch(r'[1-9]\d{0,15}', p['initialCashMicros'])
        or not 15000000 <= int(p['initialCashMicros']) <= 1000000000):
        raise CaptureError('PLAN_CASH_INVALID')
    if (not isinstance(p['feeModes'], list) or not 1 <= len(p['feeModes']) <= 2
        or any(m not in ('REVIEWED', 'DURABLE') for m in p['feeModes']) or len(set(p['feeModes'])) != len(p['feeModes'])):
        raise CaptureError('PLAN_FEE_MODES_INVALID')
    if (not isinstance(p['latencyMs'], list) or not 1 <= len(p['latencyMs']) <= 8
        or any(type(x) is not int or not 0 <= x <= 5000 for x in p['latencyMs']) or len(set(p['latencyMs'])) != len(p['latencyMs'])):
        raise CaptureError('PLAN_LATENCIES_INVALID')
    if 'scoutChallengerUsd' in p and (type(p['scoutChallengerUsd']) is not int or p['scoutChallengerUsd'] != 11 or len(p['feeModes']) != 2):
        raise CaptureError('PLAN_SCOUT_COMPARISON_INVALID')
    return p

def public_reference(raw):
    """Keep only provider numeric evidence. Never persist arbitrary upstream
    text, account fields, auth headers or a key-list response."""
    if not isinstance(raw, dict) or raw.get('type') not in CHANNELS[:2]:
        raise CaptureError('REFERENCE_CHANNEL_INVALID')
    msg = raw.get('msg')
    if not isinstance(msg, dict) or msg.get('index_id') != 'BRTI' or not isinstance(msg.get('data'), str) or len(msg['data']) > 8192:
        raise CaptureError('REFERENCE_IDENTITY_INVALID')
    upstream = json.loads(msg['data'])
    if (not isinstance(upstream, dict) or upstream.get('id') != 'BRTI' or upstream.get('type') != 'value'
        or type(upstream.get('time')) is not int or upstream['time'] <= 0):
        raise CaptureError('REFERENCE_UPSTREAM_INVALID')
    def price(x):
        if not isinstance(x, str) or not re.fullmatch(r'\d{1,12}(?:\.\d{1,12})?', x) or Decimal(x) <= 0:
            raise CaptureError('REFERENCE_PRICE_INVALID')
        return x
    body = {'index_id':'BRTI', 'received_at':msg.get('received_at'), 'data':base.canonical({
        'id':'BRTI','type':'value','time':upstream['time'],'value':price(upstream.get('value'))})}
    if raw['type'] == 'cfbenchmarks_value_5hz':
        if msg.get('source_ts_ms') != upstream['time'] or Decimal(price(msg.get('value_usd'))) != Decimal(upstream['value']):
            raise CaptureError('REFERENCE_PARSED_RAW_MISMATCH')
        body.update(source_ts_ms=msg['source_ts_ms'], value_usd=msg['value_usd'])
    else:
        for field in ('avg_60s_data','last_60s_windowed_average_15min'):
            if field in msg:
                w = msg[field]
                if not isinstance(w, dict):
                    raise CaptureError('REFERENCE_AVERAGE_INVALID')
                body[field] = {k:w.get(k) for k in ('value','window_size','window_start_ts_ms','window_end_ts_exclusive')}
                price(body[field]['value'])
                if any(type(body[field][k]) is not int for k in ('window_size','window_start_ts_ms','window_end_ts_exclusive')):
                    raise CaptureError('REFERENCE_AVERAGE_INVALID')
    return {**{k:raw[k] for k in ('type','sid','seq','sending_ts_ms') if k in raw}, 'msg':body}

class StreamCursor:
    """Subscription-relative ordering, not a guessed global sequence. A fresh
    websocket snapshot restores book state; it never repairs old evidence."""
    def __init__(self):
        self.seq = {}
        self.provider = {}
        self.receipt = {}
    def check(self, frame, channel, received):
        sid, seq = frame.get('sid'), frame.get('seq')
        if type(sid) is not int or sid < 1 or type(seq) is not int or seq < 1:
            raise CaptureError('STREAM_SEQUENCE_INVALID')
        old = self.seq.get(sid)
        self.seq[sid] = seq
        gap = old is not None and seq != old+1
        if channel in CHANNELS[:2]:
            msg = frame['msg']; t = json.loads(msg['data'])['time']; relay = msg.get('received_at'); sent = frame.get('sending_ts_ms')
            if not all(type(x) is int for x in (t, relay, sent, received)) or not t <= relay <= sent <= received or received-t > 3000:
                raise CaptureError('REFERENCE_CLOCK_INVALID')
            previous = self.provider.get(sid)
            # Like DualReferences, use per-subscription elapsed receipt time.
            # The caller journals GAP then the original frame. A new connection
            # creates a new cursor. A catch-up burst may share a millisecond.
            limit = 1000 if channel.endswith('5hz') else 1500
            if previous is not None and (t <= previous or t-previous > limit
                    or received-self.receipt[sid] > limit):
                gap = True
            self.provider[sid] = t
            self.receipt[sid] = received
        return gap

def lifecycle_notice(cursor, raw, received):
    """Advance a global lifecycle subscription before inspecting any message."""
    sid = raw.get('sid')
    first = sid not in cursor.seq
    gap = cursor.check(raw, LIFECYCLE, received)
    msg = raw.get('msg')
    # Treat content as invalidation-only; never persist reported fee values.
    if raw.get('type') == 'event_fee_update':
        ticker = msg.get('event_ticker') if isinstance(msg, dict) else None
        if not isinstance(ticker, str) or not re.fullmatch(r'[A-Z0-9-]{1,96}',ticker):
            raise CaptureError('FEE_LIFECYCLE_EVENT_IDENTITY_INVALID')
        return first, gap, ticker if ticker.startswith('KXBTC15M-') else None
    # Known messages have no authority to change a fee receipt. Unknown
    # messages could carry unrecognized fee information, so stop the window.
    if raw.get('type') not in ('market_lifecycle_v2','event_lifecycle','event_finalized',
                               'milestone_updated','ok','unsubscribed'):
        raise CaptureError('FEE_LIFECYCLE_MESSAGE_UNKNOWN')
    return first, gap, None

class FinalMinuteCollector(base.Collector):
    async def btc(self):
        raise CaptureError('COINBASE_DISABLED_FOR_THIS_STUDY')
    async def discover(self):
        await super().discover()
        # The registered set is fixed by time, not selected after seeing results.
        self.markets = {t:m for t,m in self.markets.items() if m['open'] >= self.exp['captureStartMs'] and m['close'] <= self.exp['captureEndMs']}
    async def fees(self):
        # One bounded exporter snapshot per poll. Journal nothing from a partial
        # pair; live market and BRTI clocks remain independent and unchanged.
        try:
            _, rows = await asyncio.to_thread(current_fee_batch, self.fee_file, self.exp['feeModes'])
            for row in rows:
                if row['market'] not in self.markets:
                    continue
                key = base.digest(row)
                if key not in self.fee_seen:
                    self.journal.emit('FEE', row)
                    self.fee_seen.add(key)
            if len(self.fee_seen) > 500_000:
                raise CaptureError('FEE_EXPORT_RETENTION_LIMIT')
        except CaptureError as error:
            if str(error).startswith('JOURNAL_'):
                raise
            self.gap('FEE_EXPORT_UNAVAILABLE')

    async def websocket(self):
        from websockets.asyncio.client import connect
        class NoRedirect(connect):
            def process_redirect(self, exc):
                return CaptureError('WS_REDIRECT_DENIED')
        connection, backoff = 0, 1
        while not self.stop.is_set() and base.now_ms() < self.exp['captureEndMs']+1500:
            try:
                await self.auth.verify()
                async with NoRedirect(base.WS, additional_headers=self.auth.headers('/trade-api/ws/v2'), proxy=None,
                    open_timeout=10, close_timeout=3, ping_interval=10, ping_timeout=10, max_size=base.MAX_BODY, max_queue=128) as ws:
                    connection += 1
                    cursor, channels, commands, subscribed = StreamCursor(), {}, {}, set()
                    command, book_sid, book_pending, last_snapshot = 0, None, False, 0.0
                    async def send(channel, tickers=None, action=None):
                        nonlocal command
                        command += 1
                        params = {'index_ids':['BRTI']} if channel in CHANNELS[:2] else {} if channel==LIFECYCLE else {'market_tickers':sorted(tickers or [])}
                        if action:
                            params.update(sids=[book_sid],action=action); cmd='update_subscription'
                        else:
                            params['channels']=[channel]; cmd='subscribe'
                            if channel == 'orderbook_delta':
                                params.update(update_interval_ms=0,use_yes_price=False)
                        # get_snapshot responds with a snapshot, not necessarily
                        # an ok acknowledgment. Track only initial subscribe IDs.
                        if not action:
                            if len(commands)>=4:raise CaptureError('WS_COMMAND_ACK_BUDGET')
                            commands[command]=channel
                        await ws.send(base.canonical({'id':command,'cmd':cmd,'params':params}))
                    for channel in (*CHANNELS[:2],LIFECYCLE):
                        await send(channel)
                    while not self.stop.is_set() and base.now_ms() < self.exp['captureEndMs']+1500:
                        desired={t for t,m in self.markets.items() if m['close']>base.now_ms()-1500}
                        if book_sid and subscribed-desired:
                            await send('orderbook_delta',subscribed-desired,'delete_markets');subscribed &= desired
                        if desired-subscribed and not book_pending:
                            await send('orderbook_delta',desired-subscribed,'add_markets' if book_sid else None)
                            subscribed |= desired
                            book_pending = book_sid is None
                        if book_sid and subscribed and time.monotonic()-last_snapshot>=2:
                            await send('orderbook_delta',subscribed,'get_snapshot');last_snapshot=time.monotonic()
                        try:
                            data=await asyncio.wait_for(ws.recv(),timeout=.5)
                        except TimeoutError:
                            continue
                        received=base.now_ms(); raw=json.loads(data)
                        if not isinstance(raw,dict):
                            raise CaptureError('WS_OBJECT_REQUIRED')
                        if raw.get('type')=='error':
                            raise CaptureError('WS_SUBSCRIPTION_OR_PROVIDER_ERROR')
                        if raw.get('type')=='subscribed':
                            msg=raw.get('msg',{}); channel=msg.get('channel'); sid=msg.get('sid')
                            if channel not in CHANNELS or commands.get(raw.get('id')) != channel or type(sid) is not int or sid<1 or sid in channels:
                                raise CaptureError('WS_SUBSCRIPTION_IDENTITY_INVALID')
                            channels[sid]=channel;commands.pop(raw.get('id'),None)
                            if channel=='orderbook_delta':
                                book_sid=sid;book_pending=False
                            continue
                        channel=channels.get(raw.get('sid'))
                        if channel is None:
                            raise CaptureError('UNACKNOWLEDGED_CHANNEL_FRAME')
                        if channel==LIFECYCLE:
                            first, gap, ticker = lifecycle_notice(cursor,raw,received)
                            if gap or raw.get('type')=='unsubscribed':
                                raise CaptureError('FEE_LIFECYCLE_SEQUENCE_GAP')
                            if first:
                                self.journal.emit('FEE_LIFECYCLE',{'action':'READY'},received)
                            if ticker:
                                self.journal.emit('FEE_LIFECYCLE',{'action':'OVERRIDE','eventTicker':ticker},received)
                            continue
                        if raw.get('type') in ('ok','unsubscribed'):
                            commands.pop(raw.get('id'),None)
                            if type(raw.get('seq')) is int:
                                old=cursor.seq.get(raw['sid']);cursor.seq[raw['sid']]=raw['seq']
                                if old is not None and raw['seq']!=old+1:self.gap('CONTROL_SEQUENCE_GAP')
                            if channel=='orderbook_delta':self.journal.emit('WS',{'connection':str(connection),'frame':base.public_frame(raw)},received)
                            if raw['type']=='unsubscribed':raise CaptureError('CHANNEL_UNSUBSCRIBED')
                            continue
                        if channel in CHANNELS[:2]:
                            frame=public_reference(raw)
                            if frame['type']!=channel:raise CaptureError('REFERENCE_SID_CHANNEL_MISMATCH')
                            gap=cursor.check(frame,channel,received)
                            if gap:self.journal.emit('GAP',{'reason':'REFERENCE_SEQUENCE_OR_CLOCK_GAP','channel':channel},received)
                            self.journal.emit('REFERENCE',{'connection':str(connection),'channel':channel,'frame':frame},received)
                        else:
                            frame=base.public_frame(raw)
                            if frame['type'] not in ('orderbook_snapshot','orderbook_delta'):raise CaptureError('UNEXPECTED_BOOK_FRAME')
                            if frame['msg'].get('market_ticker') not in subscribed:raise CaptureError('UNREGISTERED_BOOK_MARKET')
                            if cursor.check(frame,channel,received):
                                self.gap('BOOK_SEQUENCE_GAP');await send(channel,subscribed,'get_snapshot')
                            # Missing sides mean an empty ladder, never invented liquidity.
                            if frame['type']=='orderbook_snapshot':
                                frame['msg'].setdefault('yes_dollars_fp',[]);frame['msg'].setdefault('no_dollars_fp',[])
                            self.journal.emit('WS',{'connection':str(connection),'frame':frame},received)
                        backoff=1
            except asyncio.CancelledError:
                raise
            except Exception as error:
                if isinstance(error,CaptureError) and (str(error).startswith('JOURNAL_') or str(error)=='CAPTURE_CLOCK_JUMP'):
                    raise
                self.journal.emit('FEE_LIFECYCLE',{'action':'GAP'})
                self.gap('WEBSOCKET_DISCONNECTED_REQUIRES_NEW_COVERAGE')
                try:await asyncio.wait_for(self.stop.wait(),timeout=backoff)
                except TimeoutError:pass
                backoff=min(backoff*2,15)
        await self.stop.wait()
    async def run(self):
        self.journal.emit('START',{'experimentDigest':base.digest(self.exp),'sourceCommit':self.exp['baseCommit'],
            'datasetKind':self.exp['datasetKind'],'referenceSource':'KALSHI_DUAL_BRTI_WS','ordersEnabled':False})
        await self.discover()
        tasks=[asyncio.create_task(self.cadence(1,self.metadata)),asyncio.create_task(self.cadence(5,self.discover)),
               asyncio.create_task(self.cadence(1,self.fees)),asyncio.create_task(self.websocket())]
        complete=False
        try:
            while base.now_ms()<self.deadline:
                if self.journal.failure:raise CaptureError('JOURNAL_WRITER_FAILED')
                for task in tasks:
                    if task.done():task.result();raise CaptureError('CAPTURE_PRODUCER_STOPPED')
                await asyncio.sleep(.1)
            complete=True
        finally:
            self.stop.set()
            for task in tasks:task.cancel()
            await asyncio.gather(*tasks,return_exceptions=True)
            await self.journal.close(complete)

def plan_command(args):
    at=base.now_ms();start=base.iso_ms(args.start) if args.start else (at//900000+2)*900000
    depth = getattr(args,'depth_capacity',False)
    p=validate_plan({'version':'CHAMPION_FINAL_MINUTE_V1','id':args.id,'datasetKind':'EMPIRICAL','baseCommit':base.source_commit(),
      'championParameterHash':base.CHAMPION_HASH,'registeredAtMs':at,'captureStartMs':start,'captureEndMs':start+args.markets*900000,
      'settlementGraceMs':180000 if depth else 900000,
      **({'journalProfile': DEPTH_PROFILE} if depth else {}),'stakeMicros':'15000000','initialCashMicros':'100000000','latencyMs':[0,250,1000],
      'liquidityHaircutPpm':500000,'decisionCadenceMs':1000,'finalWindowMs':30000,'finalMaxPriceTick':5300,'feeModes':args.fee_modes.split(','),
      **({'scoutChallengerUsd':11} if getattr(args,'compare_scout_11',False) else {})})
    out=Path(args.output).resolve()
    if out.is_relative_to(ROOT):raise CaptureError('OUTPUT_MUST_BE_OUTSIDE_REPOSITORY')
    with out.open('x',encoding='utf-8',newline='\n') as f:f.write(base.canonical(p)+'\n')
    print(base.canonical({'ok':True,'planDigest':base.digest(p),'ordersEnabled':False,'captureRun':False}))

def current_fee_batch(path, modes, now=None):
    """Validate original supplied evidence locally, never restamp it or create
    authority. A fresh row for every requested mode must share one market.
    The live exporter must continue refreshing rows during capture."""
    checked = base.now_ms() if now is None else now
    if (not isinstance(modes, (list, tuple)) or not modes or len(modes) > 2
        or len(set(modes)) != len(modes) or any(m not in ('REVIEWED', 'DURABLE') for m in modes)):
        raise CaptureError('PLAN_FEE_MODES_INVALID')
    if not path:
        raise CaptureError('INDEPENDENT_FEE_EXPORT_REQUIRED')
    try:
        p = Path(path).resolve(strict=True)
        if p.is_relative_to(ROOT) or not p.is_file() or p.stat().st_size > base.MAX_BODY:
            raise CaptureError('CAPTURE_AND_AUTHORITY_FILES_MUST_BE_EXTERNAL')
        with p.open('rb') as handle:
            raw = handle.read(base.MAX_BODY + 1)
        if len(raw) > base.MAX_BODY:
            raise CaptureError('FEE_EXPORT_TOO_LARGE')
        rows = json.loads(raw)
    except CaptureError:
        raise
    except (OSError, ValueError, UnicodeError):
        raise CaptureError('FEE_EXPORT_UNAVAILABLE') from None
    if (not isinstance(rows, list) or not rows or len(rows) > 1000
        or any(not isinstance(r, dict) or set(r) != base.FEE_KEYS for r in rows)):
        raise CaptureError('INDEPENDENT_FEE_EXPORT_REQUIRED')
    fresh = {}
    for row in rows:
        if (row['provenance'] != 'SUPPLIED_AUTHORITY_EXPORT' or row['rounding'] != 'CONSERVATIVE_CENTICONTRACT_CASH'
            or row['mode'] not in ('REVIEWED', 'DURABLE') or not isinstance(row['market'], str)
            or not base.TICKER.fullmatch(row['market'])):
            raise CaptureError('FEE_EXPORT_PROVENANCE_INVALID')
        for k in ('publicationDigest', 'apiEvidenceDigest', 'termsDigest'):
            if not isinstance(row[k], str) or not re.fullmatch('[a-f0-9]{64}', row[k]):
                raise CaptureError('FEE_EXPORT_DIGEST_INVALID')
        if not isinstance(row['receiptId'], str) or not re.fullmatch(r'[A-Za-z0-9._:-]{1,128}', row['receiptId']):
            raise CaptureError('FEE_EXPORT_RECEIPT_INVALID')
        for k in ('observedAtMs', 'marketVerifiedAtMs', 'validFromMs', 'validUntilMs', 'entryRatePpm', 'exitRatePpm', 'entryMultiplierPpm', 'exitMultiplierPpm'):
            if type(row[k]) is not int or not 0 <= row[k] < 2**53:
                raise CaptureError('FEE_EXPORT_NUMBER_INVALID')
        if (not 0 < row['marketVerifiedAtMs'] <= row['observedAtMs'] <= checked
            or not 0 < row['validFromMs'] <= row['observedAtMs'] < row['validUntilMs']):
            raise CaptureError('FEE_EXPORT_CLOCK_INVALID')
        if (any(row[k] > 1000000 for k in ('entryRatePpm', 'exitRatePpm'))
            or any(row[k] > 100000000 for k in ('entryMultiplierPpm', 'exitMultiplierPpm'))
            or not isinstance(row['settlementFeeMicrosPerHundredth'], str)
            or not re.fullmatch(r'(0|[1-9][0-9]{0,15})', row['settlementFeeMicrosPerHundredth'])):
            raise CaptureError('FEE_EXPORT_TERMS_INVALID')
        if row['termsDigest'] != base.digest({k:v for k,v in row.items() if k != 'termsDigest'}):
            raise CaptureError('FEE_EXPORT_DIGEST_INVALID')
        if row['validFromMs'] <= checked < row['validUntilMs'] and checked-row['marketVerifiedAtMs'] <= 5000:
            if row['mode'] not in modes:
                continue
            key = (row['market'], row['marketVerifiedAtMs'], row['apiEvidenceDigest'])
            batch = fresh.setdefault(key, {})
            if row['mode'] in batch and batch[row['mode']] != row:
                raise CaptureError('FEE_EXPORT_DUPLICATE_MODE')
            batch[row['mode']] = row
    latest = {}
    for key, batch in sorted(fresh.items()):
        if set(batch) == set(modes) and len({r['receiptId'] for r in batch.values()}) == len(modes):
            previous = latest.get(key[0])
            if previous and previous[0][1] == key[1] and previous[0] != key:
                raise CaptureError('FEE_EXPORT_BATCH_CONFLICT')
            latest[key[0]] = (key, batch)
    if not latest:
        raise CaptureError('CURRENT_MATCHED_FEE_MODES_REQUIRED')
    # No superseded same-ticker pair is published if a newer pair is incomplete.
    for key in fresh:
        if key[0] in latest and key[1] >= latest[key[0]][0][1] and key != latest[key[0]][0]:
            del latest[key[0]]
    if not latest:
        raise CaptureError('CURRENT_MATCHED_FEE_MODES_REQUIRED')
    return p, tuple(batch[mode] for _, batch in latest.values() for mode in modes)

def fee_export_preflight(path, modes, now=None):
    return current_fee_batch(path, modes, now)[0]


def local_readiness(fee_export=None, modes=('REVIEWED', 'DURABLE')):
    """No provider connection, key signing, file writes or production access.
    Never print key identifiers, paths, PEM bytes or raw exception messages."""
    from importlib import metadata
    blockers = []
    checks = {'cleanCheckout': False, 'pinnedPythonDependencies': False,
              'dedicatedCredentialInputs': False, 'keyFileLocallyLoadable': False,
              'currentMatchedFeeEvidence': False}
    try:
        checks['cleanCheckout'] = not subprocess.run(['git', '-C', str(ROOT), 'status', '--porcelain'],
            check=True, capture_output=True, text=True, timeout=10).stdout.strip()
    except Exception:
        pass
    if not checks['cleanCheckout']:
        blockers.append('CLEAN_CAPTURE_CHECKOUT_REQUIRED')
    try:
        pins = [line.strip().split('==') for line in (LEGACY.parent/'requirements.txt').read_text(encoding='utf-8').splitlines()
                if line.strip() and not line.lstrip().startswith('#')]
        checks['pinnedPythonDependencies'] = bool(pins) and all(len(p) == 2 and metadata.version(p[0]) == p[1] for p in pins)
    except Exception:
        pass
    if not checks['pinnedPythonDependencies']:
        blockers.append('ISOLATED_PINNED_DEPENDENCIES_REQUIRED')
    checks['dedicatedCredentialInputs'] = bool(os.environ.get(base.KEY_ID_ENV) and os.environ.get(base.KEY_FILE_ENV))
    if not checks['dedicatedCredentialInputs']:
        blockers.append('DEDICATED_READ_ONLY_CREDENTIALS_MISSING')
    else:
        try:
            ReadOnlyAuthentication.from_environment()
            checks['keyFileLocallyLoadable'] = True
        except Exception:
            blockers.append('DEDICATED_READ_ONLY_KEY_FILE_INVALID')
    try:
        fee_export_preflight(fee_export, modes)
        checks['currentMatchedFeeEvidence'] = True
    except CaptureError as error:
        blockers.append(str(error))
    except Exception:
        blockers.append('FEE_EXPORT_UNAVAILABLE')
    return {'version':'CHAMPION_STUDY_READINESS_V1', 'localPrerequisitesReady': all(checks.values()),
            'checks': checks, 'blockers': blockers, 'readOnlyScopeVerified': False, 'feedEntitlementsVerified': False,
            'captureRun': False, 'networkRequests': 0, 'ordersSubmitted': 0, 'productionWrites': 0}

async def main_async(args):
    if args.command=='plan':plan_command(args);return
    if args.command=='readiness':
        report=local_readiness(args.fee_export,args.fee_modes.split(','))
        print(base.canonical(report))
        raise SystemExit(0 if report['localPrerequisitesReady'] else 2)
    auth=ReadOnlyAuthentication.from_environment();await auth.verify()
    if args.command=='check':
        print(base.canonical({'ok':True,'verifiedScopes':['read'],'ordersEnabled':False,'channelEntitlements':'NOT_YET_VERIFIED'}));return
    p=load_plan(args.plan);output=Path(args.output).resolve();fees=Path(args.fee_export).resolve(strict=True)
    if p['datasetKind']!='EMPIRICAL' or p['baseCommit']!=base.source_commit() or base.now_ms()>=p['captureStartMs'] or p['captureStartMs']-base.now_ms()>3600000:
        raise CaptureError('FRESH_EXACT_REGISTERED_WINDOW_REQUIRED')
    if subprocess.run(['git','-C',str(ROOT),'status','--porcelain'],check=True,capture_output=True,text=True,timeout=10).stdout.strip():
        raise CaptureError('CLEAN_CAPTURE_CHECKOUT_REQUIRED')
    if output.is_relative_to(ROOT) or fees.is_relative_to(ROOT) or fees.stat().st_size>base.MAX_BODY:
        raise CaptureError('CAPTURE_AND_AUTHORITY_FILES_MUST_BE_EXTERNAL')
    fee_export_preflight(fees,p['feeModes'])
    os.umask(0o077)
    if 'journalProfile' in p:
        if p['captureStartMs'] - base.now_ms() > 90000:
            raise CaptureError('DEPTH_PREROLL_TOO_LONG')
        check_depth_capacity(output)
        journal = DepthJournal(output)
    else:
        journal = Journal(output,max_bytes=512000000)
    await FinalMinuteCollector(p,journal,auth,fees).run()
    print(base.canonical({'captureProcessesComplete':True,'comparisonStatus':'NOT_VALIDATED','ordersEnabled':False}))

def main():
    parser=argparse.ArgumentParser(description=__doc__);sub=parser.add_subparsers(dest='command',required=True)
    ready=sub.add_parser('readiness',help='Check local prerequisites without a provider connection or secret output.')
    ready.add_argument('--fee-export');ready.add_argument('--fee-modes',default='REVIEWED,DURABLE')
    sub.add_parser('check');p=sub.add_parser('plan');p.add_argument('--id',required=True);p.add_argument('--output',required=True)
    p.add_argument('--compare-scout-11',action='store_true')
    p.add_argument('--depth-capacity',action='store_true',help='Single 15-minute plan, 768 MB including trailer, 180 s grace, start recorder within 90 s of open')
    p.add_argument('--start');p.add_argument('--markets',type=int,default=1);p.add_argument('--fee-modes',default='REVIEWED,DURABLE')
    c=sub.add_parser('capture');c.add_argument('--plan',required=True);c.add_argument('--output',required=True);c.add_argument('--fee-export',required=True)
    try:asyncio.run(main_async(parser.parse_args()))
    except KeyboardInterrupt:print('CAPTURE_INTERRUPTED');raise SystemExit(130) from None
    except Exception as e:
        code=str(e) if isinstance(e,CaptureError) and re.fullmatch('[A-Z0-9_]+',str(e)) else 'CAPTURE_FAILED'
        print(base.canonical({'ok':False,'code':code,'ordersEnabled':False}));raise SystemExit(2) from None
if __name__=='__main__':main()
