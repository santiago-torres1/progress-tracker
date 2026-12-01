# CLAUDE.md — progress-tracker

Project-level context for every Claude Code session and subagent. **Read this first.**
If something here conflicts with a subagent prompt, this file wins. If something here
conflicts with an explicit instruction from the human, the human wins — then update this file.

## What this is

**The product is called `Half Full`.** Two words, capital F, and never set as one lowercase
string: `halffull` runs five near-identical vertical strokes in six characters. The repository,
the npm packages and every storage key stay `progress-tracker` — renaming the GitHub repo would
break the OIDC trust policy's `sub` claim (see the deploy contract), and renaming a storage key
signs every existing visitor out of a board they cannot reach again. The name is a product fact,
not an identifier.

No string in the app says the product's name back to the reader. The board's headline used to
read "Your glass is half full." and with this name that is an advertisement sitting where a
reading should be.

A personal, minimalist life-tracking app: ongoing tasks/projects, a built-in calendar with
Google/Apple Calendar sync, and encouraging reminder notifications. Login is optional.
Single-user for now; may go public later.

**`0.1.0-alpha` — "the plumbing works" — is done and live.** A change merged to `main`
deploys automatically to a real URL, and the deploy fails unless the live `/health` reports the
pushed commit.

**`0.1.1-alpha` — the read-only Meadow dashboard — is done, live and tagged.**

**`0.2.0-alpha` — the first version people can actually use — is done and live.** Visitors get an
**anonymous account** (Supabase anonymous sign-in: no sign-in screen, a real `auth.users` row and
token), create their own goals, complete them, and log measurements. The seeded demo data stopped
being the product — a new visitor sees an empty board. A session whose owner has not returned for
**90 days** is deleted, freeing its rows. Converting an anonymous account into a real one
(email/OAuth) keeps every row and is a later release.

**`0.3.0-alpha` — the app stops being one page — is done and live.** Four routes behind a
persistent frame (top bar, collapsible column, drawer on a phone), a profile page, the "Deep
glass" visual pass, and a real liquid in the glasses. **`0.3.1-alpha`** followed it: deletable
days, one repeat rule saved once, and water that moves like water.

**`0.4.0` / `0.4.1-alpha` — the product introduces itself — is done and live.** A name and a mark,
every word rewritten by somebody with a voice, a front door for people who have never seen it, and
light in the water.

**`0.5.0` — the tiles become glasses, and the water is replaced — is done and live.**
Every goal is a glass standing on a shelf with its words underneath; nothing is written on the
water any more. The water is a modal slosh that breaks into droplets on violent moments, chosen on
the bench as an 8 cm drinking glass at strength 0.5. A dragged glass follows the hand with its
water moving; a new logo (teal water, `--logo-*`); the front door pours the same glass. It also
closed the pre-release security list: the service-role key is off the serving Lambda, the 90-day
sweep runs in `pg_cron`, the publishable Supabase key is live, the deploy refuses a database
missing a migration, and the budget, reserved concurrency and drift checks live in Terraform and
CI.

**What comes next is in [`docs/roadmap.md`](docs/roadmap.md) — read it after this file.** The
order is agreed: `0.5.1` cleanup (Supabase's JWT signing keys and turning the legacy keys off,
before early 2027; reserved concurrency once the Lambda quota is raised; front-end leftovers),
then a UI/UX revamp across `0.6.x` patches, then authentication in `0.7.0`. It also records what
is true of the live system but invisible in the repository (Supabase keys and `pg_cron`, what was
last applied in AWS, the GitHub secrets). **No version is started until the owner says so**, and
the roadmap is the handoff between sessions: Claude's memory stays on the machine that wrote it,
this repository does not. Keep `docs/roadmap.md` current when a version ships or a decision
changes.

**Product rules that the code must not quietly break:**

- The design is **"Meadow"**: an unsorted canvas of goal tiles, where tile **size is how important
  the goal is** to the person. A goal is **a glass that fills** — "your glass is half full".
- **A tile is a glass standing on a shelf, and no text ever sits on the water.** The words hang
  under the glass like a label. Text over liquid forced the liquid to stay a faint tint so the
  copy stayed readable, ran waterlines through titles and clipped small tiles — all three shipped.
  Size is the glass's size: small 64×100, medium 80×125, large 96×150 (`--vessel-*`).
- **No failure states, ever.** A measured goal that moves backwards just makes the glass quietly
  lower. No red, no "behind" badge, no streak-guilt.
- **Habits have a target and a minimum.** Target 4 runs a week, minimum 1: while the minimum is
  met the app encourages. Above the minimum nothing is ever a failure. An unplanned completion
  counts toward the period just like a planned one.
- **Six fixed life areas**, and colour means area — never status, and never alone (every coloured
  element also says its area in text). Custom areas are a later release.
- Goal kinds are `scheduled` (sessions), `measured` (a value toward a target) and `habit`
  (repetition in a period); progress for all three is computed by `goal_dashboard`, never in
  TypeScript.

## Security posture — an open API with no login

`0.2.0-alpha` accepts writes from anyone with the URL, and every request costs money. These are
requirements, not suggestions; a change that weakens one needs the human's agreement.

- **Row-level security does the isolating, not our code.** Requests carry the caller's Supabase
  access token and the backend acts _as that user_, so a bug in a route handler cannot leak
  another session's goals. **The service-role key is not on the serving Lambda at all**: nothing
  under `backend/src` reads it (a test fails if anything mentions it), `deploy.yml` does not set
  it, and `GET /health/db` probes as `anon`. Maintenance that needs it — the 90-day sweep — runs
  in pg_cron inside Supabase; a future job that needs it gets its own process, never a flag here.
