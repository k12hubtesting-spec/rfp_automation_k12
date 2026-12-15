# School RFP Change Monitor: Project Spec

> Hand this file to the coding agent. Build the project described here so that it **runs properly on a local machine**. Deployment, hosting, and servers are out of scope. Where this spec says **VERIFY**, read the real PageCrawl docs or inspect a real API response before coding against it. Do not guess field names or payload shapes.

---

## 1. Goal

We track about 6,700 school and district procurement pages in **PageCrawl.io** (workspace: "RFP Collection"). Today a person opens pages one by one, reads the diffs, and decides whether an RFP changed. We want to automate that.

**Outcome:**
1. When PageCrawl detects a change, it calls our **webhook**.
2. Our backend gets the diff, **filters out noise**, and **classifies** whether it is a real RFP change.
3. Real RFP changes are saved in our **database** (the backend data store).
4. A **Next.js frontend** (admin-only) shows these changes with full detail: school, school URL, what changed, and more.
5. Changes are also **synced to a new Google Sheet** so the team has a familiar spreadsheet view.

---

## 2. Decisions already made

| Topic | Decision |
|---|---|
| Framework | **Next.js** (App Router, TypeScript) for the frontend **and** the backend (Route Handlers). One codebase. |
| Data store | A real **database** (PostgreSQL) is the source of truth. The frontend reads from it. |
| Google Sheet | A **new** sheet, created for this project. It is a synced copy for the team, not the source of truth. |
| Access | **Admin users only.** No public signup, and no outside viewers. |
| PageCrawl webhook | **Not configured yet.** The agent must work out the setup from the docs and give the user clear steps (Section 5). |
| PageCrawl API | The user can provide the API key. |
| Scope | Build and run **locally**. No Docker, no deployment work. |

---

## 3. Background (what the current PageCrawl setup looks like)

From a screen recording of the PageCrawl dashboard:

- The tracked pages list shows Title, Summary (inline diff), URL, Status (Ok / error / not found) and Review state (To Review / Reviewed / Flagged).
- Pages carry labels such as `RFP created` and `No bids`.
- Opening a page shows a **Timeline** of dated checks. Each entry has "N added lines / N edited lines" with highlighted word-level diffs (green = added, red/struck = removed).
- Example of a **real** change (Kent ISD, 2026-12-09): a new line `2026 KCTC-E A Wing Mechanical Improvements SIGMA VSS ID: 270000000446` was added under "Current RFPs", and an ID on another line was edited.
- Examples of **noise** (Leon County Schools and Duval County, both on DemandStar/OpenBids): only `#Planholders: 12 → 13` or `Broadcast` dates changed. These are not RFP changes.
- Many pages change on almost every check ("Text that keeps changing"). Expect a high false-positive rate.
- Source sites vary: district sites, DemandStar/OpenBids portals, Sigma VSS listings, and others.

---

## 4. Architecture (all inside one Next.js project)

```
PageCrawl.io
    │  (webhook on change)
    ▼
POST /api/webhooks/pagecrawl     ← Next.js Route Handler
    │  verify secret → save raw payload → enqueue → return 200 fast
    ▼
Background worker (pg-boss queue, separate Node process)
    ├─► Diff fetcher    (PageCrawl API, only if payload lacks diff text)
    ├─► Noise filter    (rule-based, runs first, cheap)
    ├─► LLM classifier  (only on diffs that survive the filter)
    ▼
PostgreSQL (source of truth)
    ├─► Sheet sync job → new Google Sheet (batched)
    ▼
Next.js API (Route Handlers) → Next.js frontend (admin-only)

Daily reconciliation job: compare PageCrawl vs our DB and catch missed webhooks.
```

Hard requirements:
- The webhook handler must **respond 200 immediately** and do the real work asynchronously, so PageCrawl never times out or retries needlessly.
- Webhooks may **arrive in bursts**. Use a queue.
- All processing must be **idempotent**: a re-delivered webhook must not create duplicate rows.
- Use **pg-boss** (queue and scheduler on top of Postgres) in a separate worker process, so no extra queue service is needed. The web app, the worker, and scheduled jobs (sheet sync, reconciliation) share one codebase and one database. State and justify any change from this choice.
- **No Docker.** Use a plain local PostgreSQL install.

