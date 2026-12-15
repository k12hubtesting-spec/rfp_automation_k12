# School RFP Change Monitor

Automated monitor for ~6,700 school and district procurement pages tracked in **PageCrawl.io** (workspace: `"RFP Collection"`).
- **Next.js (App Router, TypeScript)**, **PostgreSQL + Drizzle ORM**, **pg-boss**, **Auth.js**, **Google Gemini** (default) / **Anthropic Claude** (optional), and **Google Sheets**.

---

## Prerequisites

1. **Node.js LTS** (v20+ or v22+ recommended)
2. **Local PostgreSQL** (plain local install, no Docker required)
3. **API Keys** (optional for initial local testing — missing keys log a warning and degrade gracefully):
   - PageCrawl API key & Webhook signing secret ([docs/PAGECRAWL_SETUP.md](docs/PAGECRAWL_SETUP.md))
   - Google Gemini API key (`GEMINI_API_KEY`, default free-tier classifier using `gemini-3.1-flash-lite` at 15 RPM / 500 RPD free-tier limit, throttled via `GEMINI_RPM=12`; or set `CLASSIFIER_PROVIDER=anthropic` + `ANTHROPIC_API_KEY`)
   - Google Service Account JSON + Sheet ID (for one-way Sheet sync)

---

## Quick Start (Local Machine)

### 1. Install dependencies
```powershell
npm install
```

### 2. Configure environment variables
Copy `.env.example` to `.env` and fill in your values:
```powershell
Copy-Item .env.example .env
```

At minimum, set `DATABASE_URL` (pointing to your local PostgreSQL database), `AUTH_SECRET` (generate one with `npx auth secret` or any random 32+ char string), and `ENCRYPTION_KEY` (64-character hex string, e.g. `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`).
For local webhook simulation (`npm run webhook:simulate`), also set `PAGECRAWL_WEBHOOK_SECRET=dev-secret-123` (or configure a connection in `/admin`). After initial seeding of `"Default (from .env)"`, `PAGECRAWL_*` env vars are only a fallback/seed — manage per-user PageCrawl connections in `/admin`.

### 3. Start PostgreSQL & create the database
If using the portable PostgreSQL bundled in `tools/postgres/` (initialized in `.pgdata/`), start it and create the `rfp_monitor` database:
```powershell
npm run db:setup
```
After a computer restart, start the local database again anytime with:
```powershell
npm run db:start
```
(And stop it with `npm run db:stop`.)

Then run the database migrations:
```powershell
npm run db:migrate
```

### 4. Create an admin user
There is **no public signup**. Create your admin account from the CLI:
```powershell
npm run create-admin -- admin@example.com YourStrongPassword
```

### 5. (Optional) Seed sample data or import all PageCrawl pages
To load sample data for immediate UI testing:
```powershell
npm run db:seed
```
To import all tracked pages visible to your `PAGECRAWL_API_KEY`:
```powershell
npm run import:pages
```
> **Note on API key visibility:** `import:pages` imports whatever pages the configured `PAGECRAWL_API_KEY` can see (for example, a user-scoped key imports only pages assigned to that user, whereas the master admin key imports all pages). It is safe to re-run anytime—switching to the master admin key later and re-running `npm run import:pages` will add the missing pages and update existing ones without creating duplicates or deleting existing rows.

### 6. Start the web app and background worker
```powershell
npm run dev
```
This starts both:
- Next.js web app at `http://localhost:3000`
- `pg-boss` background worker (`src/worker/index.ts`)

### 7. Test the pipeline locally with simulated webhooks
In another terminal (while `npm run dev` is running):
```powershell
npm run webhook:simulate
```
This sends signed sample payloads (Kent ISD real RFP addition, Leon County planholder-only noise, and a page error) to `http://localhost:3000/api/webhooks/pagecrawl`.

---

## Connecting Real PageCrawl.io Webhooks

See **[docs/PAGECRAWL_SETUP.md](docs/PAGECRAWL_SETUP.md)** for non-developer, step-by-step instructions on:
- Getting your PageCrawl API key
- Starting a temporary HTTPS tunnel (`cloudflared` or `ngrok`)
- Creating **one** workspace-wide webhook for all ~6,700 pages
- Sending a test webhook