- **`anon` reaches no table.** Besides read-only helpers it can execute one SECURITY DEFINER
  function, `public.schema_versions()`, which returns migration versions and nothing else and is
  called by the deploy, never by a request. `public.begin_request()` stays the only definer
  function a request runs.
- **Limits live in the database**, where a forgotten check in a route cannot bypass them: a cap on
  goals per user, on entries per goal, and on the length of every free-text field.
- **Rate limiting** on writes, keyed by session and by IP, plus Supabase's own anonymous sign-in
  rate limit so one machine cannot mint thousands of accounts.
- **Cost ceilings are part of security**: Lambda reserved concurrency
  (`lambda_reserved_concurrency`) and an AWS Budgets alert (`infra/main/budget.tf`) bound the blast
  radius of abuse. Unbounded spend is the real vulnerability here. Both belong to Terraform, and
  the deploy role can change neither. The budget's recipients live only in the gitignored
  `infra/main/terraform.tfvars`, because the repository is public. Reserved concurrency stays `-1`
  until the account's Lambda quota is raised above 10, then becomes `10`; a quota rise without it
  removes the ceiling.
- **Never echo upstream errors, tokens or IDs** in a response body. Short reason codes only.
- Request bodies are size-limited and every field is validated at the boundary; no `as` casts on
  anything that arrived over the wire.
- Deleting a session's data must actually delete it (cascade), not just hide it.

## Fixed stack — do not deviate without asking the human

| Layer       | Choice                                                                                        |
| ----------- | --------------------------------------------------------------------------------------------- |
| Frontend    | React + Vite + TypeScript                                                                     |
| Backend     | Express + TypeScript; wrapped for Lambda with `serverless-http`                               |
| DB / Auth   | Supabase                                                                                      |
| Compute     | AWS Lambda (container image, `x86_64`) + Lambda Function URL                                  |
| Static host | S3 (private) + CloudFront with Origin Access Control                                          |
| Images      | Amazon ECR                                                                                    |
| IaC         | Terraform; remote state in S3 with a DynamoDB lock table                                      |
| CI/CD       | GitHub Actions → AWS via GitHub OIDC + IAM role. **No static AWS access keys, ever.**         |
| Versioning  | SemVer, starting at `0.1.0-alpha`; conventional commits; changelog generated with `git-cliff` |

## Repo layout

```
frontend/              React + Vite + TS (independent npm package)
backend/               Express + TS, Dockerized for Lambda (independent npm package)
  src/app.ts           builds + exports the Express app — no .listen()
  src/server.ts        local dev entrypoint — app.listen()
  src/lambda.ts        Lambda entrypoint — serverless-http(app)
  Dockerfile           multi-stage, public.ecr.aws/lambda/nodejs:22
infra/bootstrap/       Terraform: state bucket + lock table (local state, applied once)
infra/main/            Terraform: ECR, Lambda, Function URL, S3+CloudFront, GitHub OIDC role
.github/workflows/     ci.yml, deploy.yml, release.yml
.claude/agents/        design-agent.md, features-agent.md, integration-agent.md
scripts/               repo tooling (release prep) — not application code
docs/                  roadmap.md (what is next), goal-catalogue.md, brand/ (the logo's sources)
CLAUDE.md  README.md  CHANGELOG.md  cliff.toml
```

## Subagents and ownership

The main interactive session is the **orchestrator**; the human approves. Delegate scoped
work to the specialist that owns it rather than doing everything in the main session.

| Agent               | Owns                                                                                   | Must not touch                                 |
| ------------------- | -------------------------------------------------------------------------------------- | ---------------------------------------------- |
| `design-agent`      | CSS, design tokens, layout, component appearance                                       | Terraform, workflows, backend, logic           |
| `features-agent`    | Business logic: tasks/projects, reminders, calendar UX, client state, product routes   | Infra, Supabase schema/client, styling         |
| `integration-agent` | Backend runtime shell, Supabase schema/client, external APIs, Terraform, CI/CD, deploy | Styling, business logic                        |
| `copy-agent`        | Every word the interface says, including `aria-label`, `alt` and visually-hidden text  | Logic, layout, styling, config                 |
| `marketing-agent`   | The name, the mark's geometry, positioning, store framing — how it introduces itself   | Anything under `frontend/`, in-product copy    |
| `water-agent`       | The liquid: `lib/water/**`, `GoalWater.*`, the bench (`lab.html`, `src/lab/**`)        | The glass itself (`GoalGlass.*`), layout, copy |

`copy-agent` changes string literals and nothing else — not logic, not JSX, not a class name —
and updates only the test assertions that quote the exact words it changed. `marketing-agent`
writes no code at all: it hands over geometry and reasons, and `design-agent` draws.

**`design-agent` has Bash, and only to look at its own work** — headless Chrome and the output it
produces, per "Screens, and looking at them" below. It spent four milestones designing blind,
reporting claims that another session had to screenshot before anyone knew whether they were true;
a pass that can measure its own waterline stops guessing. It still installs nothing, runs no `git`,
starts no server, and edits through `Edit`/`Write` rather than through a shell.

**Gotcha — new agent definitions load on the next turn.** A file added to `.claude/agents/`
isn't callable via the Agent tool until the orchestrator's next turn (a user message or a
background-task notification). Create or edit agent files, then let a turn pass before delegating.

**Orchestrator-owned shared files:** `CLAUDE.md`, `README.md`, root `package.json`,
`.gitignore`, root Prettier/EditorConfig. Subagents propose changes to these in their
report rather than editing them, to avoid parallel-edit collisions.

## Tooling assumptions (reasonable defaults — change here if you change them)

- **Node.js 22** everywhere: local (`.nvmrc`), CI, and the Lambda base image. The original
  brief suggested `nodejs:20` as an example, but Node 20 reached upstream EOL in April 2026.
