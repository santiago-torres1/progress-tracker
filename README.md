# Half Full

> A personal, minimalist life tracker. Every goal is a glass that fills: tick a habit, log a
> measurement or finish a session, and the water rises. Nothing ever tells you that you are behind.

The product is called **Half Full**; the repository, the npm packages and every storage key stay
`progress-tracker` (renaming the repository would break the deploy role's OIDC trust policy, and
renaming a storage key would sign every visitor out). [`CLAUDE.md`](CLAUDE.md) is the detailed
project context — product rules, contracts and the lessons behind them — and wins over this file
wherever the two disagree.

## Status

**`0.5.0` is live.** Merging to `main` deploys automatically, and the deploy fails unless
the live `GET /health` reports the commit that was pushed. What changed in each release is in
[`CHANGELOG.md`](CHANGELOG.md).

What a visitor can do today:

- **Start without signing up.** A front door explains the app; pressing its button creates an
  anonymous account (a real Supabase user, no password). Its goals live for **90 days from the last
  visit**. There is no sign-in, permanent account or export yet.
- **Build a board.** Add goals from a catalogue of six per life area, or write your own. Goals are
  `habit` (a target and a gentler minimum per period), `measured` (a value toward a target) or
  `scheduled` (sessions). Six fixed life areas; colour always means area and is always named in text.
- **Fill the glasses.** Every goal is a glass standing on a shelf, its words underneath. Tick a goal
  done, log a value, undo either in one tap, and the water pours, sloshes and settles. A goal's size
  on the board is how important it is. A glass is carried where you want it with a mouse or a
  finger, with its water moving as it goes, or moved entirely by keyboard.
- **Plan days.** Repeat rules put goals on a calendar; a single day can be taken off it. Editing a
  rule never rewrites days already lived.
- **Four pages:** the board, the calendar, "My full glasses" (finished goals — a shelf, not a trophy
  cabinet) and a profile with plain facts, time zone and week start.

