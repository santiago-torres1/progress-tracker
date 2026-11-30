import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createDbProbe, DB_PROBE_MEMO_MS, DEFAULT_DB_PROBE_TIMEOUT_MS } from './db-probe.js';
import type { PostgrestResult } from './read.js';
import type { SupabaseAnonClient } from './supabase.js';

/*
 * The memo and the timeout, driven directly rather than over HTTP: concurrency needs several
 * checks started before the first probe answers, which supertest cannot arrange deterministically.
 * Time is an injected clock or vitest's fake timers; nothing here waits on the wall clock.
 */

const { createClientMock } = vi.hoisted(() => ({ createClientMock: vi.fn() }));

vi.mock('@supabase/supabase-js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@supabase/supabase-js')>()),
  createClient: createClientMock,
}));

const FAKE_URL = 'https://fake-project-ref.supabase.co';
const FAKE_ANON_KEY = 'fake-anon-key-do-not-echo';
const ANSWER_OK: PostgrestResult = { data: '90 days', error: null, status: 200 };

let rpcCalls = 0;
let respond: () => Promise<PostgrestResult>;

const fakeClient = {
  rpc: () => {
    rpcCalls += 1;
    const builder = {
      retry: () => builder,
      abortSignal: () => respond(),
    };
    return builder;
  },
} as unknown as SupabaseAnonClient;

let clockMs = 0;
const clock = (): number => clockMs;

beforeEach(() => {
  createClientMock.mockReset().mockReturnValue(fakeClient);
  rpcCalls = 0;
  respond = () => Promise.resolve(ANSWER_OK);
  clockMs = 0;
  vi.stubEnv('SUPABASE_URL', FAKE_URL);
  vi.stubEnv('SUPABASE_ANON_KEY', FAKE_ANON_KEY);
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('createDbProbe', () => {
  it('shares one in-flight probe between concurrent checks', async () => {
    const pending = Promise.withResolvers<PostgrestResult>();
    respond = () => pending.promise;
    const checkDb = createDbProbe({ now: clock });

    const checks = [checkDb(), checkDb(), checkDb()];
    expect(rpcCalls).toBe(1);

    clockMs = 120;
    pending.resolve(ANSWER_OK);

    expect(await Promise.all(checks)).toEqual([
      { status: 'ok', latencyMs: 120, cached: false },
      { status: 'ok', latencyMs: 120, cached: true },
      { status: 'ok', latencyMs: 120, cached: true },
    ]);
    expect(rpcCalls).toBe(1);
    expect(createClientMock).toHaveBeenCalledOnce();
  });

  it('shares a failing in-flight probe too, and logs it once', async () => {
    const pending = Promise.withResolvers<PostgrestResult>();
    respond = () => pending.promise;
    const checkDb = createDbProbe({ now: clock });

    const checks = [checkDb(), checkDb()];
    pending.resolve({ data: null, error: { message: 'Service Unavailable' }, status: 503 });

    expect(await Promise.all(checks)).toEqual([
      { status: 'error', reason: 'upstream_unavailable', latencyMs: 0, cached: false },
      { status: 'error', reason: 'upstream_unavailable', latencyMs: 0, cached: true },
    ]);
    expect(rpcCalls).toBe(1);
    expect(console.error).toHaveBeenCalledOnce();
  });

  it('ages an answer from when it arrived, not from when the probe started', async () => {
    const pending = Promise.withResolvers<PostgrestResult>();
    respond = () => pending.promise;
    const checkDb = createDbProbe({ now: clock });

    const first = checkDb();
    clockMs = 2_000; // a slow answer
    pending.resolve(ANSWER_OK);
    await first;

    clockMs = 2_000 + DB_PROBE_MEMO_MS - 1;
    expect(await checkDb()).toMatchObject({ cached: true });
    expect(rpcCalls).toBe(1);

    clockMs = 2_000 + DB_PROBE_MEMO_MS;
    expect(await checkDb()).toMatchObject({ cached: false });
    expect(rpcCalls).toBe(2);
  });

  it('expires an answer when the clock steps backwards, rather than keeping it', async () => {
    clockMs = 50_000;
    const checkDb = createDbProbe({ now: clock });

    await checkDb();
    clockMs = 49_000;
    expect(await checkDb()).toMatchObject({ cached: false });
    expect(rpcCalls).toBe(2);
  });

  it('never serves an answer about one project for another', async () => {
    const checkDb = createDbProbe({ now: clock });

    await checkDb();
    vi.stubEnv('SUPABASE_ANON_KEY', 'a-rotated-anon-key');
    const afterRotation = await checkDb();
    vi.stubEnv('SUPABASE_URL', 'https://another-project.supabase.co');
    const afterMove = await checkDb();

    expect(afterRotation).toMatchObject({ status: 'ok', cached: false });
    expect(afterMove).toMatchObject({ status: 'ok', cached: false });
    expect(rpcCalls).toBe(3);
  });

  it('times out at the budget and not before, and cancels the request', async () => {
    vi.useFakeTimers();
    let signal: AbortSignal | undefined;
    const neverAnswers = {
      rpc: () => {
        rpcCalls += 1;
        const builder = {
          retry: () => builder,
          abortSignal: (given: AbortSignal) => {
            signal = given;
            return new Promise<never>(() => undefined);
          },
        };
        return builder;
      },
    };
    createClientMock.mockReturnValue(neverAnswers);
    // The default clock, Date.now(), which the fake timers advance.
    const checkDb = createDbProbe();

    let settled = false;
    const check = checkDb().finally(() => {
      settled = true;
    });

    await vi.advanceTimersByTimeAsync(DEFAULT_DB_PROBE_TIMEOUT_MS - 1);
    expect(settled).toBe(false);
    expect(signal?.aborted).toBe(false);

    await vi.advanceTimersByTimeAsync(1);
    expect(await check).toEqual({
      status: 'error',
      reason: 'timeout',
      latencyMs: DEFAULT_DB_PROBE_TIMEOUT_MS,
      cached: false,
    });
    expect(signal?.aborted).toBe(true);
    expect(rpcCalls).toBe(1);
  });
});
