# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

Weather Hub: a weather, air quality and natural-hazard monitor on Cloudflare Workers, meant to stay within the Workers Free plan.

## Commands

```bash
npm install
npm run typecheck   # covers src/ only, not public/
npm run dev         # cf dev
npm run build       # cf build, outputs to .cloudflare/output
npx cf deploy --prebuilt --dry-run   # CI also runs this, after the build
npm run deploy      # deploys to production
```

There are no tests and no linter. CI requires typecheck, build and the dry-run deploy to pass. **A push to `main` deploys to production**, then checks `/api/health`.

The toolchain is the `cf` CLI with `cloudflare.config.ts` (bindings, cron, Workflow export); there is no `wrangler.*` file. To find a `cf` command, use `cf cli search "<task>"` rather than chaining `--help`. Local CLI credentials go in `.env` (see `.env.example`).

CI does not apply `migrations/`. Apply schema changes to the remote D1 database (`cf d1 migrations`) before pushing code that depends on them.

## Architecture

`src/index.ts` is the Worker entrypoint: a hand-written `/api/*` router (no framework), the Telegram webhook and the cron handler. Everything else is served from `public/`, which is plain HTML/JS/CSS with no build step.

The scan pipeline is the Workflow in `src/workflow.ts`. Cron (every 30 min), `POST /api/scan` and the Telegram `/scan` command all only create an instance of it. Its steps: load config → fetch sources (`sources.ts`) → dedupe and store (`db.ts`) → AI summaries (`ai.ts`) → Telegram (`telegram.ts`) → finalize the `scan_runs` row.

- **Source failures are isolated.** Each fetch is caught, logged as JSON and treated as no alerts, so one dead source doesn't fail the scan. As a result, step retries don't fire for them.
- **Dedup relies on deterministic alert IDs** (`nchmf:<post>`, `gdacs:<type>:<event>:<episode>`, `usgs:<id>`, `weather:<loc>:<kind>:<UTC date>`) with `INSERT OR IGNORE`. Only newly inserted rows go on to AI and Telegram, so changing an ID format re-notifies users.
- **Caps per run:** 6 AI summaries and 5 Telegram messages; later alerts are stored but are not picked up by later scans.
- **`ai.ts`** tries the primary model, then the fallback, then the raw summary. Response shapes differ between models, hence the multiple parsers.
- **Settings** are key/value rows in `app_settings`. The Telegram chat ID comes from there first, then from the `TELEGRAM_CHAT_ID` secret.
- **History charts** (`openHistory` in `public/app.js`, drawn with uPlot from a CDN) fetch from Open-Meteo through `/api/charts/*`: a 48-hour hourly forecast or the past 30 days, switched by the range buttons. Nothing is stored in D1. The Worker proxies because direct TLS to Open-Meteo takes 5+ seconds on some networks; it edge-caches for 10 minutes and redirects the browser to Open-Meteo when its own fetch fails.
- **The API has no authentication**, including the write endpoints. Only the Telegram webhook is protected, and only when `TELEGRAM_WEBHOOK_SECRET` is set.

### Adding a category or severity

Update `types.ts`, the label maps in `telegram.ts`, and `CATEGORY_LABELS`/`SEVERITY_LABELS` in `public/app.js`. Severity colors are in `SEVERITY_COLORS` (`public/app.js`, map) and the `.sev-*` rules in `public/styles.css`; keep them equal. `displayTitle` in `public/app.js` rewrites the English alert titles built in `sources.ts`. Severities are also hard-coded in `index.ts` (settings validation) and `db.ts` (`getAppSettings`). WMO weather codes are mapped in both `sources.ts` (English) and `public/app.js` (`WMO_LABELS_VI`, `WMO_ICONS`).

## Language

Code, API messages, docs and Telegram templates are in English. The web UI (`public/`) and AI summary output are in Vietnamese. The NCHMF headline keywords in `sources.ts` are Vietnamese because they match that site's text.

## Free plan limits

Location weather normally costs 3 batched outgoing fetches per scan (weather, air quality and flood, all multi-coordinate), against a limit of 50 external subrequests. If a batch is rejected, a capped per-city fallback can cost up to 3 fetches per city. Scans use 8 Workflow steps each, of 3,000 per day. CPU is the tight limit: 10 ms per Workflow invocation/step, while about 37–44 ms median per Workflow invocation was measured on 2026-12-01/02, so avoid adding CPU-heavy work to the Workflow.

## Secrets

`TELEGRAM_BOT_TOKEN`, optionally `TELEGRAM_CHAT_ID` and `TELEGRAM_WEBHOOK_SECRET`:

```bash
npx wrangler secret put TELEGRAM_BOT_TOKEN --name weather-hub
```

The CARTO map key is loaded from the gitignored `public/config.js` (`window.CARTO_KEY = "...";`). CI writes that file from the `CARTO_KEY` GitHub Actions secret; the key is still visible in visitors' browsers.

## Agent skills

### Issue tracker

Issues and specs live in GitHub Issues (`Pyro9803/weather-hub`), via the `gh` CLI. See `docs/agents/issue-tracker.md`.

### Triage labels

The five default labels: `needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`. See `docs/agents/triage-labels.md`.

### Domain docs

Single-context: `GLOSSARY.md` and `docs/adr/` at the repo root. See `docs/agents/domain.md`.
