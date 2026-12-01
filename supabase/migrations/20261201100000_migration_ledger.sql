-- =============================================================================
-- progress-tracker :: 20261201100000_migration_ledger
--
-- Which of these files has this database had? Until now nothing could say.
-- Migrations reach the hosted project by hand -- pasted into the SQL editor as
-- often as pushed with the CLI -- so supabase_migrations.schema_migrations is
-- empty or incomplete there and cannot be trusted. And GET /health never
-- touches the database, so a deploy whose code needed a function nobody had
-- applied went green, and the first person to find out was a visitor.
--
-- THE LEDGER. public.applied_migrations holds one row per migration this
-- database has had, and every migration from this one on records ITSELF, as
-- its very last statement, with its own file name's 14-digit prefix:
--
--   insert into public.applied_migrations (version) values ('YYYYMMDDHHMMSS') on conflict do nothing;
--
-- Pasting a file twice records it once. Execution stops at the first error,
-- however a file is applied, so the last statement is the one a file cannot
-- reach without everything above it having run; a file that fails part-way
-- records nothing. backend/src/migrations.test.ts fails if a migration from
-- this one on does not end that way.
--
-- deploy.yml calls public.schema_versions() before it changes anything in AWS
-- and refuses a commit that ships a migration this database has not recorded.
--
-- WHY A SET AND NOT ONE NUMBER. A function returning "the newest version
-- applied", redefined by every migration, would be smaller, and it is wrong
-- twice over as soon as two branches each carry a migration:
--   - Applied newest first, the older file's redefinition moves the number
--     BACKWARDS, and the next deploy calls a complete database behind.
--   - Merged in the other order, the older file can be skipped entirely and the
--     number still matches the newest file, so the deploy passes without it.
-- A set has neither problem. The deploy asks "is every file in this commit
-- recorded?", which is the question.
--
-- THE SEVENTEEN FILES BEFORE THIS ONE predate the ledger and do not record
-- themselves, so this file records them -- but only on evidence: an object each
-- of them created and no later file drops. If any is missing, this file refuses
-- to apply at all and names them. A ledger that said "applied" on nobody's word
-- would be the problem this file exists to remove.
--
-- Idempotent: safe to paste twice.
-- =============================================================================

create table if not exists public.applied_migrations (
  version text primary key
    constraint applied_migrations_version_format check (version ~ '^[0-9]{14}$'),
  applied_at timestamptz not null default now()
);

comment on table public.applied_migrations is
  'One row per supabase/migrations file this database has had, keyed by the file name''s 14-digit prefix. Written only by migrations; read only through public.schema_versions().';

comment on column public.applied_migrations.applied_at is
  'When the row was recorded. The files before 20261201100000 were recorded by it, so theirs is when 20261201100000 ran.';

-- The stance public.rate_limits takes: no role is granted anything and no
-- policy exists, so nothing reaches the table through PostgREST. RLS is on
-- anyway because the table is in the public schema, where an RLS-less table is
-- a lint failure and one accidental GRANT away from being writable.
alter table public.applied_migrations enable row level security;
revoke all on table public.applied_migrations from anon, authenticated;

-- -----------------------------------------------------------------------------
-- public.schema_versions() -- every version this database has recorded.
--
-- The deploy calls it as `anon`, with nothing but the project URL and the key
-- the browser already carries: GET /rest/v1/rpc/schema_versions. The answer is a
-- list of file-name prefixes from a public repository, so it discloses nothing,
-- and that is the whole reason anon may have it.
--
-- SECURITY DEFINER, because the table grants anon nothing and should go on
-- granting it nothing. A definer function with no argument, an empty
-- search_path and one fixed SELECT hands back the versions and nothing else;
-- a grant plus a policy would let anon query the table however it liked, and
-- would end "anon reads zero rows of every table". It is on no request path --
-- no /api route calls it, and GET /health/db does not -- so public.begin_request()
-- is still the only SECURITY DEFINER function a visitor's request runs.
--
-- STABLE, because it reads a table; that is also what lets PostgREST serve it
-- on GET, in a read-only transaction.
--
-- Executable by anon EXPLICITLY rather than through PostgreSQL's default
-- EXECUTE-to-PUBLIC: revoked from PUBLIC and granted by name, so a later change
-- to default privileges cannot quietly break the deploy's check.
-- -----------------------------------------------------------------------------
create or replace function public.schema_versions()
returns text[]
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(array_agg(version order by version), '{}'::text[])
  from public.applied_migrations;
