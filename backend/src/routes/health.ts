import { Router } from 'express';

import { createDbProbe, type DbProbeFailure } from '../lib/db-probe.js';
import { readEnv } from '../lib/env.js';
import type { SupabaseEnvVar } from '../lib/supabase.js';
import { APP_VERSION } from '../lib/version.js';

export interface HealthRouterOptions {
  /** Upper bound on the /health/db Supabase round-trip. Overridable for tests. */
  dbProbeTimeoutMs?: number;
  /** Clock (ms) that ages the /health/db memo. Date.now() unless a test sets it. */
  dbProbeClock?: () => number;
}

/**
 * GET /health/db. `cached` is true when this request made no Supabase call of its own (it reused
 * an answer at most DB_PROBE_MEMO_MS old, or joined a probe already in flight); `latencyMs` is the
 * round trip of the probe that produced the answer.
 */
export type HealthDbResponse =
  | {
      status: 'unconfigured';
      configured: false;
      reason: 'missing_env';
      missing: SupabaseEnvVar[];
      timestamp: string;
    }
  | { status: 'ok'; configured: true; latencyMs: number; cached: boolean; timestamp: string }
  | {
      status: 'error';
      configured: true;
      reason: DbProbeFailure;
      latencyMs: number;
      cached: boolean;
      timestamp: string;
    };

export function createHealthRouter(options: HealthRouterOptions = {}): Router {
  const checkDb = createDbProbe({
    timeoutMs: options.dbProbeTimeoutMs,
    now: options.dbProbeClock,
  });
  const router = Router();

  // Health responses describe this instant; nothing in between should cache them.
  router.use((_req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  });

  // Liveness: process is up and serving. Deliberately independent of Supabase.
  router.get('/', (_req, res) => {
    res.json({
      status: 'ok',
      version: APP_VERSION,
      commit: readEnv('GIT_SHA') ?? 'local',
      timestamp: new Date().toISOString(),
    });
  });

  /*
   * Supabase wiring check: are the env vars present, and does Supabase answer the anon key this
   * instance serves requests with? The probe, what it proves, and why its answer is memoised for
   * DB_PROBE_MEMO_MS are in lib/db-probe.ts. It never uses a service-role key: this process does
   * not have one.
   *
   * Status codes:
   * - unconfigured -> 200. Missing env vars is a legitimate state (local dev without a Supabase
   *   project), and this endpoint did its job by reporting it; a 5xx would look like a crash.
   *   Anything that requires a database should check `configured`, not just the status code.
   * - error -> 503. Supabase is configured but not usable right now; monitors should see that.
   * - ok -> 200.
   *
   * Never echoes an upstream message, a key or the project URL: reason codes only.
   */
  router.get('/db', async (_req, res) => {
    const timestamp = new Date().toISOString();
    const check = await checkDb();

    let body: HealthDbResponse;
    switch (check.status) {
      case 'unconfigured':
        body = {
          status: 'unconfigured',
          configured: false,
          reason: 'missing_env',
          missing: check.missing,
          timestamp,
        };
        break;
      case 'ok':
        body = {
          status: 'ok',
          configured: true,
          latencyMs: check.latencyMs,
          cached: check.cached,
          timestamp,
        };
        break;
      case 'error':
        body = {
          status: 'error',
          configured: true,
          reason: check.reason,
          latencyMs: check.latencyMs,
          cached: check.cached,
          timestamp,
        };
        break;
    }

    res.status(body.status === 'error' ? 503 : 200).json(body);
  });

  return router;
}
