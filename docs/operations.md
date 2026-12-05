# Operations runbook (Cloudflare edge)

Short procedures for `apps/edge`. The design is in [edge-rewrite.md](edge-rewrite.md); the
standing rules are in [AGENTS.md](../AGENTS.md). The temporary VM stack has its own guide in
[deploy/vm/README.md](../deploy/vm/README.md).

Items marked **(not built yet)** describe the planned procedure; edge-rewrite.md says which
phase builds them. Remove the marker in the pull request that builds each one.

Commands run from the repository root and need `CLOUDFLARE_API_TOKEN` and
`CLOUDFLARE_ACCOUNT_ID` set, except "Run it locally", which needs no account.

## Run it locally

Runs the whole app on your computer: the web app, the Worker, the Durable Objects and R2, all
simulated by `wrangler dev`. No Cloudflare account, token or internet service is needed.

1. Install Node.js 22.18 or later, and pnpm 11 (`corepack enable` installs the version the
   repository names).
2. From the repository root: `pnpm install`.
3. `pnpm --filter=edge dev:local`. The first run:
   - creates `apps/edge/.dev.vars` with a random local session secret (git-ignored);
   - builds the web app for the edge backend (a few minutes);
   - starts the Worker.
4. When the terminal says `Ready on http://127.0.0.1:8787`, open that address and sign up.
   Use `127.0.0.1`, not `localhost`: the Worker accepts changes (signing in included) only from
   that exact address.
5. To try sharing and live updates, sign up a second person in a private window. Add them in
   the workspace's members settings, then to the project.
6. Optional, to have something to look at: with the app running, in a second terminal run
   `pnpm --filter=edge seed:local`. It creates the workspace "Demo Co" with two projects,
   sprints, an epic with stories, estimates, goals, a risk board, time, a budget and today's
   burndown point. Sign in as `alice@example.com` (admin), `bob@example.com` (member) or
   `carol@example.com` (guest); the password for all three is `Demo-Password-2026`.
7. After changing code: rerun step 3. Use `pnpm --filter=edge dev:local --no-build` when only
   `apps/edge` changed.

Good to know:

- Data stays in `apps/edge/.wrangler/state` between runs. Stop the Worker and delete that folder
  to start empty.
- Magic-link sign-in emails are printed in the terminal, not sent.
- Sign-up allows 10 a hour from one address; deleting the state folder resets that too.
- Screens for features not on edge yet say "not available yet"; the list is in
  [edge-rewrite.md](edge-rewrite.md). To see every call the app makes, see "A screen fails or
  shows not available yet" below.
- `node apps/edge/smoke/web-ui.mjs` runs the browser smoke test against the running app (needs
  Playwright with Chromium).

## First-time setup (each environment)

Do these once, before any real data. `<env>` is `preview` or `production`; the bucket is
`qwertyqas-files-preview` or `qwertyqas-files`.

1. **Backups expire after 14 days:**
   `pnpm --filter=edge exec wrangler r2 bucket lifecycle add <bucket> backups-14d backups/ --expire-days 14`
2. **Email (Resend):** verify your sending domain in Resend, then:
   - `wrangler secret put RESEND_API_KEY --env <env>`;
   - set the vars `MAIL_MODE = "resend"` and `MAIL_FROM = "Qwertyqas <noreply@your-domain>"` in
     `apps/edge/wrangler.jsonc` for that environment.
3. **Alert recipient:** `wrangler secret put ALERT_EMAIL_TO --env <env>`.
4. **Usage and error checks:**
   - Create an API token with only **Account Analytics: Read**.
   - Run `wrangler secret put CF_ANALYTICS_TOKEN --env <env>`.
   - Set the var `CF_ACCOUNT_ID` in `wrangler.jsonc`.
5. Deploy (below). Then sign in as the instance admin (the first account created) and check the
   setup:
   - `curl -H "authorization: Bearer $TOKEN" https://<host>/api/admin/safety-nets` must show
     `email`, `alertRecipient` and `analytics` all `true`.
   - Get `$TOKEN` from `POST /api/auth/login`, under "Admin calls" below.
   - Send a test alert (below) and check it arrives.