> **Note:** `src/lib/pagecrawl/parsePayload.ts` is marked **PROVISIONAL** until you capture a real PageCrawl webhook payload in `webhook_events`. Once captured, you can inspect the raw JSON in PostgreSQL (or reprocess via `npm run webhook:replay -- <event_id>`) and adjust `parsePayload.ts` if any field names differ.

---

## Google Sheet Sync (One-Way Mirror)

The PostgreSQL database is the **source of truth**. The Google Sheet is a **one-way mirror** (`DB → Sheet`) synced every 5 minutes by the worker (or manually from `/admin`).

> **Important:** Edits made by hand in the Google Sheet are **never** read back into the app. Manage review status (`new` / `reviewed` / `flagged`) and admin notes inside the web app.

### Setting up the Google Sheet
1. Create a Google Cloud project and enable the **Google Sheets API**.
2. Create a **Service Account** and download its JSON key.
3. Create a **new Google Sheet** and share it (Editor access) with the service account's `client_email`.
4. Set `GOOGLE_SHEET_ID` (from the sheet URL) and `GOOGLE_SERVICE_ACCOUNT_JSON` (either the raw JSON string or the local path to the JSON key file) in `.env`.
5. The sync job automatically creates and populates three tabs: `RFP Changes`, `Needs Review`, and `Errors`.

---

## Editing Rules, Prompts, and Thresholds

- **Noise filter rules:** [src/config/noise-rules.ts](src/config/noise-rules.ts)
- **Classifier prompt, model, and change types:** [src/config/classifier.ts](src/config/classifier.ts)
- **Confidence threshold:** `CONFIDENCE_THRESHOLD` in `.env` (default `0.7`)
- **Direct crawler User-Agent contact:** `USER_AGENT_CONTACT` in `.env` (included in `User-Agent` header for open-source requests; >=2s delay per host and `robots.txt` enforced)

### Direct Sources & Email Alerts
- **NC eVP (`nc_evp`)** and **CRW Consulting (`crw`, disabled by default pending Terms review)** run on a 6-hour `pg-boss` schedule (`source-sync`) or manually via `/admin` -> **Sources** -> **Run now**.
- **DemandStar & BidNet Direct** are ingested read-only from saved-search alert emails via IMAP (`/admin` -> **Mailboxes**), polled every 15 minutes (`email-poll`). Real sample emails can be placed in `tests/fixtures/emails/` to finalize the provisional email parser.

---

## Available Scripts

| Command | Description |
|---|---|
| `npm run dev` | Start Next.js app + `pg-boss` worker together |
| `npm run db:migrate` | Apply PostgreSQL schema and trigram indexes |
| `npm run db:seed` | Insert sample schools, RFP change, and page error |
| `npm run create-admin -- email password` | Create or update an admin user |
| `npm run import:pages` | Import tracked pages from all active PageCrawl connections into `schools` |
| `npm run import:history -- --limit 50` | Backfill up to the last 10 checks per page from PageCrawl using real diffs (`--since=YYYY-MM-DD`, default last 30 days) |
| `npx tsx src/scripts/dedupe-existing.ts` | Run one-time canonical agency & cross-source RFP deduplication over existing DB rows |
| `npm run import:changes` | Backfill existing latest changes from PageCrawl into `rfp_changes` (`--limit=50`, `--all`, `--classify`) |
| `npm run webhook:simulate` | Send signed sample webhook payloads to localhost (tagged as test data) |
| `npm run webhook:replay -- <id>` | Replay a stored `webhook_events` row (skips timestamp freshness check) |
| `npm run clean:test-data` | Remove simulated/test data from the database without touching real pages |
| `npm test` | Run Vitest unit & integration test suite |
| `npm run build` | Production build check (stop `next dev` first, or set `NEXT_DIST_DIR`) |

### Production Build While `next dev` Is Running
`next build` writes to `.next` by default, which conflicts with a running `next dev` process on Windows (`EPERM` on `.next` chunks) and can break the active dev server. Either:
1. **Stop `next dev` first** (`Ctrl+C`), run `npm run build`, and restart `npm run dev` (keep the background worker running separately if needed, or restart `npm run dev` which starts both).
2. **Or build into a separate `distDir`** using `NEXT_DIST_DIR`:
   ```powershell
   $env:NEXT_DIST_DIR=".next-build"; npm run build; Remove-Item Env:NEXT_DIST_DIR
   ```
