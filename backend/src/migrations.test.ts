import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

/*
 * The migration ledger: supabase/migrations/20261201100000_migration_ledger.sql.
 *
 * deploy.yml asks the hosted database for public.schema_versions() — every version recorded in
 * public.applied_migrations — and refuses to deploy a commit that ships a migration missing from
 * it. That is only sound if every migration records itself, so a file that does not is a deploy
 * that can never pass once it merges: the owner applies it, the ledger never hears of it, and
 * every deploy after that calls the database behind. This test is where that is caught instead,
 * in the pull request that adds the file.
 *
 * The rules, for every file in supabase/migrations:
 *   - its name is `<14-digit version>_<snake_case>.sql`; the deploy reads the version from it;
 *   - before the ledger, it is named in the ledger's backfill, which records it on evidence;
 *   - from the ledger on, its LAST statement records its own version, once. Last because execution
 *     stops at the first error however a file is applied, so a file that fails part-way records
 *     nothing.
 *
 * It lives in the backend's suite because CI's backend job is the one that runs on every pull
 * request with a checkout of the whole repository; it reads ../../supabase from there.
 */

const MIGRATIONS_DIR = fileURLToPath(new URL('../../supabase/migrations/', import.meta.url));

/** The migration that created the ledger. Older files are its backfill; it and newer ones record themselves. */
const LEDGER_VERSION = '20261201100000';

const MIGRATION_NAME = /^(\d{14})_[a-z0-9]+(?:_[a-z0-9]+)*\.sql$/;

/** One ledger record, in any spacing or case. The version is captured however malformed it is. */
const RECORD =
  /insert\s+into\s+public\.applied_migrations\s*\(\s*version\s*\)\s*values\s*\(\s*'([^']*)'\s*\)\s*on\s+conflict\s*(?:\(\s*version\s*\)\s*)?do\s+nothing\s*;/gi;

interface Migration {
  name: string;
  sql: string;
}

/** The line a migration must end with: what a failure message tells its author to add. */
function recordLine(version: string): string {
  return `insert into public.applied_migrations (version) values ('${version}') on conflict do nothing;`;
}

/**
 * The SQL without comments, so a record quoted in a comment neither counts nor hides a missing
 * one. Naive about `--` inside string literals, which no record line contains.
 */