$$;

comment on function public.schema_versions() is
  'Every supabase/migrations version this database has recorded, oldest first. The deploy refuses a commit that ships one this list does not have.';

revoke execute on function public.schema_versions() from public;
grant execute on function public.schema_versions() to anon, authenticated, service_role;

-- -----------------------------------------------------------------------------
-- The seventeen files before this one: recorded on evidence, or not at all.
--
-- One object per file, each created by that file and dropped by none after it,
-- looked up with to_regtype / to_regclass / to_regprocedure and the catalog,
-- which answer NULL or false for a missing object rather than failing. None of
-- the signatures names a type of ours, because to_regprocedure raises, rather
-- than answering NULL, for a type that does not exist on PostgreSQL 15.
--
-- 20260916090500 created rows, not objects. One of its six built-in life areas
-- (fixed ids, inserted by nothing else) is its evidence, read with EXECUTE so
-- that a database without the table reaches the message below instead of a
-- parse error. Any one of them is enough: the question is whether the file
-- ran, not whether somebody has since edited the areas.
--
-- Only versions the ledger does not hold yet are checked, so pasting this file
-- again checks nothing and changes nothing, whatever later files have done.
-- -----------------------------------------------------------------------------
do $$
declare
  v_reference_data boolean := false;
  v_unapplied text[];
  v_earlier text[];
begin
  if to_regclass('public.life_areas') is not null then
    execute $sql$
      select exists (
        select 1
        from public.life_areas
        where id in (
          '10000000-0000-4000-8000-000000000001',
          '10000000-0000-4000-8000-000000000002',
          '10000000-0000-4000-8000-000000000003',
          '10000000-0000-4000-8000-000000000004',
          '10000000-0000-4000-8000-000000000005',
          '10000000-0000-4000-8000-000000000006'
        )
      )
    $sql$ into v_reference_data;
  end if;

  select
    array_agg(e.version order by e.version) filter (where not e.evidence),
    array_agg(e.version order by e.version)
  into v_unapplied, v_earlier
  from (
    values
      ('20260916090000', to_regtype('public.goal_kind') is not null),
      ('20260916090100', to_regclass('public.progress_entries') is not null),
      ('20260916090200', to_regprocedure('public.expand_recurrence(uuid, date)') is not null),
      ('20260916090300', to_regclass('public.goal_dashboard') is not null),
      ('20260916090400', to_regprocedure('public.current_user_id()') is not null
        and exists (
          select 1 from pg_catalog.pg_class
          where oid = to_regclass('public.goals') and relrowsecurity
        )),
      ('20260916090500', v_reference_data),
      ('20260917100000', to_regprocedure('public.handle_new_auth_user()') is not null),
      ('20260917100100', exists (
        select 1 from pg_catalog.pg_constraint
        where conrelid = to_regclass('public.recurrences')
          and conname = 'recurrences_id_user_id_key'
      )),
      ('20260917100200', to_regprocedure('public.usage_limit(text)') is not null),
      ('20260917100300',
        to_regprocedure('public.consume_rate_limit(text, uuid, interval, integer)') is not null),
      ('20260917100400',
        to_regprocedure('public.delete_expired_anonymous_users(interval, integer)') is not null),
      ('20260917100500', to_regprocedure('public.begin_request(text)') is not null),
      ('20260918100000', to_regclass('public.goal_templates') is not null),
      ('20260918100100', to_regprocedure('public.recurrence_horizon_days()') is not null),
      ('20260918100200', to_regprocedure('public.undo_occurrence(uuid, uuid)') is not null),
      ('20260923100000', to_regclass('public.session_overview') is not null),
      ('20260924100000', to_regprocedure('public.delete_occurrence(uuid, uuid)') is not null)
  ) as e (version, evidence)
  where not exists (
    select 1 from public.applied_migrations a where a.version = e.version
  );

  if v_unapplied is not null then
    raise exception 'apply these migrations first: %', array_to_string(v_unapplied, ', ')
      using hint = 'Each is the file in supabase/migrations whose name starts with that version. '
        'Apply them in filename order, then this file again. Nothing in this file was applied.';
  end if;

  -- unnest(NULL) is no rows: on a second paste there is nothing left to record.
  insert into public.applied_migrations (version)
  select unnest(v_earlier)
  on conflict do nothing;
end;
$$;

-- The record. Last, always: see the top of this file.
insert into public.applied_migrations (version) values ('20261201100000') on conflict do nothing;
