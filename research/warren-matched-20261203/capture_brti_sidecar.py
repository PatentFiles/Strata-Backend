"""Authenticated publisher clocks for orders-off research; never calls trading APIs."""
import argparse
import asyncio
import json
import re
import subprocess
from pathlib import Path

from capture import (CaptureError, Journal, MAX_BODY, ROOT, ReadOnlyAuthentication,
                     WS, canonical, load_experiment, digest, now_ms, source_commit)

CHANNEL = 'cfbenchmarks_value'
INDEX = 'BRTI'
DECIMAL = re.compile(r'\d{1,12}(?:\.\d{1,12})?')

def valid_time(value):
    return type(value) is int and 0 < value < 2**53

def public_reference(frame, sid, previous_seq, previous_publisher, receipt):
    if not isinstance(frame,dict) or frame.get('type') != CHANNEL or frame.get('sid') != sid:
        raise CaptureError('BRTI_CHANNEL_OR_SID_MISMATCH')
    seq=frame.get('seq')
    if not valid_time(seq) or (previous_seq is not None and seq!=previous_seq+1):
        raise CaptureError('BRTI_SEQUENCE_GAP')
    msg=frame.get('msg')
    if not isinstance(msg,dict) or msg.get('index_id') != INDEX or not isinstance(msg.get('data'),str):
        raise CaptureError('BRTI_IDENTITY_REQUIRED')
    upstream=json.loads(msg['data'])
    if not isinstance(upstream,dict) or upstream.get('type')!='value' or upstream.get('id')!=INDEX:
        raise CaptureError('BRTI_UPSTREAM_IDENTITY_REQUIRED')
    pub, relay, sent = upstream.get('time'),msg.get('received_at'),frame.get('sending_ts_ms')
    if (not all(valid_time(v) for v in (pub,relay,sent,receipt))
        or not pub <= relay <= sent <= receipt or receipt-pub>5_000
        or (previous_publisher is not None and pub<=previous_publisher)):
        raise CaptureError('BRTI_CLOCK_EVIDENCE_REFUSED')
    value=upstream.get('value')
    if not isinstance(value,str) or not DECIMAL.fullmatch(value) or float(value)<=0:
        raise CaptureError('BRTI_VALUE_INVALID')
    result={'index':'BRTI','sid':sid,'seq':seq,'publisherMs':pub,'relayMs':relay,
            'sendingMs':sent,'spotUsd':value}
    window=msg.get('last_60s_windowed_average_15min')
    if isinstance(window,dict):
        fields=('value','window_size','window_start_ts_ms','window_end_ts_exclusive')
        if all(type(window.get(k)) in (str,int) for k in fields):
            result['publishedWindow']= {k:window[k] for k in fields}
            result['publishedWindowAuthority']='ESTIMATE_NOT_SETTLEMENT'
    return result

async def collect(args):
    from websockets.asyncio.client import connect
    class NoRedirect(connect):
        def process_redirect(self, exc):
            return CaptureError('WS_REDIRECT_DENIED')
    exp=load_experiment(Path(args.experiment))
    output=Path(args.output).resolve()
    if (output.is_relative_to(ROOT) or exp['datasetKind']!='EMPIRICAL'
        or exp['baseCommit']!=source_commit() or now_ms()>=exp['captureStartMs']):
        raise CaptureError('BRTI_CAPTURE_SCOPE_REFUSED')
    dirty=subprocess.run(['git','-C',str(ROOT),'status','--porcelain'],check=True,
                         capture_output=True,text=True,timeout=10).stdout
    if dirty.strip():
        raise CaptureError('BRTI_REQUIRES_CLEAN_EXACT_BUILD')
    auth=ReadOnlyAuthentication.from_environment()
    await auth.verify()
    if now_ms()>=exp['captureStartMs']:
        raise CaptureError('BRTI_CAPTURE_MUST_PRECEDE_WINDOW')
    journal=Journal(output,max_bytes=128_000_000)
    complete=False
    try:
        journal.emit('START',{'experimentDigest':digest(exp),'channel':CHANNEL,
                   'ordersEnabled':False,'publisher':'CF_BENCHMARKS_BRTI'})
        async with NoRedirect(WS,additional_headers=auth.headers('/trade-api/ws/v2'),proxy=None,
                  open_timeout=10,close_timeout=3,ping_interval=10,ping_timeout=10,max_size=MAX_BODY,max_queue=64) as ws:
            await ws.send(canonical({'id':1,'cmd':'subscribe','params':{'channels':[CHANNEL],'index_ids':[INDEX]}}))
            first=json.loads(await asyncio.wait_for(ws.recv(),timeout=10))
            msg=first.get('msg',{})
            sid=msg.get('sid')
            if first.get('type')!='subscribed' or msg.get('channel')!=CHANNEL or not valid_time(sid):
                raise CaptureError('BRTI_SUBSCRIBE_REFUSED')
            seq=publisher=None
            count=0
            first_receipt=last_receipt=None
            while now_ms()<exp['captureEndMs']:
                try:
                    raw=await asyncio.wait_for(ws.recv(),timeout=2)
                except TimeoutError:
                    if count and now_ms()>=exp['captureEndMs']:
                        break
                    raise CaptureError('BRTI_STREAM_SILENT') from None
                receipt=now_ms()
                record=public_reference(json.loads(raw),sid,seq,publisher,receipt)
                seq,publisher=record['seq'],record['publisherMs']
                if first_receipt is None:
                    first_receipt=receipt
                last_receipt=receipt
                journal.emit('BRTI',record,receipt)
                count+=1
            if (not count or first_receipt is None or last_receipt is None
                    or first_receipt>exp['captureStartMs']
                    or last_receipt<exp['captureEndMs']-2_000):
                raise CaptureError('BRTI_INCOMPLETE_CAPTURE_WINDOW')
            complete=True
    finally:
        await journal.close(complete)

def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('--experiment',required=True);p.add_argument('--output',required=True)
    try:
        asyncio.run(collect(p.parse_args()))
    except Exception as error:
        print(str(error) if isinstance(error,CaptureError) else 'BRTI_CAPTURE_FAILED')
        raise SystemExit(2) from None

if __name__=='__main__':
    main()