function withoutComments(sql: string): string {
  return sql.replace(/\/\*[\s\S]*?\*\//g, '').replace(/--[^\n]*/g, '');
}

function readMigrations(): Migration[] {
  return readdirSync(MIGRATIONS_DIR)
    .filter((name) => name.endsWith('.sql'))
    .sort()
    .map((name) => ({ name, sql: readFileSync(`${MIGRATIONS_DIR}${name}`, 'utf8') }));
}

/** Every way the tree breaks the ledger's rules, one sentence each; empty when it keeps them. */
function ledgerProblems(migrations: readonly Migration[]): string[] {
  const problems: string[] = [];
  const ledger = migrations.find(({ name }) => name.startsWith(`${LEDGER_VERSION}_`));
  if (ledger === undefined) {
    return [
      `supabase/migrations has no ${LEDGER_VERSION}_*.sql, the migration that creates the ledger.`,
    ];
  }
  const newest = migrations
    .map(({ name }) => MIGRATION_NAME.exec(name)?.[1] ?? '')
    .reduce((a, b) => (b > a ? b : a), LEDGER_VERSION);
  const seen = new Map<string, string>();

  for (const { name, sql } of migrations) {
    const version = MIGRATION_NAME.exec(name)?.[1];
    if (version === undefined) {
      problems.push(
        `${name}: a migration is named <14-digit version>_<snake_case>.sql, e.g. ${LEDGER_VERSION}_migration_ledger.sql. The deploy reads the version from the name.`,
      );
      continue;
    }
    const twin = seen.get(version);
    if (twin !== undefined) {
      problems.push(`${name}: version ${version} is also ${twin}'s. Each file needs its own.`);
      continue;
    }
    seen.set(version, name);

    if (version < LEDGER_VERSION) {
      if (!withoutComments(ledger.sql).includes(`'${version}'`)) {
        problems.push(
          `${name} is older than the ledger (${ledger.name}) but not in its backfill, so no database will ever record it and every deploy will call Supabase behind. Rename it to a version after ${newest}, and end it with:\n  ${recordLine('<that version>')}`,
        );
      }
      continue;
    }

    const code = withoutComments(sql);
    const records = [...code.matchAll(RECORD)].map((match) => match[1]);
    const add = `End it with:\n  ${recordLine(version)}`;
    if (records.length === 0) {
      problems.push(
        `${name} does not record itself in the migration ledger. Once it is applied the ledger will not list it, and the deploy will refuse every commit from then on. ${add}`,
      );
    } else if (records.some((recorded) => recorded !== version)) {
      problems.push(
        `${name} records ${records.map((recorded) => `'${String(recorded)}'`).join(' and ')}, but its name says ${version}. ${add}`,
      );
    } else if (records.length > 1) {
      problems.push(`${name} records itself ${records.length} times. Once is enough, last. ${add}`);
    } else if (!new RegExp(`${RECORD.source}$`, 'i').test(code.trimEnd())) {
      problems.push(
        `${name} records itself, but not as its last statement. Execution stops at the first error, so a record anywhere else can land for a file that then fails. Move it to the end:\n  ${recordLine(version)}`,
      );
    }
  }
  return problems;
}

describe('supabase/migrations', () => {
  const migrations = readMigrations();

  it('is all in the migration ledger: older files by its backfill, every one since by its own last line', () => {
    expect(migrations.length).toBeGreaterThan(17);
    expect(ledgerProblems(migrations)).toEqual([]);
  });
});

/*
 * The rules themselves, against trees that break them, so a pass above is not an accident of what
 * happens to be committed today. Each case is the real tree up to the ledger plus one file: up to
 * the ledger, so that one bad migration added later fails the test above and not all of these.
 */
describe('the ledger rules', () => {
  const tree = readMigrations().filter(({ name }) => name.slice(0, 14) <= LEDGER_VERSION);
  const NEXT = '20991231235959';
  const withFile = (name: string, sql: string): Migration[] => [...tree, { name, sql }];

  it('fail a newer migration that does not record itself, and say what to add', () => {
    const problems = ledgerProblems(withFile(`${NEXT}_next.sql`, 'create table public.t ();\n'));

    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain(`${NEXT}_next.sql does not record itself`);
    expect(problems[0]).toContain(recordLine(NEXT));
  });

  it('fail a newer migration whose record is copied from the file before it', () => {
    const sql = `create table public.t ();\n${recordLine(LEDGER_VERSION)}\n`;
    const problems = ledgerProblems(withFile(`${NEXT}_next.sql`, sql));

    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain(`records '${LEDGER_VERSION}', but its name says ${NEXT}`);
  });

  it('fail a record that is not the last statement', () => {
    const sql = `${recordLine(NEXT)}\ncreate table public.t ();\n`;
    const problems = ledgerProblems(withFile(`${NEXT}_next.sql`, sql));

    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain('not as its last statement');
  });

  it('fail a record that only appears in a comment', () => {
    const sql = `create table public.t ();\n-- ${recordLine(NEXT)}\n`;

    expect(ledgerProblems(withFile(`${NEXT}_next.sql`, sql))).toHaveLength(1);
  });

  it('accept a record followed by comments, in any spacing', () => {
    const sql = `create table public.t ();\nINSERT INTO public.applied_migrations(version)\n  VALUES ('${NEXT}')\n  ON CONFLICT (version) DO NOTHING;\n\n-- the end\n`;

    expect(ledgerProblems(withFile(`${NEXT}_next.sql`, sql))).toEqual([]);
  });

  it('fail a file dated before the ledger that its backfill does not name', () => {
    const late = '20261130000000';
    const problems = ledgerProblems(withFile(`${late}_late.sql`, recordLine(late)));

    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain('older than the ledger');
  });

  it('fail a name the deploy cannot read a version from, and a version used twice', () => {
    const problems = ledgerProblems([
      ...withFile('add_things.sql', ''),
      { name: `${LEDGER_VERSION}_again.sql`, sql: recordLine(LEDGER_VERSION) },
    ]);

    expect(problems).toHaveLength(2);
    expect(problems.join('\n')).toContain('add_things.sql: a migration is named');
    expect(problems.join('\n')).toContain(`version ${LEDGER_VERSION} is also`);
  });
});
