import { createHash } from 'node:crypto';
import { lstatSync, realpathSync } from 'node:fs';
import { request } from 'node:http';
import { isAbsolute, join } from 'node:path';
import type { RequestHandler } from 'express';
import type { JWTVerifyGetKey } from 'jose';
import { hostedConfigAllowed } from './readerDeploymentIdentity.mjs';
import {
  authenticatedArmSession,
  createStrataAccess,
  verifySupabaseAccessToken,
} from '../../lib/strata/supabaseAuth';

// Review only. No listener, public route, default resolver or enrollment operation.
// The isolated host supplies its verified plan at startup. The owner request has
// no target fields. Grant consumption and observation checks stay in the reader.
type Plan = Readonly<{
  root: string;
  releaseSha: string;
  issuerBinding: string;
  supabaseUrl: string;
  subaccount: number;
}>;
type Owner = Readonly<{ ownerId: string; sessionDigest: string; releaseSha: string }>;
type Review = Owner &
  Readonly<{
    accountId: string;
    ticker: string;
    subaccount: number;
    issuerBinding: string;
    exchangeIndex: 2;
    purpose: 'KALSHI_MARKET_READER_PROBE';
    ordersDisabled: true;
    expiresMs: number;
  }>;
type Resolve = (owner: Owner, signal: AbortSignal) => Promise<Review | null>;

const success = Buffer.from('{"ok":true,"paired":true,"observationsVerified":true}');
const budget = 1500; // Host's existing outer limit, including local client overhead.
const digest = (v: string) => createHash('sha256').update(v).digest('hex');
const unavailable = () => Error('private_reader_unavailable');

export function socketIdentity(root: string) {
  const uid = process.getuid?.();
  const dir = lstatSync(root, { bigint: true });
  const socket = lstatSync(join(root, 'reader.sock'), { bigint: true });
  if (
    !uid ||
    !isAbsolute(root) ||
    realpathSync(root) !== root ||
    !dir.isDirectory() ||
    dir.uid !== BigInt(uid) ||
    (dir.mode & 0o777n) !== 0o700n ||
    !socket.isSocket() ||
    socket.uid !== dir.uid ||
    (socket.mode & 0o777n) !== 0o600n ||
    socket.nlink !== 1n
  )
    throw unavailable();
  return [dir.dev, dir.ino, socket.dev, socket.ino, socket.ctimeNs].join('/');
}

// The socket must already belong to the verified, isolated process. Filesystem
// metadata detects replacement, but cannot authenticate a hostile same-UID peer.
function sendOnce(
  socketPath: string,
  body: string,
  header: string,
  signal: AbortSignal,
  current: () => boolean,
) {
  return new Promise<boolean>((finish) => {
    const outbound = request(
      {
        socketPath,
        method: 'POST',
        path: '/reader/verify-pair',
        agent: false,
        signal,
        maxHeaderSize: 4096,
        headers: { 'Content-Type': 'application/json', Connection: 'close' },
      },
      (reply) => {
        reply.on('error', () => finish(false));
        if (
          reply.statusCode !== 200 ||
          reply.headers['content-type'] !== 'application/json' ||
          reply.headers['cache-control'] !== 'private, no-store' ||
          reply.headers.location ||
          reply.headers['set-cookie'] ||
          reply.headers['content-encoding']
        ) {
          finish(false);
          reply.destroy();
          return;
        }
        let offset = 0;
        reply.on('data', (chunk: Buffer) => {
          if (!chunk.equals(success.subarray(offset, offset + chunk.length))) {
            finish(false);
            reply.destroy();
          } else offset += chunk.length;
        });
        reply.once('end', () =>
          finish(reply.complete && offset === success.length && !reply.rawTrailers.length),
        );
        reply.once('close', () => finish(false));
      },
    );
    outbound.once('error', () => finish(false));
    outbound.once('close', () => finish(false));
    outbound.once('socket', (socket) => {
      const write = () => {
        try {
          if (socket.destroyed || socket.remoteFamily || signal.aborted || !current()) throw unavailable();
          // No authorization bytes are written before connection and revalidation.
          outbound.setHeader('Authorization', header);
          outbound.end(body);
        } catch {
          finish(false);
          outbound.destroy();
        }
      };
      if (socket.connecting) socket.once('connect', write);
      else write();
    });
  });
}

