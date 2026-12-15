import { beforeEach, describe, expect, it, vi } from "vitest";
import dns from "dns/promises";
import { NcEvpAdapter, NC_EVP_GRID_URL, NC_EVP_LISTING_URL, NC_EVP_TOKEN_URL } from "@/lib/sources/adapters/ncEvp";
import { PoliteCrawlerClient } from "@/lib/sources/http";
import { extractLinksFromMarkdown } from "@/lib/scraper/extractRfpCandidates";

const { state, triggerMock } = vi.hoisted(() => ({
  state: {
    rfps: [] as Array<Record<string, unknown>>,
    rfpChanges: [] as Array<Record<string, unknown>>,
    nextChangeId: 100,
  },
  triggerMock: vi.fn(async () => ({ assigned: 0 })),
}));

vi.mock("@/lib/sheets/assignTrigger", () => ({
  triggerAssignmentForChanges: triggerMock,
}));

vi.mock("@/lib/dedupe/service", () => ({
  resolveOrCreateAgency: vi.fn(async () => ({ agencyId: 1, created: false })),
  computeCanonicalRfpKey: vi.fn((_a: unknown, num: string, title: string) => `canon:${num || title}`),
  flagPossibleDuplicatesForRfp: vi.fn(async () => {}),
  mergeMissingRfpFields: vi.fn((existing: Record<string, unknown>, incoming: Record<string, unknown>) => ({
    description: existing.description || incoming.description || "",
    detailUrl: existing.detailUrl || incoming.detailUrl || "",
  })),
}));

vi.mock("@/db", () => {
  const makeSelectChain = () => {
    let tableObj: { __name?: string } | null = null;
    const chain = {
      from(t: { __name?: string }) {
        tableObj = t;
        return chain;
      },
      where() {
        return chain;
      },
      orderBy() {
        return chain;
      },
      limit() {
        return chain;
      },
      then(resolve: (val: unknown) => void) {
        if (tableObj?.__name === "rfps") {
          resolve(state.rfps.map((r) => ({ ...r })));
        } else if (tableObj?.__name === "rfpChanges") {
          resolve(state.rfpChanges.map((r) => ({ ...r })));
        } else {
          resolve([]);
        }
      },
    };
    return chain;
  };

  return {
    getDb: () => ({
      select: () => makeSelectChain(),
      insert: (t: { __name?: string }) => ({
        values: (vals: Record<string, unknown>) => ({
          onConflictDoNothing: () => ({
            returning: async () => {
              if (t.__name === "rfpChanges") {
                const row = { id: state.nextChangeId++, ...vals };
                state.rfpChanges.push(row);
                return [{ id: row.id }];
              }
              return [];
            },
          }),
        }),
      }),
      update: (t: { __name?: string }) => ({
        set: (patch: Record<string, unknown>) => ({
          where: async () => {
            if (t.__name === "rfps" && state.rfps[0]) {
              state.rfps[0] = { ...state.rfps[0], ...patch };
            } else if (t.__name === "rfpChanges" && state.rfpChanges[0]) {
              state.rfpChanges[0] = { ...state.rfpChanges[0], ...patch };
            }
          },
        }),
      }),
    }),
    schema: {
      rfps: {
        __name: "rfps",
        id: "id",
        sourceKey: "source_key",
        externalId: "external_id",
        canonicalKey: "canonical_key",
        firstSeenAt: "first_seen_at",
      },
      rfpSources: { __name: "rfpSources", id: "id" },
      rfpChanges: { __name: "rfpChanges", id: "id", changeKey: "change_key", rfpRowId: "rfp_row_id" },
      sources: { __name: "sources", id: "id", key: "key" },
    },
  };
});

import { ingestSourceListings } from "@/lib/sources/ingest";