6. The next day, check that the usage check works: the Worker logs (dashboard, Workers,
   `qwertyqas-edge`, Logs) show one `[scheduled]` line an hour, with no `failures`.
   - If a check reports an unknown field, Cloudflare renamed an analytics field.
   - Find the new name in the GraphQL API Explorer (graphql.cloudflare.com/explorer).
   - Fix it in `apps/edge/src/ops/alerts.ts`, with its test.

## Google sign-in and Gmail sending

One Google OAuth client gives "Continue with Google" on the sign-in screen and, optionally, sends
app email (invites, digests, sign-in links) from a Gmail account instead of Resend. No domain is
needed. Code: `apps/edge/src/auth/google.ts`.

1. Google Cloud Console: create a project, then **APIs & Services → OAuth consent screen**
   (External; add yourself as a test user while it is in testing).
2. **Credentials → Create credentials → OAuth client ID**, type **Web application**. Authorized
   redirect URI: `https://<host>/api/auth/google/callback` (the exact `APP_ORIGIN` plus that path).
3. Put the client ID in `wrangler.jsonc` as `GOOGLE_CLIENT_ID` for the environment, and store the
   secret yourself: `pnpm --filter=edge exec wrangler secret put GOOGLE_CLIENT_SECRET --env <env>`.
   Deploy. The Google button appears once both are set.
4. For Gmail sending, also enable the **Gmail API** in the project, then, signed in as an instance
   admin, open `https://<host>/api/auth/google/start?purpose=gmail` and approve "send email".
   Set `MAIL_MODE` to `"gmail"` and deploy. A personal Gmail account sends about 500 emails a day;
   keep `MAIL_DAILY_LIMIT` below that.

`ALLOW_GOOGLE_SIGNUP: "1"` lets any Google-verified address create an account even while `ALLOW_SIGNUP` is `"0"`. Set it to `"0"` to make Google sign in existing accounts only.

**Sign-up for the startup pilot:** production has `ALLOW_SIGNUP: "1"`, so anyone can create an account
and workspace with email and password or with Google. To close it, set `"ALLOW_SIGNUP": "0"` in the
production `vars` of `apps/edge/wrangler.jsonc` and deploy; invited addresses can still sign up.
"Forgot password" emails a one-time sign-in link; signed in by it, the person sets a new password in
their profile.

## GitHub sign-in

"Continue with GitHub" uses a GitHub OAuth app. GitHub gives the account's primary email, and only
if GitHub has verified it; that address signs in the matching account, or creates one when
`ALLOW_SIGNUP` allows. Code: `apps/edge/src/auth/github.ts`.

1. github.com → **Settings → Developer settings → OAuth Apps → New OAuth App** (or the same under an
   organization). Homepage URL: `APP_ORIGIN`. Authorization callback URL:
   `https://<host>/api/auth/github/callback`.
2. Put the client ID in `wrangler.jsonc` as `GITHUB_OAUTH_CLIENT_ID` for the environment, then
   **Generate a new client secret** and store it yourself:
   `pnpm --filter=edge exec wrangler secret put GITHUB_OAUTH_CLIENT_SECRET --env <env>`.
3. Deploy. The GitHub button appears once both are set.

## Instance admins

The first account on a fresh instance is the instance admin. To choose admins yourself, store a
comma-separated list of addresses (a secret, so they stay out of the repository):
`pnpm --filter=edge exec wrangler secret put INSTANCE_ADMIN_EMAILS --env <env>`, then deploy. Listed
accounts become admins when the auth object next starts, and a listed address that signs up later
is an admin from the start. Removing an address does not take admin away; do that in the database.

## Admin calls

The operations below are API calls by an instance admin. They work the same on preview and
production:

```bash
HOST=https://<host>
TOKEN=$(curl -s -H "origin: $HOST" -H "content-type: application/json" \
  -d '{"email":"<admin email>","password":"<password>"}' $HOST/api/auth/login | jq -r .token)
admin() { curl -s -H "origin: $HOST" -H "authorization: Bearer $TOKEN" -H "content-type: application/json" "$@"; }
```

The `origin` header is required on every call that changes something.

## Deploy

1. `pnpm install --frozen-lockfile`
2. `pnpm --filter=edge test` and `pnpm --filter=@plane/edge-sync test`. Both must pass.
3. Rebuild the web app for the edge backend, from an empty folder (old hashed files otherwise
   pile up in the upload): `rm -rf apps/web/build`, then
   `VITE_BACKEND=edge VITE_API_BASE_URL= pnpm turbo run build --filter=web`.
   Without `VITE_BACKEND=edge` the app talks to the Django API and nothing works on edge.
