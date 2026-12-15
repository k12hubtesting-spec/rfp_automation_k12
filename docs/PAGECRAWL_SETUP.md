# PageCrawl.io Setup Guide

This guide walks you through connecting **PageCrawl.io** (your `"RFP Collection"` workspace) to the local **School RFP Change Monitor** app.

No prior experience with webhooks or APIs is needed—just follow each step in order.

---

## What is a webhook (in plain English)?

Instead of our app constantly asking PageCrawl *"Did anything change yet?"*, a **webhook** lets PageCrawl tap our app on the shoulder the moment it detects a change on any of your ~6,700 school pages and send us the details automatically.

Because PageCrawl runs on the internet and this app runs on your local computer, PageCrawl cannot reach `localhost:3000` directly. When you want to receive **real** PageCrawl webhooks on your computer, you will open a temporary secure tunnel (`cloudflared` or `ngrok`) that gives your computer a temporary `https://` address.

---

## Step 1: Get your PageCrawl API Key

Our app uses an **API Key** (Bearer token) to import your ~6,700 tracked pages and run daily reconciliation checks.

1. Log in to [PageCrawl.io](https://pagecrawl.io).
2. Make sure you are in the **RFP Collection** workspace (check the workspace switcher in the top-left/sidebar).
3. Go to **Settings > API Access**.
4. Click **Create Token**, give it a name like `RFP Monitor Local`, and copy the token.
5. Open your project's `.env` file and paste it as:
   ```env
   PAGECRAWL_API_KEY=your_copied_token_here
   ```

> [!TIP]
> PageCrawl's API defaults to whichever workspace you last opened in the browser. Once the app is set up, we also recommend setting `PAGECRAWL_WORKSPACE_ID` in `.env` so the app always targets **RFP Collection** even if you switch workspaces in PageCrawl.

---

## Step 2: Start a temporary HTTPS tunnel (for local testing)

PageCrawl requires webhook URLs to start with `https://`. To let PageCrawl reach your local app:

### Option A: Using Cloudflare Tunnel (`cloudflared`) — Free, no account required
1. Install `cloudflared` (on Windows: `winget install Cloudflare.cloudflared` in PowerShell).
2. Make sure the RFP Monitor app is running (`npm run dev`).
3. In a new terminal window, run:
   ```powershell
   cloudflared tunnel --url http://localhost:3000
   ```
4. Look for the generated URL in the output, e.g.:
   `https://random-words-here.trycloudflare.com`
5. Your full webhook URL will be:
   ```text
   https://random-words-here.trycloudflare.com/api/webhooks/pagecrawl
   ```

### Option B: Using ngrok
1. Install ngrok and run:
   ```powershell
   ngrok http 3000
   ```
2. Copy the `https://....ngrok-free.app` forwarding URL and add `/api/webhooks/pagecrawl` to the end.

> [!NOTE]
> Every time you restart a free tunnel, you get a new `https://` URL, so you will need to update the Webhook URL in PageCrawl if you restart the tunnel.

---

## Step 3: Create ONE Webhook in PageCrawl (covers all ~6,700 pages)

You do **not** need to set up webhooks one page at a time. PageCrawl lets you create a single webhook for your entire workspace:

1. In PageCrawl, make sure you are in the **RFP Collection** workspace.
2. Go to **Settings > Integrations > Webhooks**.
3. Click **+ New webhook**.
4. Fill in the settings:
   - **Webhook URL:** Paste your `https://.../api/webhooks/pagecrawl` tunnel URL from Step 2.
   - **Monitors / Scope (Match Type):** Select **All monitors** (this automatically covers all ~6,700 pages in the workspace).
   - **Events:** Check **both**:
     - `Change Detected`
     - `Error` (so broken/not-found pages are also reported)
   - **Payload Fields:** Select **All fields** (do *not* leave it on "Essential", because Essential omits `event_type` and `previous_check` details).
5. Save the webhook.
6. Copy the **Signing Secret** shown for the webhook and paste it into your `.env` file:
   ```env
   PAGECRAWL_WEBHOOK_SECRET=your_signing_secret_here
   ```
7. Restart `npm run dev` so the app picks up the new `.env` value.

---

## Step 4: Send a Test Webhook

1. On the **Settings > Integrations > Webhooks** page in PageCrawl, click **Test** (or **Send test**) next to your new webhook.
2. Check your local app's terminal / Admin Status page — you should see the incoming `POST /api/webhooks/pagecrawl` request logged and saved in `webhook_events` with status `200`.

---

## Testing Offline Without PageCrawl (`webhook:simulate`)

If you just want to test the app locally without setting up a tunnel or waiting for PageCrawl, you can send realistic sample payloads directly to your local server:

```powershell
npm run webhook:simulate
```

This sends sample payloads (such as a real RFP addition and a planholder-only noise change) to `http://localhost:3000/api/webhooks/pagecrawl`.

---

## Troubleshooting

- **PageCrawl says webhook failed with `401 Unauthorized`:**
  Check that `PAGECRAWL_WEBHOOK_SECRET` in `.env` matches the **Signing Secret** in PageCrawl's webhook settings, and restart `npm run dev`.
- **No webhooks arriving on `localhost`:**
  Make sure both `npm run dev` and your tunnel (`cloudflared` or `ngrok`) are running, and that the tunnel URL in PageCrawl matches the currently active tunnel.
- **Missing fields in the received payload:**
  Open your webhook in PageCrawl (**Settings > Integrations > Webhooks**) and confirm **Payload Fields** is set to **All fields**, not **Essential**.
