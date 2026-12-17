#!/usr/bin/env python3
"""Bounded foreground plan -> read-only capture -> offline comparison.
No scheduled job, deployment, order submission or application DB is started.
"""
import argparse
import asyncio
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import record as c

async def run(args):
    # Refuse missing/writable credentials and missing fees BEFORE creating a
    # directory, connecting streams or waiting for the registered window.
    auth=c.ReadOnlyAuthentication.from_environment()
    await auth.verify()
    fee=Path(args.fee_export).resolve(strict=True)
    if fee.is_relative_to(c.ROOT) or fee.stat().st_size>c.base.MAX_BODY:
        raise c.CaptureError('INDEPENDENT_FEE_EXPORT_REQUIRED')
    rows=json.loads(fee.read_text(encoding='utf-8'))
    if not isinstance(rows,list) or not rows:
        raise c.CaptureError('INDEPENDENT_FEE_EXPORT_REQUIRED')
    if subprocess.run(['git','-C',str(c.ROOT),'status','--porcelain'],check=True,capture_output=True,text=True,timeout=10).stdout.strip():
        raise c.CaptureError('CLEAN_CAPTURE_CHECKOUT_REQUIRED')
    output=Path(args.directory).resolve()
    if output.is_relative_to(c.ROOT):raise c.CaptureError('OUTPUT_MUST_BE_OUTSIDE_REPOSITORY')
    os.umask(0o077);output.mkdir(mode=0o700,parents=False,exist_ok=False)
    plan=output/'plan.json'
    c.plan_command(argparse.Namespace(id=args.id,output=str(plan),start=args.start,markets=args.markets,fee_modes=args.fee_modes))
    capture=output/'capture.ndjson'
    await c.main_async(argparse.Namespace(command='capture',plan=str(plan),output=str(capture),fee_export=str(fee)))
    # No ambient secrets are needed by replay. Its child additionally fences
    # sockets and imports only the audited pure dependency graph.
    env={k:v for k,v in os.environ.items() if k.upper() in ('PATH','SYSTEMROOT','WINDIR','TEMP','TMP','USERPROFILE','HOME','LOCALAPPDATA','APPDATA','COMSPEC')}
    result=subprocess.run(['node',str(Path(__file__).with_name('run.mjs')),'replay',str(plan),str(capture),str(output/'report.json')],
                          cwd=c.ROOT,env=env,check=False,timeout=180)
    if result.returncode:raise c.CaptureError('OFFLINE_COMPARISON_FAILED')

def main():
    p=argparse.ArgumentParser(description=__doc__);p.add_argument('--directory',required=True);p.add_argument('--fee-export',required=True)
    p.add_argument('--id',required=True);p.add_argument('--start');p.add_argument('--markets',type=int,default=1);p.add_argument('--fee-modes',default='REVIEWED,DURABLE')
    try:asyncio.run(run(p.parse_args()))
    except KeyboardInterrupt:raise SystemExit(130) from None
    except Exception as e:
        code=str(e) if isinstance(e,c.CaptureError) and re.fullmatch('[A-Z0-9_]+',str(e)) else 'STUDY_FAILED'
        print(json.dumps({'ok':False,'reason':code,'ordersSubmitted':0}));raise SystemExit(2) from None
if __name__=='__main__':main()
