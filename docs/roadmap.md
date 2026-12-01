# Roadmap

Written on 2026-12-01, right after `v0.5.0` shipped. This file is the handoff between sessions: a
new Claude Code session — on another machine or in a cloud instance — reads `CLAUDE.md`, then this,
and has everything decided so far. Claude's own memory is per machine and does not travel; this
file does.

**Nothing below has been started.** Each version starts only when the owner says so. When a
version ships, move its section to "Done" at the bottom (one line and a link to its release) and
update "Where things stand".

## Where things stand

**`v0.5.0` is live and released** (a pre-release on GitHub, like every `0.x` release). Its image
is tagged `:v0.5.0` in ECR and kept, so it is the oldest release it is safe to roll back to (older
images still require the service-role key — see `CLAUDE.md`, rolling back).

Facts about the live system that the repository cannot show:

- **Supabase**
  - The app runs on a **publishable key** (`sb_publishable_…`) in the `SUPABASE_ANON_KEY` secret.
    The **legacy `anon` and `service_role` keys are still switched on** (0.5.1 turns them off).
    The `SUPABASE_SERVICE_ROLE_KEY` GitHub secret has been deleted.
  - `pg_cron` runs `expire-anonymous-accounts` at 03:17 UTC and `sweep-rate-limits` at 03:47 UTC,
    since 2026-11-30. `select * from cron.job_run_details order by start_time desc limit 4;`
    shows the runs.
  - The migration ledger is applied: `select public.schema_versions();` lists all 18 versions.
    Every new migration must record itself and be pasted into the SQL editor **before** its pull
    request merges, or the deploy stops (see `supabase/README.md`).
- **AWS**
  - `infra/main` was last applied on 2026-12-01: the ECR rule that keeps release images, the
    monthly budget (adopted from the one made by hand in the console), and the read-only plan
    role.
  - **Reserved concurrency is still off** (`-1`): the account's Lambda quota is 10, and AWS
    refuses a reservation until it is raised (0.5.1).
  - Applying Terraform needs two gitignored files on the machine doing it, `infra/main/backend.hcl`
    and `infra/main/terraform.tfvars` — README, "First-time infrastructure setup", has how to
    recreate them on a new machine.
- **GitHub**
  - Secrets: the deploy's eight, plus `AWS_PLAN_ROLE_ARN`, `BUDGET_ALERT_EMAILS` and `BUDGET_NAME`
    for `terraform-plan.yml`. Secrets cannot be read back; the budget's name is in AWS (README,
    "Spend ceiling").
  - The nightly drift check (`terraform-plan.yml`, 10:23 UTC) has passed once, by hand, on `main`.
    **Not yet verified:** its role's `…:pull_request` subject claim. The first pull request that
    touches `infra/` tests it; if role assumption fails there, CloudTrail's
    `AssumeRoleWithWebIdentity` event shows the claim GitHub actually sent, and the fix is the
    trust policy in `infra/main/github_plan.tf`.
  - Dependabot's weekly npm group (17 minor and patch bumps) was closed by accident on 2026-12-01
    and will reopen on its next run. Its old failure was a test that `v0.5.0` deleted; it passes
    against today's `main`.

## The order

**0.5.1 cleanup → 0.6.x UI/UX revamp, in several patches → 0.7.0 authentication.**

Authentication waits on purpose. The owner's words: the app "still looks like it was one-prompted
by Claude (text location, UX, buttons)", and how it looks and feels "is at least half of the value
of the app". Accounts change how people get in, so they come after the UI they get into is right.

## 0.5.1 — cleanup

A patch release. Each item is small and independent.

