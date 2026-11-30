import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createApp } from '../app.js';
import { DB_PROBE_MEMO_MS, DB_PROBE_RPC } from '../lib/db-probe.js';
import type { PostgrestResult } from '../lib/read.js';
import type { SupabaseAnonClient } from '../lib/supabase.js';

// Never talk to a real Supabase project: replace only createClient, keep everything else real.
const { createClientMock } = vi.hoisted(() => ({ createClientMock: vi.fn() }));

vi.mock('@supabase/supabase-js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@supabase/supabase-js')>()),
  createClient: createClientMock,
}));

const FAKE_URL = 'https://fake-project-ref.supabase.co';
const FAKE_ANON_KEY = 'fake-anon-key-do-not-echo';
const FAKE_SERVICE_ROLE_KEY = 'fake-service-role-key-do-not-echo';

/**
 * The deployed Lambda's environment: URL and anon key, and no service-role key at all. Tests that
 * need one set it explicitly, to prove it is ignored.
 */
function stubSupabaseEnv(overrides: Record<string, string | undefined> = {}): void {
  const values: Record<string, string | undefined> = {
    SUPABASE_URL: FAKE_URL,
    SUPABASE_ANON_KEY: FAKE_ANON_KEY,
    SUPABASE_SERVICE_ROLE_KEY: undefined,
    ...overrides,
  };
  for (const [name, value] of Object.entries(values)) vi.stubEnv(name, value);
}

function expectNoSecrets(text: string): void {
  for (const secret of [FAKE_URL, 'fake-project-ref', FAKE_ANON_KEY, FAKE_SERVICE_ROLE_KEY]) {
    expect(text).not.toContain(secret);
  }
}

// --- A fake PostgREST rpc builder: records each probe request, answers with `respond` ----------

interface RpcCall {
  fn: string;
  args: unknown;
  options: unknown;
  retry: boolean | undefined;
  signal: AbortSignal | undefined;
}

const rpcCalls: RpcCall[] = [];
let respond: () => Promise<PostgrestResult>;

function createRpcBuilder(fn: string, args: unknown, options: unknown) {
  const call: RpcCall = { fn, args, options, retry: undefined, signal: undefined };
  rpcCalls.push(call);
  const builder = {
    retry(enabled: boolean) {
      call.retry = enabled;
      return builder;
    },
    abortSignal(signal: AbortSignal) {
      call.signal = signal;
      return respond();
    },
  };
  return builder;
}

const fakeClient = {
  rpc: (fn: string, args: unknown, options: unknown) => createRpcBuilder(fn, args, options),
} as unknown as SupabaseAnonClient;

const ANSWER_OK: PostgrestResult = { data: '90 days', error: null, status: 200 };

function answer(result: PostgrestResult): () => Promise<PostgrestResult> {
  return () => Promise.resolve(result);
}

/** Every key createClient was called with, in order. */
function keysUsed(): unknown[] {
  return createClientMock.mock.calls.map((call: unknown[]) => call[1]);
}

beforeEach(() => {
  createClientMock.mockReset().mockReturnValue(fakeClient);
  rpcCalls.length = 0;
  respond = answer(ANSWER_OK);
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('GET /health/db when Supabase is not configured', () => {
  it('reports unconfigured with HTTP 200, and never builds a client', async () => {
    stubSupabaseEnv({ SUPABASE_URL: undefined, SUPABASE_ANON_KEY: undefined });

    const res = await request(createApp()).get('/health/db');

    expect(res.status).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.body).toEqual({
      status: 'unconfigured',
      configured: false,
      reason: 'missing_env',
      missing: ['SUPABASE_URL', 'SUPABASE_ANON_KEY'],
      timestamp: expect.any(String) as unknown,
    });
    expect(createClientMock).not.toHaveBeenCalled();
    expect(rpcCalls).toHaveLength(0);
  });

  it('is unconfigured without the anon key, even when a service-role key is set', async () => {
    stubSupabaseEnv({ SUPABASE_ANON_KEY: '', SUPABASE_SERVICE_ROLE_KEY: FAKE_SERVICE_ROLE_KEY });

    const res = await request(createApp()).get('/health/db');

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      status: 'unconfigured',
      configured: false,
      missing: ['SUPABASE_ANON_KEY'],
    });
    expect(createClientMock).not.toHaveBeenCalled();
    expectNoSecrets(res.text);
  });
});

