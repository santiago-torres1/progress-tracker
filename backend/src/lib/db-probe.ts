import type { PostgrestResult } from './read.js';
import {
  createAnonClient,
  readSupabaseConfig,
  SupabaseConfigError,
  type SupabaseAnonClient,
  type SupabaseCredentials,
  type SupabaseEnvVar,
} from './supabase.js';
import { TimeoutError, withTimeout } from './timeout.js';

/*
 * The Supabase check behind GET /health/db: is Supabase reachable, and does it answer the key
 * this instance serves requests with?
 *
 * THE PROBE: `GET /rest/v1/rpc/anonymous_retention` with the anon key and no user token, so
 * PostgREST runs `select public.anonymous_retention()` as the `anon` role. That function
 * (20260917100400) is `select interval '90 days'`: IMMUTABLE, no table, no argument, and a value
 * that is public anyway, so `anon` reading it discloses nothing.
 *
 * Why it, and why `anon` can reach it at all. In supabase/migrations `anon` holds two explicit
 * privileges — USAGE on schema public, and EXECUTE on public.schema_versions(), which deploy.yml
 * calls (20261201100000) — and satisfies no row-level security policy, so it reads zero rows of
 * every table (whatever Supabase's own default grants add, and nothing here relies on those). What
 * it does keep is PostgreSQL's default EXECUTE-to-PUBLIC on every function nobody revoked it from.
 * Every callable function that writes is revoked; the read-only helpers (this one, usage_limit(),
 * recurrence_horizon_days(), current_today(), ...) are not, and this is the most harmless of them:
 * it reads nothing and depends on nobody.
 *
 * Not schema_versions(), although calling it would prove the same path. It is SECURITY DEFINER,
 * and this endpoint is public and unthrottled; begin_request() stays the only definer function a
 * request runs. Nor does this endpoint report the schema: the image does not contain
 * supabase/migrations, so it could say which versions the database has but not whether that is
 * enough. The deploy, which has the commit's files, is where that comparison is made.
 *
 * What a success proves: the URL resolves, Supabase's gateway accepts the anon key, PostgREST is
 * up and verified the key, Postgres executed a statement, and the migrations are applied — the
 * same path every /api request takes, minus a caller. What it does not prove, unlike the old
 * service-role probe of the GoTrue admin API: that GoTrue (anonymous sign-in) is up — the browser
 * talks to that directly — or that any particular table or policy works; /api reports those.
 *
 * THE COUPLING, said once: if a migration revokes EXECUTE on public.anonymous_retention() from
 * PUBLIC (or anon), this probe starts answering `upstream_error`, and the log says SQLSTATE
 * 42501. Grant it to anon explicitly, or pick another function, in that same migration.
 */

/** Upper bound on the Supabase round trip. */
export const DEFAULT_DB_PROBE_TIMEOUT_MS = 3_000;

/**
 * How long this instance reuses one probe's answer, measured from when that answer arrived.
 *
 * GET /health/db is public and unthrottled. Without a memo every request is a Supabase round
 * trip, so anyone with the URL could spend the project's request quota — and during an outage,
 * hold an invocation open for the whole probe timeout — just by asking repeatedly. With it, a
 * flood costs at most one upstream call per Lambda instance per window: two a minute each, and
 * the instance count is bounded by the function's concurrency cap. Failures are memoised too,
 * because an outage is exactly when a flood should not add load.
 *
 * 30 s is short enough that a breakage or a recovery shows within half a minute, which is faster
 * than anybody watches this endpoint. The deploy's smoke check is never served a stale answer:
 * a configuration update replaces every execution environment, so its request lands on a fresh
 * instance with an empty memo.
 */
export const DB_PROBE_MEMO_MS = 30_000;

/** The function the probe calls. See the note at the top of this file before changing it. */
export const DB_PROBE_RPC = 'anonymous_retention';