1. **Supabase JWT signing keys, then turn the legacy keys off.** The only item with a deadline:
   Supabase retires the legacy keys in early 2027. Follow Supabase's guides
   ([JWT signing keys](https://supabase.com/blog/jwt-signing-keys),
   [API keys](https://supabase.com/docs/guides/api/api-keys)); the dashboard pages may have moved.
   1. Create a standby asymmetric signing key and rotate to it. The old secret keeps verifying the
      tokens it already signed.
   2. **Wait longer than the access-token lifetime (an hour by default)** before revoking the old
      one, so no live token is signed by it. Refresh tokens are not JWTs, so sessions survive.
   3. Turn the legacy API keys off.

   Why it needs no code: the backend never verifies a token itself (PostgREST does), and
   `readBearerToken` (`backend/src/lib/session.ts`) only checks that a token is JWT-shaped, which
   tokens from the new keys still are. The frontend already sends a publishable key the way
   Supabase expects (`supabaseKeyKind()` in `frontend/src/lib/supabaseAuth.ts`).

   Check afterwards: `/health/db` is `ok`; a private window can start a board; a board opened
   more than an hour earlier still loads. Turning the legacy keys off is also what makes the old
   service-role key useless everywhere, including the copies in old Terraform state versions.
   Then remove the README's "legacy Supabase keys are still switched on" limitation and the line
   about it under "Still open" in `CLAUDE.md`.

2. **Front-end leftovers** (noted as known in #32):
   - **A ticked glass's tick mark flickers when the glass is moved.** The `pt-tick` keyframes
     (`frontend/src/index.css:253`) run on `GoalTile.css:198` with a 240 ms delay and replay
     whenever a reorder re-inserts the element. The board's entrance had the same problem and is
     latched with `data-entered` (`GoalCanvas.tsx`); the tick likely wants the same treatment.
   - **The board replays its entrance after a panel closes.** `screens/Dashboard.tsx` returns the
     composer (`overlay.kind === 'compose'`, ~line 422), the detail panel (~458) and the log panel
     (~502) _instead of_ the board, so the board unmounts and mounts again — water state included.
     The real fix is keeping the board mounted under its panels, which is also 0.6.0 shell work;
     do it once, in whichever release comes first.
   - **Unused tokens:** `--tint-top`, `--tint-bot`, `--tint-deep`, their `-full` variants, and
     `--muted-water` in `frontend/src/styles/tokens.css`. Only comments mention them
     (`GoalTile.css:6`, `lib/water/tints.ts:8`, `lab/shippedRecipe.ts:51`). `--tint-bar` and
     `--tint-bar-2` are still read by `EntryBar` and `CalendarMonth`: keep those.
   - **Optional, the owner's call:** delete the unused experiments — `gallery/GlassStudy.tsx` and
     `glassStudy.css`, and the particle fluid in `lab/` (`fluid.ts`, `mesh.ts`, `paint.ts`, their
     tests, and the `LAB_PARTICLES` switch).

3. **Dependencies.** When Dependabot reopens its npm group, check CI; if the pull request predates
   a merge that matters, comment `@dependabot rebase` on it.

4. **Reserved concurrency = 10.** Request the Lambda "Concurrent executions" quota increase
   (`L-B99A9384`, to 1,000; free). When granted, change the default of
   `lambda_reserved_concurrency` in `infra/main/variables.tf` to `10` **by pull request** — not in
   `terraform.tfvars`, which the nightly drift check cannot read — and apply. Then remove the
   README's "concurrency half of the spend ceiling" limitation. README, "Spend ceiling", explains
   why 10.

5. **Release** with `npm run release:prepare -- 0.5.1` (CLAUDE.md, "Releasing").

## 0.6.x — the UI/UX revamp

Split across patches (`0.6.0`, `0.6.1`, …). **Keep:** the colour palette (six area colours, the
logo's teal) and the glass and water animation — both explicitly approved. **Must:** animated
transitions between tabs, and no loading flash when switching tabs.

### What is already known

- **Why tabs flash.** Every screen fetches through `frontend/src/lib/useApiResource.ts`, which
  holds its data inside the screen component. Switching tabs unmounts the screen, so the data is
  thrown away; the next screen mounts in `{ kind: 'loading' }`, fetches from scratch (the board
  fetches four resources: goals, areas, calendar, templates) and shows its loading note at once —
  `StatusNote state="loading"` in `Dashboard.tsx`, `CalendarScreen.tsx`, `ProfileScreen.tsx` and
  `ArchiveScreen.tsx`. Nothing is cached and nothing waits before showing a loading state. It is
  not slow code: each visit pays a full round trip to the Lambda, sometimes a cold start.
- **Panels replace the board** instead of sitting over it (0.5.1, item 2), so opening a goal
  throws the board and its water away.
- **`design-agent`'s brief still carries early-alpha rules:** system fonts only, at most four type
  sizes, one accent colour, "never animate layout on load" (`.claude/agents/design-agent.md`,
  "Aesthetic direction"). They were right for a health-check page and now cap how good the app can
  look. Lifting them is the owner's decision; make it before 0.6.0's design work starts.

### How to run it

1. **Audit, read-only.** Screenshot every screen — phone and desktop, light and dark — with the
   gallery (`?phone=1`, `?frame=WxH`) and the real app, and list concretely what reads as
   AI-generated: where text sits, instruction paragraphs, button styles, uniform panels, flows that
   make people think. Publish it as a page the owner can comment on, and agree on the problems
   before designing. This can run at any time; it changes nothing.
2. **A direction, chosen visually.** Explore two or three directions for the board and the goal
   panel in Claude Design, with the palette and the glasses fixed — the way the logo was done
   (`docs/brand/`). The owner picks; `marketing-agent` and `design-agent` turn it into geometry and
   tokens.
3. **`0.6.0` — foundations:**
   - **A design system:** a typeface (self-hosted), a type scale, spacing and motion tokens, and
     the components everything else uses — buttons, inputs, panels, sheets.
   - **The app shell and navigation.**
   - **Tab transitions** with the browser's View Transitions API through React Router's
     `viewTransition`, with a plain fallback where the API is missing, and none for anyone who
     asked for less motion.
   - **A data layer with no flash:** keep each resource across tab switches and show it at once
     while refreshing in the background (stale-while-revalidate); prefetch the other tabs once the
     board has loaded; update the cache from write responses, which already return the
     recomputed goal; show a loading state only after about 300 ms, as a skeleton in the shape of
     the page rather than a sentence. **Decision for the owner:** TanStack Query (the standard
     library; invalidation, de-duplication, retry) or a small cache inside `useApiResource`.
   - **The board stays mounted under its panels.**
4. **Then a patch per area:** `0.6.1` the board and goal flows (adding a goal, the detail panel, a
   glass's actions, the empty board); `0.6.2` the calendar; `0.6.3` the profile, My full glasses,
   the front door, the not-found page, and error and empty states. `copy-agent` takes part in
   every one: "where text sits" is as much about the words as the layout.

**Each patch is done when:** screenshots in all four combinations have been looked at, not
described; switching to a tab already visited shows no loading state; reduced motion is
respected; keyboard paths still work; and the product rules in `CLAUDE.md` still hold — no text on
the water, no failure states, colour always means an area and is named in text. The approved pour
stays pinned (`sloshPour.test.ts`).

## 0.7.0 — authentication

- **A custom domain first.** A sign-in email from `*.cloudfront.net` reads as phishing, and Google
  and Apple sign-in want a verified domain for their redirect URLs. In Terraform: a Route 53 zone,
  an ACM certificate (in `us-east-1`, for CloudFront), the CloudFront alias, and the Function
  URL's CORS origin. In Supabase: the site URL, the redirect URLs, and a custom SMTP sender for
  auth email.
- **Permanent accounts.** An anonymous account gains an email (magic link or one-time code) or a
  Google or Apple identity and keeps every row; Supabase supports linking an identity to an
  anonymous user. The frontend calls Supabase Auth itself (`frontend/src/lib/supabaseAuth.ts`, no
  supabase-js), so either those calls join its transport or the app adopts supabase-js — a
  decision for then. Accounts with `is_anonymous = false` are already never swept.
- **What comes with it:** signing in on another device, signing out, deleting the account
  (deletes already cascade), and an export of everything as a file.
- **Probably a staging environment before it** — a second copy of the stack, with `main` deploying
  to staging and releases going to production — so changing how people sign in is tried somewhere
  that is not everyone's board. The owner's call, and mostly Terraform.

## Later, not scheduled

- **The API through CloudFront at `/api/*`:** the Function URL becomes private, the CORS class of
  bug disappears, and a firewall can rate-limit at the edge (the remaining "one abuser takes all
  the slots" weakness).
- **Reminders and notifications:** an installable home-screen app (service worker, web push), a
  scheduler, and encouraging copy that never guilts.
- **Calendar:** a read-only ICS feed first, then Google and Apple sync.
- **Water that feels the phone move, and native apps:** README, "Future features", has the
  analysis for both.
- **The GitHub OIDC provider into `infra/bootstrap`,** once a second project shares the AWS
  account. Custom life areas.

## Done

- `v0.5.0` (2026-12-01): goals become glasses, water that breaks up, and the pre-release security
  list — see `CHANGELOG.md`.