---

## 5. PageCrawl integration (webhook not configured yet)

The webhook and its payload are **unknown right now**. Nobody has set it up in PageCrawl. So the agent must:

1. **VERIFY from the PageCrawl docs and API:**
   - How to configure webhooks (per page, per folder or workspace, or via an integration), and whether this can be done for many pages in bulk. We have about 6,700 pages, so a per-page manual setup is not acceptable. If bulk setup is only possible through the API, build a script for it.
   - How webhook requests are authenticated (shared secret, signature header, or none). If there is no signing, protect the endpoint with a secret token in the URL or a header.
   - The **exact payload schema**: does it include the diff text (added, removed, edited lines), or only a page ID and link?
   - API auth, base URL, rate limits, pagination, and endpoints for: list pages, get one page, get check history, get the diff for one check, and (optional) update labels or review status.
2. **Write `docs/PAGECRAWL_SETUP.md`** with exact click-by-click and/or script steps for the user to configure the webhook in PageCrawl. The user is not familiar with webhooks, so write it for a non-developer.
3. **Capture real payloads first.** Build the endpoint so it logs and stores the raw body and headers of every request (Section 6). Ask the user to trigger a test or wait for a real change, then **write the parser against the stored payload**. Until then, keep the parser behind a clearly separated adapter (`lib/pagecrawl/parsePayload.ts`) so changing it is a one-file job.
4. Build a thin `lib/pagecrawl/client.ts` so the rest of the code does not depend on raw HTTP details.
5. **Local testing without a public URL:** PageCrawl cannot reach `localhost`. Provide both:
   - a script `npm run webhook:simulate` that sends sample payloads (including the Kent ISD real-change example and a planholder-only noise example) to the local endpoint, and
   - short instructions in `docs/PAGECRAWL_SETUP.md` for exposing the local endpoint temporarily with a tunnel tool (for example ngrok or cloudflared) when the user wants real PageCrawl webhooks to reach their machine.

Secrets: `PAGECRAWL_API_KEY` and the webhook secret live in environment variables. Never commit them.

---

## 6. Webhook endpoint

- `POST /api/webhooks/pagecrawl` (Route Handler, Node runtime).
- This route is **not** behind the admin login. It is protected by the webhook secret or signature check instead (Section 5). Reject with 401 if invalid.
- Persist the **raw headers and body** to a `webhook_events` table with a received-at timestamp, for debugging, replay, and writing the parser.
- Enqueue a job and return `200` right away.
- Compute a **dedupe key** from page ID plus check or change ID (or a hash of the diff if no ID exists). Skip jobs already processed.
- Log every request with its outcome.
- Provide an **admin replay tool** (script or admin page) to reprocess a stored webhook event.

---

## 7. Processing pipeline

### 7.1 Normalized diff
Regardless of how the data arrives, normalize into one internal structure:

```json
{
  "page_id": "",
  "school_name": "",
  "page_url": "",
  "pagecrawl_link": "",
  "detected_at": "",
  "added_lines": [],
  "removed_lines": [],
  "edited_lines": [{"old": "", "new": ""}],
  "labels": []
}
```

If the webhook payload lacks the diff text, fetch it through the PageCrawl API.

### 7.2 Noise filter (rule-based, runs first)
Drop diffs where **all** changed lines match noise patterns. Keep the rules in a **config file** (`config/noise-rules.ts` or JSON) so they are easy to edit:

- Planholder counts (`#Planholders: N`)
- Broadcast, posted, or "last updated" timestamps when nothing else changed
- Visitor counters, copyright years, rotating banners
- News, events, calendar, and social feeds
- Whitespace-only or punctuation-only edits

If at least one line survives, send the diff to the classifier. Record filtered diffs in the DB too (outcome `filtered_noise`) so the filter can be audited later.

### 7.3 LLM classifier
Input: the surviving changed lines (grouped into listing blocks), a little surrounding context (boilerplate stripped), and the school name. Uses **Google Gemini** by default (`CLASSIFIER_PROVIDER=gemini`, configurable to `anthropic`).

Return strict JSON, as an **array** because one diff can contain several RFP changes:

