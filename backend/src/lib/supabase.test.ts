import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { readSupabaseConfig, SUPABASE_ENV_VARS } from './supabase.js';

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('readSupabaseConfig', () => {
  it('needs the URL and the anon key, and nothing else', () => {
    vi.stubEnv('SUPABASE_URL', 'https://fake-project-ref.supabase.co');
    vi.stubEnv('SUPABASE_ANON_KEY', 'fake-anon-key');
    vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', undefined);

    expect(SUPABASE_ENV_VARS).toEqual(['SUPABASE_URL', 'SUPABASE_ANON_KEY']);
    expect(readSupabaseConfig()).toEqual({
      configured: true,
      credentials: { url: 'https://fake-project-ref.supabase.co', anonKey: 'fake-anon-key' },
    });
  });

  it('never picks up a service-role key that is still in the environment', () => {
    vi.stubEnv('SUPABASE_URL', 'https://fake-project-ref.supabase.co');
    vi.stubEnv('SUPABASE_ANON_KEY', 'fake-anon-key');
    vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', 'fake-service-role-key');

    expect(JSON.stringify(readSupabaseConfig())).not.toContain('fake-service-role-key');
  });
});

/*
 * The serving Lambda does not hold the service-role key (deploy.yml no longer sets it), so code
 * that read it would only ever see `undefined` in production — and the tempting "fix" is putting
 * the key back. This keeps the name out of the shipped source instead.
 */
describe('the serving code', () => {
  it('never reads SUPABASE_SERVICE_ROLE_KEY', () => {
    const srcDir = fileURLToPath(new URL('..', import.meta.url));
    const shipped = readdirSync(srcDir, { recursive: true, encoding: 'utf8' }).filter(
      (file) => file.endsWith('.ts') && !file.endsWith('.test.ts'),
    );

    expect(shipped.length).toBeGreaterThan(10);
    const offenders = shipped.filter((file) =>
      readFileSync(`${srcDir}/${file}`, 'utf8').includes('SUPABASE_SERVICE_ROLE_KEY'),
    );
    expect(offenders).toEqual([]);
  });
});
