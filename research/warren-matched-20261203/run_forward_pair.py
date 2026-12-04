"""One bounded read-only launch for sequenced Kalshi book and BRTI journals."""
import argparse
import asyncio
import os
import signal
import sys
from pathlib import Path
from capture import (ROOT, CaptureError, ReadOnlyAuthentication, canonical,
                     digest, load_experiment, now_ms, source_commit)

async def launch(args):
    expfile=Path(args.experiment).resolve(strict=True)
    feefile=Path(args.fee_export).resolve(strict=True)
    target=Path(args.directory).resolve()
    exp=load_experiment(expfile)
    if (target.is_relative_to(ROOT) or feefile.is_relative_to(ROOT)
        or not feefile.is_file() or not 0 < feefile.stat().st_size <= 2_000_000
        or exp['datasetKind']!='EMPIRICAL' or exp['baseCommit']!=source_commit()
        or not now_ms() < exp['captureStartMs'] <= now_ms()+3_600_000
        or not 900_000 <= exp['captureEndMs']-exp['captureStartMs'] <= 7_200_000
        or not 0 <= exp['settlementGraceMs'] <= 1_800_000):
        raise CaptureError('PAIR_PREFLIGHT_SCOPE_REFUSED')
    # Refuse a retired/missing signer before creating outputs or sockets.
    auth=ReadOnlyAuthentication.from_environment()
    await auth.verify()
    if now_ms()>=exp['captureStartMs']:
        raise CaptureError('PAIR_MUST_START_BEFORE_OPEN')
    os.umask(0o077)
    target.mkdir(mode=0o700,parents=False,exist_ok=False)
    scripts=Path(__file__).resolve().parent
    components=[
        [str(scripts/'capture.py'),'capture','--experiment',str(expfile),
         '--output',str(target/'book.ndjson'),'--fee-export',str(feefile)],
        [str(scripts/'capture_brti_sidecar.py'),'--experiment',str(expfile),
         '--output',str(target/'brti.ndjson')],
    ]
    procs=[]
    completed=False
    try:
        for index, cmd in enumerate(components):
            with (target/f'component-{index}.log').open('xb') as log:
                procs.append(await asyncio.create_subprocess_exec(
                    sys.executable,*cmd,stdout=log,stderr=asyncio.subprocess.STDOUT))
        waiting={asyncio.create_task(p.wait()) for p in procs}
        # The source collector itself enforces the exact clean checkout and time windows.
        async with asyncio.timeout((exp['captureEndMs']+exp['settlementGraceMs']-now_ms())/1000+45):
            while waiting:
                done,waiting=await asyncio.wait(waiting,return_when=asyncio.FIRST_COMPLETED)
                if any(t.result()!=0 for t in done):
                    raise CaptureError('PAIR_COMPONENT_FAILED')
        completed=True
    finally:
        for p in procs:
            if p.returncode is None:
                try:
                    p.send_signal(signal.SIGINT)
                except ProcessLookupError:
                    pass
        try:
            await asyncio.wait_for(asyncio.gather(*(p.wait() for p in procs)),timeout=8)
        except TimeoutError:
            for p in procs:
                if p.returncode is None:
                    try:
                        p.kill()
                    except ProcessLookupError:
                        pass
            await asyncio.gather(*(p.wait() for p in procs))
        # Capture complete is not equivalent to a complete matched research cohort.
        with (target/'pair-status.json').open('x',encoding='utf-8') as out:
            out.write(canonical({'experimentDigest':digest(exp),'captureProcessesComplete':completed,
                'comparisonStatus':'NOT_VALIDATED','ordersEnabled':False})+'\n')

def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('--experiment',required=True)
    p.add_argument('--fee-export',required=True)
    p.add_argument('--directory',required=True)
    try:
        asyncio.run(launch(p.parse_args()))
    except Exception as error:
        print(str(error) if isinstance(error,CaptureError) else 'PAIR_PREFLIGHT_FAILED')
        raise SystemExit(2) from None
if __name__=='__main__':
    main()
