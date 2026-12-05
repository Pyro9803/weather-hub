# Weather Hub — Global Weather, Air Quality & Natural Hazard Monitor

[![CI / CD](https://github.com/Pyro9803/weather-hub/actions/workflows/ci-cd.yml/badge.svg)](https://github.com/Pyro9803/weather-hub/actions/workflows/ci-cd.yml)

A full-stack weather, air quality (US AQI / PM2.5), river discharge, and natural-hazard monitoring hub built 100% on the **Cloudflare Workers Free** plan.

🌐 **Live:** https://weather-hub.nhatminhhoang08092003.workers.dev

## Architecture (Cloudflare Free Stack)
- **Workers + Workers Static Assets (`weather-hub`):** Minimal interactive dashboard (Leaflet map, expert weather brief, live city cards with rain probability/UV/3-day forecasts, global city search via Open-Meteo Geocoding, custom per-city thresholds) and REST API. Heavy chart/map JavaScript is loaded lazily and the UI has no CSS framework dependency.
- **Cron Triggers (`*/30 * * * *`):** Automatically schedules a background scan every 30 minutes.
- **Cloudflare Workflows (`weather-hub-workflow`):** Durable multi-step ingestion pipeline with automatic retries:
  1. Fetches weather, air quality, and river discharge from **Open-Meteo** for all enabled locations using multi-coordinate batch requests (3 external calls per scan instead of 3 per city, with per-city fallback).
  2. Fetches global & regional natural-hazard advisories from **GDACS**, **USGS**, and **NCHMF** (streamed with `HTMLRewriter`).
  3. Deduplicates and persists events in **D1 (`weather-hub-db`)** with batched inserts; overlapping cron/manual scans are skipped while a recent run is active.
  4. Translates and summarizes new advisories with actionable safety guidance using **Workers AI** (`@cf/meta/llama-3.1-8b-instruct-fast`, fallback `@cf/google/gemma-4-26b-a4b-it`).
  5. Dispatches formatted notifications via **Telegram Bot** when events meet your severity threshold.

## Telegram Bot Setup
1. Message `@BotFather` on Telegram and run `/newbot` to obtain a `BOT_TOKEN`.
2. Message `/start` to your bot (or `@userinfobot`) to retrieve your `CHAT_ID`.
3. Store `TELEGRAM_BOT_TOKEN` securely as a Cloudflare Worker secret:
   ```bash
   npx wrangler secret put TELEGRAM_BOT_TOKEN --name weather-hub
   ```
4. Open the Web Dashboard → click **⚙️ Telegram & AI** → enter your **Telegram Chat ID** → **Save Settings** → **📨 Send Test Message**.
5. *(Optional)* Register the bot webhook to use interactive commands (`/weather`, `/alerts`, `/scan`):
   ```bash
   curl "https://api.telegram.org/bot<BOT_TOKEN>/setWebhook?url=https://weather-hub.nhatminhhoang08092003.workers.dev/api/telegram/webhook"
   ```

## CI/CD with GitHub Actions
The workflow in [`.github/workflows/ci-cd.yml`](.github/workflows/ci-cd.yml) runs automatically on pull requests and pushes to `main`:
1. **CI (`ci`):** Runs `npm ci`, `npm run typecheck`, `npx cf build`, and `npx cf deploy --prebuilt --dry-run`.
2. **CD (`deploy`):** On pushes to `main` (or manual `workflow_dispatch`), deploys the prebuilt output to Cloudflare Workers and verifies `/api/health`.

### Required Repository Secrets
Under **Settings → Secrets and variables → Actions**:
- `CLOUDFLARE_ACCOUNT_ID`
- `CLOUDFLARE_API_TOKEN` with permissions:
  - **Account → Workers Scripts → Edit**
  - **Account → D1 → Edit**
  - **Account → Workflows → Edit**
  - **Account → Workers AI → Read**

## Local Development
```bash
npm install
npm run typecheck
npx cf dev       # Local dev server
npx cf build     # Production build
npx cf deploy    # Deploy to Cloudflare
```