describe("Source Sync Document Backfill & Non-Education Fetching", () => {
  beforeEach(() => {
    state.rfps = [];
    state.rfpChanges = [];
    state.nextChangeId = 100;
    triggerMock.mockClear();
  });

  it("NcEvpAdapter fetches details and attachments for ALL new items including non-education agencies", async () => {
    const dnsSpy = vi.spyOn(dns, "lookup").mockResolvedValue([
      { address: "93.184.216.34", family: 4 },
    ] as unknown as Awaited<ReturnType<typeof dns.lookup>>);

    const fetchedUrls: string[] = [];
    const layoutB64 = Buffer.from(JSON.stringify([{ Base64SecureConfiguration: "cfg" }])).toString("base64");
    const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      fetchedUrls.push(`${init?.method || "GET"} ${url}`);
      if (url.endsWith("/robots.txt")) return new Response("", { status: 404 });
      if (url === NC_EVP_LISTING_URL) return new Response(`<div data-view-layouts="${layoutB64}"></div>`, { status: 200 });
      if (url === NC_EVP_TOKEN_URL) return new Response(`<input value="tok123" />`, { status: 200 });
      if (url === NC_EVP_GRID_URL) {
        const body = init?.body ? (JSON.parse(String(init.body)) as { page?: number }) : {};
        if ((body.page ?? 1) > 1) {
          return new Response(JSON.stringify({ ItemCount: 1, PageCount: 1, Records: [] }), { status: 200 });
        }
        return new Response(
          JSON.stringify({
            ItemCount: 1,
            PageCount: 1,
            Records: [
              {
                Id: "nonedu-1",
                Attributes: [
                  { Name: "evp_solicitationid", DisplayValue: "nonedu-1" },
                  { Name: "evp_name", DisplayValue: "Liquid Aluminum Sulfate" },
                  { Name: "evp_solicitationnbr", DisplayValue: "354-RFB-27-19" },
                  { Name: "owningbusinessunit", DisplayValue: "TOWN OF CARY" },
                  { Name: "evp_posteddate", DisplayValue: "12/15/2026" },
                  { Name: "evp_opendate", DisplayValue: "1/4/2027 10:00 AM" },
                  { Name: "statuscode", DisplayValue: "Open" },
                ],
              },
            ],
          }),
          { status: 200 }
        );
      }
      if (url.includes("/solicitations/details/")) {
        return new Response(`<textarea id="evp_description">Scope text</textarea>`, { status: 200 });
      }
      if (url.includes("/_services/entity-notes/")) {
        return new Response(
          JSON.stringify({
            Records: [
              {
                HasAttachment: true,
                AttachmentFileName: "RFB 27-19 Aluminum Sulfate.pdf",
                AttachmentUrl: "/_entity/annotation/doc1",
                AttachmentSizeDisplay: "545.72 KB",
                AttachmentContentType: "application/pdf",
              },
            ],
          }),
          { status: 200 }
        );
      }
      return new Response("not found", { status: 404 });
    });

    const adapter = new NcEvpAdapter(
      (maxRequests) =>
        new PoliteCrawlerClient({
          maxRequests,
          fetchImpl: fetchMock as unknown as typeof fetch,
          sleepImpl: async () => {},
          minDelayMs: 2000,
        })
    );

    const res = await adapter.fetchListings({
      existingExternalIds: new Set(),
      missingDetailExternalIds: new Set(["old-missing-1"]),
      maxRequests: 20,
      isFirstBackfill: false,
    });

    const nonEdu = res.listings.find((l) => l.external_id === "nonedu-1");
    expect(nonEdu).toBeDefined();
    expect(nonEdu?.documents).toHaveLength(1);
    expect(nonEdu?.documents[0].label).toBe("RFB 27-19 Aluminum Sulfate.pdf");
    // New grid listing details must be fetched BEFORE old missingDetailExternalIds backfill
    const nonEduIdx = fetchedUrls.findIndex((u) => u.includes("id=nonedu-1"));
    const oldMissingIdx = fetchedUrls.findIndex((u) => u.includes("id=old-missing-1"));
    expect(nonEduIdx).toBeGreaterThan(-1);
    expect(oldMissingIdx).toBeGreaterThan(nonEduIdx);
    dnsSpy.mockRestore();
  });

  it("treats 0 docs -> N docs backfill as updating existing RFP without creating a documents_added change", async () => {
    state.rfps = [
      {
        id: 3258,
        sourceKey: "nc_evp",
        externalId: "4f6bb798",
        title: "GRADUATION SERVICES",
        rfpNumber: "251-27-200",
        dueDate: "1/5/2027",
        status: "Open",
        description: "Graduation services",
        detailUrl: "https://evp.nc.gov/solicitations/details/?id=4f6bb798",
        documents: [],
        postedDate: "12/15/2026",
        isEducation: true,
        linksFound: false,
      },
    ];
    state.rfpChanges = [
      {
        id: 1684,
        rfpRowId: 3258,
        changeType: "new_rfp",
        rfpDetails: { agency: "WAKE COUNTY BD OF EDUCATION", documents: [] },
      },
    ];

    const summary = await ingestSourceListings(
      "nc_evp",
      [
        {
          source_key: "nc_evp",
          external_id: "4f6bb798",
          title: "GRADUATION SERVICES",
          rfp_number: "251-27-200",
          agency: "WAKE COUNTY BD OF EDUCATION",
          state: "NC",
          posted_date: "12/15/2026",
          due_date: "1/5/2027",
          status: "Open",
          description: "Graduation services",
          detail_url: "https://evp.nc.gov/solicitations/details/?id=4f6bb798",
          documents: [
            {
              url: "https://evp.nc.gov/_entity/annotation/doc1",
              label: "251-27-200.pdf",
              file_type: "pdf",
            },
          ],
          raw: { detailBackfill: true },
        },
      ],
      { connectionId: null }
    );

    expect(summary.updatedCount).toBe(0);
    expect(state.rfpChanges).toHaveLength(1);
    expect((state.rfps[0].documents as unknown[]).length).toBe(1);
    expect(state.rfps[0].linksFound).toBe(true);
    expect((state.rfpChanges[0].rfpDetails as { documents: string[] }).documents).toEqual([
      "https://evp.nc.gov/_entity/annotation/doc1",
    ]);
    expect(triggerMock).not.toHaveBeenCalled();
  });

  it("still creates a documents_added update when 1+ existing docs gain additional documents", async () => {
    state.rfps = [
      {
        id: 500,
        sourceKey: "nc_evp",
        externalId: "abc-500",
        title: "Roofing Project",
        rfpNumber: "RFP-500",
        dueDate: "1/20/2027",
        status: "Open",
        description: "Roof work",
        detailUrl: "https://evp.nc.gov/solicitations/details/?id=abc-500",
        documents: [{ url: "https://evp.nc.gov/_entity/annotation/base", label: "RFP.pdf", file_type: "pdf" }],
        postedDate: "12/10/2026",
        isEducation: true,
        linksFound: true,
      },
    ];

    const summary = await ingestSourceListings(
      "nc_evp",
      [
        {
          source_key: "nc_evp",
          external_id: "abc-500",
          title: "Roofing Project",
          rfp_number: "RFP-500",
          agency: "Oak School District",
          state: "NC",
          posted_date: "12/10/2026",
          due_date: "1/20/2027",
          status: "Open",
          description: "Roof work",
          detail_url: "https://evp.nc.gov/solicitations/details/?id=abc-500",
          documents: [
            { url: "https://evp.nc.gov/_entity/annotation/base", label: "RFP.pdf", file_type: "pdf" },
            { url: "https://evp.nc.gov/_entity/annotation/add1", label: "Addendum_1.pdf", file_type: "pdf" },
          ],
          raw: {},
        },
      ],
      { connectionId: null }
    );

    expect(summary.updatedCount).toBe(1);
    expect(state.rfpChanges).toHaveLength(1);
    expect(state.rfpChanges[0].changeType).toBe("documents_added");
    expect(state.rfpChanges[0].oldValue).toBe("1 docs");
    expect(state.rfpChanges[0].newValue).toBe("2 docs");
    expect(triggerMock).toHaveBeenCalledTimes(1);
  });

  it("extractLinksFromMarkdown pulls PDF links and detail URLs when html_difference is empty", () => {
    const out = extractLinksFromMarkdown(
      `+ [Bid Packet 26-27-005](/files/bid-26-27-005.pdf)\n+ View: https://example.org/bids/26-27-005`,
      "https://www.hesperiausd.org/page/current-bids"
    );
    expect(out.documents).toHaveLength(1);
    expect(out.documents[0].url).toBe("https://www.hesperiausd.org/files/bid-26-27-005.pdf");
    expect(out.detailUrl).toBe("https://example.org/bids/26-27-005");
  });
});