- **npm**, **no workspaces.** `frontend/` and `backend/` each have their own
  `package.json` + `package-lock.json`. Root `package.json` only holds `concurrently` and
  delegating scripts. Reason: the backend Docker build stays self-contained (`npm ci`
  inside `backend/`) with no hoisted `node_modules` surprises. The one thing the packages share
  is the API contract's types, by relative path; no runtime code crosses. So CI's frontend job
  must also run when only `backend/src/types/` changes — never give it a path filter — and both
  packages stay on the same TypeScript major, because the contract compiles under each.
- **Vitest** for tests in both packages (`supertest` on the backend, Testing Library on the frontend).
- **ESLint (flat config, v10)** + `typescript-eslint` strict type-checked rules, per package.
  **Prettier 3** with a single root `.prettierrc.json` (resolved by walking up). Each package
  also has its own `.prettierignore`, because Prettier only reads ignore files from the
  directory it runs in.
- **git-cliff** for changelog generation from conventional commits.

## Script contract

Both `frontend/` and `backend/` expose exactly these npm scripts. CI depends on the names.

| Script         | Meaning                        |
| -------------- | ------------------------------ |
| `dev`          | local dev server with reload   |
| `build`        | production build to `dist/`    |
| `lint`         | ESLint, zero warnings allowed  |
| `typecheck`    | `tsc --noEmit`                 |
| `test`         | Vitest, single run (not watch) |
| `format`       | Prettier write                 |
| `format:check` | Prettier check                 |

Root: `npm run setup` (install all), `npm run dev` (both apps), and `lint` / `typecheck` /
`test` / `build` / `format:check` fan out to both packages.

## Runtime contract

**Ports (local):** backend `3001`, frontend `5173`. Vite proxies `/health` → `localhost:3001`
in dev, so the browser sees a single origin locally and no CORS is involved.

**Backend endpoints (infrastructure only):**

- `GET /health` → `{ status: "ok", version, commit, timestamp }` — `version` from
  `backend/package.json`; `commit` from the `GIT_SHA` env var (baked in at image build,
  `"local"` otherwise). Never depends on Supabase.
- `GET /health/db` → reports whether `SUPABASE_URL` + `SUPABASE_ANON_KEY` are present and
  whether Supabase answers them: one PostgREST call to `public.anonymous_retention()` as `anon`
  (`backend/src/lib/db-probe.ts`). The answer is memoised per instance for 30 s
  (`DB_PROBE_MEMO_MS`), failures included, and concurrent requests share one probe, so a flood
  costs one upstream call per instance per window; `cached: true` means the response made none of
  its own. A migration that revokes EXECUTE on that function from PUBLIC turns this into
  `upstream_error`. Never echoes secrets or raw upstream error messages.

**Product API.** Every `/api` route requires `Authorization: Bearer <supabase access token>`
from the caller's anonymous session, responds `private, no-store` + `Vary: Authorization`, and is
served by a per-request client so RLS applies as that user — the service-role key never serves a
request. Missing or invalid token → 401 with a short reason code; over quota → 429 with
`Retry-After`. `/health*` stays anonymous.

- `GET /api/goals` → the dashboard: one entry per active goal, a union discriminated on `kind`
  with a `habit` / `measured` / `scheduled` block. Carries `size`, the area and its colour, and
  `progress.fraction` + `progress.basis`. The API names no failure state and the UI must not
  invent one.
- `GET /api/calendar?from=&to=` → entries in an inclusive date range (max 366 days), each with an
  explicit `timing: 'timed' | 'untimed'` discriminant, plus enough of its goal to render.
- `GET /api/areas` → the six life areas.
- `GET`/`PATCH /api/session` → the caller's profile: `timeZone`, `weekStartsOn`, `isAnonymous`,
  `expiresAt`, `createdAt`, and a `stats` block (`goalsOnBoard`, `glassesFilled`,
  `completionsRecorded`, `measurementsRecorded`, `daysSinceStart`). The client should send the
  browser's zone on first run — **nothing sets it automatically, and a visitor left on UTC
  completes things on the wrong day.** No account id is ever returned by any route; the token is
  the identity. `stats` is **plain facts, never achievements** — no trophy, badge, streak, score
  or personal best may be added to it, and `goalsOnBoard` is `status = 'active'` so it always
  equals the tiles a person can see (a paused goal is in neither count). Every number is counted
  by `public.session_overview` (`20260923100000`), `daysSinceStart` in the caller's own zone: the
  backend does no arithmetic behind that view, and a browser subtracting instants lands on the
  wrong day. The view costs this route one extra query and no other route anything — counting in
  `begin_request()` would charge the dashboard, the calendar and every write for it. A new account
  is a row of zeros, never an absent block. `PATCH` answers with the whole profile, recomputed in
  the zone it just set, so the client applies that response rather than reloading the session.
- `GET /api/goal-templates` → the catalogue (`docs/goal-catalogue.md` is its source of truth),
  grouped by area, plus a `custom` block. There is no `template_id` on a goal and no foreign key
  either way: a template seeds a form and is then forgotten, so editing one later cannot reach a
  goal someone already created, and "a custom goal" is the only write path rather than a special
  case.
- `GET /api/goals/:id/recurrences` → a goal's repeat rules, paused ones included. Another
  session's goal and a goal with no rules both answer `200 { recurrences: [] }` — RLS makes those
  one fact, so a 404 would leak which ids exist.
- Writes: `POST`/`PATCH`/`DELETE /api/goals`, `PATCH /api/goals/layout` (batched reorder and
  resize — one request, all-or-nothing), `POST`/`DELETE /api/goals/:id/completions` (complete and
  undo), `DELETE /api/goals/:id/occurrences/:entryId` (remove one day),
  `POST`/`PATCH`/`DELETE /api/goals/:id/measurements`, and
  `POST`/`PUT`/`DELETE /api/goals/:id/recurrences`.
