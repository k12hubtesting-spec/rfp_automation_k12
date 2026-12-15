# Go-Live & Operations Guide

Short checklist for running and maintaining **RFP Monitor** day to day.

---

## 1. Starting the Database & App After a Restart
Open PowerShell in `C:\Heet\RFPTracker` and run:
1. **Start PostgreSQL**:
   ```powershell
   npm run db:start
   ```
2. **Start the web app and background worker**:
   ```powershell
   npm run dev
   ```
   - Web app: `http://localhost:3000`
   - Leave this terminal open so the background worker keeps processing webhooks and scheduled source runs.

*(To run a production build check while `npm run dev` is still running, use a separate build folder in another terminal: `$env:NEXT_DIST_DIR=".next-build"; npm run build; Remove-Item Env:NEXT_DIST_DIR`.)*

---

## 2. Checking the Queue & Gemini Quota
1. Sign in as an admin and open **Admin → Jobs / Queue**.
2. You will see live counts for:
   - **Pending** (waiting to run)
   - **Processing** (currently running)
   - **Done** (completed)
   - **Paused** (waiting for Gemini daily quota reset)
   - **Failed**
3. If the daily Gemini quota is reached, a banner shows the exact **resume time in IST**. Leave `npm run dev` running — the worker automatically resumes at that time without any manual action.

---

## 3. Setting Up the PageCrawl Webhook (Temporary Tunnel)
PageCrawl needs a public `https://` URL to reach your local app.
1. Start a tunnel to port `3000` in a separate terminal:
   - **Cloudflare Tunnel** (free, no account needed):
     ```powershell
     cloudflared tunnel --url http://localhost:3000
     ```
   - **ngrok**:
     ```powershell
     ngrok http 3000
     ```
2. Copy your connection's **Webhook URL path** from **Admin → Connections** (it looks like `/api/webhooks/pagecrawl/<your-token>`).
3. Combine the tunnel URL + path, for example:
   `https://example-tunnel.trycloudflare.com/api/webhooks/pagecrawl/<your-token>`
4. In **PageCrawl → Workspace Settings → Webhooks**, paste that full URL, set the **Signing Secret** to match your connection's secret in Admin, select **All fields**, and subscribe to both **`change_detected`** and **`error`** events.
5. **When the tunnel URL changes** (after restarting `cloudflared` or `ngrok`): copy the new `https://...` domain and update the Webhook URL in PageCrawl. (For permanent hosting later, replace the tunnel URL with your fixed server domain.)

---

## 4. Adding a Teammate with Their Own PageCrawl Connection
1. Go to **Admin → Users** and create a user with role **`member`**.
2. Go to **Admin → Connections** and click **Add Connection**:
   - Assign the **Owner** to that teammate.
   - Enter their **PageCrawl API Key**, **Workspace ID**, and **Webhook Secret**.
3. Give them their unique **Webhook URL** from the connection row to paste into their PageCrawl workspace.
4. Teammates only see schools, changes, and errors from their own connection (plus shared public sources like NC eVP). Admins see everything.

---

## 5. Using Needs Review & the Change Type Dropdown
- **Needs Review (`/needs-review`)**: Holds items where the classifier was unsure or a safety-net rule flagged a potential RFP.
  - Review each item, edit notes, and mark **Reviewed** or **Dismiss as Not Relevant** (bulk actions are available).
- **Change Type Dropdown**: Open any change's detail drawer and change its **Change Type** (e.g., `New RFP`, `Due Date Changed`, `Addendum`, `Removed`, `Not Relevant`).
  - Changing it manually sets **`Admin corrected`** so automatic re-runs will never overwrite your decision.

---

