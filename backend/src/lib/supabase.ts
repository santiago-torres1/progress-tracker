import { createClient } from '@supabase/supabase-js';

import { readEnv } from './env.js';

/*
 * The only Supabase credentials this process ever holds: the project URL and the public anon key.
 *
 * THERE IS NO SERVICE-ROLE KEY HERE, ON PURPOSE. That key has BYPASSRLS — it reads and writes
 * every account's rows — and this code runs in the one function that faces the internet. Every
 * request is served as its caller (createUserClient), GET /health/db probes as the `anon` role
 * (createAnonClient), and maintenance (the 90-day expiry sweep) belongs to pg_cron inside
 * Supabase (supabase/README.md), never to this process. Nothing on the serving path needs the
 * key, so nothing on it may read it: a compromise of this function must not become a compromise
 * of everyone's data for the sake of a health check.
 *
 * A future job that genuinely needs it belongs in its own process with its own environment, not
 * behind a flag in this module.
 */

/** Env vars that must all be present for Supabase to count as configured. */
export const SUPABASE_ENV_VARS = ['SUPABASE_URL', 'SUPABASE_ANON_KEY'] as const;

export type SupabaseEnvVar = (typeof SUPABASE_ENV_VARS)[number];

/** Thrown when the env vars are present but the client cannot be built from them. */
export class SupabaseConfigError extends Error {
  constructor(options?: ErrorOptions) {
    super('Supabase client could not be created from the configured environment', options);
    this.name = 'SupabaseConfigError';
  }
}

export interface SupabaseCredentials {
  url: string;
  anonKey: string;
}

export type SupabaseConfig =
  | { configured: true; credentials: SupabaseCredentials }
  | { configured: false; missing: SupabaseEnvVar[] };

/** The two variables, or the names of the ones that are unset. Never their values. */
export function readSupabaseConfig(): SupabaseConfig {
  const url = readEnv('SUPABASE_URL');
  const anonKey = readEnv('SUPABASE_ANON_KEY');

  if (url === undefined || anonKey === undefined) {
    return {
      configured: false,
      missing: SUPABASE_ENV_VARS.filter((name) => readEnv(name) === undefined),
    };
  }

  return { configured: true, credentials: { url, anonKey } };
}

/** Stateless server usage: no session storage, no background token refresh timers. */
const STATELESS_AUTH = {
  persistSession: false,
  autoRefreshToken: false,
  detectSessionInUrl: false,
} as const;

function createConfiguredClient(credentials: SupabaseCredentials, accessToken?: string) {
  try {
    return createClient(credentials.url, credentials.anonKey, {
      auth: STATELESS_AUTH,
      ...(accessToken === undefined
        ? {}
        : { global: { headers: { Authorization: `Bearer ${accessToken}` } } }),
    });
  } catch (error) {
    // createClient validates the URL synchronously; keep its message out of callers' responses.
    throw new SupabaseConfigError({ cause: error });
  }
}

/**
 * No generated database types yet. Once the project is linked, generate them with the Supabase
 * CLI and pass them to createClient<Database>().
 */
export type SupabaseUserClient = ReturnType<typeof createConfiguredClient>;

/** Structurally identical to the user client; the alias records that nobody is behind it. */
export type SupabaseAnonClient = SupabaseUserClient;

/**
 * A client that acts AS THE CALLER: the anon key plus their access token, so PostgREST resolves
 * auth.uid() from that token and applies row-level security as that user.
 *
 * Built fresh for every request and thrown away with it. Nothing user-specific is cached across
 * requests — a Lambda execution environment is reused by unrelated callers, and a client holding
 * one visitor's token is exactly the kind of state that ends up serving it to the next one.
 * Construction is object allocation only; no connection is opened until a query runs.
 */
export function createUserClient(
  credentials: SupabaseCredentials,
  accessToken: string,
): SupabaseUserClient {
  return createConfiguredClient(credentials, accessToken);
}

/**
 * A client with NOBODY behind it: the anon key alone, so PostgREST runs as the `anon` role.
 *
 * `anon` satisfies no row-level security policy in supabase/migrations, so this client reads zero
 * rows of every table and RLS refuses any write it attempts. Its one user is GET /health/db, which
 * needs to know that Supabase answers, not anything that is in it. It must never stand in for
 * createUserClient(): a route that served a caller through it would see nothing, and the fix for
 * that is the caller's token, never a stronger key.
 */
export function createAnonClient(credentials: SupabaseCredentials): SupabaseAnonClient {
  return createConfiguredClient(credentials);
}