- Every mutating response returns the **recomputed goal**, so a tile refills from the response
  without refetching. `404` on an undo or delete means "already gone" — treat it as success. `409`
  carries `limit`, and its copy must stay encouraging: a cap is not a failure.
- Completing is idempotent per (goal, day); measurements upsert per (goal, day); undo restores the
  exact prior state, including returning a skipped day to skipped.
- **Editing a repeat rule freezes the past.** Only occurrences after the caller's today change; days
  already lived keep the plan they were lived under. Rewriting them would retroactively add "was
  due" days and drop adherence for doing nothing — which is the failure state this product does not
  have.
- **Removing one occurrence does not freeze the past, and does not delete the row.** "I am not
  running this Thursday" cancels that occurrence in place (`status = 'cancelled'`, `is_exception`),
  because that row is what occupies `(recurrence_id, entry_date)` and therefore what stops the rule
  materialising the day again the next time it is edited — a deletion that the next rule edit
  undoes is worse than no feature at all. It is invisible: no progress figure counts a cancelled
  entry and `GET /api/calendar` does not return one. A day with no rule behind it is deleted
  outright. **No date is refused**, because removing an occurrence only ever takes a day out of
  `due_count` and so can never lower a goal's progress — which is the only thing freezing the past
  protects. A **completed** occurrence is refused with `409 entry_completed`: it is the record of
  something they did, and undo is the exact way back, after which the day removes like any other. A
  skipped day is removable. Already cancelled, never existed, and another session's are all `404` —
  one fact under RLS — and the client treats that as success.
- **A goal can hold more than one repeat rule, and the interface must be able to reach all of
  them.** `0.3.0-alpha` addressed only the first, and a bug that let a second be created therefore
  made its occurrences permanent. `supabase/maintenance/dedupe_recurrences.sql` reports and merges
  rules that are identical in every field deciding which days they produce.

A schema change an `/api` route depends on must be applied to Supabase **before** the pull request
needing it merges — the same rule `infra/` follows. `/health` never touches Supabase, so the deploy
checks this itself: **every migration records itself** in `public.applied_migrations` as its last
statement — `insert into public.applied_migrations (version) values ('<its 14-digit prefix>') on
conflict do nothing;` — and `backend/src/migrations.test.ts` fails a migration that does not.
Before anything in AWS changes, `deploy.yml` calls `public.schema_versions()` as `anon` and fails,
naming the files, if the commit ships a migration the database has not recorded; a database ahead
of the commit passes. It works however a file was applied (SQL editor or `supabase db push`),
because it never reads `supabase_migrations.schema_migrations`. A deploy that failed it deployed
nothing: apply what it names, re-run.

Shapes live in `backend/src/types/api.ts` and are the contract the frontend imports:
`frontend/src/types/api.ts` is the single line `export type * from '../../../backend/src/types/api'`,
so both packages compile against one set of declarations, and a contract change the UI does not
handle fails the frontend's typecheck. Only types cross — the re-export is erased, and the bundle
holds no backend module. `frontend/src/types/api.test.ts` fails if that file becomes anything but a
type-only re-export (`export { type X } from` is NOT one: it still loads the module), if any other
frontend file names a backend module, or if the contract imports anything but its sibling type
modules, type-only — the frontend compiles it with its own options, and CI's frontend job never
installs `backend/node_modules`. A type only the UI needs lives in `frontend/src/types/`
(`TimedEntry` is in `calendar.ts`), never in the contract. The client still validates every
response: the backend it talks to is a deployment, and mid-deploy or after a backend-only
rollback it is a different commit.

Reads carry
`Cache-Control: private, no-store`, writes and errors `no-store` — **never `public`**: every `/api`
response is one person's data, and a shared cache in front of it (CloudFront, say) would hand it to
the next caller. `backend/src/types/database.ts`
is hand-written and must be replaced by `supabase gen types typescript` once the project is linked.

**Backend env vars** (see `backend/.env.example`): `PORT`, `SUPABASE_URL`,
`SUPABASE_ANON_KEY`, `GIT_SHA`. There is no `SUPABASE_SERVICE_ROLE_KEY`: the serving code never
reads it and the deploy never sets it.

**Frontend build-time env vars:** `VITE_API_BASE_URL` (empty locally → same-origin via
proxy; in deploys, the Lambda Function URL discovered at runtime), `VITE_COMMIT_SHA`,
`VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`.

**`SUPABASE_ANON_KEY` / `VITE_SUPABASE_ANON_KEY` may hold a legacy `anon` key (a JWT) or a
publishable key (`sb_publishable_…`)** — the names stay for history, and Supabase retires the
legacy keys in early 2027. Which one it is decides the headers: the frontend calls Supabase Auth
itself (no supabase-js), and sends a legacy key as `apikey` and `Authorization: Bearer`, but an
`sb_` key on `apikey` alone, because it is not a JWT and a visitor whose refresh is rejected can
never reach their board again. `supabaseKeyKind()` in `frontend/src/lib/supabaseAuth.ts` is the
one rule, on supabase-js's prefixes. An `sb_secret_…` key bypasses RLS: the frontend treats it as
no key at all, and `deploy.yml` fails the frontend build rather than publish one — Vite inlines
the whole env object, so refusing it at runtime alone would still ship it. The backend sends the
key only through supabase-js, with the caller's JWT as the Bearer token.

**CORS** is configured in exactly one place: the Lambda Function URL (`infra/main`),
restricted to the CloudFront origin. Express does **not** add CORS middleware — doing both
produces duplicate headers.