```json
{
  "is_rfp_change": true,
  "change_type": "new_rfp | due_date_changed | status_changed | closed_or_awarded | addendum | title_or_id_changed | removed | other | not_relevant",
  "rfp_title": "",
  "rfp_id": "",
  "due_date": "",
  "old_value": "",
  "new_value": "",
  "summary": "One plain-English sentence.",
  "confidence": 0.0
}
```

Rules:
- Write one DB row per RFP change.
- Do not invent values. Use an empty string if a field is not in the diff.
- `confidence < 0.7` sets `needs_review = true`.
- Validate the JSON (for example with Zod). On a parse failure, retry once, then store the item as needs-review with the raw diff.
- Model name, prompt, and threshold live in config, not hard-coded.

### 7.4 Error handling
- Pages with PageCrawl status `error` or `not found` are recorded in a `page_errors` table (page, URL, status, first seen, last seen). Do not classify them.
- Failed jobs retry with backoff, then move to a dead-letter state with the reason, visible in the admin UI.

---

## 8. Database (backend data store)

Use **PostgreSQL** with **Prisma** or **Drizzle** (agent picks one and states it). Provide migrations and a seed script.

Suggested tables (adjust as needed):

**`pagecrawl_connections`**: id, name, owner_user_id (FK to users), api_key_enc (AES-256-GCM), workspace_id, webhook_secret_enc (AES-256-GCM), webhook_token (unique), is_active, last_import_at, created_at

**`schools`**: id, connection_id (FK), name, page_url, pagecrawl_page_id (unique), pagecrawl_link, labels, status, is_test, created_at, updated_at

**`rfps`**: id, connection_id (FK), school_id (FK), rfp_key, title, rfp_number, due_date, status, detail_url, documents (json), source_page_url, links_found, first_seen_at, last_seen_at

**`webhook_events`**: id, connection_id (FK), received_at, headers (json), raw_body (json/text), dedupe_key (unique), process_status, error

**`rfp_changes`** (main)

| Column | Description |
|---|---|
| id | Primary key |
| change_key | Unique dedupe key |
| school_id | FK to schools |
| detected_at | When PageCrawl detected the change |
| change_type | From the classifier enum |
| rfp_title | |
| rfp_id | e.g. SIGMA VSS ID, bid number |
| due_date | |
| old_value | |
| new_value | |
| summary | One-sentence description |
| confidence | 0 to 1 |
| needs_review | boolean |
| review_status | `new` / `reviewed` / `flagged` (admin-editable) |
| notes | Free text for admins |
| raw_diff | json, kept for audit and the detail view |
| sheet_synced_at | When this row was last synced to the Google Sheet |
| created_at, updated_at | |

**`processing_log`**: id, webhook_event_id, outcome (`saved` / `filtered_noise` / `needs_review` / `error`), details, processed_at

**`page_errors`**: id, school_id, status, first_seen, last_seen

**`users`**: id, email, password_hash, role (`admin` | `member`), is_active, created_at

**`sources`**: id, key, name, type, base_url, is_active, terms_note, schedule, last_run_at, last_status, last_error, last_summary, created_at

**`email_sources` & `raw_emails`**: read-only IMAP mailbox configurations (encrypted passwords, sender allowlists, UID tracking) and raw stored alert emails (SPF/DKIM status, headers, sanitized text/HTML) linked to an owner `connection_id`.

**`agencies`, `agency_aliases`, `rfp_sources`, `possible_duplicates`**: canonical agency registry, alias mapping, multi-source attachments per canonical `rfp_id`, and uncertain duplicate pairs queued for admin review.

Add indexes for the frontend's main queries: `detected_at`, `school_id`, `change_type`, `review_status`, `due_date`. Add full-text or trigram search on school name, RFP title, and RFP ID.

---

## 9. Google Sheet sync (new sheet)

Create a **new Google Sheet** for this project. Use the Google Sheets API with a **service account**. Credentials come from env vars, never from git. Explain in the README how to create the sheet and share it with the service account.

- The DB is the source of truth. The sheet is a **one-way mirror** (DB → sheet) for the team's convenience.
- Run the sync as a **batched job** (for example every few minutes), appending or updating many rows per call to stay under Sheets API rate limits. Track `sheet_synced_at` per row so each row is synced once and then updated only when it changes.
- Tabs: `RFP Changes` (columns match the table in Section 8, minus internal IDs), `Needs Review` (adds raw_diff), and `Errors`.
- Edits made by hand in the sheet are **not** read back. State this in the README. Review status and notes are managed in the app.