describe('GET /health/db when Supabase is configured', () => {
  it('reports ok with only SUPABASE_URL and SUPABASE_ANON_KEY — no service-role key', async () => {
    stubSupabaseEnv();

    const res = await request(createApp()).get('/health/db');

    expect(res.status).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.body).toEqual({
      status: 'ok',
      configured: true,
      latencyMs: expect.any(Number) as unknown,
      cached: false,
      timestamp: expect.any(String) as unknown,
    });
    expectNoSecrets(res.text);
  });

  it('probes as anon: the anon key, no caller token, one read-only call and no retries', async () => {
    stubSupabaseEnv();

    await request(createApp()).get('/health/db');

    expect(createClientMock).toHaveBeenCalledOnce();
    const [url, key, options] = createClientMock.mock.calls[0] as [
      string,
      string,
      { global?: unknown },
    ];
    expect(url).toBe(FAKE_URL);
    expect(key).toBe(FAKE_ANON_KEY);
    // No Authorization override: PostgREST sees the anon key alone and runs as `anon`.
    expect(options.global).toBeUndefined();
    expect(rpcCalls).toEqual([
      {
        fn: DB_PROBE_RPC,
        args: {},
        options: { get: true },
        retry: false,
        signal: expect.any(AbortSignal) as unknown,
      },
    ]);
  });

  it('never uses a service-role key, even when one is still in the environment', async () => {
    stubSupabaseEnv({ SUPABASE_SERVICE_ROLE_KEY: FAKE_SERVICE_ROLE_KEY });

    const res = await request(createApp()).get('/health/db');

    expect(res.status).toBe(200);
    expect(keysUsed()).toEqual([FAKE_ANON_KEY]);
    expectNoSecrets(res.text);
  });

  it.each([
    {
      name: 'the gateway rejecting the anon key (401)',
      result: { status: 401, error: { message: 'Invalid API key', hint: 'Double check it' } },
      reason: 'key_rejected',
    },
    {
      name: 'PostgREST rejecting the key (401 PGRST301)',
      result: { status: 401, error: { code: 'PGRST301', message: 'No suitable key was found' } },
      reason: 'key_rejected',
    },
    {
      name: 'a 403 from the gateway',
      result: { status: 403, error: { message: 'Forbidden resource' } },
      reason: 'key_rejected',
    },
    {
      // A revoked grant, not a bad key: calling it key_rejected would send someone to rotate a
      // key that works.
      name: 'Postgres refusing anon the function (401 SQLSTATE 42501)',
      result: {
        status: 401,
        error: { code: '42501', message: 'permission denied for function anonymous_retention' },
      },
      reason: 'upstream_error',
    },
    {
      name: 'the function missing — migrations not applied (404 PGRST202)',
      result: {
        status: 404,
        error: { code: 'PGRST202', message: 'Could not find the function in the schema cache' },
      },
      reason: 'upstream_error',
    },
    {
      name: 'PostgREST unable to reach the database (503 PGRST001)',
      result: { status: 503, error: { code: 'PGRST001', message: 'Database client error' } },
      reason: 'upstream_unavailable',
    },
    {
      name: 'a 5xx from the gateway',
      result: { status: 520, error: { message: 'Web server returned an unknown error' } },
      reason: 'upstream_unavailable',
    },
    {
      // postgrest-js resolves with status 0 when fetch itself threw.
      name: 'a network failure',
      result: {
        status: 0,
        error: {
          code: '',
          message: 'TypeError: fetch failed',
          details: `getaddrinfo ENOTFOUND ${FAKE_URL}`,
          hint: '',
        },
      },
      reason: 'unreachable',
    },
    {
      name: 'an unreadable 200',
      result: { status: 200, error: { message: '<html>not PostgREST</html>' } },
      reason: 'upstream_error',
    },
  ])('maps $name to 503 "$reason", logging once and echoing nothing', async (testCase) => {
    stubSupabaseEnv();
    respond = answer({ data: null, ...testCase.result });

    const res = await request(createApp()).get('/health/db');

    expect(res.status).toBe(503);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.body).toEqual({
      status: 'error',
      configured: true,
      reason: testCase.reason,
      latencyMs: expect.any(Number) as unknown,
      cached: false,
      timestamp: expect.any(String) as unknown,
    });
    expect(res.text).not.toContain(testCase.result.error.message);
    expectNoSecrets(res.text);
    expect(console.error).toHaveBeenCalledOnce();
  });

  it('maps an unexpected thrown error to probe_failed', async () => {
    stubSupabaseEnv();
    respond = () => Promise.reject(new Error(`boom ${FAKE_URL}`));

    const res = await request(createApp()).get('/health/db');

    expect(res.status).toBe(503);
    expect(res.body).toMatchObject({ status: 'error', configured: true, reason: 'probe_failed' });
    expectNoSecrets(res.text);
  });

  it('reports invalid_config when the client cannot be built from the env vars', async () => {
    stubSupabaseEnv({ SUPABASE_URL: 'not-a-url' });
    createClientMock.mockImplementation(() => {
      throw new Error('Invalid supabaseUrl: not-a-url');
    });

    const res = await request(createApp()).get('/health/db');

    expect(res.status).toBe(503);
    expect(res.body).toMatchObject({ status: 'error', configured: true, reason: 'invalid_config' });
    expect(res.text).not.toContain('not-a-url');
  });

  it('gives up after the probe timeout instead of hanging, and cancels the request', async () => {
    // Only the timers withTimeout uses are faked; supertest's sockets stay real.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    stubSupabaseEnv();
    const reached = Promise.withResolvers<undefined>();
    respond = () => {
      reached.resolve(undefined);
      return new Promise<never>(() => undefined);
    };
    let answered = false;
    const response = request(createApp({ dbProbeTimeoutMs: 3_000 }))
      .get('/health/db')
      .then((res) => {
        answered = true;
        return res;
      });

    await reached.promise;
    await vi.advanceTimersByTimeAsync(2_999);
    expect(answered).toBe(false);
    expect(rpcCalls[0]?.signal?.aborted).toBe(false);

    await vi.advanceTimersByTimeAsync(1);
    const res = await response;

    expect(res.status).toBe(503);
    expect(res.body).toMatchObject({ status: 'error', configured: true, reason: 'timeout' });
    // The socket is released rather than left to finish on its own.
    expect(rpcCalls[0]?.signal?.aborted).toBe(true);
  });
});