Its `allow_methods` and `allow_headers` must cover **every method and header
`frontend/src/lib/api.ts` sends** — today `GET`/`POST`/`PUT`/`PATCH`/`DELETE`, and
`authorization` + `content-type`. This is the one piece of config whose failure is invisible to
`/health`: an `authorization` header is not CORS-safelisted, so the browser preflights every `/api`
request and refuses to send any the config does not cover, while `/health` — which sends no such
header — keeps answering `200`. `0.2.0-alpha` shipped this way and the live site could not make a
single call while every check was green. Adding a method or header to the client means widening
the `cors` block **and running `terraform apply`**; merging is not what makes it true, and
`deploy.yml` now refuses to publish a frontend the deployed config cannot support.

## Screens, and looking at them

**Routes** (react-router, `frontend/src/App.tsx`; the table itself is `lib/navigation.ts`, which is
the only place a path is spelled out): `/` the board, `/calendar`, `/glasses` ("My full glasses"),
`/profile`, and everything else a not-found page. Deep links work in the deploy because CloudFront
already rewrites **403 and 404** to `/index.html` with a 200 (`infra/main/frontend.tf`) — S3
answers 403 rather than 404 without `s3:ListBucket`, which is why both are there.

**The gallery is how the app is looked at.** `frontend/gallery.html` renders the real components
from fixtures with no session and no API behind them; `frontend/lab.html` is the water bench and
`frontend/water.html` four real glasses with move, pour and drain controls. None is in the
production build's inputs. They exist because **jsdom has no layout**:
every test can pass while a pill overflows its column, a control collapses to a circle, or a rule
is drawn through a title. Three such defects shipped in `0.2.0-alpha`.

Screenshotting them needs no install — from WSL, drive the Windows Chrome that is already there:

```
CHROME="/mnt/c/Program Files/Google/Chrome/Application/chrome.exe"
"$CHROME" --headless=new --disable-gpu --hide-scrollbars --force-device-scale-factor=2 \
  --virtual-time-budget=4000 --window-size=660,460 \
  --screenshot='C:\Users\<you>\AppData\Local\Temp\pt-shots\out.png' \
  "http://localhost:5173/gallery.html?only=shell"
```