---

## 10. Reconciliation job and initial import

**Daily reconciliation job** (scheduled with pg-boss):
1. Lists pages with changes in the last 24 to 48 hours through the PageCrawl API.
2. Compares them with `processing_log` and `rfp_changes`.
3. Processes anything missing (missed or failed webhooks).
4. Logs a summary (processed count, missed count, errors), visible in the admin UI.

**Initial import script** (`npm run import:pages`): sync all tracked pages from PageCrawl into the `schools` table (name, URL, PageCrawl ID, labels, status). This fills the schools list before any webhooks arrive. About 6,700 pages, so handle pagination and rate limits, and make it safe to re-run.

---

## 11. Backend API (Next.js Route Handlers, admin-only)

All routes except the webhook require an authenticated admin session. Suggested endpoints:

- `GET /api/changes?from=&to=&school=&type=&status=&needsReview=&q=&sort=&page=&limit=`
- `GET /api/changes/:id`
- `PATCH /api/changes/:id` (update `review_status` and `notes`)
- `GET /api/schools` and `GET /api/schools/:id` (school plus its change history)
- `GET /api/stats` (counts for the summary cards)
- `GET /api/errors`
- `GET /api/admin/jobs` (recent webhook events, failures, last reconciliation result)

Filtering, sorting, and pagination happen **server-side** in the database, not in the browser.

---

## 12. Frontend (REQUIRED, built in Next.js)

Build the admin web app that displays the data clearly and properly.

### 12.1 Authentication
- **Admin-only access.** No public signup page.
- Use Auth.js (NextAuth) with credentials, or an equivalent. Passwords hashed (argon2 or bcrypt).
- Provide a **script to create admin users** (`npm run create-admin -- email password`). Protect all pages and API routes (except the webhook) with middleware.
- Rate-limit login attempts.

### 12.2 Pages and features

**Dashboard / main list (default view)**
- Table, newest first.
- Each row shows: **school name, school page URL (clickable), change type badge, RFP title, RFP ID, due date, one-line summary, detected date and time, review status, confidence**.
- A link to the PageCrawl timeline for that school.
- Filters: date range, school, change type, review status, needs review, confidence.
- Search box (school, RFP title, RFP ID).
- Sort by detected date and due date.
- Pagination (the dataset will grow large).
- Summary cards at the top: changes today, new RFPs this week, closing soon (due in the next 7 days), items needing review.

**Change detail (drawer or page)**
- Everything in the row, plus:
  - **Old value → new value**, visually highlighted (red/green, like PageCrawl).
  - Full summary.
  - Editable **review status** and **notes** (saved through the PATCH endpoint).
  - Links to the school's page and to the PageCrawl timeline.
  - Raw diff (collapsible).

**Schools**
- List of all tracked schools with latest change, total change count, and page status. Click through to a school's history.

**Needs Review** and **Errors** views
- Needs Review lists low-confidence items for an admin to confirm, correct, or dismiss.
- Errors lists pages that are broken or not found.

**Admin / system status**
- Recent webhook events and their outcomes, failed jobs (with a retry or replay button), last reconciliation summary, last sheet sync time.

### 12.3 UX requirements
- Responsive (desktop first, usable on mobile).
- Loading, empty, and error states for every view.
- Dates shown in IST (Asia/Kolkata), with the option to see the raw ISO value.
- Must stay fast with tens of thousands of rows (server-side pagination, indexes).
- Clean, simple, consistent UI (Tailwind plus a component library such as shadcn/ui is fine).

---

## 13. Suggested stack (agent may adjust, and must state any change)

- Next.js (App Router) with TypeScript, Route Handlers for the backend
- PostgreSQL (plain local install, no Docker) with Prisma or Drizzle
- pg-boss (Postgres-backed queue and scheduler) in a separate worker process
- Auth.js for admin login
- Zod for validating payloads and LLM output
- Tailwind CSS and shadcn/ui

---

## 14. Running locally

