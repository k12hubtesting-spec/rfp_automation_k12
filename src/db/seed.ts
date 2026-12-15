import "dotenv/config";
import { getDb, getPool, schema } from "@/db";

async function seed() {
  const db = getDb();
  console.log("[db:seed] Seeding sample schools, changes, and page errors...");

  const sampleSchools = [
    {
      name: "Kent ISD",
      pageUrl: "https://www.kentisd.org/purchasing/rfps",
      pagecrawlPageId: "demo_kent_isd",
      pagecrawlLink: "https://pagecrawl.io/monitor/demo_kent_isd",
      labels: ["RFP created", "Michigan"],
      status: "ok",
    },
    {
      name: "Leon County Schools",
      pageUrl: "https://www.demandstar.com/app/agencies/florida/leon-county-schools/procurement-opportunities",
      pagecrawlPageId: "demo_leon_county",
      pagecrawlLink: "https://pagecrawl.io/monitor/demo_leon_county",
      labels: ["DemandStar"],
      status: "ok",
    },
    {
      name: "Broken District Portal",
      pageUrl: "https://example.edu/bids-not-found",
      pagecrawlPageId: "demo_broken_portal",
      pagecrawlLink: "https://pagecrawl.io/monitor/demo_broken_portal",
      labels: [],
      status: "not found",
    },
  ];

  for (const s of sampleSchools) {
    await db
      .insert(schema.schools)
      .values(s)
      .onConflictDoUpdate({
        target: schema.schools.pagecrawlPageId,
        set: { name: s.name, pageUrl: s.pageUrl, labels: s.labels, status: s.status },
      });
  }

  const allSchools = await db.select().from(schema.schools);
  const kent = allSchools.find((s) => s.pagecrawlPageId === "demo_kent_isd");
  const broken = allSchools.find((s) => s.pagecrawlPageId === "demo_broken_portal");

  if (kent) {
    await db
      .insert(schema.rfpChanges)
      .values({
        changeKey: "seed_kent_isd_001",
        schoolId: kent.id,
        detectedAt: new Date("2026-12-09T08:00:00Z"),
        changeType: "new_rfp",
        rfpTitle: "2026 KCTC-E A Wing Mechanical Improvements",
        rfpId: "270000000446",
        dueDate: "2027-01-15",
        oldValue: "",
        newValue: "2026 KCTC-E A Wing Mechanical Improvements SIGMA VSS ID: 270000000446",
        summary: "Kent ISD posted a new RFP for 2026 KCTC-E A Wing Mechanical Improvements (SIGMA VSS ID: 270000000446).",
        confidence: 0.96,
        needsReview: false,
        reviewStatus: "new",
        notes: "",
        rawDiff: {
          added_lines: ["2026 KCTC-E A Wing Mechanical Improvements SIGMA VSS ID: 270000000446"],
          removed_lines: [],
          edited_lines: [],
        },
        aiSummary: "New mechanical improvements RFP added.",
        aiPriorityScore: 90,
      })
      .onConflictDoNothing();
  }

  if (broken) {
    await db
      .insert(schema.pageErrors)
      .values({
        schoolId: broken.id,
        status: "not found",
        errorMessage: "HTTP 404 Not Found",
      })
      .onConflictDoNothing();
  }

  console.log("[db:seed] Seed complete.");
  await getPool().end();
}

seed().catch((err) => {
  console.error("[db:seed] Failed:", err);
  process.exit(1);
});
