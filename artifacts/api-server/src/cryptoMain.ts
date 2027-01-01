import express from 'express';
import cors from 'cors';
import { pool } from '@workspace/db';
import { createStrataAccess, remoteJwks, verifySupabaseAccessToken } from './lib/strata/supabaseAuth';
import { createCryptoOwnerRouter, createCryptoPublicRouter } from './routes/crypto';
import { startCryptoIntelligenceWorker } from './lib/crypto/worker';
import { logger } from './lib/logger';

if (process.env.STRATA_CRYPTO_LIVE_EXECUTION_ENABLED === 'true') {
  throw new Error('crypto_live_execution_must_remain_disabled_until_separate_authorization');
}

const app = express();
const origins = (process.env.STRATA_WEB_ORIGIN ?? 'https://stratatrading.bolt.host').split(',').map((value) => value.trim());
app.use(cors({ credentials: true, origin: (value, callback) => callback(null, !value || origins.includes(value)) }));
app.use(express.json({ limit: '1mb' }));
app.get('/api/healthz', (_req, res) => {
  res.json({ status: 'ok', service: 'strata-crypto', liveExecutionEnabled: false, executionRuntimeRole: 'CRYPTO' });
});
app.use('/api/strata/crypto', createCryptoPublicRouter());

const authUrl = process.env.SUPABASE_URL;
if (authUrl) {
  const keys = remoteJwks(authUrl);
  const requireUser = createStrataAccess({
    verifyToken: (token) => verifySupabaseAccessToken(token, { supabaseUrl: authUrl, keys }),
    roleOf: async (subject) => {
      const result = await pool.query('SELECT role FROM public.profiles WHERE id=$1::uuid', [subject]);
      return result.rows[0]?.role ?? null;
    },
  }).requireUser;
  app.use('/api/strata/me/crypto', createCryptoOwnerRouter(requireUser));
}

const port = Number(process.env.PORT ?? '8080');
const server = app.listen(port, '0.0.0.0', () => {
  startCryptoIntelligenceWorker(20_000,true);
  logger.info({ port, liveExecutionEnabled: false }, 'Independent cryptocurrency service listening');
});

process.once('SIGTERM', () => { server.close(() => process.exit(0)); });