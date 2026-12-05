<p align="center"><img src="apps/web/public/qwertyqas-icon.svg" alt="Friday" width="72" /></p>
<h1 align="center">Friday</h1>
<p align="center"><b>Project management that stays out of your way, with AI that does the busywork.</b></p>

Friday is an open-source project management app for teams of any size. It runs on Cloudflare
(Workers, Durable Objects and R2), so the hosted version is fast and cheap to run, and you can
also host it yourself.

## What it does

- **Work items** on a board, list, spreadsheet, calendar or timeline, with instant updates for
  everyone in the workspace.
- **Two modes.** _Simple_ for teams new to agile: work items, docs and an AI agent. _Agile_ adds
  cycles (sprints), modules (epics), a backlog, reports and views.
- **AI that saves clicks.** Describe a work item in one sentence, auto-triage intake, filter by
  asking, split work into sub-items, and get weekly recaps and cycle wrap-ups. The AI agent can
  plan a whole project from one command.
- **Pages** for docs, **Intake** for incoming requests, **recurring work items**, threaded
  comments, search operators, automations, webhooks, an API and an MCP server.
- **Sign in** with email and password, Google or GitHub; SSO and SCIM for larger teams.

## Run it locally

```bash
pnpm install
pnpm --filter=edge dev:local        # the app on http://127.0.0.1:8787
pnpm --filter=edge seed:local       # optional demo workspace
```

Deploying and day-to-day operations are in [`docs/operations.md`](docs/operations.md).

## AI

The hosted version uses Cloudflare Workers AI. Self-hosters can point Friday at any
OpenAI-compatible service with `AI_URL`, `AI_MODEL` and `AI_API_KEY` (for example a local
Ollama, OpenAI, Groq or OpenRouter).

## Credits and license

Friday is a fork of [Plane](https://github.com/makeplane/plane) by Plane Software, Inc., and is
licensed under the [GNU Affero General Public License v3.0](LICENSE.txt), like Plane. Plane's
copyright notices are kept in the source. Friday is not affiliated with or endorsed by Plane
Software, Inc.

If you run a modified version of Friday as a network service, the AGPL asks you to offer its
source to your users; the app links to its source from `/api/source`.
