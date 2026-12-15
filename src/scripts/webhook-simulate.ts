import "dotenv/config";
import fs from "fs";
import path from "path";
import { signPageCrawlPayload } from "@/lib/pagecrawl/verifySignature";

const APP_URL = process.env.APP_URL || "http://localhost:3000";
const SECRET = process.env.PAGECRAWL_WEBHOOK_SECRET || "";

const fixturePath = path.resolve(process.cwd(), "tests/fixtures/pagecrawl-change-detected.json");
const rawFixture = JSON.parse(fs.readFileSync(fixturePath, "utf-8")) as Record<string, unknown>;
const simFixture = {
  ...rawFixture,
  id: `sim_chk_east_noble_${Date.now()}`,
  page: {
    ...(rawFixture.page as Record<string, unknown>),
    id: "sim_east_noble_12219125",
  },
};

const SAMPLE_PAYLOADS = [
  {
    name: "Real PageCrawl Fixture (East Noble School Corp — baseline from HTTP 406)",
    payload: simFixture,
  },
  {
    name: "Kent ISD — Real RFP Addition",
    payload: {
      id: `sim_chk_kent_${Date.now()}`,
      title: "Kent ISD Purchasing RFPs",
      changed_at: new Date().toISOString(),
      status: "ok",
      event_type: "change_detected",
      short_summary: "1 added line, 1 edited line",
      markdown_difference: [
        "# Element",
        "*2026 KCTC-E A Wing Mechanical Improvements SIGMA VSS ID: 270000000446*",
        "~~Bid #2026-104 Due: 2027-01-10~~ -> Bid #2026-104 Due: 2027-01-24",
      ].join("\n"),
      human_difference: "Added 2026 KCTC-E A Wing Mechanical Improvements SIGMA VSS ID: 270000000446",
      ai_summary: "A new mechanical improvements RFP was posted under Current RFPs.",
      ai_priority_score: 92,
      page: {
        id: "sim_page_kent_isd",
        name: "Kent ISD",
        url: "https://www.kentisd.org/purchasing/rfps",
        link: "https://pagecrawl.io/monitor/sim_page_kent_isd",
        tags: ["RFP created", "Michigan"],
      },
    },
  },
  {
    name: "Leon County Schools — Planholder Noise Only",
    payload: {
      id: `sim_chk_leon_${Date.now()}`,
      title: "Leon County Schools DemandStar",
      changed_at: new Date().toISOString(),
      status: "ok",
      event_type: "change_detected",
      short_summary: "1 edited line",
      markdown_difference: [
        "# Element",
        "~#Planholders: 12~",
        "*#Planholders: 13*",
        "*Broadcast: 12/09/2026 09:00 AM EST*",
      ].join("\n"),
      human_difference: "Planholders increased from 12 to 13",
      ai_summary: "Minor count update on DemandStar.",
      ai_priority_score: 10,
      page: {
        id: "sim_page_leon_county",
        name: "Leon County Schools",
        url: "https://www.demandstar.com/app/agencies/florida/leon-county-schools/procurement-opportunities",
        link: "https://pagecrawl.io/monitor/sim_page_leon_county",
        tags: ["DemandStar"],
      },
    },
  },
  {
    name: "Broken District Portal — Page Error",
    payload: {
      id: `sim_chk_err_${Date.now()}`,
      title: "Broken District Portal",
      changed_at: new Date().toISOString(),
      status: "not found",
      event_type: "error",
      short_summary: "HTTP 404 Not Found",
      page: {
        id: "sim_page_broken_portal",
        name: "Broken District Portal",
        url: "https://example.edu/bids-not-found",
        link: "https://pagecrawl.io/monitor/sim_page_broken_portal",
        tags: [],
      },
    },
  },
];

async function main() {
  if (!SECRET) {
    console.error(
      "[webhook:simulate] PAGECRAWL_WEBHOOK_SECRET is empty in .env. Set it before running simulate."
    );
    process.exit(1);
  }

  for (const sample of SAMPLE_PAYLOADS) {
    const rawBody = JSON.stringify(sample.payload);
    const { signature, timestamp } = signPageCrawlPayload(rawBody, SECRET);

    console.log(`[webhook:simulate] Sending "${sample.name}" to ${APP_URL}/api/webhooks/pagecrawl...`);
    const res = await fetch(`${APP_URL}/api/webhooks/pagecrawl`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-PageCrawl-Signature": signature,
        "X-PageCrawl-Timestamp": timestamp,
        "X-Test-Data": "true",
      },
      body: rawBody,
    });

    const text = await res.text();
    console.log(`[webhook:simulate] -> HTTP ${res.status}: ${text}`);
  }
}

main().catch((err) => {
  console.error("[webhook:simulate] Error:", err);
  process.exit(1);
});