/** SQLSTATE insufficient_privilege: Postgres ran the statement and refused it. */
const INSUFFICIENT_PRIVILEGE = '42501';

const LOG_PREFIX = '[health/db] Supabase probe failed';

export type DbProbeFailure =
  | 'timeout' // no answer within the probe budget
  | 'unreachable' // network-level failure: DNS, TLS, connection refused
  | 'upstream_unavailable' // Supabase answered with a 5xx (including "database unreachable")
  | 'key_rejected' // 401/403 from the gateway or PostgREST: the anon key was not accepted
  | 'upstream_error' // any other unexpected answer (a missing function, a revoked grant, ...)
  | 'invalid_config' // env vars present but unusable (e.g. malformed SUPABASE_URL)
  | 'probe_failed'; // anything else thrown while probing

/**
 * One answer. `cached` is true when this call made no Supabase request of its own: it reused a
 * probe that an earlier call started, whether that probe was still in flight or had just settled.
 * `latencyMs` is always that probe's round trip, not the time this call spent waiting.
 */
export type DbCheck =
  | { status: 'unconfigured'; missing: SupabaseEnvVar[] }
  | { status: 'ok'; latencyMs: number; cached: boolean }
  | { status: 'error'; reason: DbProbeFailure; latencyMs: number; cached: boolean };

export interface DbProbeOptions {
  /** Upper bound on the Supabase round trip, in milliseconds. */
  timeoutMs?: number;
  /**
   * Clock in milliseconds: Date.now() unless a test supplies its own.
   *
   * The wall clock on purpose. Lambda freezes an execution environment between invocations, and
   * whether a monotonic clock advances while frozen is not something to hang a staleness bound
   * on; the wall clock is resynchronised on thaw. A clock that steps backwards expires the answer
   * rather than extending it (see isReusable).
   */
  now?: () => number;
}

type ProbeOutcome =
  { ok: true; latencyMs: number } | { ok: false; reason: DbProbeFailure; latencyMs: number };

interface Probe {
  /** The credentials it ran with: an answer about one project is never served for another. */
  url: string;
  anonKey: string;
  /** Never rejects; every failure is an outcome. */
  outcome: Promise<ProbeOutcome>;
  /** When `outcome` settled, on the probe's clock. Undefined while the probe is in flight. */
  settledAt: number | undefined;
}

/**
 * Builds the check. The memo lives in the returned closure, so it is per app — and the Lambda
 * builds its app once per execution environment, which makes it per instance. Nothing in it is
 * user-specific: the probe has no caller.
 */
export function createDbProbe(options: DbProbeOptions = {}): () => Promise<DbCheck> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_DB_PROBE_TIMEOUT_MS;
  const now = options.now ?? (() => Date.now());
  let latest: Probe | undefined;

  function isReusable(probe: Probe, credentials: SupabaseCredentials): boolean {
    if (probe.url !== credentials.url || probe.anonKey !== credentials.anonKey) return false;
    // In flight: share it rather than start a second round trip.
    if (probe.settledAt === undefined) return true;
    const age = now() - probe.settledAt;
    return age >= 0 && age < DB_PROBE_MEMO_MS;
  }

  function startProbe(credentials: SupabaseCredentials): Probe {
    const probe: Probe = {
      url: credentials.url,
      anonKey: credentials.anonKey,
      outcome: probeOnce(credentials, timeoutMs, now),
      settledAt: undefined,
    };
    const markSettled = (): void => {
      probe.settledAt = now();
    };
    void probe.outcome.then(markSettled, markSettled);
    return probe;
  }

  return async function checkDb(): Promise<DbCheck> {
    // Configuration is read on every call and costs nothing; only the round trip is memoised.
    const config = readSupabaseConfig();
    if (!config.configured) return { status: 'unconfigured', missing: config.missing };

    let probe = latest;
    let cached = true;
    if (probe === undefined || !isReusable(probe, config.credentials)) {
      probe = startProbe(config.credentials);
      latest = probe;
      cached = false;
    }

    // The local `probe`, not `latest`: another call may replace `latest` while this one waits.
    const outcome = await probe.outcome;
    return outcome.ok
      ? { status: 'ok', latencyMs: outcome.latencyMs, cached }
      : { status: 'error', reason: outcome.reason, latencyMs: outcome.latencyMs, cached };
  };
}