4. `pnpm --filter=edge deploy:preview`
5. Run the smoke tests against preview:
   - `node apps/edge/smoke/two-clients.mjs https://qwertyqas-edge-preview.<subdomain>.workers.dev`.
     It must print `joinMs` and `leaveMs` under 1000.
   - `node apps/edge/smoke/web-ui.mjs https://qwertyqas-edge-preview.<subdomain>.workers.dev`
     (needs Playwright). It must print `all passed`. Each run signs up two accounts, and sign-up
     allows 10 an hour per address.
6. `pnpm --filter=edge deploy:production`, then run step 5 against the production URL.

Schema migrations need no step: each Durable Object upgrades itself the first time it wakes on
the new code.

## Rollback

1. `pnpm --filter=edge exec wrangler deployments list --env production`, and note the last
   good version ID.
2. Check that the bad release didn't add a schema migration (look at `src/**/schema.ts` in its
   diff).
   - **No new migration:**
     `pnpm --filter=edge exec wrangler rollback <version-id> --env production`.
   - **New migration:** don't roll back. Older code refuses a newer database by design and
     would fail every request. Fix forward with a new release instead.
3. Run the smoke test against production.

## Backups and restore

Each workspace exports itself once a day, when its daily alarm runs, to
`backups/workspaces/<workspace-id>/<YYYY-MM-DD>.json.gz` in the R2 bucket. The account database
(users, sessions, the workspace list) exports to `backups/auth/<YYYY-MM-DD>.json.gz` the same way.
Exports are kept 14 days.

Exports contain password hashes. Never make the bucket public, and never copy an export
anywhere else.

**Export now** (for example, before a risky change):
`admin -d '{}' $HOST/api/admin/workspaces/<slug>/backup`. For the account database:
`admin -d '{}' $HOST/api/admin/auth/backup`.

### Restore a workspace

1. Pick the date. `admin $HOST/api/admin/workspaces/<slug>/backups` lists the exports, newest
   first.
2. `admin -d '{"date":"YYYY-MM-DD"}' $HOST/api/admin/workspaces/<slug>/restore`
   - It replaces all of the workspace's data with the export, in one transaction.
   - Every connected browser reloads its copy. Browsers that saw changes made after the export
     also reload when they next connect.
   - Edits a browser made offline after the export are still sent. The server checks them
     against the restored data as usual.
3. The response has `expected` (from the export) and `actual` (after the restore) row counts.
   They must be equal.

### A workspace was deleted by mistake

An admin's delete (Settings > General) first writes a final export to
`backups/workspaces/<workspace id>/<day>.json.gz`, then removes the workspace, its uploaded files
and people's own data for it. If the export cannot be written, nothing is deleted.

- The export is kept for 14 days (the R2 lifecycle rule), then it is gone for good.
- Uploaded files are not in the export; attachments and images are lost.
- There is no one-step restore for a deleted workspace: the restore above needs the workspace
  to exist. Bringing one back is manual engineering work from that export.

### Restore the account database

`admin -d '{"date":"YYYY-MM-DD"}' $HOST/api/admin/auth/restore`.

- It restores users and the workspace list, and ends every session, so everyone signs in again.
- Accounts created after the export are gone. Their owners sign up again and are added back to
  their workspaces.
- Do this only if the account database itself is damaged.

## Rotate secrets

Set each secret with `pnpm --filter=edge exec wrangler secret put <NAME> --env <preview|production>`.
Never paste a value into a file or a chat.