export function bindPrivatePairProbe(
  env: NodeJS.ProcessEnv,
  plan: Plan,
  keys: JWTVerifyGetKey,
  resolve: Resolve,
): RequestHandler {
  const { root, releaseSha, issuerBinding, supabaseUrl, subaccount } = plan;
  const active = () =>
    hostedConfigAllowed(env) &&
    env.RAILWAY_VOLUME_MOUNT_PATH === root &&
    env.RAILWAY_GIT_COMMIT_SHA === releaseSha &&
    !process.env.NODE_DEBUG;
  if (
    !active() ||
    !/^[a-f0-9]{40}$/.test(releaseSha) ||
    !/^[a-f0-9]{64}$/.test(issuerBinding) ||
    !/^https:\/\/[a-z0-9]{20}\.supabase\.co$/.test(supabaseUrl) ||
    !Number.isInteger(subaccount) ||
    subaccount < 1 ||
    subaccount > 63 ||
    typeof resolve !== 'function' ||
    typeof keys !== 'function'
  )
    throw unavailable();
  const pinned = socketIdentity(root);
  const socketPath = root === process.cwd() ? 'reader.sock' : join(root, 'reader.sock');
  if (Buffer.byteLength(socketPath) > 100) throw unavailable();
  const seen = new WeakSet<object>();
  const { requireUser } = createStrataAccess({
    verifyToken: (token) => verifySupabaseAccessToken(token, { supabaseUrl, keys }),
    roleOf: async () => null,
  });
  return (req, res) => {
    if (res.headersSent || res.writableEnded || res.destroyed) return;
    res.setHeader('Cache-Control', 'private, no-store');
    const refuse = () => {
      if (!res.destroyed && !res.headersSent && !res.writableEnded) res.status(403).json({ ok: false });
    };
    const header = req.header('authorization');
    if (
      !active() ||
      seen.has(req) ||
      req.method !== 'POST' ||
      req.originalUrl.includes('?') ||
      req.headers['transfer-encoding'] ||
      (req.headers['content-length'] ?? '0') !== '0' ||
      !header ||
      !/^Bearer [A-Za-z0-9_.-]{20,1024}$/.test(header)
    )
      return refuse();
    seen.add(req);
    const closed = new AbortController();
    res.once('close', () => closed.abort());
    const limit = performance.now() + budget;
    const signal = AbortSignal.any([closed.signal, AbortSignal.timeout(budget)]);
    return requireUser(req, res, (error?: unknown) => {
      if (error) return refuse();
      const run = async () => {
        const ownerId = res.locals.strata.subject;
        const session = authenticatedArmSession(ownerId);
        const owner = Object.freeze({ ownerId, sessionDigest: session.digest, releaseSha });
        signal.throwIfAborted();
        signal.addEventListener('abort', refuse, { once: true });
        const review = await resolve(owner, signal);
        if (
          !review ||
          review.purpose !== 'KALSHI_MARKET_READER_PROBE' ||
          review.ordersDisabled !== true ||
          review.ownerId !== ownerId ||
          review.sessionDigest !== session.digest ||
          review.releaseSha !== releaseSha ||
          review.subaccount !== subaccount ||
          review.issuerBinding !== issuerBinding ||
          review.exchangeIndex !== 2 ||
          !Number.isSafeInteger(review.expiresMs) ||
          typeof review.accountId !== 'string' ||
          !/^[A-Za-z0-9_-]{1,128}$/.test(review.accountId) ||
          typeof review.ticker !== 'string' ||
          !/^KXBTC15M-[A-Z0-9]{5,90}-[0-9]{2}$/.test(review.ticker)
        )
          return refuse();
        const { accountId, ticker, expiresMs } = review;
        const until = Math.min(session.expires, expiresMs);
        const current = () => {
          const check = authenticatedArmSession(ownerId);
          return (
            active() &&
            !signal.aborted &&
            performance.now() < limit &&
            Date.now() < until &&
            check.digest === session.digest &&
            check.expires === session.expires &&
            res.locals.strata.subject === ownerId &&
            req.header('authorization') === header &&
            (socketPath !== 'reader.sock' || root === process.cwd()) &&
            socketIdentity(root) === pinned
          );
        };
        if (!current()) return refuse();
        const body = JSON.stringify({ id: digest(JSON.stringify([ownerId, accountId])), ticker });
        const deadline = AbortSignal.any([
          signal,
          AbortSignal.timeout(Math.max(0, Math.min(budget, until - Date.now()))),
        ]);
        if (!(await sendOnce(socketPath, body, header, deadline, current)) || deadline.aborted || !current())
          return refuse();
        res
          .status(200)
          .json({ ok: true, paired: true, observationsVerified: true, executionAuthority: 'NONE' });
      };
      void run().catch(refuse);
    });
  };
}
