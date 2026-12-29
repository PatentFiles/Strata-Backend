"""Ordered file operations for passive observation only.

The single producer must await each operation. No overlapping writes, retries,
background backlog or authority to supply verified fee evidence.
"""
import asyncio


async def file_operation(fn, *args):
    """Drain a pending file operation before propagating task cancellation."""
    pending = asyncio.get_running_loop().run_in_executor(None, fn, *args)
    cancelled = None
    while not pending.done():
        try:
            await asyncio.shield(pending)
        except asyncio.CancelledError as exc:
            cancelled = exc
    result = pending.result()  # Never hide a disk error behind cancellation.
    if cancelled is not None:
        raise cancelled
    return result


def write_line(stream, line):
    if stream.write(line) != len(line):
        raise OSError('short observation write')
    stream.flush()