| Secret                                     | How                                                                                                                            | Effect                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `SESSION_SECRET`                           | Generate one with `openssl rand -base64 48 \| pnpm --filter=edge exec wrangler secret put SESSION_SECRET --env production`     | Everyone is signed out at once, and every provider connection gets a new webhook secret: remove and re-add each connection, then paste its new secret into GitHub, GitLab or Bitbucket. Slack connections stop posting (their stored address can no longer be decrypted): remove and re-add each with its Slack webhook address. Webhooks (Settings > Webhooks) stop sending for the same reason: delete and re-create each, then give the receiver its new secret. Single-key by choice (simpler; rule 6). |
| `RSA_SIGNING_KEY`, `RSA_SEALING_KEY`       | Move the current value to `<NAME>_PREVIOUS`, set a new one, and delete `<NAME>_PREVIOUS` later; see [rsa-keys.md](rsa-keys.md) | None while `<NAME>_PREVIOUS` is set. Setting a new signing key without it signs everyone out; a new sealing key without it makes secrets sealed with the old one unreadable, as for `SESSION_SECRET`                                                                                                                                                                                                                                                                                                        |
| `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY` | Create a new R2 API token, set both secrets, check that an upload works, then delete the old token                             | None for users                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `GOOGLE_CLIENT_SECRET`                     | In Google Cloud, add a new client secret, set it, test "Continue with Google", then delete the old secret                      | None. Changing `SESSION_SECRET` instead disconnects Gmail sending: reconnect it (step 4 of Google sign-in above).                                                                                                                                                                                                                                                                                                                                                                                           |
| `GITHUB_OAUTH_CLIENT_SECRET`               | In the GitHub OAuth app, generate a new client secret, set it, test "Continue with GitHub", then delete the old one            | None                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `RESEND_API_KEY`                           | Create a new key in Resend, set it, send a test alert (`admin -d '{}' $HOST/api/admin/alerts/test`), delete the old key        | None                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `CF_ANALYTICS_TOKEN`                       | Create a new read-only Account Analytics token, set it, wait for the next hourly check, delete the old token                   | None                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `CLOUDFLARE_API_TOKEN` (deploys)           | Create a new token, replace it wherever deploys run, delete the old one                                                        | None                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |

Rotate immediately if a secret may have leaked. Otherwise, once a year.

## Alerts

Each alert is one email to `ALERT_EMAIL_TO`, sent by the auth object's mailer (Gmail in production,
or Resend), so it counts toward `MAIL_DAILY_LIMIT`. Without a connected Gmail sender (or Resend keys),
alerts are only logged; `/api/admin/safety-nets` shows `"email": false` then.

- The checks run hourly, from one Cron Trigger at minute 7.
- The same alert is sent at most once a UTC day, and at most 10 alerts go out a day. Sign-in
  links share the email quota: Resend's free plan allows 100 a day.
- Sent alerts are listed under `backups/alerts/<date>/` in R2.
- Without `ALERT_EMAIL_TO`, alerts appear only in the Worker logs, as `[alert]`.

**Test:** `admin -d '{}' $HOST/api/admin/alerts/test` returns `{"result":"sent"}`, and the email
arrives. A result of `not_configured` means `ALERT_EMAIL_TO` is missing.

### Usage above 70% of a free-plan limit

Daily limits reset at 00:00 UTC.

1. Open the Cloudflare dashboard, then **Workers & Pages**, then **Analytics**, and find what
   is growing.
2. Check by type:
   - **Worker or Durable Object requests:** look for a client loop, such as reconnects or
     repeated sync. Check the error-spike email too, because a failing client often retries.
   - **Durable Object GB-seconds:** look for an object kept awake, usually a WebSocket client
     sending application messages instead of runtime-answered pings.
   - **Storage (Durable Objects or R2):** check for leftover restore-test objects, and that the
     `backups/` lifecycle rule is active.
3. If the cause is real growth, plan the move to Workers Paid ($5/month) **with the owner**.
   It is a paid service, so ask first.

### Uploads fail with `storage_full` (507), or "backup skipped" alerts

R2 bills above its free amounts, so the app stops before them (`R2_CEILINGS` in
`apps/edge/src/r2.ts`): uploads stop at 8 GB stored or 500,000 writes in a month; backups stop
at 9.5 GB or 900,000 writes. Writes start counting again on the 1st (UTC). Stored bytes are
recounted from the bucket at 03:00 UTC, so space freed by deletions shows the next morning.

1. In the dashboard, **R2**, the bucket's **Metrics**: see what holds the space (`backups/` or
   workspace files).
2. Free space: check the `backups/` lifecycle rule is active, and delete unneeded files.
3. To raise the ceilings you must accept R2 charges. Ask the owner first; it is a paid service.

### Error spike

1. Dashboard, then **Workers & Pages**, then `qwertyqas-edge`, then **Logs**. Filter to errors
   from the last hour.