The project must run on a developer machine with a few simple commands. The README must contain exact, copy-paste steps for each.

**Prerequisites** (listed in the README): Node.js LTS, a local PostgreSQL install, and the API keys below.

**Scripts** (`package.json`):

| Command | What it does |
|---|---|
| `npm install` | Install dependencies |
| `npm run db:migrate` | Create or update database tables |
| `npm run db:seed` | Optional sample data so the frontend is not empty on first run |
| `npm run create-admin -- email password` | Create an admin user |
| `npm run import:pages` | Import tracked pages from PageCrawl |
| `npm run dev` | Start **both** the Next.js app and the background worker together (for example with `concurrently`) |
| `npm run webhook:simulate` | Send sample webhook payloads to the local endpoint |
| `npm test` | Run the tests |

**Configuration:** provide `.env.example` (never real values) and have the app fail fast with a clear message if a required variable is missing:

```
DATABASE_URL=postgresql://user:password@localhost:5432/rfp_monitor
PAGECRAWL_API_KEY=
PAGECRAWL_WEBHOOK_SECRET=
ANTHROPIC_API_KEY=
CLASSIFIER_MODEL=
CONFIDENCE_THRESHOLD=0.7
GOOGLE_SERVICE_ACCOUNT_JSON=
GOOGLE_SHEET_ID=
AUTH_SECRET=
APP_URL=http://localhost:3000
```

Editable config (not hard-coded): noise rules, classifier prompt, change-type enum, confidence threshold.

The Google Sheet sync and the classifier must degrade gracefully when keys are missing: log a clear warning and skip that step, so the rest of the app still runs locally.

---

## 15. Testing

- Unit tests for the noise filter using the real examples above: a planholder-only diff must be dropped, and the Kent ISD "A Wing Mechanical Improvements" addition must be kept.
- Classifier tests with fixture diffs (new RFP, due date change, closed or awarded, pure noise), with the LLM mocked.
- Webhook tests: invalid secret, duplicate delivery, a burst of 100 requests.
- Sheet sync tests with a mocked Sheets API (batching, no duplicates).
- API tests for filtering, pagination, and auth (unauthenticated requests must be rejected).
- Ask the user for 10 to 20 real diffs marked relevant or not relevant, to build an evaluation set. Report precision and recall of the filter plus classifier.

---

## 16. Build order

1. **Research PageCrawl** (Section 5). Report what you found about webhooks and the API, and write `docs/PAGECRAWL_SETUP.md`.
2. Project scaffold, database schema and migrations, auth, create-admin script.
3. Initial import of tracked pages into `schools`.
4. Webhook endpoint with raw event storage, queue, dedupe, and the simulate script. **Pause here** and ask the user to configure the webhook and send real test events, then write the parser against the stored payloads.
5. Noise filter and tests.
6. LLM classifier and tests.
7. Backend API routes.
8. Frontend: main list, filters, detail view, stats, then schools, Needs Review, Errors, and admin status.
9. Google Sheet sync.
10. Reconciliation job.
11. README with local setup steps, and a final check that a fresh clone runs end to end following only the README.

---

## 17. Open questions (ask the user, do not assume)

1. **PageCrawl write-back:** should the system also mark pages as Reviewed or add labels in PageCrawl, or stay read-only?

---

## 18. Definition of done

- A fresh clone runs locally by following only the README.
- `npm run dev` starts the web app and the worker, and an admin can log in.
- A webhook (simulated or real) leads to a real RFP change appearing in the database and the frontend within about a minute, with no duplicates.
- Noise-only diffs (for example planholder counts) do **not** create change rows.
- Uncertain items show in Needs Review, and broken pages show in Errors.
- Only logged-in admins can see the app. Unauthenticated access to any page or API (except the secret-protected webhook) is rejected.
- The frontend lists changes with school, school URL, change type, RFP title and ID, due date, old and new values, summary, and PageCrawl link, with working filters, search, and pagination.
- Admins can set review status and notes from the app.
- Changes are mirrored to the new Google Sheet when credentials are provided.
- A missed webhook is caught by the daily reconciliation.
- `docs/PAGECRAWL_SETUP.md` and the README let a non-developer configure PageCrawl, run the app locally, add an admin, and edit the noise rules and prompt.