`<you>` is the Windows user, which is not the WSL one — `cmd.exe /c "echo %TEMP%"` prints the
folder. The file lands at `/mnt/c/Users/<you>/AppData/Local/Temp/pt-shots/out.png`; read it and
LOOK at it. **Without that Windows Chrome** — a Linux machine or a cloud session — the orchestrator
installs a headless Chromium once (Playwright's `install chromium` is the simplest way), points
`CHROME` at its binary and writes the screenshot to a Linux path; every flag and gallery parameter
below is the same. Wrap every call in `timeout 60`: a page that never goes idle (the lab's particle row,
once) holds headless Chrome forever. `?only=` narrows the page to the cases whose title matches,
which is not a convenience: a window tall enough for the whole gallery comes back blank.
`--dump-dom` with a `<pre>` that measures elements is how to get numbers rather than impressions —
that is what found all three defects; the gallery's `?measure=1` adds one for every board.

Headless Chrome here never lays out narrower than 500px, so a 390px window is a cropped 500px page.
The gallery's `?phone=1` puts every case in a real 390px stage instead. `--force-prefers-reduced-motion`
shows the still liquid that reduced-motion readers see. `--blink-settings=preferredColorScheme=0`
(dark) or `=1` (light) forces the theme.

For a whole page at a true viewport, `?frame=WxH` puts it in an iframe that size — a real 375px
phone included — and `?bare=welcome` renders the front door alone. **Virtual time barely runs
animation frames**, so a screenshot "at 2 s" of moving water shows the first frame or two; the
gallery's `?clock=stepped` steps the water at 60 Hz so a picture at time T is the model at T. The
water bench has its own: `lab.html?board=1&scene=drag|fling` drives the real board with scripted
pointer events, frame by frame.

**The glass and the water are two owners and one picture.** `components/GoalGlass.tsx` draws the
glass as two SVG layers — the back (shadow, the room seen through it, the far rim, the still
liquid) and the front (etches, base, walls, near rim, highlight) — with `.goal-glass__liquid`
between them: a box exactly the vessel's inside, where `GoalWater` mounts its canvas. The walls
are in front of the water because a full glass's water reaches the rim.

**The water** (`frontend/src/lib/water/`) is a modal slosh, not a height field of springs:
`slosh.ts` sums standing waves whose frequencies come from the glass's width and depth, so a
shallow glass rocks slower, and every wave integrates to zero across the width, so **water is
moved, never made** by construction. Violent moments — the surface falling faster than gravity, a
crest past the Stokes limit, fast run-up at a wall — throw droplets (`spray.ts`, 40 a glass, 300 a
board) whose volume leaves the body and lands back in it. Each glass is an 8 cm drinking glass at
strength 0.5 (`createGlass` in `vessel.ts`), chosen on the bench over the 3.8 cm one, which rocked
at 5 Hz and read as jelly. `liquidPaint.ts` paints the liquid only, in canvas 2D only: Pixi is
gone, because canvas cost the same per glass and a 2D context has no browser-wide cap. One shared
loop drives the board and stops when nothing moves; a glass off screen still gets time, so it
settles instead of keeping the loop awake.

**The approved pour is pinned.** The owner liked the pour as built; `sloshPour.test.ts` holds its
surface to 1e-4 px at three scales. A change that moves it needs the owner's eyes, not a new golden.

**The driver measures layout, never transforms.** `driver.ts` reads each glass's position from
the `offsetLeft`/`offsetTop` chain, so a pick-up lift, hover, press or page scroll never reaches
the water. A keyboard move is a layout jump, which differenced is an infinite acceleration, so the
position is chased by `Carry`, a critically damped follower: the water feels a hand carrying the
glass there. Anything decorative on a tile must stay a transform; a layout change reads as motion.

The still liquid (`.goal-glass__still`) is **not dead code and must keep working on its own**: it
is what shows for anyone who asked for less motion, for a browser that gives no context, and in
jsdom, where the test setup returns null from `getContext` so that path runs on every test. It
traces its surface with the painter's own exported functions, so the two cannot draw different
water; `GoalWater` adds `--live`, which hides it, only after a frame has actually been painted.
Its fill alphas live in `GoalGlass.css`, which cannot import a number, so `stillRecipe.test.ts`
reads that stylesheet and pins each one to the painter's constant. The liquid's numbers exist in
three places — `--liquid-*` / `--vessel-*` in `tokens.css`, and the jsdom fallbacks
`LIQUID_STOPS` (`liquidPaint.ts`) and `VESSEL_FALLBACK` (`vessel.ts`) — and a change to one is a
change to all three. `--tint-*` is the old water's and is still read by `EntryBar` and `CalendarMonth`.

**The bench.** `lab.html` drives the model with scripted gestures (pour, drag, flick, shake, yank,
lift); `?strip=<gesture>` freezes a gesture at several moments in one picture, `?t=` freezes one
moment, `?board=1` steps the real board frame by frame, and `?bench=100` reports the cost of a
hundred glasses. The particle-fluid experiment in `src/lab/` was not adopted; its tests take ~2
minutes and are excluded from `npm test` (`LAB_PARTICLES=1 npm test` runs them).

Three things that cost an afternoon and will do so again:

- Anything that takes a resource to check whether that resource is available **is taking it**. A
  WebGL capability probe disabled the GPU path for the whole board on a software renderer.
- React reuses DOM nodes across an effect's cleanup — which StrictMode does on every mount in
  development — so a canvas that must start fresh is created in the effect, not rendered.
  `GoalWater` still does this.
- **A threshold nobody measured is a guess, and a guess drawn at 13% alpha looks exactly like a
  bug.** The light on the waves and the light on the floor are both driven by properties of the
  surface — its slope and its curvature — and both constants arrived as estimates. The old spring
  field's peak slope is 0.04 after a pour and 0.36–0.50 during a drag; its peak curvature is twenty times
  smaller after a pour than the number chosen for it. Drawn, that came out as an even band of
  light that never moved: crest and trough read identical to the byte when the pixels were probed.
  Anything keyed to the simulation's own numbers gets calibrated against the simulation, and the
  test that pins it must fail against the value it replaced.

## Deploy contract (what `deploy.yml` does → what the IAM role must allow)

On push to `main`, after the reusable CI workflow passes:

1. Before any AWS credentials exist: `GET $SUPABASE_URL/rest/v1/rpc/schema_versions` with
   `SUPABASE_ANON_KEY` (on `apikey`; a legacy JWT key also as `Authorization: Bearer`; an
   `sb_secret_` key fails the deploy), and fail unless every `supabase/migrations/*.sql` version in
   the commit is in the answer. Unset `SUPABASE_*` secrets warn and skip; no answer or a 5xx after
   three attempts, a rejected key, a missing function or any other answer fail. No AWS call, so no
   IAM action.
2. Assume `AWS_ROLE_ARN` via OIDC. Derive account ID with `aws sts get-caller-identity`.
3. `docker buildx build --platform linux/amd64 --provenance=false` the backend with
   `--build-arg GIT_SHA=<sha>`, push `ECR_REPOSITORY_URI:<sha>`. **On a release merge** — the
   commit changed `backend/package.json`'s version from `HEAD^` — the same push also tags
   `:v<version>`, the form `release.yml` requires of git tags. Lambda is always pointed at the SHA.
   (`--provenance=false` matters: Lambda rejects OCI image indexes with attestations.)
4. `aws lambda update-function-code --image-uri …:<sha>` → `aws lambda wait function-updated`.
5. `aws lambda update-function-configuration` to set `SUPABASE_URL` and `SUPABASE_ANON_KEY` from
   GitHub secrets → wait. The map is replaced whole, so leaving the service-role key out is what
   keeps it off the function.
6. `aws lambda get-function-url-config` → smoke-test `GET /health`, assert `commit == <sha>`;
   then assert the returned `Cors` covers every method and header the client sends, and send a
   real `OPTIONS` preflight to confirm the URL itself agrees. Both run **before** the frontend job,
   so a Function URL that cannot serve the app stops the deploy instead of shipping a broken site.
7. Build frontend with `VITE_API_BASE_URL=<function url>`, `VITE_COMMIT_SHA`, and
   `VITE_SUPABASE_URL` / `VITE_SUPABASE_ANON_KEY` (from the existing `SUPABASE_*` secrets — the
   anon key is public by design; `SUPABASE_SERVICE_ROLE_KEY` must never enter a frontend build); `aws s3 sync` to `S3_FRONTEND_BUCKET`
   (hashed `assets/` immutable-cached, `index.html` `no-cache`); stale files removed last.
8. `aws cloudfront create-invalidation --paths "/*"`.

IAM actions required, each scoped to the specific resource ARN except where AWS requires `*`:
`ecr:GetAuthorizationToken` (`*`, AWS requirement), `ecr:BatchCheckLayerAvailability`,
`ecr:InitiateLayerUpload`, `ecr:UploadLayerPart`, `ecr:CompleteLayerUpload`, `ecr:PutImage`,
`ecr:BatchGetImage`, `ecr:GetDownloadUrlForLayer`, `lambda:UpdateFunctionCode`,
`lambda:UpdateFunctionConfiguration`, `lambda:GetFunctionConfiguration`,
`lambda:GetFunctionUrlConfig`, `s3:ListBucket`, `s3:PutObject`, `s3:DeleteObject`,
`cloudfront:CreateInvalidation`.

Constraints that break deploys if ignored (learned while writing `infra/main`):

- Use `aws lambda wait function-updated`, **not** `function-updated-v2` (needs `lambda:GetFunction`).
- Deploy jobs must **not** use `environment:` and must run only on `refs/heads/main`: the role's
  trust policy matches one exact `sub` claim.
- That claim is GitHub's **immutable** form — names each followed by their numeric ID:
  `repo:OWNER@OWNER_ID/NAME@REPO_ID:ref:refs/heads/main` (see `github_owner_id` /
  `github_repository_id` in `infra/main`). The older name-only form does not match what GitHub
  sends, and fails with a generic `Not authorized to perform sts:AssumeRoleWithWebIdentity`.
  To see the claim a run actually sent, look up its `AssumeRoleWithWebIdentity` event in
  CloudTrail: `userIdentity.userName` is the subject claim.
- No `--acl` flags on S3 uploads (bucket uses `BucketOwnerEnforced`).
- `update-function-configuration --environment` replaces the whole map: always send
  `SUPABASE_URL` and `SUPABASE_ANON_KEY` together, never `SUPABASE_SERVICE_ROLE_KEY`, and never
  set `GIT_SHA` there (it's baked into the image).
- Terraform's `aws_lambda_function` ignores `image_uri` and `environment` — CI owns both.
- `reserved_concurrent_executions` belongs to Terraform, not CI: it is not in `ignore_changes`, and
  `deploy.yml` must never call `put-function-concurrency` (the role is not granted it).
- **Terraform is never applied by CI.** `ci.yml` runs `fmt` and `validate` with `-backend=false`;
  `terraform-plan.yml` plans `infra/main` with a separate read-only role (see "Plan contract"
  below). Every change under `infra/` reaches AWS only because a human ran `terraform apply`, so an
  `infra/` change that the app depends on must be applied _before_ the pull request needing it
  merges — otherwise the deploy is the thing that finds out.
- `infra/main` needs AWS provider `~> 6.28` (auto-creates both public Function URL permissions).
- Adding an AWS call to `deploy.yml` means adding its IAM action to `infra/main/github_oidc.tf`
  and to the list above, in the same PR.
- The backend job's checkout needs `fetch-depth: 2`: the release check compares
  `backend/package.json` with `HEAD^`. At depth 1 the deploy fails on purpose rather than quietly
  stop tagging releases.
- **Nothing but `deploy.yml` may push a tag starting with `v` to the backend repository.** ECR's
  lifecycle policy (`infra/main/ecr.tf`) keeps the newest 100 such images as releases and every
  other image only while it is among the newest 10. The repository stays `MUTABLE` so a re-run of
  a release deploy can push its tags again.

**Rolling back to a release** (a human with admin credentials, not the deploy role):

```bash
REPO_URL="$(terraform -chdir=infra/main output -raw ecr_repository_url)"
FN="$(terraform -chdir=infra/main output -raw lambda_function_name)"
aws lambda update-function-code --function-name "$FN" --image-uri "$REPO_URL:v0.5.0" \
  --query LastUpdateStatus --output text      # the full response includes env var values
aws lambda wait function-updated --function-name "$FN"
```

`GET /health` then reports that release's version and commit, and the next merge to `main` rolls
forward again — hold merges, or revert on `main`, to stay back. Only the backend moves: the
Lambda's environment, the Function URL's CORS, the frontend in S3 and every applied migration stay
as they are. **An image built before the service-role key left the Lambda still requires it**
(its config check wanted all three `SUPABASE_*`), so rolling back to one answers `/api` with 503
`missing_env` until the next deploy — roll back only to releases built after that change. Images
released before version tagging existed carry only their SHA; one can be given
its version tag by re-putting its manifest (`aws ecr batch-get-image` → `aws ecr put-image
--image-tag v<version> --image-digest <its digest>`).

**GitHub secrets (exact names):** deploy: `AWS_REGION`, `AWS_ROLE_ARN`, `ECR_REPOSITORY_URI`,
`LAMBDA_FUNCTION_NAME`, `S3_FRONTEND_BUCKET`, `CLOUDFRONT_DISTRIBUTION_ID`, `SUPABASE_URL`,
`SUPABASE_ANON_KEY`. Plan: `AWS_REGION`, `AWS_PLAN_ROLE_ARN`, `BUDGET_ALERT_EMAILS` (a JSON list),
and `BUDGET_NAME` whenever `terraform.tfvars` sets `budget_name`. Any other variable
`terraform.tfvars` sets must be mirrored too, or the nightly check reports it as drift — so prefer
changing a default in `variables.tf`. The AWS account ID is never stored. No workflow reads a
`SUPABASE_SERVICE_ROLE_KEY` secret; if one is still set, it can be deleted.

## Plan contract (`terraform-plan.yml` → the role in `infra/main/github_plan.tf`)

Pull requests touching `infra/**` get a plan of their merge commit. A nightly run, and manual runs
on main, plan main with `-detailed-exitcode` and **fail on any pending change**: merged but not
applied, or changed outside Terraform. It never applies. It is not a required check (its path
filter means it rarely runs) and must never become one. GitHub disables scheduled workflows after
60 days without repository activity.

- **Role:** `<prefix>-github-actions-plan`, never the deploy role. Its trust allows exactly
  `repo:OWNER@OWNER_ID/NAME@REPO_ID:pull_request` and `…:ref:refs/heads/main`. Forks get no token
  and no secrets; Dependabot runs get no Actions secrets; both skip with a notice. Anyone with
  write access can run any code with this role from a pull request.
- **It reads, and nothing else:** the current state object only (`s3:GetObject` on the key; no
  `s3:ListBucket`, which the S3 backend tolerates), and an explicit **Deny** on
  `s3:GetObjectVersion*` and `s3:ListBucketVersions`, because old state versions hold the old
  service-role key. `dynamodb:GetItem` on the lock table is for the digest check; plans use
  `-lock=false`, so the role holds no lock-write permission. Beyond that, the refresh reads for
  each resource, scoped to it. `Resource "*"` appears only on `cloudfront:ListCachePolicies`,
  `cloudfront:ListResponseHeadersPolicies` and (with a shared OIDC provider)
  `iam:ListOpenIDConnectProviders`; `logs:DescribeLogGroups` is scoped to `log-group:*` in the
  account and region. Never use the managed `ReadOnlyAccess` policy.
- **Adding a resource to `infra/main` means adding its read actions to `github_plan.tf` in the
  same PR.** Otherwise every plan fails with AccessDenied once a human applies it. A provider
  upgrade can add a read call the same way.
- **The repository is public, so its logs are too.** The workflow never prints a plan's values:
  the human-readable plan goes to `/dev/null`, the plan file is deleted and never uploaded, and the
  summary comes from `show -json` via jq and holds addresses and actions only. Errors are printed
  without Terraform's `│ … is <value>` lines; the account ID and recipient addresses are masked;
  `TF_LOG*` must be unset. Never `for_each` over a value that must stay private: the key becomes
  part of the address.
- **Never add a `pull_request_target` or `issue_comment` workflow that requests
  `id-token: write`.** It runs with main's subject claim on a stranger's behalf, and both roles
  trust that claim.

## Coding conventions

- TypeScript `strict: true` (plus `noUncheckedIndexedAccess`). No `any`; use `unknown` and narrow.
- ESLint must pass with zero warnings; Prettier formatting is enforced in CI.
- ESM (`"type": "module"`) in both packages.
- Small modules, named exports, no default exports except where a framework requires them.
- Secrets come from environment variables only. Never hardcode them, never log them.
  `.env.example` files contain placeholders and comments only.
- Tests co-located as `*.test.ts(x)`. Infra endpoints (`/health*`) must have tests.

## Git, versioning, and release process

**Trunk-based.** `main` is always deployable and always deployed: every push to it runs
`deploy.yml`. Work happens on short-lived branches (`feat/…`, `fix/…`, `chore/…`) and reaches
`main` only through a pull request. Never commit directly to `main`.

**Squash merge, and the PR title is the commit message.** That title is the only thing git-cliff
sees, so it must be a Conventional Commit: `type(optional-scope): summary`, with type one of
`feat | fix | perf | refactor | docs | ci | build | chore | test | style | revert`.
`.github/workflows/pr-title.yml` enforces it. `feat` → Added, `fix` → Fixed, `perf`/`refactor` →
Changed, `docs` → Documentation, everything else → Maintenance (`cliff.toml`). `!` or a
`BREAKING CHANGE:` footer flags a break.

**SemVer, starting at `0.1.0-alpha`; from `0.5.0` there is no `-alpha` suffix.** A `0.x`
version already says the app is young and its API may change, so the suffix added nothing. Bump
the minor version for a release with features (`0.6.0`) and the patch for one with only fixes
(`0.5.1`); `1.0.0` is when the app is real and public. A pre-release suffix (`0.6.0-rc.1`) is only
for a build deliberately not final. `release.yml` marks every `0.x` release, and any version with a
suffix, as a pre-release on GitHub. The version lives in three `package.json` files plus their lockfiles — always change it
with `npm run release:prepare`, never by hand. `GET /health` reports it, so it is the deployed
artifact's identity.

**Releasing** (details in `README.md#release-process`):

1. `git switch -c release/vX.Y.Z` → `npm run release:prepare -- X.Y.Z` (bumps versions, writes the
   `CHANGELOG.md` section with git-cliff). Edit the generated section for humans if needed.
2. PR titled `chore(release): vX.Y.Z` → merge → `deploy.yml` deploys it.
3. Wait for that commit's deploy to pass, then tag **the squash commit of the release pull request**
   on `main` — `gh pr view release/vX.Y.Z --json mergeCommit --jq .mergeCommit.oid` — and push the
   tag → `release.yml` publishes the GitHub Release.

**Tag the commit whose `package.json` files carry the version, never the feature merge before
it.** `release.yml` refuses a tag that does not match all three, so a wrong tag publishes nothing:
`v0.4.1-alpha` sat on the commit before its version bump for two months and had no Release until
it was moved on 2026-12-01. A tag never deploys. The commit was already live when it merged; the Release is the record.

**Conventions that keep this working:**

- `CHANGELOG.md`'s top must stay byte-identical to `[changelog].header` in `cliff.toml`, or
  `--prepend` duplicates it. It is in `.prettierignore` for that reason — never format it.
- Third-party actions are pinned to a major version and tracked by Dependabot.
- `AWS_REGION` is a secret (as specified), so any job output containing the region — including the
  Function URL — is dropped by the runner. That is why `deploy.yml` re-reads the Function URL in
  each job instead of passing it between them. Making it a repository _variable_ would be cleaner
  and would stop regions being masked as `***` in logs; it needs the human's go-ahead.
- Branch protection is recommended but must be enabled by hand in GitHub's UI (see README).

## Safety rules for every session

1. Never run anything that creates billable cloud resources or spends money
   (`terraform apply`, `aws … create/update/put/delete`, `docker push` to ECR) without asking
   the human in chat and receiving a clear go-ahead.
2. Never commit real secrets. Never generate or handle long-lived AWS access keys.
3. Never push to a remote, create tags, or open PRs without asking first.
4. `instructions.md` (if present) is maintained by the human. Do not overwrite it.