2. If a release in the last few hours caused it, roll back (above).
3. Otherwise, fix forward. Add a test that reproduces the error in the same pull request.

### Restore test failed, or nightly export failed

The restore test runs daily at 03:07 UTC on one random workspace. It also checks:

- that the account database was exported in the last 26 hours;
- that exports older than 14 days are gone, which means the lifecycle rule works.

1. Open the result in `backups/restore-tests/<date>.json` in R2:
   `pnpm --filter=edge exec wrangler r2 object get <bucket>/backups/restore-tests/<date>.json --pipe`.
   It names the workspace and each problem.
2. Treat it as urgent: until it is fixed, a real restore may also fail.
3. By problem:
   - **No recent export:** run "Export now" for that workspace and read the error it returns.
   - **Old exports still exist:** the lifecycle rule is missing. Add it (First-time setup,
     step 1).
   - **Row counts differ:** the export or restore code has a bug. Fix it with a test that
     reproduces it.
4. Rerun the test: `admin -d '{}' $HOST/api/admin/restore-test`.

### Usage check is failing

One or more usage checks could not run, so those limits are not watched. The email lists them.

- `unknown field`: see First-time setup, step 6.
- `responded 403` or `no account`: the token or `CF_ACCOUNT_ID` is wrong. Create a new token
  (Rotate secrets).

## Dependency update pull requests

Dependabot opens grouped pull requests monthly. Minor and patch updates merge automatically
once every required check passes.

- **One is red:** open the failing check.
  - If `pnpm install --frozen-lockfile` failed on a catalog package, it's a known Dependabot
    bug (listed in `.github/dependabot.yml`): close the pull request.
  - Otherwise, the update breaks something. Pin the old version in the catalog, or fix the
    code with a test, in a normal pull request.
- **Catalog failures keep recurring:** the fallback is Renovate, a third-party GitHub app.
  Ask the owner before installing it.
- **Major updates** never merge automatically. Read the changelog, run the tests, and merge
  by hand.

## Users can't sign in by email (`email_quota_exhausted` or `rate_limited`)

- **`email_quota_exhausted`:** today's email cap (`MAIL_DAILY_LIMIT`, default 90) is used up.
  The counter resets at 00:00 UTC.
  1. Check Resend's dashboard for unusual volume, which would suggest abuse.
  2. If the volume is genuine, raise `MAIL_DAILY_LIMIT` in `wrangler.jsonc` and deploy. Stay
     under Resend's 100 a day on the free tier; going above it is a paid plan, so ask the owner.
- **`rate_limited`:** one IP made too many logins, sign-ups or magic-link requests. The limits
  are in `IP_LIMITS` in `apps/edge/src/auth/auth-do.ts` and reset within 15 to 60 minutes.
  Several people behind one office IP can hit them; if that's real use, raise the limit in
  code, with a test.

## Email notification digests

- Ten minutes after someone gets a new in-app notification, each person with unread ones gets one
  email listing them. Kinds they turned off in Settings > Notifications are left out, and so are
  notifications they already read. A failed send is not retried, so nobody gets the same email twice.
- Digests may use at most half of `MAIL_DAILY_LIMIT` a day, so sign-in links always have room. Once
  that half is used, the rest of the day's digests are skipped; in-app notifications still arrive.
- Without email configured (no connected Gmail sender in `gmail` mode, or no Resend keys), digests are
  skipped quietly.
- **People say they get no emails:** check their Settings > Notifications, then the sender's sent mail,
  then whether the day's half of the cap was used up (raise `MAIL_DAILY_LIMIT` as described below).

## Personal API tokens

- People create them in Settings > Personal access tokens. A token (`qq_...`) works like its owner's
  session on the edge API, except it cannot change the password, manage tokens, reveal webhook
  secrets or call the admin routes. Only a SHA-256 hash is stored, so a database export or backup
  holds no usable token.
- **A token leaked:** its owner deletes it in Settings, which takes effect on the next request.
  There is no admin route to delete someone else's token yet; if the owner cannot sign in, add one
  (with a test) before you need it.

## A screen fails or shows "not available yet" (web app on edge)