## 6. Backing Up the Database
Create a `backups` folder (outside the repo, e.g., `C:\Heet\RFPTracker-backups\`) and run `pg_dump` using the portable PostgreSQL binary:
```powershell
New-Item -ItemType Directory -Force C:\Heet\RFPTracker-backups | Out-Null
$stamp = Get-Date -Format "yyyy-MM-dd_HHmm"
.\tools\postgres\pgsql\bin\pg_dump.exe -h 127.0.0.1 -p 5433 -U postgres -d rfp_monitor -F c -f "C:\Heet\RFPTracker-backups\rfp_monitor_$stamp.dump"
```
Keep backups outside the project directory (or in cloud storage such as Google Drive / OneDrive) so a local disk issue does not lose both the app and its backups.

---

## 7. What to Do If Gemini Quota Runs Out
- **Option A (Wait — recommended)**: Do nothing and leave `npm run dev` running. Daily quotas reset at **midnight Pacific Time** (**1:35 PM IST** in winter / **12:35 PM IST** in summer). The worker automatically pauses Gemini jobs and drains the queue once the reset time passes.
- **Option B (Switch model or key)**: Update `CLASSIFIER_MODEL` or `GEMINI_API_KEY` in `.env` and restart `npm run dev`. Quota state is tracked per model and key, so a new model/key starts immediately without waiting for the old pause.

---

## 8. ngrok Setup, Webhook Updates, and Automatic Catch-Up / Polling
- **Start ngrok on the exact app port** (check `APP_PORT` in `.env`, default `3000`, and verify the port shown in `/admin` → **Jobs**):
  ```powershell
  ngrok http 3000
  ```
- **See the current ngrok address**: Look at the `Forwarding` line in the ngrok terminal window, or open the local ngrok inspector at `http://127.0.0.1:4040`.
- **Update the webhook URL in PageCrawl**:
  1. Open `/admin` → **Connections** and copy your connection's **Webhook URL** path (or build `<ngrok-https-address>/api/webhooks/pagecrawl/<webhook_token>`).
  2. In PageCrawl → **Settings / Webhooks**, paste that full `https://...` URL and save.
- **When ngrok restarts and the URL changes**: Update `PUBLIC_BASE_URL` in `.env` (and run `npm run sheets:rewrite-links` if needed), then paste the new URL into PageCrawl.
- **What happens if ngrok, the worker, or the computer was off**:
  - **Worker off (web running)**: Incoming webhooks are accepted, stored in `webhook_events`, and shown on the dashboard as **Pending classification**. When the worker restarts, it processes them immediately.
  - **ngrok / computer off or dead webhook URL**:
    1. On every worker start, **Startup Catch-Up** automatically fetches checks from `(our newest check - 2 hours)` to now (or the last 48 hours if empty) with no 24-hour skip.
    2. While running, **Regular Polling** checks PageCrawl every `SYNC_POLL_MINUTES` (default `10` minutes, minimum `5`) and ingests any changed pages, deduplicating against `check_ledger` so a dead webhook address delays data by at most one poll interval instead of losing it.
    3. You can also click **Sync now** in `/admin` → **Jobs** at any time.

---

## 9. Downtime & Long Outage Recovery (Webhook Watchdog)
- **What happens when the computer or ngrok is off**:
  - PageCrawl retries failed webhook deliveries up to **15 times** with backoff. If the tunnel stays down (returning `404`/`403` repeatedly, or `410`), PageCrawl automatically switches the webhook to **inactive** (`is_active: false`).
  - While your computer is off, neither webhooks nor polling run.
  - When you start the app again, the **Startup Self-Check**, **Webhook Watchdog**, and **Catch-Up Sync** recover missed checks from PageCrawl's history API (`GET /api/pages/{id}/history`, up to PageCrawl's per-page check history window; older checks purged from PageCrawl history cannot be recovered).
- **Exact recovery steps after a long outage**:
  1. **Start the database**: `npm run db:start`
  2. **Start the app and worker**: `npm run dev` (verify the worker startup self-check line shows `database ok, PageCrawl key ok`).
  3. **Start ngrok on the configured app port**: `ngrok http 3000`
  4. **If ngrok gave you a new address**: update `PUBLIC_BASE_URL` in `.env` to the new `https://...` address and restart `npm run dev`.
  5. **Check the Webhook Watchdog in `/admin` → Jobs**:
     - If the host stayed the same and PageCrawl had disabled the hook, the watchdog automatically re-enables it and sends a test.
     - If the host changed, click **Update webhook URL to current address** (confirm when prompted), then click **Send test**.
     - Click **Check webhook now** to verify the status shows **Active** and **Host matches**, and check **Sync now** if lag is above 0.
