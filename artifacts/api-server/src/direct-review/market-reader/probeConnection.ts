import { AsyncLocalStorage } from 'node:async_hooks';
import type { Pool, PoolClient } from 'pg';

type Probe = { pool: Pool; client: PoolClient; signal: AbortSignal; closed: boolean };
const active = new AsyncLocalStorage<Probe>();

// Only the paired read uses a checked-out client. No transaction or snapshot
// spans the feed wait. Admission and both current-grant reads stay independent.
export function readerDb(pool: Pool): Pick<PoolClient, 'query'> {
  const probe = active.getStore();
  if (!probe) return pool;
  if (probe.pool !== pool || probe.closed || probe.signal.aborted) {
    throw Error('reader_probe_unavailable');
  }
  return probe.client;
}

export async function withProbeClient<T>(
  pool: Pool,
  signal: AbortSignal,
  work: () => Promise<T>,
): Promise<T> {
  signal.throwIfAborted();
  if (active.getStore()) throw Error('reader_probe_nested');
  // Use one existing pool slot before spending the grant. A late checkout
  // must be returned without running the operation or consuming anything.
  const client = await new Promise<PoolClient>((resolve, reject) => {
    const abort = () => reject(Error('reader_probe_expired'));
    signal.addEventListener('abort', abort, { once: true });
    pool.connect().then(
      (db) => {
        signal.removeEventListener('abort', abort);
        if (signal.aborted) db.release();
        else resolve(db);
      },
      (err) => {
        signal.removeEventListener('abort', abort);
        reject(err);
      },
    );
  });
  const probe: Probe = { pool, client, signal, closed: false };
  // If the database does not answer, a late continuation cannot retain the
  // checkout or spend another grant. A sent statement's outcome is unknown.
  // Never retry the statement or undo its possible grant consumption.
  let interrupt!: (err: Error) => void;
  const cancelled = new Promise<never>((_, reject) => { interrupt = reject; });
  const end = (reason: string) => {
    if (probe.closed) return;
    probe.closed = true;
    interrupt(Error(reason));
  };
  const lost = () => end('reader_probe_disconnected');
  const abort = () => end('reader_probe_expired');
  client.on('error', lost);
  signal.addEventListener('abort', abort, { once: true });
  let reusable = false;
  try {
    const pending = Promise.resolve().then(() => {
      signal.throwIfAborted();
      if (probe.closed) throw Error('reader_probe_disconnected');
      return active.run(probe, work);
    });
    const result = await Promise.race([cancelled, pending]);
    signal.throwIfAborted();
    if (probe.closed) throw Error('reader_probe_disconnected');
    reusable = true;
    return result;
  } finally {
    // A broker deadline can race a still-pending query. Destroy its client
    // and reject any late continuation instead of lending it to a new owner.
    probe.closed = true;
    signal.removeEventListener('abort', abort);
    client.removeListener('error', lost);
    client.release(!reusable);
  }
}