1. In the affected browser, open the developer console and run
   `localStorage.setItem("qwertyqas:edge-debug", "1")`, then reload. Every API call the app makes
   is logged as `[edge] METHOD path body status`.
2. `[edge] not available yet: ...` means the screen uses a feature edge does not have yet. The
   list of what exists is in [edge-rewrite.md](edge-rewrite.md), "The web app on edge". This is
   expected until that feature's phase.
3. A `4xx` with a `code` (for example `project_admin_required`) is the server refusing the
   change under the permission rules; the change has been undone in the browser.
4. Data looks stale or wrong in one browser only: sign out and back in. Signing out deletes
   that browser's copy, and signing in loads a fresh one. Unsent offline edits in that browser are
   lost, so do this only after it has been online.
5. Turn logging off with `localStorage.removeItem("qwertyqas:edge-debug")`.

## AI assistant (Workers AI)

The editor's AI buttons call `POST /api/workspaces/<slug>/ai`, which runs `AI_MODEL` in
`apps/edge/src/index.ts` through the `AI` binding (preview and production only; tests and local
dev have none and answer `ai_unavailable`).

- It stays inside Workers AI's free 10,000 neurons a day: at most 120 requests a day for the whole
  app and 20 an hour per person (`allowAiCall` in `auth-do.ts`). Past that, people see "The AI
  assistant has done enough for now" until the window resets. Raise the caps only together with
  the per-request cost from the Workers AI pricing page.
- Every answer fails with "model was deprecated": Cloudflare retired the model. Pick a current
  one in the Workers AI model catalog, set `AI_MODEL`, redo the cap arithmetic, deploy.

## Published projects (public pages)

Project admins publish a project from its menu (Publish). The public page is
`<origin>/spaces/issues/<anchor>`: read-only titles, states, priorities, labels and dates, with no
comments or people. Each work item has its own page, `<anchor>/<KEY-12>`, which adds its
description as plain text. Anyone with the link can open them.

- Unpublishing takes it down at once. Pages are cached for a minute; unpublishing clears the
  cache in the data centre that served the request, so a far-away visitor may see it for up to a
  minute longer.
- Archiving the project hides the page too.
- In the Publish dialog, admins can also:
  - **List on Discover:** `<origin>/spaces/discover` (also under Help) lists these projects with
    their description, likes and activity; it is refreshed on each publish change and daily.
  - **Show a contact form:** visitors' messages are emailed to the project's admins, whose
    addresses stay hidden. At most 5 an hour per network, within `MAIL_DAILY_LIMIT`. The sender's
    address is typed by them and not checked.
  - **Looking for people:** a note shown on the page and on Discover.
- Signed-in people can like a public project (one like each); visitors who are not signed in are
  sent to sign in first.
- Instance admins put a listed project at the top of Discover:
  `admin -d '{"featured":true}' "$HOST/api/admin/discover/<anchor>"` (`false` undoes it).

## Workspace ownership

The owner hands a workspace to another workspace admin under **Settings > General > Ownership**.
The new owner accepts from the emailed link within 7 days; until then the owner can cancel. The
old owner stays an admin.

## Planning, audit log, rollover and offline

- **Initiatives** (sidebar > More > Initiatives): goals above modules from any project, with a status,
  target date and progress (completed of not-cancelled work). Kept by the workspace object, not synced.
  Members and admins edit; the creator or an admin deletes. The **Roadmap** view draws dated modules
  on a timeline. People see only modules of projects they are in.
- Initiatives also take **health updates** (on track, at risk, off track, with a note; newest shown)
  and **milestones** (dated, ticked off when reached; diamonds on the roadmap).
- **Project settings > Templates** (members): ready-made work items; "New work item" opens the create
  form filled in. Kept by the workspace object, not synced.
- **Workspace settings > Labels** (admins): label names across projects; "Add to all projects" creates
  the label where a project lacks one of that name (any case).
- **Workspace settings > Integrations**: where each integration is set up.
- **Keyboard**: J/K move through work items on screen, Enter opens one, X selects it; S, P, A, I and L
  act on the open peek or the row last pointed at.
- **Workspace settings > Audit log** (admins): who changed what in the last 30 days (the sync log's
  retention), with field names but not values, filtered by person, kind and project, and downloadable
  as CSV (up to 5,000 changes). **Security events** list every change to approved domains, single
  sign-on and SCIM, and what the directory did, for a year (`security_events`, workspace v49).