What is not built yet is under [Future features](#future-features).

## Future features

Not built yet. The agreed order — a UI/UX revamp across `0.6.x`, then permanent accounts in
`0.7.0` — and a brief for each version are in [`docs/roadmap.md`](docs/roadmap.md).

- **Permanent accounts.** Turning an anonymous board into a real account (email or OAuth) keeping
  every row. It comes before anything that puts the same person on a second device.
- **Reminders and notifications** — encouraging, never guilt.
- **Google and Apple Calendar sync.**
- **Water that feels the phone move.** Tilt or shake a phone and the water in every glass answers.
  This needs no native app: browsers give HTTPS pages the accelerometer as `DeviceMotionEvent`.
  - **Permission.** Android Chrome provides it without asking. iOS Safari needs
    `DeviceMotionEvent.requestPermission()` called from a tap, so the app needs a quiet moment to
    ask — a switch on the profile page, or the first time a glass is picked up.
  - **The model already takes it.** `Slosh.drive(ax, ay)` is fed the glass's own acceleration
    today; the phone's would be a second source for every glass. A steady sideways part of gravity
    gives a steadily sloped surface, so the water stays level with the world while the glass tilts
    with the screen — which is what real water does.
  - **What counts.** Side-to-side tilt and shakes, not the angle a phone is held at to read it.
    Hard shakes (2–3 g) stay inside the existing droplet caps. Off for anyone who asked for less
    motion.
  - **Battery.** The sensor never reads zero, so a dead zone must keep the shared water loop asleep
    while a phone rests in a hand. That threshold is measured on a real phone, not guessed.
  - **Testing** needs HTTPS — the deployed site or a tunnel. The dev server over the local network
    is plain HTTP, and browsers withhold motion from it.
- **Native iOS and Android apps.** Capacitor would put the existing Vite build inside a native
  shell, water unchanged, with no rewrite. The packaging is the easy part:
  - **Permanent accounts first.** The app would mint its own anonymous account, so someone who uses
    the website would open the app to an empty board, and an iOS storage purge would lose that
    board for good.
  - **iOS builds need macOS** (Xcode): a macOS GitHub Actions runner or a cloud build service. The
    Apple Developer Program is $99 a year; Google Play is $25 once.
  - **CORS.** The app's origin is `capacitor://localhost` (iOS) or `https://localhost` (Android).
    The Function URL allows only CloudFront's, so `infra/main` widens and is applied — or the app
    calls the API through Capacitor's native HTTP.
  - **Apple rejects a website in a wrapper** (App Store guideline 4.2, minimum functionality).
    Native reminders are the natural reason for an app to exist.
  - **Two release trains.** The website goes live on merge; an app carries its own copy of the
    frontend and waits for store review, unless a live-update service is added.
  - **It changes the fixed stack** in [`CLAUDE.md`](CLAUDE.md), so it is the owner's decision.
  - **A home-screen web app comes first.** The manifest and icons already let the site be added
    to a home screen and open full-screen. A service worker would add offline loading and web push,
    which iOS supports for home-screen web apps since 16.4.

## Architecture

```mermaid
flowchart LR
  subgraph GitHub
    pr[Pull request] -->|ci.yml| ci[lint · typecheck · test · build<br/>docker build · terraform validate]
    main[push to main] -->|deploy.yml| deploy[Deploy jobs]
    tag[tag v*] -->|release.yml| rel[GitHub Release + CHANGELOG]
  end

  deploy -->|OIDC: AssumeRoleWithWebIdentity| role[IAM deploy role<br/>least privilege]
  role --> ecr[(ECR<br/>backend images)]
  role --> lambda
  role --> s3
  role --> cf

  subgraph AWS
    ecr -. image .-> lambda[Lambda container<br/>Express + serverless-http]
    furl[Lambda Function URL<br/>CORS: CloudFront origin only] --> lambda
    cf[CloudFront] -->|Origin Access Control| s3[(S3 frontend bucket<br/>private)]
  end

  browser[Browser] -->|HTTPS| cf
  browser -->|anonymous sign-in| sbauth[Supabase Auth]
  browser -->|/api with Bearer token| furl
  lambda -->|as the caller: RLS applies| supabase[(Supabase<br/>Postgres)]
```

| Piece          | Where                 | Notes                                                                                                                                                                      |
| -------------- | --------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Frontend       | `frontend/`           | React + Vite + TypeScript. Static build → private S3 bucket, served only through CloudFront (OAC).                                                                         |
| Backend        | `backend/`            | Express + TypeScript. `src/app.ts` is shared; `src/server.ts` runs it locally, `src/lambda.ts` on Lambda.                                                                  |
| Database, auth | Supabase, `supabase/` | Postgres with row-level security, anonymous auth. Schema notes and how migrations are applied: [`supabase/README.md`](supabase/README.md).                                 |
| API endpoint   | Lambda Function URL   | Every `/api` route needs the caller's Supabase token and runs **as that user**, so RLS — not route code — keeps one account's goals from another. `/health*` is anonymous. |
| Remote state   | `infra/bootstrap/`    | S3 state bucket + DynamoDB lock table. Applied once, with local state.                                                                                                     |
| Infrastructure | `infra/main/`         | ECR, Lambda, Function URL, S3 + CloudFront, GitHub OIDC provider + deploy role.                                                                                            |
| CI/CD auth     | GitHub OIDC → IAM     | No long-lived AWS keys exist anywhere. The role trusts only `main` of this repository.                                                                                     |

Limits that protect an open API live in the database (caps on goals, entries and text length;
a shared per-session request counter), so a forgotten check in a route cannot bypass them.

## Local development

**Prerequisites:** Node.js 22 (`nvm use` reads `.nvmrc`), npm 10+. Docker only to test the Lambda
image locally.

```bash
npm run setup                                # installs root, frontend/ and backend/ dependencies
cp backend/.env.example backend/.env         # SUPABASE_URL, SUPABASE_ANON_KEY
cp frontend/.env.example frontend/.env       # VITE_SUPABASE_URL, VITE_SUPABASE_ANON_KEY
npm run dev                                  # backend on :3001 + frontend on :5173
```

Open <http://localhost:5173>. Vite proxies `/health` and `/api` to the local backend, so the browser
sees one origin and no CORS is involved. Using the app needs a Supabase project with the migrations
applied; without one, `GET /health` still passes and `GET /health/db` reports `unconfigured`.

### Working from a new machine or a cloud session

Everything a session needs is in the repository except credentials. In order:

1. **Read [`CLAUDE.md`](CLAUDE.md), then [`docs/roadmap.md`](docs/roadmap.md).** The roadmap holds
   what is decided, what comes next, and what is true of the live system but invisible here.
   The agents in `.claude/agents/` travel with the repository; Claude's memory does not.
2. **Tools:** Node.js 22, then `gh auth login` (the device-code flow works without a browser on the
   machine) and `npm run setup`.
3. **Run the app:** the two `.env` files above. `SUPABASE_URL` and the key are in the Supabase
   dashboard under Project Settings → API Keys; use the **publishable** key (`sb_publishable_…`),
   never a secret one. Pointed at the live project, local use creates real anonymous accounts
   there, swept after 90 days like any other.
4. **Look at it:** `CLAUDE.md`, "Screens, and looking at them". Under WSL it drives the Windows
   Chrome; on Linux or a cloud instance it needs a headless Chromium installed once.
5. **Only to change AWS:** AWS CLI v2 signed in (`aws configure sso`, then
   `aws sso login --use-device-code` where no browser opens), `export AWS_PROFILE=<profile>`, and
   the two gitignored Terraform files — see "On a new machine" under
   [First-time infrastructure setup](#first-time-infrastructure-setup). Terraform is applied by a
   person, never by CI.
6. **Only to change the database:** the Supabase SQL editor. Every migration records itself and is
   pasted there before its pull request merges ([`supabase/README.md`](supabase/README.md)).

### Pages for looking at the app (dev only, never in the production build)

jsdom has no layout, so a test suite can pass while a control overflows its column. These pages
render the real components from fixtures, with no session and no API behind them:

| Page            | What it is                                                                                                                                                                                                                     |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `/gallery.html` | Every screen state. `?only=<title>` narrows to matching cases, `?phone=1` puts each in a 390px stage, `?measure=1` adds measurements.                                                                                          |
| `/lab.html`     | The water bench: scripted gestures (pour, drag, flick, shake, yank, lift). `?strip=<gesture>` shows one gesture over time, `?board=1` steps the real board frame by frame, `?bench=100` reports the cost of a hundred glasses. |
| `/water.html`   | Four real glasses with move, pour and drain controls.                                                                                                                                                                          |

How to screenshot them headlessly from WSL is in [`CLAUDE.md`](CLAUDE.md#screens-and-looking-at-them).

### Everyday commands (from the repo root; each fans out to both packages)

| Command                | What it does                                 |
| ---------------------- | -------------------------------------------- |
| `npm run dev`          | Run backend + frontend together              |
| `npm run lint`         | ESLint, zero warnings allowed                |
| `npm run typecheck`    | `tsc` in both packages                       |
| `npm test`             | Vitest, single run                           |
| `npm run build`        | Production builds                            |
| `npm run format:check` | Prettier check (use `npm run format` to fix) |

The frontend's particle-fluid experiment in `src/lab/` was not adopted; its tests take about two
minutes and are excluded by default. `LAB_PARTICLES=1 npm test --prefix frontend` runs them.

### Testing the Lambda image locally (optional)

The production artifact is a container built from `backend/Dockerfile` on the AWS Lambda Node.js 22
base image, which includes the Runtime Interface Emulator:

```bash
cd backend
npm run docker:build          # buildx, linux/amd64, --provenance=false (same flags CI uses)
npm run docker:run            # emulator on :9000 — leave running, use a second terminal:
curl -s -X POST localhost:9000/2015-03-31/functions/function/invocations \
  -d @events/function-url-health.json
```

The response body should contain the version in `backend/package.json`. Add `--env-file .env` to
the `docker run` command to test `/health/db` against Supabase.

> **Linux/WSL:** if Docker says `permission denied ... docker.sock`, add yourself to the `docker`
> group (`sudo usermod -aG docker $USER`) and start a new shell.

## Deployment

### How it works

Every pull request into `main` runs CI (`.github/workflows/ci.yml`): both packages are
format-checked, linted, typechecked, tested and built; the backend's Lambda image is built (not
pushed); and both Terraform roots are `fmt`-checked and validated. **CI never applies Terraform.**

Every push to `main` runs `.github/workflows/deploy.yml`, which re-runs all of CI and then:

1. Asks Supabase which migrations it has had (`public.schema_versions()`, with the anon key) and
   **fails before touching AWS if the commit ships one it has not** — see
   [`supabase/README.md`](supabase/README.md#every-migration-records-itself).
2. Authenticates to AWS with **GitHub OIDC** — a short-lived token exchanged for the IAM role in
   `infra/main/github_oidc.tf`. The role trusts only pushes to `main` of this repository.
3. Builds and pushes the backend image to ECR, tagged with the commit SHA. A release merge — one
   that changes `backend/package.json`'s version — also tags it `v<version>`, and ECR keeps the
   newest 100 of those so a release can be rolled back to (the recipe is in
   [`CLAUDE.md`](CLAUDE.md), under the deploy contract). The Lambda always runs the SHA.
4. Points the Lambda at the new image, sets its `SUPABASE_*` environment from GitHub secrets, then
   smoke-tests `GET /health` and **fails the deploy unless the live `commit` matches the pushed
   commit**.
5. Checks that the Function URL's CORS configuration covers every method and header the frontend
   sends, and sends a real preflight to confirm it — so a site that cannot call its own API is
   never published.
6. Builds the frontend against the Function URL and the public Supabase URL and anon key, uploads
   it to S3 — hashed assets first, `index.html` last, stale objects deleted only at the end — then
   invalidates CloudFront.

Deploys never run concurrently and are never cancelled midway.

**Two kinds of change reach production only by hand, and must do so before the pull request that
needs them merges:** anything under `infra/` (`terraform apply`), and Supabase migrations (see
[`supabase/README.md`](supabase/README.md#applying-the-migrations)). Neither is visible to
`GET /health`. A migration that was not applied stops the deploy before it changes anything (step
1); an `infra/` change that was not applied is still found only where a check happens to cover it,
as CORS does in step 5.

### First-time infrastructure setup

This has been done for the live stack; repeat it only for a new AWS account. Run from the repo
root, with AWS CLI v2 signed in (SSO recommended) and Docker available. It takes two passes because
a container-image Lambda cannot be created before an image exists in the repository that the same
root creates (`infra/main/lambda.tf` explains).

```bash
# 0. Remote state — once per AWS account
terraform -chdir=infra/bootstrap init
terraform -chdir=infra/bootstrap apply
terraform -chdir=infra/bootstrap output -raw backend_hcl > infra/main/backend.hcl

# 0b. Budget recipients: a gitignored file, and every plan fails without them
cp infra/main/terraform.tfvars.example infra/main/terraform.tfvars   # then set budget_alert_emails

# 1. Main stack, pass 1: the ECR repository only
terraform -chdir=infra/main init -backend-config=backend.hcl
terraform -chdir=infra/main apply -target=aws_ecr_repository.backend

# 2. Push the bootstrap image
REGION=us-east-1
REPO="$(terraform -chdir=infra/main output -raw ecr_repository_url)"
aws ecr get-login-password --region "$REGION" | docker login --username AWS --password-stdin "${REPO%%/*}"
docker buildx build --platform linux/amd64 --provenance=false \
  --build-arg GIT_SHA=bootstrap -t "$REPO:bootstrap" --push backend

# 3. Main stack, pass 2: everything else (CloudFront takes several minutes)
terraform -chdir=infra/main apply

# 4. Verify the backend, then publish the GitHub secrets
curl -s "$(terraform -chdir=infra/main output -raw lambda_function_url)health"
terraform -chdir=infra/main output -json github_secrets \
  | jq -r 'to_entries[] | "\(.key)\t\(.value)"' \
  | while IFS=$'\t' read -r name value; do gh secret set "$name" --body "$value"; done

# 5. The plan workflow's budget secrets (AWS_PLAN_ROLE_ARN came with step 4)
gh secret set BUDGET_ALERT_EMAILS   # the same addresses as terraform.tfvars, as JSON: ["you@your-domain"]
gh secret set BUDGET_NAME           # only if terraform.tfvars sets budget_name: paste it exactly
```

Keep `infra/bootstrap/terraform.tfstate` safe — it is gitignored and stays on your machine.
Losing it deletes nothing; the resources can be re-imported.

**On a new machine, with the stack already live,** only `infra/main` needs setting up, and two
gitignored files come with it: `infra/main/backend.hcl` (copy `backend.hcl.example` and put in the
account ID and region) and `infra/main/terraform.tfvars` (copy the example; it holds the budget's
recipients and `budget_name`). Sign in with AWS CLI v2 and `export AWS_PROFILE=<profile>` so
Terraform uses the same credentials, then `init -backend-config=backend.hcl` and `plan`. A plan
that wants to replace or destroy anything beyond what the pull request in front of you changes
means the code and AWS have drifted, or `backend.hcl` points at the wrong state: stop there.

### Required GitHub secrets

The deploy needs the eight in the first two rows, or it fails at role assumption; the last row is
for the plan workflow only. The AWS account ID is deliberately
**not** stored — it is derived at runtime.

| Secret                                                                                                                         | Where it comes from                                                                           |
| ------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------- |
| `AWS_REGION`, `AWS_ROLE_ARN`, `ECR_REPOSITORY_URI`, `LAMBDA_FUNCTION_NAME`, `S3_FRONTEND_BUCKET`, `CLOUDFRONT_DISTRIBUTION_ID` | `terraform -chdir=infra/main output -json github_secrets` (step 4 above)                      |
| `SUPABASE_URL`, `SUPABASE_ANON_KEY`                                                                                            | Supabase dashboard → Project Settings → API                                                   |
| `AWS_PLAN_ROLE_ARN` (also in `github_secrets`), `BUDGET_ALERT_EMAILS`, `BUDGET_NAME`                                           | the plan workflow only: step 4's output, and the same values as `infra/main/terraform.tfvars` |

The anon key is public by design: it is built into the frontend and set on the Lambda. The
service-role key bypasses row-level security, and nothing holds it — not the Lambda, not the
browser, not the deploy. `SUPABASE_ANON_KEY` holds the publishable key (`sb_publishable_…`); a legacy
`anon` key works too, and the frontend sends each the way Supabase expects. Never put a secret key
(`sb_secret_…`) there: the deploy fails rather than build it into the site.

### Spend ceiling

The Function URL is public, so anyone can make the account spend money. Two things in `infra/main`
bound that:

- **A monthly AWS Budgets alert** (`budget.tf`): $5 for the whole account (`monthly_budget_usd`),
  counted gross of credits and refunds. It emails when the forecast passes 100%, and when actual
  spend passes 50% and 100%. It stops nothing, and budget data lags by hours; it is how you find
  out.
- **Reserved concurrency** on the Lambda (`lambda_reserved_concurrency`): at most that many copies
  run at once, so a flood is throttled instead of scaling the bill.

**Who gets the email.** `budget_alert_emails` has no usable default, and the plan fails until it
is set. Put it in `infra/main/terraform.tfvars`, which is gitignored. Never put it in a committed
file: the repository is public.

**The budget made by hand.** The live account already has a $5 budget made in the console. Terraform
adopts it rather than running two: add `budget_name = "<its exact name>"` to `terraform.tfvars`,
and the plan imports it instead of creating a second one. This lists the names (read-only):

```bash
aws budgets describe-budgets --account-id "$(aws sts get-caller-identity --query Account --output text)" \
  --query 'Budgets[].[BudgetName,BudgetLimit.Amount]' --output text
```

Check that the plan says `aws_budgets_budget.monthly_cost will be imported`. If it says
`will be created` or `must be replaced`, the name did not match: stop. Keep the line afterwards,
because a budget cannot be renamed and removing it would replace the budget. On a fresh account,
leave `budget_name` out and the budget is created as `progress-tracker-alpha-monthly-cost`.

**Reserved concurrency needs a quota increase first.** This account's Lambda concurrency quota is
10, and AWS refuses any reservation that leaves less than its minimum unreserved — on an account
whose quota is 10, that minimum is all of it. So `lambda_reserved_concurrency` defaults to `-1`
(reserve nothing), and today the account's own cap of 10 is the ceiling. That cap rises as the
account ages, **and when it does, nothing bounds spend until a reservation is applied.**

1. Check the quota (read-only): `aws lambda get-account-settings --query AccountLimit.ConcurrentExecutions`
2. Request 1,000, the standard default: Service Quotas → AWS Lambda → **Concurrent executions**
   (`L-B99A9384`) → Request increase at account level. Requesting costs nothing, and neither does
   reserved concurrency; provisioned concurrency is the billed feature.
3. When it is granted, change the default of `lambda_reserved_concurrency` in
   `infra/main/variables.tf` to `10` in a pull request, then apply it the same day. Not in
   `terraform.tfvars`: the nightly drift check in CI cannot read that file, so it would report
   the Lambda as drifted every night.

**Why 10.** It is the ceiling the app has run under since launch, so it is known to be enough: a
board load is a session read and a handful of parallel requests of a few hundred milliseconds, so
ten copies serve dozens of people at once, and fewer throttles ordinary use because a cold start
holds a slot for a second or more. Ten copies at 512 MB kept busy all day come to about $7 of
compute (10 × 0.5 GB × 86,400 s × $0.0000166667 per GB-second) and the budget hears about it on
day one; unreserved at a quota of 1,000, the same arithmetic gives about $700 a day. The price of
any cap is that one abuser who fills it starves everyone else — the rate limiter runs inside the
function, so it cannot keep a flood from taking the slots. For a personal app an outage during an
attack is the cheaper failure; the fix for starvation is putting the URL behind CloudFront and WAF.

**Emergency stop.** `lambda_reserved_concurrency = 0`, applied, throttles every invocation: the API
answers nothing and the frontend still loads. Put the number back to resume.

### Terraform plans in CI

`.github/workflows/terraform-plan.yml` plans `infra/main` with a read-only role
(`infra/main/github_plan.tf`) and never applies. It shows **no values**, because this repository's
logs are public: only resource addresses and what would happen to each. `terraform plan` run
locally shows the values.

**On a pull request** that touches `infra/`, the `terraform plan` check plans its merge commit
against what is applied now and lists each resource with its action (create, update in place,
replace, destroy, import, move) in the run's summary. It is green whenever the plan succeeds,
because changes are the point. A warning means something would be destroyed or replaced: read the
local plan before applying. The list also includes anything already pending on main. A notice
saying the plan was skipped is expected for forks, Dependabot, and until `AWS_PLAN_ROLE_ARN` is
set.

**The nightly drift check** plans `main` at 10:23 UTC. A failure, which GitHub emails you about,
means AWS and `main` disagree: an `infra/` change merged without `terraform apply`, a change made
in the console, or a provider upgrade Dependabot merged. Run `terraform plan` locally; if the change
is wanted, apply it; if it came from outside Terraform, undo it there or adopt it into the code. An
error naming `AccessDenied` means the plan role lacks a read: add the action to
`infra/main/github_plan.tf` and apply. A value changed in `terraform.tfvars` must also change in the
matching secret, or it shows up as drift. GitHub stops scheduled workflows after 60 days without
activity in the repository; re-enable it under Actions.

### Recommended branch protection (set these by hand in GitHub's UI)

**Settings → General → Pull Requests:** allow **squash merging only**, set the default commit
message to **"Pull request title"** (git-cliff reads those titles), and auto-delete head branches.

**Settings → Rules → Rulesets** targeting `main`: require a pull request (0 approvals is fine when
you're solo — GitHub won't let you approve your own); require status checks `frontend`, `backend`,
`repo`, `terraform`, `pr-title` (they only appear in the picker after running once; do **not**
require `terraform plan`, which runs only when `infra/` changes); require
branches to be up to date; block force pushes; restrict deletions. Do **not** require signed
commits — the release workflow's changelog commit would be rejected. Add a second ruleset
targeting tag `v*` restricting who can create or delete tags.

**Settings → Actions → General:** require approval for all outside collaborators' workflow runs,
and enable "Allow GitHub Actions to create and approve pull requests" so the changelog fallback
pull request can be opened.

## Release process

Versions follow SemVer, starting at `0.1.0-alpha` and without the `-alpha` suffix from `0.5.0` on, and the version in `package.json` is what
`GET /health` reports — so a release is a real, checkable claim about what is live. Work reaches
`main` through squash-merged pull requests whose titles are Conventional Commits
(`pr-title.yml` enforces it); git-cliff builds the changelog from those titles.

```bash
git switch -c release/vX.Y.Z
npm run release:prepare -- X.Y.Z     # bumps all 3 packages + lockfiles, writes CHANGELOG.md
# review and edit the generated changelog section, then:
git commit -am "chore(release): vX.Y.Z"
gh pr create --title "chore(release): vX.Y.Z"
# merge the PR — merging deploys it — then tag the merged commit:
git switch main && git pull
git tag vX.Y.Z && git push origin vX.Y.Z
```

Pushing the tag runs `.github/workflows/release.yml`, which verifies the tag is valid SemVer,
matches all three `package.json` versions, and points at a commit on `main` (i.e. one that was
actually deployed), then publishes a GitHub Release from the `CHANGELOG.md` section — marked as a
pre-release for every `0.x` version and for any version with a suffix (`1.0.0-rc.1`).

**A tag does not deploy anything.** The commit went live when its pull request merged; the tag and
Release are the record of what that version contains.

## Known limitations

Roughly in priority order:

| Limitation                                                  | Detail                                                                                                                                                                                                                                                                                                                                     |
| ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **The legacy Supabase keys are still switched on**          | The app runs on the publishable key, but the legacy `anon` and `service_role` keys keep working until they are turned off in the dashboard, and a copy of the service-role key sits in older Terraform state versions. Move to the new JWT signing keys, wait an hour, then turn the legacy keys off; Supabase retires them in early 2027. |
| **The concurrency half of the spend ceiling is not on yet** | `lambda_reserved_concurrency` stays `-1` until the account's Lambda quota is raised above 10 (see [Spend ceiling](#spend-ceiling)). Until then the account's own cap of 10 is the bound, and when AWS raises that cap as the account ages, nothing bounds spend until the reservation is applied.                                          |
| **The Function URL is public at the AWS level**             | Data is protected by tokens and RLS, but any caller can invoke the function. CloudFront in front with IAM auth (or API Gateway) would close it.                                                                                                                                                                                            |
| **The drift check can go quiet**                            | GitHub disables the nightly `terraform plan` after 60 days without repository activity, and it skips with a warning while `AWS_PLAN_ROLE_ARN` is unset. A skipped run is green.                                                                                                                                                            |
| **No staging, no custom domain, single region**             | `main` deploys straight to the only environment, served from `*.cloudfront.net` and `*.lambda-url.*.on.aws`.                                                                                                                                                                                                                               |
| **CloudFront's SPA fallback masks 404s**                    | A missing asset returns `index.html` with a 200 — the price of deep links working.                                                                                                                                                                                                                                                         |