/**
 * The request itself. GET because the function is IMMUTABLE (PostgREST then runs it in a
 * read-only transaction); no retries, because postgrest-js would otherwise retry a GET that met
 * a 503 with a 1 s / 2 s / 4 s backoff, which outlives the budget and hides the answer. Taking
 * the builder as a PromiseLike<PostgrestResult> is what narrows the untyped `rpc()` result at the
 * boundary, as lib/read.ts does.
 */
function callProbe(client: SupabaseAnonClient, signal: AbortSignal): PromiseLike<PostgrestResult> {
  return client.rpc(DB_PROBE_RPC, {}, { get: true }).retry(false).abortSignal(signal);
}

async function probeOnce(
  credentials: SupabaseCredentials,
  timeoutMs: number,
  now: () => number,
): Promise<ProbeOutcome> {
  const startedAt = now();
  const latencyMs = (): number => Math.round(now() - startedAt);
  const abort = new AbortController();

  try {
    const client = createAnonClient(credentials);
    const { error, status } = await withTimeout(
      Promise.resolve(callProbe(client, abort.signal)),
      timeoutMs,
    );
    if (error === null || error === undefined) return { ok: true, latencyMs: latencyMs() };

    const reason = classifyResponse(status, error);
    console.error(LOG_PREFIX, { reason, ...describeResponse(status, error) });
    return { ok: false, reason, latencyMs: latencyMs() };
  } catch (error) {
    const reason = classifyThrown(error);
    console.error(LOG_PREFIX, { reason, ...describeThrown(error) });
    return { ok: false, reason, latencyMs: latencyMs() };
  } finally {
    // After a timeout this releases the socket; after an answer it is a no-op.
    abort.abort();
  }
}

function errorCode(error: unknown): unknown {
  return typeof error === 'object' && error !== null && 'code' in error ? error.code : undefined;
}

/** An answer that carried an error. postgrest-js resolves with status 0 when fetch itself threw. */
function classifyResponse(status: number, error: unknown): DbProbeFailure {
  if (status === 0) return 'unreachable';
  if (status >= 500) return 'upstream_unavailable';
  if (status === 401 || status === 403) {
    // PostgREST also answers 401 when Postgres refused `anon` the function. The key was accepted
    // then, and calling it rejected would send somebody to rotate a key that works.
    return errorCode(error) === INSUFFICIENT_PRIVILEGE ? 'upstream_error' : 'key_rejected';
  }
  return 'upstream_error';
}

function classifyThrown(error: unknown): DbProbeFailure {
  if (error instanceof TimeoutError) return 'timeout';
  if (error instanceof SupabaseConfigError) return 'invalid_config';
  return 'probe_failed';
}

/** Server-side log fields. PostgREST and gateway error bodies carry no credentials. */
function describeResponse(status: number, error: unknown): Record<string, unknown> {
  const fields: Record<string, unknown> = { status };
  if (typeof error === 'object' && error !== null) {
    for (const key of ['code', 'message', 'details', 'hint'] as const) {
      if (key in error) fields[key] = (error as Record<string, unknown>)[key];
    }
  }
  return fields;
}

/** Server-side log fields for a thrown error. Never a key: none of these messages carry one. */
function describeThrown(error: unknown): Record<string, unknown> {
  if (!(error instanceof Error)) return { error: typeof error };
  const details: Record<string, unknown> = { name: error.name, message: error.message };
  if (error.cause instanceof Error) {
    details.cause = { name: error.cause.name, message: error.cause.message };
  }
  return details;
}