- **Insights** (sidebar > More > Insights): completed per week, cycle time (started to done) and lead
  time (created to done) as median and 85th percentile over 90 days, open work by state, priority and
  assignee, stale work (open, untouched 30+ days) and cycle velocity. Computed on request from the
  workspace object for projects the person is in; CSV of completed work.
- **Inbound webhook** (project settings, admins): a secret address that turns any JSON POST into a
  work item, in Intake when the project uses it (Zapier, Make, n8n, Sentry, forms). Up to 60 an hour
  per project. Making a new address stops the old one.
- **Chat notifications**: the Slack webhook setting also takes Discord and Microsoft Teams
  incoming-webhook addresses. **Pull requests**: opening one that names a work item moves it to
  the project's first started state; merging moves it to done.
- **Cycle rollover**: each day, work that is not completed or cancelled in a cycle that has ended
  moves to the project's next cycle. With no next cycle, nothing moves until one exists.
- **Offline**: `public/sw.js` keeps the app shell and build files; account reads fall back to their
  last reply. To switch it off, deploy a `sw.js` that calls `self.registration.unregister()`.

## Approved email domains and sessions

- **Workspace settings > Security** (admins): approved email domains. Someone whose address is at one
  can join from **Workspace invites** as a member, without an invitation, but only in a session that
  proved the address (signed in with an email link or Google; a password alone does not). Public
  providers such as gmail.com are refused. Up to 10 domains.
- **Profile > Security > Active sessions**: each person sees where they are signed in (browser and
  method) and can sign out one session or all others. Servers cache sessions for up to 30 seconds,
  so a signed-out device can keep working that long.

## Single sign-on (OpenID Connect) and SCIM

- **Workspace settings > Security > Single sign-on** (admins): issuer URL, client ID and client
  secret of a web app made at the identity provider (Okta, Microsoft Entra ID, Google Workspace,
  Auth0, OneLogin, JumpCloud) with the redirect URI shown there. Sign-in uses the authorization code
  flow with PKCE, state and nonce; the ID token's issuer, audience, expiry and nonce are checked, and
  the address must be at an approved domain. The client secret is sealed with `SESSION_SECRET`, so
  rotating that secret means entering the client secret again. SAML is not supported; every provider
  above also speaks OpenID Connect.
- **Require single sign-on**: needs an approved domain. People at those domains are refused password,
  email-link and Google sign-in (`sso_required`) and sent to the provider instead. The workspace owner
  is exempt, so a broken provider cannot lock everyone out. To undo it without the owner, delete the
  row from `sso_connections` in the account database.
- **Sign-in page > Sign in with single sign-on (SSO)**: finds the workspace by the email's domain.
- **SCIM 2.0** (Security > User provisioning): makes a bearer token (shown once, only its hash kept)
  and the base URL `/api/scim/v2/<workspace id>`. The directory can create, list, filter
  (`userName eq`), read, activate and deactivate users. Deactivating removes the person from the
  workspace and ends all of their sessions; the last admin cannot be removed. Groups are not supported.

## Emailed project exports

Project admins use **Project settings > General > Email me a full export**: every row of the
project (work items, comments, pages, cycles, history), in the backup format, as a link emailed to
them. One per project every ten minutes.

- Files are stored under `exports/<workspace-id>/` in R2 and counted against the backup budget.
  Uploaded files are listed, not copied.
- The link stops working after 7 days, and the daily housekeeping deletes older exports. Anyone
  with the link can download it until then.

## Deleting an account

Settings > Deactivate account deletes the person's account, sessions, tokens, images and own
data, and takes them out of every workspace. It is refused while they are the only admin of a
workspace (the message names it): make someone else an admin there, or delete that workspace,
first.

## Feedback from users

- Everyone has **Help > Send feedback** (also Ctrl+K > "Report bug"). Each message is kept in the auth
  object and emailed to every instance admin (best effort, within `MAIL_DAILY_LIMIT`). A person can send
  at most 20 a day.
- Instance admins read them under **Help > Feedback from users**, or download them:
  `curl -H "authorization: Bearer $TOKEN" "$HOST/api/admin/feedback?format=csv" -o feedback.csv`.
- Deleting an account deletes the feedback it sent.