describe('GET /health/db memo', () => {
  let clockMs = 0;
  const clock = (): number => clockMs;

  beforeEach(() => {
    clockMs = 1_000;
    stubSupabaseEnv();
  });

  it('reuses one answer for DB_PROBE_MEMO_MS, then probes again', async () => {
    const app = createApp({ dbProbeClock: clock });

    const first = await request(app).get('/health/db');
    expect(first.body).toMatchObject({ status: 'ok', cached: false });
    expect(rpcCalls).toHaveLength(1);

    clockMs += DB_PROBE_MEMO_MS - 1;
    const second = await request(app).get('/health/db');
    expect(second.status).toBe(200);
    expect(second.body).toMatchObject({
      status: 'ok',
      cached: true,
      latencyMs: (first.body as { latencyMs: unknown }).latencyMs,
    });
    expect(rpcCalls).toHaveLength(1);
    expect(createClientMock).toHaveBeenCalledOnce();

    clockMs += 1;
    const third = await request(app).get('/health/db');
    expect(third.body).toMatchObject({ status: 'ok', cached: false });
    expect(rpcCalls).toHaveLength(2);
  });

  it('memoises a failure too, logs it once, and shows a recovery after the window', async () => {
    const app = createApp({ dbProbeClock: clock });
    respond = answer({ data: null, error: { message: 'Bad Gateway' }, status: 502 });

    const first = await request(app).get('/health/db');
    clockMs += DB_PROBE_MEMO_MS - 1;
    respond = answer(ANSWER_OK);
    const second = await request(app).get('/health/db');

    expect(first.status).toBe(503);
    expect(first.body).toMatchObject({ reason: 'upstream_unavailable', cached: false });
    expect(second.status).toBe(503);
    expect(second.body).toMatchObject({ reason: 'upstream_unavailable', cached: true });
    expect(rpcCalls).toHaveLength(1);
    expect(console.error).toHaveBeenCalledOnce();

    clockMs += 1;
    const third = await request(app).get('/health/db');
    expect(third.status).toBe(200);
    expect(third.body).toMatchObject({ status: 'ok', cached: false });
  });

  it('keeps one memo per app, so a new instance probes for itself', async () => {
    await request(createApp({ dbProbeClock: clock })).get('/health/db');
    await request(createApp({ dbProbeClock: clock })).get('/health/db');

    expect(rpcCalls).toHaveLength(2);
  });

  it('does not memoise "unconfigured": configuration is read on every request', async () => {
    const app = createApp({ dbProbeClock: clock });
    stubSupabaseEnv({ SUPABASE_ANON_KEY: undefined });

    const before = await request(app).get('/health/db');
    stubSupabaseEnv();
    const after = await request(app).get('/health/db');

    expect(before.body).toMatchObject({ status: 'unconfigured' });
    expect(after.body).toMatchObject({ status: 'ok', cached: false });
    expect(rpcCalls).toHaveLength(1);
  });
});
